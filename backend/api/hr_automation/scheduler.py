"""The HR Automation email queue's sender: one interval job, every 60 seconds, running queue.tick().

Same shape as the other minute jobs (push_delivery_scheduler.py: a module-singleton BackgroundScheduler on its own thread).
apps.py starts it once at boot, never under the test runner; gunicorn runs one worker, so the job runs once. max_instances=1
and coalesce=True keep a slow tick from overlapping the next, and the queue's own row claim (SKIP LOCKED) means even two
processes could never send the same job. A tick costs one small query when nothing is due.
"""

import logging

from ..scheduler_db import fresh_db_connection

logger = logging.getLogger(__name__)

_scheduler = None
JOB_ID = "hr_automation_queue"
INTERVAL_SECONDS = 60


def is_available() -> bool:
    try:
        import apscheduler  # noqa: F401
    except ImportError:
        return False
    return True


def get_scheduler():
    global _scheduler
    if _scheduler is None:
        from apscheduler.schedulers.background import BackgroundScheduler

        _scheduler = BackgroundScheduler(timezone="Asia/Kolkata")
    return _scheduler


@fresh_db_connection
def _run() -> None:
    from . import queue

    try:
        summary = queue.tick()
        if summary.get("claimed"):
            logger.info("HR Automation queue: %s", summary)
    except Exception:
        logger.exception("HR Automation queue tick failed")


def add_job(scheduler) -> None:
    scheduler.add_job(
        _run,
        "interval",
        seconds=INTERVAL_SECONDS,
        id=JOB_ID,
        replace_existing=True,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=120,
    )


def start_scheduler_if_needed() -> None:
    if not is_available():
        return
    scheduler = get_scheduler()
    add_job(scheduler)
    if not scheduler.running:
        try:
            scheduler.start()
            logger.info("HR Automation queue scheduler started (every %s s)", INTERVAL_SECONDS)
        except Exception as e:
            logger.error("Failed to start the HR Automation queue scheduler: %s", e)
