"""The overdue-return email to HR (Settings -> Notifications; email_catalog "vehicle_overdue").

OFF by default (VehicleSettings.notify_overdue_email). When on, scheduler.py calls notify_overdue() every few minutes:
each trip that has become overdue (past its expected return + the grace minutes, not returned) gets ONE email to the
Settings' addresses, through email_service.send_email (so the Gmail Control page's switches, history and daily limit
apply). A trip whose expected return is extended can be emailed again once the new time passes.
"""

from __future__ import annotations

import logging

from ..clock import FACTORY_TZ
from . import records

logger = logging.getLogger(__name__)

EMAIL_TYPE = "vehicle_overdue"


def _when(dt) -> str:
    return dt.astimezone(FACTORY_TZ).strftime("%d %b %Y, %I:%M %p") if dt else ""


def _late(minutes: int) -> str:
    hours, mins = divmod(max(0, minutes), 60)
    if hours and mins:
        return f"{hours} h {mins} min"
    return f"{hours} h" if hours else f"{mins} min"


def params_for(trip, at) -> dict:
    from ..models import PayrollSettings

    company = PayrollSettings.objects.filter(pk=1).values_list("company_name", flat=True).first() or "UK Textiles"
    late = int((at - trip.expected_return_at).total_seconds() // 60)
    return {
        "vehicle_registration": trip.vehicle.registration_no,
        "vehicle_name": trip.vehicle.name,
        "employee_name": trip.employee_name or "-",
        "employee_code": trip.employee.employee_code if trip.employee_id and trip.employee else "",
        "driver_name": trip.driver.name if trip.driver_id and trip.driver else "",
        "start_time": _when(trip.start_at),
        "expected_return": _when(trip.expected_return_at),
        "overdue_by": _late(late),
        "purpose": trip.purpose,
        "destination": trip.destination,
        "company_name": company,
    }


def notify_overdue(at=None) -> dict:
    """Send the overdue emails that are due. Returns {"checked", "sent", "skipped"}. Does nothing when the switch is off
    or there is no address."""
    from .. import email_service
    from ..models import VehicleSettings, VehicleTrip
    from ..user_settings import _overlay_for_branch

    settings = VehicleSettings.read()
    done = {"checked": 0, "sent": 0, "skipped": 0}
    addresses = [a for a in (settings.notify_emails or []) if a]
    if not settings.notify_overdue_email or not addresses:
        return done
    at = at or records.now()
    trips = (
        VehicleTrip.objects.filter(records.status_q("overdue", at, settings.overdue_grace_minutes))
        .filter(overdue_notified_at__isnull=True)
        .select_related("vehicle", "employee", "driver")
        .defer("employee__photo_url")
        .order_by("expected_return_at", "id")[:50]
    )
    for trip in trips:
        done["checked"] += 1
        try:
            log = email_service.send_email(
                EMAIL_TYPE,
                to_email=addresses[0],
                extra_to=addresses[1:],
                params=params_for(trip, at),
                ps=_overlay_for_branch(trip.vehicle.branch_id),
                recipient_name="HR",
                related_module="vehicles",
                ref_id=trip.pk,
                ref_type="vehicle_trip",
                automatic=True,
            )
        except Exception:
            logger.exception("Vehicle overdue email for trip %s failed", trip.pk)
            done["skipped"] += 1
            continue
        if log is None:  # switched off on the Gmail Control page / not set up: try again on a later run
            done["skipped"] += 1
            continue
        VehicleTrip.objects.filter(pk=trip.pk).update(overdue_notified_at=at)
        from .services import record

        record(
            trip.vehicle,
            "overdue_notified",
            f"Overdue email sent to HR ({getattr(log, 'status', '')})",
            None,
            ref_type="trip",
            ref_id=trip.pk,
            data={"emailLogId": getattr(log, "pk", None)},
        )
        done["sent"] += 1
    return done
