"""Compensation expiry scheduler (owner brief 2026-12-01): one cron job, every night at 00:10 India time, plus one catch-up
run a minute after the server starts.

Same shape as request_auto_reject/scheduler.py (a module-singleton BackgroundScheduler on its own thread). The job
(comp_expiry.expire_due) writes, for every compensation credit whose claim window ended before today with an unused,
unreserved remainder, one `expired` ledger debit; it is idempotent, so the catch-up run and a missed night cost nothing.
Pending requests are never touched. apps.py starts this once at boot, never under the test runner.
"""

import logging

logger = logging.getLogger(__name__)

_scheduler = None
JOB_ID = "compensation_expiry"
RUN_HOUR, RUN_MINUTE = 0, 10  # 00:10, Asia/Kolkata
RUN_AT = f"{RUN_HOUR:02d}:{RUN_MINUTE:02d}"
BOOT_DELAY_SECONDS = 60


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

    from . import comp_expiry

    close_old_connections()
    try:
        summary = comp_expiry.expire_due()
        if summary.get("credits"):
            logger.info(
                "Compensation expiry: %s credits (%s shifts) of %s employees expired",
                summary["credits"],
                summary["shifts"],
                summary["employees"],
            )
    except Exception:
        logger.exception("Compensation expiry job failed")
    finally:
        close_old_connections()


def add_job(scheduler) -> None:
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo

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
        misfire_grace_time=6 * 3600,
        # a catch-up run shortly after a start (a night missed while the server was down); idempotent
        next_run_time=datetime.now(ZoneInfo("Asia/Kolkata")) + timedelta(seconds=BOOT_DELAY_SECONDS),
    )


def start_scheduler_if_needed() -> None:
    if not is_available():
        return
    scheduler = get_scheduler()
    add_job(scheduler)
    if not scheduler.running:
        try:
            scheduler.start()
            logger.info("Compensation expiry scheduler started (daily %s IST)", RUN_AT)
        except Exception as e:
            logger.error("Failed to start the compensation expiry scheduler: %s", e)
