"""
Automatic Payroll Generation scheduler - one interval job, every minute (Staff Payroll -> Payroll -> Rules, 2026-12-03).

Same shape as attendance_notify_scheduler.py (a module-singleton BackgroundScheduler on its own thread). The switch and the
daily time are read on every check by payroll_auto_generation.scheduled_tick, so a change on the page takes effect within a
minute with no restart. While the switch is off (the default) a check only reads the settings row and writes nothing.

Once a day at most: when the run is due, scheduled_tick first stamps today's India date on the settings row with a
conditional UPDATE, so a crash half way, a restart (the dev server restarts on every save) or a second process never runs
the same day twice. A day missed while the server was down is caught up when it is back the same day (the check is "the
time has passed and today has not run yet").

apps.py starts this once at boot via start_scheduler_if_needed() (never under `manage.py test`, never in runserver's watcher
process).
"""

import logging

logger = logging.getLogger(__name__)

_scheduler = None
_JOB_ID = "payroll_auto_generation"
_INTERVAL_MINUTES = 1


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

    from . import payroll_auto_generation

    close_old_connections()
    try:
        run = payroll_auto_generation.scheduled_tick()
        if run is not None:
            logger.info(
                "Automatic payroll generation: %s (%s worked out, %s skipped)", run.status, run.generated, run.skipped
            )
    except Exception:
        logger.exception("Automatic payroll generation check failed")
    finally:
        close_old_connections()


def start_scheduler_if_needed() -> None:
    if not is_available():
        return

    scheduler = get_scheduler()
    # max_instances=1 + coalesce: a long run (two months of every staff employee) never overlaps the next check, and
    # missed checks collapse into one.
    scheduler.add_job(
        _run,
        "interval",
        minutes=_INTERVAL_MINUTES,
        id=_JOB_ID,
        replace_existing=True,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=300,
    )
    if not scheduler.running:
        try:
            scheduler.start()
            logger.info("Automatic payroll generation scheduler started (checks every %s min)", _INTERVAL_MINUTES)
        except Exception as e:
            logger.error("Failed to start the automatic payroll generation scheduler: %s", e)
