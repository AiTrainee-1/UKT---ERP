"""Running slow work (a Gemini screening of a public application) off the request, like the MD assistant's jobs.py: a
daemon thread on the server, inline in tests (a thread would not see the test's uncommitted rows) or when settings
RECRUITMENT_SYNC is set. Callers schedule it with transaction.on_commit, so the thread reads committed rows."""

from __future__ import annotations

import logging
import sys
import threading

from django.conf import settings
from django.db import close_old_connections, connection

logger = logging.getLogger(__name__)

_RUNNING_TESTS = len(sys.argv) > 1 and sys.argv[1] == "test"


def run_inline() -> bool:
    return bool(getattr(settings, "RECRUITMENT_SYNC", False)) or _RUNNING_TESTS


def run(fn, *args, name: str = "recruitment-job") -> None:
    if run_inline():
        try:
            fn(*args)
        except Exception:
            logger.exception("%s failed", name)
        return
    threading.Thread(target=_work, args=(fn, args, name), name=name, daemon=True).start()


def _work(fn, args, name) -> None:
    try:
        close_old_connections()
        fn(*args)
    except Exception:
        logger.exception("%s failed", name)
    finally:
        connection.close()
