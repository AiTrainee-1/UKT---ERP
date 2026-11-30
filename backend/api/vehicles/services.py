"""HR's steps in the Company Vehicle module: every write, with its rules. Each step runs in one transaction, writes a line
of the module's history (VehicleActivity) and an audit row (audit_utils.log_action, module "vehicles"), and refuses with
records.VehicleError ({error, code, ...} + status) when a rule says no.

The rules that matter most:

* No overlapping trips. create_trip / update_trip lock the vehicle row (SELECT ... FOR UPDATE) and look for a trip whose
  busy window overlaps the new one (records.blocked_until: a cancelled trip blocks nothing, a returned one frees the
  vehicle from its actual return, an open one blocks until its expected return - or, when it is out and past its
  expected return, until it is marked returned). Two bookings of one vehicle therefore run one after the other, and the
  second sees the first. Migration 0200's exclusion constraint (vehicle_trips_no_overlap) is the database's own guarantee
  behind it, where btree_gist is available; a violation of it is answered as the same 409 overlap.
* A vehicle that is retired, inactive, under service or under maintenance is never given out (409 vehicle_unavailable).
  A permanently assigned one is not either, unless Settings' allow_temp_on_permanent is on - and then only when the
  booking says its permanent holder released it (holderReleased).
* Settings' one_active_per_employee: an employee's trips may not overlap either (409 employee_busy); checked under a
  transaction-level advisory lock on the employee, so two bookings for one employee also run one after the other.
* An open service record keeps the vehicle under_service / under_maintenance until it is completed or cancelled.
* Retired is permanent: a retired vehicle is read-only history (409 retired).
"""

from __future__ import annotations

import re
from datetime import timedelta
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import IntegrityError, connection, transaction
from django.db.models import Q

from ..audit_utils import log_action
from ..clock import FACTORY_TZ
from . import constants as C
from . import files, records
from .records import VehicleError, parse_bool, parse_day, parse_dt, parse_int, parse_money, text

ZERO = Decimal("0.00")
# pg_advisory_xact_lock(namespace, employee id): serialises bookings of one employee (Settings' one_active_per_employee)
EMPLOYEE_LOCK_NAMESPACE = 20261128
EXCLUSION_CONSTRAINT = "vehicle_trips_no_overlap"
_SPACES = re.compile(r"\s+")
_NOT_ALNUM = re.compile(r"[^A-Z0-9]")


# ─────────────────────────── history + audit ───────────────────────────


def record(vehicle, event: str, title: str, request=None, *, detail="", data=None, ref_type="", ref_id=None):
    """One line of the module's history."""
    from ..models import VehicleActivity

    return VehicleActivity.objects.create(
        vehicle=vehicle,
        event=event,
        title=str(title)[:500],
        detail=detail or "",
        actor=records.actor(request) if request is not None else "System",
        data=data or {},
        ref_type=ref_type,
        ref_id=ref_id,
    )


def _audit(request, action: str, record_id, description: str, old=None, new=None) -> None:
    if request is not None:
        log_action(request, action, C.MODULE, record_id, description[:480], old, new)


def _plain(value):
    """A value as the history stores it (JSON-safe)."""
    if value is None or isinstance(value, (str, int, bool, float)):
        return value
    if isinstance(value, Decimal):
        return float(value)
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


class _Changes:
    """Collects field changes of an update: put() sets the attribute and remembers [old, new] when it differs."""

    def __init__(self, obj):
        self.obj, self.items = obj, {}

    def put(self, field: str, value) -> None:
        old = getattr(self.obj, field)
        if old != value:
            self.items[field] = [_plain(old), _plain(value)]
            setattr(self.obj, field, value)


# ─────────────────────────── lookups of the input ───────────────────────────


def normalise_registration(value) -> tuple[str, str]:
    """(as shown, unique key): "tn-39 ab  1234" -> ("TN-39 AB 1234", "TN39AB1234")."""
    shown = _SPACES.sub(" ", str(value or "").strip().upper())
    key = _NOT_ALNUM.sub("", shown)
    if not key:
        raise VehicleError("Registration number is required.", "invalid")
    if len(key) > 15 or len(shown) > 24:
        raise VehicleError("Registration number is too long.", "invalid")
    return shown, key


def _employee(request, value, *, required: bool, label: str = "Employee"):
    pk = parse_int(value, label, minimum=1)
    if pk is None:
        if required:
            raise VehicleError(f"{label} is required.", "invalid")
        return None
    emp = records.employees_qs(request).filter(pk=pk).first()
    if emp is None:
        raise VehicleError(f"{label} not found.", "employee_not_found", 404)
    if (emp.status or "active") != "active":
        raise VehicleError(f"{emp.first_name} {emp.last_name} is not an active employee.".strip(), "employee_inactive")
    return emp


def _driver(request, value, *, label: str = "Driver"):
    pk = parse_int(value, label, minimum=1)
    if pk is None:
        return None
    d = records.drivers_qs(request).filter(pk=pk).first()
    if d is None:
        raise VehicleError(f"{label} not found.", "driver_not_found", 404)
    if not d.is_active:
        raise VehicleError(f"{d.name} is not an active driver.", "driver_inactive")
    return d


def _branch(request, value):
    """The branch a record may be filed under: a login for one unit always files under its own unit."""
    from ..models import Branch

    scoped = records.scope(request)
    if scoped is not None:
        return Branch.objects.filter(pk=scoped).first()
    pk = parse_int(value, "Branch", minimum=1)
    if pk is None:
        return None
    b = Branch.objects.filter(pk=pk).first()
    if b is None:
        raise VehicleError("Branch not found.", "invalid")
    return b


def _not_retired(v) -> None:
    if v.status == "retired":
        raise VehicleError("This vehicle is retired: its record is read-only.", "retired", 409)


def _person_name(emp) -> str:
    return f"{emp.first_name} {emp.last_name}".strip() if emp else ""


# ─────────────────────────── vehicles ───────────────────────────

_VEHICLE_TEXT = (
    ("name", "name", 200),
    ("make", "make", 120),
    ("model", "model", 120),
    ("colour", "colour", 60),
    ("loadCapacity", "load_capacity", 60),
    ("chassisNo", "chassis_no", 60),
    ("engineNo", "engine_no", 60),
    ("notes", "notes", 4000),
)
_VEHICLE_DATES = (
    ("insuranceExpiry", "insurance_expiry", "Insurance expiry"),
    ("fitnessExpiry", "fitness_expiry", "FC expiry"),
    ("pollutionExpiry", "pollution_expiry", "PUC expiry"),
    ("permitExpiry", "permit_expiry", "Permit expiry"),
    ("roadTaxExpiry", "road_tax_expiry", "Road tax expiry"),
    ("lastServiceOn", "last_service_on", "Last service date"),
)


def _apply_vehicle(v, data, request, *, creating: bool) -> dict:
    from ..models import Vehicle, VehicleCategory

    ch = _Changes(v)
    if creating or "registrationNo" in data:
        shown, key = normalise_registration(data.get("registrationNo"))
        taken = Vehicle.objects.filter(registration_key=key).exclude(pk=v.pk).first()
        if taken is not None:
            visible = records.vehicles_qs(request).filter(pk=taken.pk).exists()
            raise VehicleError(
                f"A vehicle with registration number {taken.registration_no} already exists.",
                "duplicate_registration",
                409,
                conflict={"id": taken.pk if visible else None, "registrationNo": taken.registration_no},
            )
        ch.put("registration_no", shown)
        ch.put("registration_key", key)
    if creating or "categoryId" in data:
        pk = parse_int(data.get("categoryId"), "Category", minimum=1)
        if pk is None:
            raise VehicleError("Category is required.", "invalid")
        cat = VehicleCategory.objects.filter(pk=pk).first()
        if cat is None:
            raise VehicleError("Category not found.", "invalid")
        if not cat.is_active and cat.pk != v.category_id:
            raise VehicleError(f"The category {cat.name} is switched off in Settings.", "category_inactive")
        if v.category_id != cat.pk:
            ch.items["category"] = [v.category.name if v.category_id else None, cat.name]
            v.category = cat
    for key, attr, limit in _VEHICLE_TEXT:
        if creating or key in data:
            ch.put(attr, text(data, key, limit=limit))
    for key, attr, label in _VEHICLE_DATES:
        if creating or key in data:
            ch.put(attr, parse_day(data.get(key), label))
    year_max = records.today().year + 1
    for key, attr, label, low, high in (
        ("year", "year", "Year", 1950, year_max),
        ("seatingCapacity", "seating_capacity", "Seating capacity", 0, 500),
        ("currentOdometer", "current_odometer", "Odometer", 0, 99_999_999),
        ("lastServiceOdometer", "last_service_odometer", "Last service odometer", 0, 99_999_999),
    ):
        if creating or key in data:
            ch.put(attr, parse_int(data.get(key), label, minimum=low, maximum=high))
    if creating or "fuelType" in data:
        fuel = text(data, "fuelType").lower()
        if fuel and fuel not in C.FUEL_TYPES:
            raise VehicleError(f"Unknown fuel type '{fuel}'.", "invalid")
        ch.put("fuel_type", fuel)
    if creating or "branchId" in data:
        branch = _branch(request, data.get("branchId"))
        if (branch.pk if branch else None) != v.branch_id:
            ch.items["branch"] = [v.branch.name if v.branch_id else None, branch.name if branch else None]
            v.branch = branch
    if not v.name:
        v.name = " ".join(x for x in (v.make, v.model) if x) or v.registration_no
    return ch.items


def create_vehicle(request, data, upload=None):
    from ..models import Vehicle

    who = records.actor(request)
    with transaction.atomic():
        v = Vehicle(status="active", created_by=who, updated_by=who)
        _apply_vehicle(v, data, request, creating=True)
        if upload is not None:
            files.save_photo(v, upload, "Vehicle photo")
        try:
            with transaction.atomic():
                v.save()
        except IntegrityError:
            raise VehicleError("A vehicle with this registration number already exists.", "duplicate_registration", 409)
        record(v, "vehicle_created", f"Vehicle {v.registration_no} added", request, ref_type="vehicle", ref_id=v.pk)
        _audit(request, "create", v.pk, f"Company Vehicle: added {v.registration_no} ({v.name})")
    return v


def update_vehicle(request, pk, data, upload=None):
    with transaction.atomic():
        v = records.lock_vehicle(request, pk)
        _not_retired(v)
        changes = _apply_vehicle(v, data, request, creating=False)
        if upload is not None:
            files.save_photo(v, upload, "Vehicle photo")
            changes["photo"] = ["", v.photo_name]
        elif parse_bool(data.get("removePhoto")) and v.photo:
            files.remove_photo(v)
            changes["photo"] = ["removed", ""]
        if not changes:
            return v
        v.updated_by = records.actor(request)
        try:
            with transaction.atomic():
                v.save()
        except IntegrityError:
            raise VehicleError("A vehicle with this registration number already exists.", "duplicate_registration", 409)
        fields = ", ".join(sorted(changes))
        record(v, "vehicle_updated", f"Details changed: {fields}", request, data={"changes": changes})
        _audit(request, "update", v.pk, f"Company Vehicle: {v.registration_no} changed ({fields})", new=changes)
    return v


def set_status(request, pk, data):
    """POST vehicles/<id>/status {status, reason}: active | under_service | under_maintenance | inactive | retired."""
    from ..models import VehicleServiceRecord, VehicleTrip

    status = text(data, "status").lower()
    reason = text(data, "reason", limit=1000)
    if status not in C.VEHICLE_STATUSES:
        raise VehicleError(f"Unknown status '{status}'.", "invalid")
    with transaction.atomic():
        v = records.lock_vehicle(request, pk)
        _not_retired(v)
        if v.status == status:
            raise VehicleError(f"The vehicle is already {C.VEHICLE_STATUS_LABEL[status].lower()}.", "unchanged", 409)
        if status != "active" and not reason:
            raise VehicleError("Please give a reason.", "reason_required")
        at = records.now()
        open_trips = list(
            VehicleTrip.objects.filter(vehicle=v)
            .filter(records.status_q("open", at, 0))
            .select_related("employee", "driver")
            .order_by("start_at")
        )
        out_now = [t for t in open_trips if t.start_at <= at]
        if status == "active":
            if VehicleServiceRecord.objects.filter(vehicle=v, status="open").exists():
                raise VehicleError(
                    "The vehicle has an open service record: complete or cancel it first.", "open_service", 409
                )
        else:
            if out_now:
                raise VehicleError(
                    "The vehicle is out on a trip: mark it returned first.",
                    "vehicle_in_use",
                    409,
                    conflict={"id": out_now[0].pk, "employee": out_now[0].employee_name},
                )
            if status in C.OFF_FLEET:
                if open_trips:
                    raise VehicleError(
                        "The vehicle has upcoming trips: cancel them first.",
                        "has_bookings",
                        409,
                        conflicts=[{"id": t.pk, "startAt": records.iso(t.start_at)} for t in open_trips],
                    )
                if v.permanent_assignments.filter(to_date__isnull=True).exists():
                    raise VehicleError(
                        "The vehicle is permanently assigned: end that assignment first.", "permanent_assigned", 409
                    )
        old = v.status
        v.status, v.status_reason = status, reason
        v.status_changed_at, v.status_changed_by = at, records.actor(request)
        v.updated_by = v.status_changed_by
        v.save()
        title = f"Status: {C.VEHICLE_STATUS_LABEL[old]} -> {C.VEHICLE_STATUS_LABEL[status]}"
        record(v, "status_changed", title, request, detail=reason, data={"from": old, "to": status})
        _audit(request, "update", v.pk, f"Company Vehicle: {v.registration_no} {title} ({reason})")
    return v


# ─────────────────────────── permanent assignments ───────────────────────────


def assign_permanent(request, pk, data):
    """POST vehicles/<id>/permanent {employeeId?, driverId?, fromDate, reason}: the new holder; the current one ends the
    day before (or the same day, when it started that day)."""
    from ..models import VehiclePermanentAssignment, VehicleSettings, VehicleTrip

    employee = _employee(request, data.get("employeeId"), required=False)
    driver = _driver(request, data.get("driverId"))
    if employee is None and driver is None:
        raise VehicleError("Choose an employee or a driver (or both).", "invalid")
    today = records.today()
    from_date = parse_day(data.get("fromDate"), "From date") or today
    if from_date > today:
        raise VehicleError("A permanent assignment starts today or earlier.", "invalid")
    reason = text(data, "reason", limit=1000)
    settings = VehicleSettings.read()
    who = records.actor(request)
    with transaction.atomic():
        v = records.lock_vehicle(request, pk)
        _not_retired(v)
        if v.status == "inactive":
            raise VehicleError("The vehicle is inactive.", "vehicle_unavailable", 409, reason="inactive")
        if not settings.allow_temp_on_permanent:
            at = records.now()
            bookings = list(VehicleTrip.objects.filter(vehicle=v).filter(records.status_q("open", at, 0)))
            if bookings:
                raise VehicleError(
                    "The vehicle has open or upcoming temporary trips: finish or cancel them first.",
                    "has_bookings",
                    409,
                    conflicts=[{"id": t.pk, "startAt": records.iso(t.start_at)} for t in bookings],
                )
        current = VehiclePermanentAssignment.objects.select_for_update().filter(vehicle=v, to_date__isnull=True).first()
        if current is not None:
            if from_date < current.from_date:
                raise VehicleError(
                    f"The new assignment cannot start before the current one ({current.from_date:%d-%m-%Y}).",
                    "invalid",
                )
            if current.employee_id == (employee.pk if employee else None) and current.driver_id == (
                driver.pk if driver else None
            ):
                raise VehicleError("This is already the vehicle's permanent assignment.", "unchanged", 409)
            current.to_date = max(current.from_date, from_date - timedelta(days=1))
            current.ended_by, current.ended_at = who, records.now()
            current.end_reason = reason or "Changed to a new holder"
            current.save()
        try:
            with transaction.atomic():
                new = VehiclePermanentAssignment.objects.create(
                    vehicle=v,
                    employee=employee,
                    driver=driver,
                    employee_name=_person_name(employee),
                    driver_name=driver.name if driver else "",
                    from_date=from_date,
                    reason=reason,
                    assigned_by=who,
                )
        except IntegrityError:
            raise VehicleError("The vehicle already has a current permanent assignment.", "conflict", 409)
        holder = " / ".join(x for x in (_person_name(employee), driver.name if driver else "") if x)
        title = f"Permanently assigned to {holder}" + (" (changed)" if current else "")
        record(
            v,
            "permanent_assigned",
            title,
            request,
            detail=reason,
            ref_type="permanent",
            ref_id=new.pk,
            data={"previousId": current.pk if current else None},
        )
        _audit(request, "update", v.pk, f"Company Vehicle: {v.registration_no} {title} from {from_date}")
    return new


def end_permanent(request, pk, data):
    """POST vehicles/<id>/permanent/end {toDate, reason}."""
    from ..models import VehiclePermanentAssignment

    today = records.today()
    to_date = parse_day(data.get("toDate"), "To date") or today
    reason = text(data, "reason", limit=1000)
    with transaction.atomic():
        v = records.lock_vehicle(request, pk)
        _not_retired(v)
        current = VehiclePermanentAssignment.objects.select_for_update().filter(vehicle=v, to_date__isnull=True).first()
        if current is None:
            raise VehicleError("The vehicle has no permanent assignment.", "no_permanent", 409)
        if to_date > today:
            raise VehicleError("The end date is today or earlier.", "invalid")
        if to_date < current.from_date:
            raise VehicleError(f"The end date cannot be before {current.from_date:%d-%m-%Y}.", "invalid")
        current.to_date = to_date
        current.ended_by, current.ended_at, current.end_reason = records.actor(request), records.now(), reason
        current.save()
        holder = " / ".join(x for x in (current.employee_name, current.driver_name) if x)
        record(
            v, "permanent_ended", f"Permanent assignment of {holder} ended", request, detail=reason,
            ref_type="permanent", ref_id=current.pk,
        )  # fmt: skip
        _audit(request, "update", v.pk, f"Company Vehicle: {v.registration_no} permanent assignment ended {to_date}")
    return current


# ─────────────────────────── trips ───────────────────────────


def check_window(start, end, settings, *, check_ahead: bool) -> None:
    if end <= start:
        raise VehicleError("The expected return must be after the start.", "invalid_window")
    if settings.max_trip_hours and end - start > timedelta(hours=settings.max_trip_hours):
        raise VehicleError(
            f"A temporary assignment can last at most {settings.max_trip_hours} hours (Settings).", "too_long"
        )
    if check_ahead and records.ist_date(start) > records.today() + timedelta(days=max(0, settings.booking_days_ahead)):
        raise VehicleError(
            f"Trips can be booked at most {settings.booking_days_ahead} days ahead (Settings).", "too_far_ahead"
        )


def _conflict_error(conflict, at, grace) -> VehicleError:
    from . import serializers

    who = conflict.employee_name or "another booking"
    if records.blocked_until(conflict, at) is None:
        message = (
            f"The vehicle is still out with {who} (expected back {_short(conflict.expected_return_at)}, not returned "
            "yet): mark that trip returned first."
        )
    else:
        message = (
            f"The vehicle is already booked for {who} from {_short(conflict.start_at)} to "
            f"{_short(conflict.actual_return_at or conflict.expected_return_at)}."
        )
    return VehicleError(message, "overlap", 409, conflict=serializers.trip_json(conflict, at, grace))


def _short(dt) -> str:
    return dt.astimezone(FACTORY_TZ).strftime("%d-%m-%Y %H:%M") if dt else ""


def _vehicle_conflict(v, start, end, at, grace, exclude_id=None):
    from ..models import VehicleTrip

    trips = (
        VehicleTrip.objects.filter(vehicle=v, start_at__lt=end)
        .filter(records.candidate_trips_q(start))
        .select_related("vehicle", "vehicle__category", "employee", "employee__department", "driver")
        .defer("employee__photo_url")
    )
    return records.conflict_in(trips, start, end, at, exclude_id)


def _check_employee_free(employee, start, end, at, grace, exclude_id=None) -> None:
    from ..models import VehicleTrip

    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s, %s)", [EMPLOYEE_LOCK_NAMESPACE, employee.pk])
    trips = (
        VehicleTrip.objects.filter(employee=employee, start_at__lt=end)
        .filter(records.candidate_trips_q(start))
        .select_related("vehicle", "vehicle__category", "employee", "employee__department", "driver")
        .defer("employee__photo_url")
    )
    clash = records.conflict_in(trips, start, end, at, exclude_id)
    if clash is not None:
        from . import serializers

        raise VehicleError(
            f"{_person_name(employee)} already has vehicle {clash.vehicle.registration_no} at that time "
            "(Settings: one vehicle per employee at a time).",
            "employee_busy",
            409,
            conflict=serializers.trip_json(clash, at, grace),
        )


def _check_vehicle_can_go(v, employee, holder_released: bool, settings) -> None:
    from . import serializers
    from ..models import VehiclePermanentAssignment

    why = records.unavailable_reason(v)
    if why is not None:
        raise VehicleError(why[1], "vehicle_unavailable", 409, reason=why[0])
    permanent = (
        VehiclePermanentAssignment.objects.filter(vehicle=v, to_date__isnull=True)
        .select_related("employee", "employee__department", "driver")
        .defer("employee__photo_url")
        .first()
    )
    if permanent is None or (employee is not None and permanent.employee_id == employee.pk):
        return
    holder = serializers.permanent_brief(permanent)
    if not settings.allow_temp_on_permanent:
        raise VehicleError(
            "The vehicle is permanently assigned and is not available for temporary trips.",
            "vehicle_unavailable",
            409,
            reason="permanent",
            permanent=holder,
        )
    if not holder_released:
        raise VehicleError(
            "The vehicle is permanently assigned: book it only when its permanent holder has released it "
            "(tick 'Released by the permanent holder').",
            "vehicle_unavailable",
            409,
            reason="permanent_release_required",
            permanent=holder,
        )


def _save_trip(trip, at, grace) -> None:
    """Save, turning the database's own overlap guarantee into the same 409 as the check."""
    try:
        with transaction.atomic():
            trip.save()
    except IntegrityError as exc:
        if EXCLUSION_CONSTRAINT not in str(exc):
            raise
        clash = _vehicle_conflict(trip.vehicle, trip.start_at, trip.expected_return_at, at, grace, exclude_id=trip.pk)
        if clash is not None:
            raise _conflict_error(clash, at, grace)
        raise VehicleError("The vehicle is already booked at that time.", "overlap", 409, conflict=None)


def _raise_odometer(vehicle_id, reading) -> None:
    from ..models import Vehicle

    if reading is None:
        return
    Vehicle.objects.filter(pk=vehicle_id).filter(
        Q(current_odometer__isnull=True) | Q(current_odometer__lt=reading)
    ).update(current_odometer=reading)


def _warnings(driver, end) -> list[str]:
    out = []
    if driver is not None and driver.licence_expiry and driver.licence_expiry < records.ist_date(end):
        out.append(f"{driver.name}'s driving licence expires on {driver.licence_expiry:%d-%m-%Y}, before the return.")
    return out


def create_trip(request, data):
    """POST trips. Returns (trip, warnings)."""
    from ..models import VehicleSettings, VehicleTrip

    settings = VehicleSettings.read()
    grace = settings.overdue_grace_minutes
    vehicle_id = parse_int(data.get("vehicleId"), "Vehicle", minimum=1)
    if vehicle_id is None:
        raise VehicleError("Vehicle is required.", "invalid")
    employee = _employee(request, data.get("employeeId"), required=True)
    driver = _driver(request, data.get("driverId"))
    start = parse_dt(data.get("startAt"), "Start")
    end = parse_dt(data.get("expectedReturnAt"), "Expected return")
    check_window(start, end, settings, check_ahead=True)
    purpose = text(data, "purpose", limit=500)
    if settings.require_purpose and not purpose:
        raise VehicleError("Purpose is required.", "purpose_required")
    start_odometer = parse_int(data.get("startOdometer"), "Start odometer", maximum=99_999_999)
    holder_released = parse_bool(data.get("holderReleased"))
    who = records.actor(request)
    with transaction.atomic():
        v = records.lock_vehicle(request, vehicle_id)
        at = records.now()
        _check_vehicle_can_go(v, employee, holder_released, settings)
        clash = _vehicle_conflict(v, start, end, at, grace)
        if clash is not None:
            raise _conflict_error(clash, at, grace)
        if settings.one_active_per_employee:
            _check_employee_free(employee, start, end, at, grace)
        trip = VehicleTrip(
            vehicle=v,
            employee=employee,
            employee_name=_person_name(employee),
            driver=driver,
            start_at=start,
            expected_return_at=end,
            status="active" if start <= at else "scheduled",
            purpose=purpose,
            destination=text(data, "destination", limit=500),
            start_odometer=start_odometer,
            notes=text(data, "notes", limit=2000),
            holder_released=holder_released,
            created_by=who,
            updated_by=who,
        )
        _save_trip(trip, at, grace)
        _raise_odometer(v.pk, start_odometer)
        title = f"Trip booked for {trip.employee_name}: {_short(start)} to {_short(end)}"
        record(v, "trip_booked", title, request, detail=purpose, ref_type="trip", ref_id=trip.pk)
        _audit(request, "create", trip.pk, f"Company Vehicle: {v.registration_no} {title}")
    return trip, _warnings(driver, end)


def _lock_trip(request, pk):
    """(vehicle, trip), both locked FOR UPDATE - always the vehicle first, like every booking, so two steps never wait
    on each other in opposite orders."""
    from ..models import VehicleTrip

    vehicle_id = records.trips_qs(request).filter(pk=pk).values_list("vehicle_id", flat=True).first()
    if vehicle_id is None:
        raise records.not_found("Trip")
    v = records.lock_vehicle(request, vehicle_id)
    trip = VehicleTrip.objects.select_for_update().filter(pk=pk, vehicle_id=v.pk).first()
    if trip is None:
        raise records.not_found("Trip")
    trip.vehicle = v
    return v, trip


def update_trip(request, pk, data):
    """PATCH trips/<id>: extend / change the expected return, move a trip that has not started, change its details.
    Overlaps are checked again (Settings' max hours too)."""
    from ..models import VehicleSettings

    settings = VehicleSettings.read()
    grace = settings.overdue_grace_minutes
    with transaction.atomic():
        v, trip = _lock_trip(request, pk)
        if trip.status in ("returned", "cancelled") or trip.actual_return_at is not None:
            raise VehicleError("This trip is closed (returned or cancelled).", "trip_closed", 409)
        _not_retired(v)
        at = records.now()
        ch = _Changes(trip)
        start, end = trip.start_at, trip.expected_return_at
        if "startAt" in data:
            new_start = parse_dt(data.get("startAt"), "Start")
            if new_start != trip.start_at and trip.start_at <= at:
                raise VehicleError("The trip has started: its start cannot change.", "started", 409)
            start = new_start
        if "expectedReturnAt" in data:
            end = parse_dt(data.get("expectedReturnAt"), "Expected return")
        moved = (start, end) != (trip.start_at, trip.expected_return_at)
        if moved:
            check_window(start, end, settings, check_ahead=start != trip.start_at)
            clash = _vehicle_conflict(v, start, end, at, grace, exclude_id=trip.pk)
            if clash is not None:
                raise _conflict_error(clash, at, grace)
            if settings.one_active_per_employee and trip.employee_id:
                _check_employee_free(trip.employee, start, end, at, grace, exclude_id=trip.pk)
            ch.put("start_at", start)
            ch.put("expected_return_at", end)
            if end > at:
                trip.overdue_notified_at = None  # a new expected return: a new overdue email when it passes
        if "purpose" in data:
            purpose = text(data, "purpose", limit=500)
            if settings.require_purpose and not purpose:
                raise VehicleError("Purpose is required.", "purpose_required")
            ch.put("purpose", purpose)
        for key, attr, limit in (("destination", "destination", 500), ("notes", "notes", 2000)):
            if key in data:
                ch.put(attr, text(data, key, limit=limit))
        if "driverId" in data:
            driver = _driver(request, data.get("driverId"))
            if (driver.pk if driver else None) != trip.driver_id:
                ch.items["driver"] = [
                    trip.driver.name if trip.driver_id and trip.driver else None,
                    driver.name if driver else None,
                ]
                trip.driver = driver
        if "startOdometer" in data:
            ch.put("start_odometer", parse_int(data.get("startOdometer"), "Start odometer", maximum=99_999_999))
        if not ch.items:
            return trip
        trip.status = "active" if trip.start_at <= at else "scheduled"
        trip.updated_by = records.actor(request)
        _save_trip(trip, at, grace)
        _raise_odometer(v.pk, trip.start_odometer)
        fields = ", ".join(sorted(ch.items))
        extended = "expected_return_at" in ch.items and "start_at" not in ch.items
        title = "Trip extended" if extended else "Trip changed"
        record(v, "trip_updated", f"{title} ({fields})", request, ref_type="trip", ref_id=trip.pk,
               data={"changes": ch.items})  # fmt: skip
        _audit(request, "update", trip.pk, f"Company Vehicle: {v.registration_no} trip #{trip.pk} changed ({fields})")
    return trip


def return_trip(request, pk, data):
    """POST trips/<id>/return {actualReturnAt, endOdometer, remarks}."""
    with transaction.atomic():
        _v, trip = _lock_trip(request, pk)
        if trip.status == "cancelled":
            raise VehicleError("This trip was cancelled.", "trip_cancelled", 409)
        if trip.status == "returned" or trip.actual_return_at is not None:
            raise VehicleError("This trip has already been returned.", "already_returned", 409)
        at = records.now()
        if trip.start_at > at:
            raise VehicleError("This trip has not started yet: cancel it instead.", "not_started", 409)
        actual = parse_dt(data.get("actualReturnAt"), "Return time", required=False) or at
        if actual < trip.start_at:
            raise VehicleError("The return time cannot be before the start.", "invalid")
        if actual > at + timedelta(minutes=5):
            raise VehicleError("The return time cannot be in the future.", "invalid")
        end_odometer = parse_int(data.get("endOdometer"), "End odometer", maximum=99_999_999)
        if end_odometer is not None and trip.start_odometer is not None and end_odometer < trip.start_odometer:
            raise VehicleError("The end odometer cannot be below the start odometer.", "invalid")
        trip.actual_return_at = actual
        trip.status = "returned"
        trip.end_odometer = end_odometer
        trip.return_remarks = text(data, "remarks", limit=2000) or text(data, "returnRemarks", limit=2000)
        trip.returned_by, trip.returned_at = records.actor(request), at
        trip.updated_by = trip.returned_by
        trip.save()
        _raise_odometer(trip.vehicle_id, end_odometer)
        late = actual > trip.expected_return_at
        title = f"Returned by {trip.employee_name or 'the employee'}" + (" (late)" if late else "")
        record(
            trip.vehicle, "trip_returned", title, request, detail=trip.return_remarks, ref_type="trip", ref_id=trip.pk
        )
        _audit(request, "update", trip.pk, f"Company Vehicle: {trip.vehicle.registration_no} {title}")
    return trip


def cancel_trip(request, pk, data):
    """POST trips/<id>/cancel {reason}."""
    reason = text(data, "reason", limit=1000)
    if not reason:
        raise VehicleError("Please give a reason.", "reason_required")
    with transaction.atomic():
        _v, trip = _lock_trip(request, pk)
        if trip.status == "cancelled":
            raise VehicleError("This trip is already cancelled.", "already_cancelled", 409)
        if trip.status == "returned" or trip.actual_return_at is not None:
            raise VehicleError("A returned trip cannot be cancelled.", "already_returned", 409)
        trip.status = "cancelled"
        trip.cancelled_by, trip.cancelled_at, trip.cancel_reason = records.actor(request), records.now(), reason
        trip.updated_by = trip.cancelled_by
        trip.save()
        title = f"Trip of {trip.employee_name or 'the employee'} cancelled"
        record(trip.vehicle, "trip_cancelled", title, request, detail=reason, ref_type="trip", ref_id=trip.pk)
        _audit(request, "update", trip.pk, f"Company Vehicle: {trip.vehicle.registration_no} {title} ({reason})")
    return trip


# ─────────────────────────── service & maintenance ───────────────────────────


def _sync_service_status(v, request) -> None:
    """A vehicle in service follows its open records: maintenance-type open -> under_maintenance, any other open ->
    under_service, none -> active. Inactive and retired vehicles keep their status."""
    from ..models import VehicleServiceRecord

    if v.status not in ("active",) + C.OUT_OF_SERVICE:
        return
    open_types = set(
        VehicleServiceRecord.objects.filter(vehicle=v, status="open").values_list("service_type", flat=True)
    )
    if not open_types:
        target = "active"
    elif any(C.SERVICE_TYPE_VEHICLE_STATUS.get(t) == "under_maintenance" for t in open_types):
        target = "under_maintenance"
    else:
        target = "under_service"
    if target == v.status:
        return
    old = v.status
    v.status = target
    v.status_reason = "Service record open" if target != "active" else ""
    v.status_changed_at, v.status_changed_by = records.now(), records.actor(request)
    v.save(update_fields=["status", "status_reason", "status_changed_at", "status_changed_by", "updated_at"])
    title = f"Status: {C.VEHICLE_STATUS_LABEL[old]} -> {C.VEHICLE_STATUS_LABEL[target]}"
    record(v, "status_changed", title, request, detail="From its service records", data={"from": old, "to": target})


def _apply_costs(rec, data) -> None:
    source = data.get("costs") if isinstance(data.get("costs"), dict) else data
    parts = parse_money(source.get("costParts", source.get("parts")), "Parts cost")
    labour = parse_money(source.get("costLabour", source.get("labour")), "Labour cost")
    total = parse_money(source.get("costTotal", source.get("total")), "Total cost")
    if parts is not None:
        rec.cost_parts = parts
    if labour is not None:
        rec.cost_labour = labour
    if (rec.cost_parts or ZERO) + (rec.cost_labour or ZERO) > ZERO:
        rec.cost_total = (rec.cost_parts or ZERO) + (rec.cost_labour or ZERO)
    elif total is not None:
        rec.cost_total = total


def _service_fields(rec, data, *, creating: bool) -> dict:
    ch = _Changes(rec)
    if creating or "type" in data:
        kind = text(data, "type").lower() or ("service" if creating else rec.service_type)
        if kind not in C.SERVICE_TYPES:
            raise VehicleError(f"Unknown service type '{kind}'.", "invalid")
        ch.put("service_type", kind)
    for key, attr, limit in (
        ("reason", "reason", 1000),
        ("providerName", "provider_name", 200),
        ("providerPhone", "provider_phone", 40),
        ("notes", "notes", 4000),
    ):
        if creating or key in data:
            ch.put(attr, text(data, key, limit=limit))
    today = records.today()
    if creating or "startDate" in data:
        start = parse_day(data.get("startDate"), "Start date") or today
        if start > today:
            raise VehicleError("The start date is today or earlier.", "invalid")
        ch.put("start_date", start)
    if creating or "expectedCompletion" in data:
        ch.put("expected_completion", parse_day(data.get("expectedCompletion"), "Expected completion"))
    if rec.expected_completion and rec.expected_completion < rec.start_date:
        raise VehicleError("The expected completion cannot be before the start date.", "invalid")
    if creating or "odometer" in data:
        ch.put("odometer", parse_int(data.get("odometer"), "Odometer", maximum=99_999_999))
    before = (rec.cost_parts, rec.cost_labour, rec.cost_total)
    _apply_costs(rec, data)
    after = (rec.cost_parts, rec.cost_labour, rec.cost_total)
    if before != after and not creating:
        ch.items["costs"] = [[float(x or 0) for x in before], [float(x or 0) for x in after]]
    return ch.items


def create_service(request, data, upload=None):
    """POST service. Returns (record, trips booked in its window: warnings)."""
    from ..models import VehicleServiceRecord, VehicleSettings, VehicleTrip

    vehicle_id = parse_int(data.get("vehicleId"), "Vehicle", minimum=1)
    if vehicle_id is None:
        raise VehicleError("Vehicle is required.", "invalid")
    who = records.actor(request)
    with transaction.atomic():
        v = records.lock_vehicle(request, vehicle_id)
        _not_retired(v)
        rec = VehicleServiceRecord(vehicle=v, status="open", created_by=who, updated_by=who)
        _service_fields(rec, data, creating=True)
        if not rec.reason:
            raise VehicleError("Reason is required.", "invalid")
        if upload is not None:
            files.save_invoice(rec, upload)
        rec.save()
        if rec.odometer is not None:
            _raise_odometer(v.pk, rec.odometer)
            v.refresh_from_db()
        _sync_service_status(v, request)
        label = C.SERVICE_TYPE_LABEL[rec.service_type]
        record(v, "service_opened", f"{label} opened: {rec.reason}", request, ref_type="service", ref_id=rec.pk)
        _audit(request, "create", rec.pk, f"Company Vehicle: {v.registration_no} {label} opened ({rec.reason})")
        at = records.now()
        grace = VehicleSettings.read().overdue_grace_minutes
        window_end = records.day_bounds(rec.expected_completion)[1] if rec.expected_completion else None
        booked = VehicleTrip.objects.filter(vehicle=v).filter(records.status_q("open", at, 0))
        if window_end is not None:
            booked = booked.filter(start_at__lt=window_end)
        booked = booked.select_related("vehicle", "vehicle__category", "employee", "employee__department", "driver")
        from . import serializers

        conflicts = [
            serializers.trip_json(t, at, grace) for t in booked.defer("employee__photo_url").order_by("start_at")
        ]
    return rec, conflicts


def _lock_service(request, pk):
    """(vehicle, record), both locked FOR UPDATE, the vehicle first."""
    from ..models import VehicleServiceRecord

    vehicle_id = records.service_qs(request).filter(pk=pk).values_list("vehicle_id", flat=True).first()
    if vehicle_id is None:
        raise records.not_found("Service record")
    v = records.lock_vehicle(request, vehicle_id)
    rec = VehicleServiceRecord.objects.select_for_update().filter(pk=pk, vehicle_id=v.pk).first()
    if rec is None:
        raise records.not_found("Service record")
    rec.vehicle = v
    return v, rec


def update_service(request, pk, data, upload=None):
    with transaction.atomic():
        v, rec = _lock_service(request, pk)
        if rec.status == "cancelled":
            raise VehicleError("This service record was cancelled: it is read-only.", "service_closed", 409)
        _not_retired(v)
        if "type" in data and rec.status != "open":
            raise VehicleError("The type of a completed record cannot change.", "service_closed", 409)
        changes = _service_fields(rec, data, creating=False)
        if "reason" in data and not rec.reason:
            raise VehicleError("Reason is required.", "invalid")
        if upload is not None:
            files.save_invoice(rec, upload)
            changes["invoice"] = ["", rec.invoice_name]
        elif parse_bool(data.get("removeInvoice")) and rec.invoice:
            rec.invoice.delete(save=False)
            rec.invoice, rec.invoice_name, rec.invoice_content_type = "", "", ""
            changes["invoice"] = ["removed", ""]
        if not changes:
            return rec
        rec.updated_by = records.actor(request)
        rec.save()
        if rec.odometer is not None:
            _raise_odometer(v.pk, rec.odometer)
            v.refresh_from_db()
        if "service_type" in changes:
            _sync_service_status(v, request)
        fields = ", ".join(sorted(changes))
        record(v, "service_updated", f"Service record changed ({fields})", request, ref_type="service", ref_id=rec.pk,
               data={"changes": changes})  # fmt: skip
        _audit(request, "update", rec.pk, f"Company Vehicle: {v.registration_no} service record #{rec.pk} changed")
    return rec


def complete_service(request, pk, data):
    """POST service/<id>/complete {completedOn, costParts / costLabour / costTotal (or costs: {parts, labour, total}),
    odometer, notes}."""
    with transaction.atomic():
        v, rec = _lock_service(request, pk)
        if rec.status != "open":
            raise VehicleError(f"This service record is {rec.status}.", "service_closed", 409)
        today = records.today()
        done = parse_day(data.get("completedOn"), "Completion date") or today
        if done > today:
            raise VehicleError("The completion date is today or earlier.", "invalid")
        if done < rec.start_date:
            raise VehicleError("The completion date cannot be before the start date.", "invalid")
        odometer = parse_int(data.get("odometer"), "Odometer", maximum=99_999_999)
        if odometer is not None:
            rec.odometer = odometer
        _apply_costs(rec, data)
        if "notes" in data:
            rec.notes = text(data, "notes", limit=4000)
        who = records.actor(request)
        rec.status, rec.actual_completion = "completed", done
        rec.completed_by, rec.completed_at, rec.updated_by = who, records.now(), who
        rec.save()
        _raise_odometer(v.pk, rec.odometer)
        v.refresh_from_db()
        if rec.service_type == "service":
            v.last_service_on = done
            v.last_service_odometer = rec.odometer if rec.odometer is not None else v.current_odometer
            v.save(update_fields=["last_service_on", "last_service_odometer", "updated_at"])
        _sync_service_status(v, request)
        label = C.SERVICE_TYPE_LABEL[rec.service_type]
        record(v, "service_completed", f"{label} completed (total {rec.cost_total})", request, ref_type="service",
               ref_id=rec.pk)  # fmt: skip
        _audit(request, "update", rec.pk, f"Company Vehicle: {v.registration_no} {label} completed {done}")
    return rec


def cancel_service(request, pk, data):
    reason = text(data, "reason", limit=1000)
    if not reason:
        raise VehicleError("Please give a reason.", "reason_required")
    with transaction.atomic():
        v, rec = _lock_service(request, pk)
        if rec.status != "open":
            raise VehicleError(f"This service record is {rec.status}.", "service_closed", 409)
        rec.status = "cancelled"
        rec.cancelled_by, rec.cancelled_at, rec.cancel_reason = records.actor(request), records.now(), reason
        rec.updated_by = rec.cancelled_by
        rec.save()
        _sync_service_status(v, request)
        record(v, "service_cancelled", "Service record cancelled", request, detail=reason, ref_type="service",
               ref_id=rec.pk)  # fmt: skip
        _audit(request, "update", rec.pk, f"Company Vehicle: {v.registration_no} service record cancelled ({reason})")
    return rec


# ─────────────────────────── drivers ───────────────────────────


def _apply_driver(d, data, request, *, creating: bool) -> dict:
    from ..models import VehicleDriver

    ch = _Changes(d)
    if creating or "employeeId" in data:
        emp = _employee(request, data.get("employeeId"), required=False)
        if emp is not None:
            taken = VehicleDriver.objects.filter(employee=emp).exclude(pk=d.pk).first()
            if taken is not None:
                raise VehicleError(f"{_person_name(emp)} is already a driver.", "duplicate_driver", 409,
                                   conflict={"id": taken.pk})  # fmt: skip
        if (emp.pk if emp else None) != d.employee_id:
            ch.items["employee"] = [d.employee_id, emp.pk if emp else None]
            d.employee = emp
    emp = d.employee if d.employee_id else None
    if creating or "name" in data:
        name = text(data, "name", limit=200) or _person_name(emp)
        if not name:
            raise VehicleError("Name is required.", "invalid")
        ch.put("name", name)
    if creating or "phone" in data:
        ch.put("phone", text(data, "phone", limit=40) or ((emp.phone or "") if emp else ""))
    for key, attr, limit in (
        ("licenceNo", "licence_no", 60),
        ("licenceClass", "licence_class", 60),
        ("notes", "notes", 2000),
    ):
        if creating or key in data:
            ch.put(attr, text(data, key, limit=limit))
    if d.licence_no:
        clash = VehicleDriver.objects.filter(licence_no__iexact=d.licence_no).exclude(pk=d.pk).first()
        if clash is not None:
            raise VehicleError(f"Licence {d.licence_no} is already {clash.name}'s.", "duplicate_licence", 409,
                               conflict={"id": clash.pk})  # fmt: skip
    if creating or "licenceExpiry" in data:
        ch.put("licence_expiry", parse_day(data.get("licenceExpiry"), "Licence expiry"))
    if creating or "isActive" in data:
        ch.put("is_active", parse_bool(data.get("isActive"), default=True))
    if creating or "branchId" in data:
        branch = _branch(request, data.get("branchId"))
        if (
            branch is None
            and creating
            and emp is not None
            and records.scope(request) is None
            and not data.get("branchId")
        ):
            branch = emp.branch
        if (branch.pk if branch else None) != d.branch_id:
            ch.items["branch"] = [d.branch_id, branch.pk if branch else None]
            d.branch = branch
    return ch.items


def create_driver(request, data, upload=None):
    from ..models import VehicleDriver

    who = records.actor(request)
    with transaction.atomic():
        d = VehicleDriver(created_by=who, updated_by=who)
        _apply_driver(d, data, request, creating=True)
        if upload is not None:
            files.save_photo(d, upload, "Driver photo")
        d.save()
        record(None, "driver_created", f"Driver {d.name} added", request, ref_type="driver", ref_id=d.pk)
        _audit(request, "create", d.pk, f"Company Vehicle: driver {d.name} added")
    return d


def update_driver(request, pk, data, upload=None):
    from ..models import VehicleDriver

    with transaction.atomic():
        qs = VehicleDriver.objects.select_for_update().filter(pk=pk)
        if records.scope(request) is not None:
            qs = qs.filter(branch_id=records.scope(request))
        d = qs.first()
        if d is None:
            raise records.not_found("Driver")
        changes = _apply_driver(d, data, request, creating=False)
        if upload is not None:
            files.save_photo(d, upload, "Driver photo")
            changes["photo"] = ["", d.photo_name]
        elif parse_bool(data.get("removePhoto")) and d.photo:
            files.remove_photo(d)
            changes["photo"] = ["removed", ""]
        if not changes:
            return d
        d.updated_by = records.actor(request)
        d.save()
        fields = ", ".join(sorted(changes))
        record(None, "driver_updated", f"Driver {d.name} changed ({fields})", request, ref_type="driver", ref_id=d.pk,
               data={"changes": changes})  # fmt: skip
        _audit(request, "update", d.pk, f"Company Vehicle: driver {d.name} changed ({fields})")
    return d


# ─────────────────────────── categories, settings ───────────────────────────


def _apply_category(c, data, *, creating: bool) -> dict:
    from ..models import VehicleCategory

    ch = _Changes(c)
    if creating or "name" in data:
        name = text(data, "name", limit=80)
        if not name:
            raise VehicleError("Name is required.", "invalid")
        if VehicleCategory.objects.filter(name__iexact=name).exclude(pk=c.pk).exists():
            raise VehicleError(f"A category named {name} already exists.", "duplicate_category", 409)
        ch.put("name", name)
    if creating or "group" in data:
        group = text(data, "group").lower() or ("four_wheeler_other" if creating else c.group)
        if group not in C.CATEGORY_GROUPS:
            raise VehicleError(f"Unknown group '{group}'.", "invalid")
        ch.put("group", group)
    if creating or "icon" in data:
        ch.put("icon", text(data, "icon", limit=40))
    if "isActive" in data:
        ch.put("is_active", parse_bool(data.get("isActive"), default=True))
    if creating or "sort" in data:
        ch.put("sort", parse_int(data.get("sort"), "Sort", minimum=0, maximum=100_000) or 0)
    for key, attr, label, high in (
        ("serviceIntervalDays", "service_interval_days", "Service interval (days)", 3650),
        ("serviceIntervalKm", "service_interval_km", "Service interval (km)", 1_000_000),
    ):
        if creating or key in data:
            ch.put(attr, parse_int(data.get(key), label, minimum=1, maximum=high))
    return ch.items


def create_category(request, data):
    from ..models import VehicleCategory

    records.require_company_wide(request, "Vehicle categories")
    with transaction.atomic():
        c = VehicleCategory()
        _apply_category(c, data, creating=True)
        try:
            with transaction.atomic():
                c.save()
        except IntegrityError:
            raise VehicleError("A category with this name already exists.", "duplicate_category", 409)
        record(None, "category_created", f"Category {c.name} added", request, ref_type="category", ref_id=c.pk)
        _audit(request, "create", c.pk, f"Company Vehicle: category {c.name} added")
    return c


def update_category(request, pk, data):
    from ..models import VehicleCategory

    records.require_company_wide(request, "Vehicle categories")
    with transaction.atomic():
        c = VehicleCategory.objects.select_for_update().filter(pk=pk).first()
        if c is None:
            raise records.not_found("Category")
        changes = _apply_category(c, data, creating=False)
        if not changes:
            return c
        try:
            with transaction.atomic():
                c.save()
        except IntegrityError:
            raise VehicleError("A category with this name already exists.", "duplicate_category", 409)
        fields = ", ".join(sorted(changes))
        record(None, "category_updated", f"Category {c.name} changed ({fields})", request, ref_type="category",
               ref_id=c.pk, data={"changes": changes})  # fmt: skip
        _audit(request, "update", c.pk, f"Company Vehicle: category {c.name} changed ({fields})")
    return c


_SETTINGS_INTS = (
    ("maxTripHours", "max_trip_hours", "Maximum trip hours", 0, 24 * 366),
    ("overdueGraceMinutes", "overdue_grace_minutes", "Grace minutes", 0, 24 * 60),
    ("bookingDaysAhead", "booking_days_ahead", "Booking days ahead", 0, 366),
    ("documentAlertDays", "document_alert_days", "Document alert days", 0, 366),
    ("licenceAlertDays", "licence_alert_days", "Licence alert days", 0, 366),
    ("serviceAlertDays", "service_alert_days", "Service alert days", 0, 366),
    ("serviceAlertKm", "service_alert_km", "Service alert km", 0, 100_000),
)
_SETTINGS_BOOLS = (
    ("requirePurpose", "require_purpose"),
    ("allowTempOnPermanent", "allow_temp_on_permanent"),
    ("oneActivePerEmployee", "one_active_per_employee"),
    ("notifyOverdueEmail", "notify_overdue_email"),
)


def _emails(value) -> list[str]:
    if value is None:
        return []
    items = value if isinstance(value, (list, tuple)) else re.split(r"[,;\s]+", str(value))
    out: list[str] = []
    for item in items:
        address = str(item or "").strip().lower()
        if not address:
            continue
        try:
            validate_email(address)
        except ValidationError:
            raise VehicleError(f"'{address}' is not a valid email address.", "invalid")
        if address not in out:
            out.append(address)
    if len(out) > 20:
        raise VehicleError("At most 20 email addresses.", "invalid")
    return out


def update_settings(request, data):
    """PUT settings: any of the keys of settings_json (partial). serviceIntervals: [{categoryId, days, km}]."""
    from ..models import VehicleCategory, VehicleSettings

    records.require_company_wide(request)
    with transaction.atomic():
        s = VehicleSettings.objects.select_for_update().filter(pk=1).first() or VehicleSettings.get()
        ch = _Changes(s)
        for key, attr, label, low, high in _SETTINGS_INTS:
            if key in data:
                value = parse_int(data.get(key), label, minimum=low, maximum=high)
                if value is None:
                    raise VehicleError(f"{label} is required.", "invalid")
                ch.put(attr, value)
        for key, attr in _SETTINGS_BOOLS:
            if key in data:
                ch.put(attr, parse_bool(data.get(key)))
        if "notifyEmails" in data:
            ch.put("notify_emails", _emails(data.get("notifyEmails")))
        if s.notify_overdue_email and not s.notify_emails:
            raise VehicleError("Add at least one email address to send overdue emails to.", "invalid")
        interval_changes = {}
        rows = data.get("serviceIntervals")
        if rows is not None:
            if not isinstance(rows, list):
                raise VehicleError("serviceIntervals must be a list.", "invalid")
            for row in rows:
                if not isinstance(row, dict):
                    raise VehicleError("serviceIntervals must be a list of {categoryId, days, km}.", "invalid")
                c = VehicleCategory.objects.filter(pk=parse_int(row.get("categoryId"), "Category", minimum=1)).first()
                if c is None:
                    raise VehicleError("Category not found.", "invalid")
                changes = _apply_category(
                    c, {"serviceIntervalDays": row.get("days"), "serviceIntervalKm": row.get("km")}, creating=False
                )
                if changes:
                    c.save()
                    interval_changes[c.name] = changes
        if not ch.items and not interval_changes:
            return s
        s.updated_by = records.actor(request)
        s.save()
        everything = {**ch.items, **({"serviceIntervals": interval_changes} if interval_changes else {})}
        fields = ", ".join(sorted(everything))
        record(None, "settings_updated", f"Settings changed ({fields})", request, ref_type="settings", ref_id=1,
               data={"changes": everything})  # fmt: skip
        _audit(request, "update", 1, f"Company Vehicle: settings changed ({fields})", new=everything)
    return s
