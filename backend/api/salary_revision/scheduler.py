"""Promotion & Increment daily job (owner 2026-12-04): at 00:05 IST every approved salary change whose effective date has
come is written on the employee's profile (service.apply_due). Payroll does not wait for it (it reads the approved history
for each period, history.py); the job keeps the profile, the reports and the history ledger in step.

Same shape as md_auto_attendance_scheduler.py (a module-singleton BackgroundScheduler on its own thread). apps.py starts it
once at boot via start_scheduler_if_needed() (never under `manage.py test`). A run missed while the server was down is
caught up within the misfire grace, and the HR pages also apply what is due whenever they load.
"""

import logging

logger = logging.getLogger(__name__)

_scheduler = None
JOB_ID = "salary_revision_apply"
RUN_HOUR, RUN_MINUTE = 0, 5  # 00:05, Asia/Kolkata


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


def _run() -> None:
    from django.db import close_old_connections

    from .service import apply_due

    close_old_connections()
    try:
        done = apply_due()
        if done:
            logger.info("Promotion & Increment: %s salary change(s) applied on their effective date", done)
    except Exception:
        logger.exception("Promotion & Increment daily job failed")
    finally:
        close_old_connections()


def add_job(scheduler) -> None:
    scheduler.add_job(
        _run,
        "cron",
        hour=RUN_HOUR,
        minute=RUN_MINUTE,
        timezone="Asia/Kolkata",
        id=JOB_ID,
        replace_existing=True,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=20 * 3600,
    )


def start_scheduler_if_needed() -> None:
    if not is_available():
        return
    scheduler = get_scheduler()
    add_job(scheduler)
    if not scheduler.running:
        try:
            scheduler.start()
            logger.info("Promotion & Increment scheduler started (daily %02d:%02d IST)", RUN_HOUR, RUN_MINUTE)
        except Exception as e:
            logger.error("Failed to start the Promotion & Increment scheduler: %s", e)
