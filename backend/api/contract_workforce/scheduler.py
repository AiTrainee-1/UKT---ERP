"""Contractor Employees: the nightly absent rows (owner brief 2026-12-01). One cron job every night at 00:20 India time,
plus one catch-up run shortly after the server starts.

Same shape as comp_expiry_scheduler.py (a module-singleton BackgroundScheduler on its own thread). The job
(service.catch_up_absent) writes an absent ContractPresenceDay for every contract worker who counted on one of the last
ABSENT_CATCH_UP_DAYS days and has no row for it; it is idempotent, so the catch-up run and a missed night cost nothing.
It never sends anything. apps.py starts this once at boot, never under the test runner.
"""

import logging

logger = logging.getLogger(__name__)

_scheduler = None
JOB_ID = "contract_workforce_absent"
RUN_HOUR, RUN_MINUTE = 0, 20  # 00:20, Asia/Kolkata
BOOT_DELAY_SECONDS = 90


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

    from . import service

    close_old_connections()
    try:
        written = service.catch_up_absent()
        if written:
            logger.info("Contract workers: %s absent day(s) written", written)
    except Exception:
        logger.exception("Contract workers absent job failed")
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
            logger.info("Contract workers absent-day scheduler started (daily %02d:%02d IST)", RUN_HOUR, RUN_MINUTE)
        except Exception as e:
            logger.error("Failed to start the contract workers absent-day scheduler: %s", e)
