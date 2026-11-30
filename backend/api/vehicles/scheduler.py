"""Company Vehicle: the overdue-return email check, every 5 minutes (notifications.notify_overdue). It reads one settings
row and stops there while Settings' overdue email switch is off (the default), so it sends nothing unless HR turns it on.

Same shape as chat_media_scheduler.py (module-singleton BackgroundScheduler on its own thread); apps.py starts it once at
boot via start_scheduler_if_needed() (never under the test runner).
"""

import logging

from ..scheduler_db import fresh_db_connection

logger = logging.getLogger(__name__)

_scheduler = None
_JOB_ID = "vehicle_overdue_notify"
_INTERVAL_MINUTES = 5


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
    from . import notifications

    try:
        done = notifications.notify_overdue()
        if done["sent"]:
            logger.info("Vehicle overdue emails: %s", done)
    except Exception as e:
        logger.error("Vehicle overdue email check failed: %s", e)


def start_scheduler_if_needed() -> None:
    if not is_available():
        return
    scheduler = get_scheduler()
    scheduler.add_job(
        _run,
        "interval",
        minutes=_INTERVAL_MINUTES,
        id=_JOB_ID,
        replace_existing=True,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=600,
    )
    if not scheduler.running:
        try:
            scheduler.start()
            logger.info("Vehicle overdue email check started (every %s min)", _INTERVAL_MINUTES)
        except Exception as e:
            logger.error("Failed to start the vehicle overdue email check: %s", e)
