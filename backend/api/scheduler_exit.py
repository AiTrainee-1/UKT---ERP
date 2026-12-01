"""
Stop every scheduled-job runner FIRST when the process exits.

Each scheduler module (auto_sync, whatsapp_alert_scheduler, ... 19 of them) keeps its own APScheduler
``BackgroundScheduler`` in a module-level ``_scheduler``; each runs its jobs on a ``concurrent.futures`` thread pool.
When the process exits - the dev server's autoreload after a code change, a gunicorn worker stopping during a deploy -
Python first marks every thread pool as shut down, then waits for the jobs still running (an Auto Sync against a device
that does not answer can take minutes). The schedulers' own threads keep ticking meanwhile, and every tick logged

    Error submitting job "run_tick (trigger: interval[0:00:10] ...)" to executor "default"
    RuntimeError: cannot schedule new futures after shutdown

until the process was gone. Harmless (the next process starts every job again) but alarming.

``register()`` adds an exit hook that shuts every started scheduler down without waiting, BEFORE the thread pools are
marked shut down: ``threading._register_atexit`` callbacks run in reverse order of registration, and
``concurrent.futures.thread`` registers its own when it is first imported - long before the schedulers start - so this one
runs first. Jobs already running still finish (Python waits for them as before); nothing new is submitted.
"""

from __future__ import annotations

import logging
import sys
import threading

logger = logging.getLogger(__name__)

_registered = False
_lock = threading.Lock()


def running_schedulers() -> list:
    """Every started APScheduler scheduler held in a loaded module's ``_scheduler``."""
    try:
        from apscheduler.schedulers.base import STATE_STOPPED, BaseScheduler
    except ImportError:
        return []
    found = []
    for module in list(sys.modules.values()):
        scheduler = getattr(module, "_scheduler", None)
        if isinstance(scheduler, BaseScheduler) and scheduler.state != STATE_STOPPED and scheduler not in found:
            found.append(scheduler)
    return found


def stop_all() -> int:
    """Shut every running scheduler down without waiting for its running jobs; how many were stopped."""
    stopped = 0
    for scheduler in running_schedulers():
        try:
            scheduler.shutdown(wait=False)
            stopped += 1
        except Exception:  # never let one scheduler keep the others ticking
            logger.debug("Scheduler shutdown at exit failed", exc_info=True)
    return stopped


def register() -> bool:
    """Add the exit hook once per process (after the schedulers have started); False when it could not be added."""
    global _registered
    with _lock:
        if _registered:
            return True
        hook = getattr(threading, "_register_atexit", None)
        if hook is None:
            return False
        try:
            hook(stop_all)
        except RuntimeError:  # the interpreter is already shutting down
            return False
        _registered = True
        return True
