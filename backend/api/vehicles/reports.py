"""The Company Vehicle reports: GET reports/<kind> (JSON rows + totals) and reports/<kind>/export (exports.py).

Every report is branch-scoped (a login for one unit sees its unit's vehicles) and takes the same filters where they
apply: categoryId, branchId, vehicleId, employeeId, status (availability), assignmentType (temporary | permanent | all),
maintenanceStatus (open | completed | cancelled), serviceType, from / to (YYYY-MM-DD), at (a date-time, availability),
groupBy (vehicle | category | month, maintenance expenses).

Rows follow the Report Center's conventions (reporting/types.py): dates "YYYY-MM-DD", date-times "YYYY-MM-DD HH:MM" in
IST, money and hours as numbers with 2 decimals, None = no value (a dash).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from django.db.models import Q

from ..clock import FACTORY_TZ
from ..reporting.formatting import display_date, display_datetime, fmt_dt
from ..reporting.runner import compute_totals, normalise_rows
from ..reporting.types import BADGE, CURRENCY, DATE, DATETIME, HOURS, INTEGER, TEXT, ColumnSpec
from . import constants as C
from . import records
from .records import VehicleError

MAX_SPAN_DAYS = 366
DAILY_MAX_SPAN_DAYS = 93


@dataclass
class Report:
    kind: str
    title: str
    columns: list[ColumnSpec]
    rows: list[dict]
    totals: dict | None = None
    filters: list[tuple[str, str]] = field(default_factory=list)
    summary: list[dict] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    # keys the JSON rows keep besides the columns (never exported): e.g. the availability status key for its colour
    extra_keys: tuple[str, ...] = ()

    def payload(self) -> dict:
        return {
            "kind": self.kind,
            "title": self.title,
            "description": CATALOG[self.kind]["description"],
            "columns": [{"key": c.key, "label": c.label, "type": c.type, "total": c.total} for c in self.columns],
            "rows": self.rows,
            "totals": self.totals,
            "summary": self.summary,
            "notes": self.notes,
            "filters": [{"label": k, "value": v} for k, v in self.filters],
            "rowCount": len(self.rows),
            "generatedAt": records.iso(records.now()),
        }


CATALOG: dict[str, dict] = {
    "availability": {
        "title": "Vehicle availability",
        "description": "Every vehicle and what it was doing at one moment: available, in use, permanently assigned, "
        "under service, overdue, inactive or retired.",
        "filters": ["at", "categoryId", "branchId", "status"],
    },
    "daily_usage": {
        "title": "Daily vehicle usage",
        "description": "Per day and vehicle: trips, hours used, kilometres and who used it.",
        "filters": ["from", "to", "categoryId", "branchId", "vehicleId", "employeeId"],
    },
    "employee_usage": {
        "title": "Employee-wise vehicle usage",
        "description": "Per employee: trips, hours, kilometres, vehicles used and late returns.",
        "filters": ["from", "to", "categoryId", "branchId", "employeeId"],
    },
    "assignment_history": {
        "title": "Vehicle assignment history",
        "description": "Temporary trips and permanent assignments in the period.",
        "filters": ["from", "to", "assignmentType", "categoryId", "branchId", "vehicleId", "employeeId"],
    },
    "service_history": {
        "title": "Vehicle service history",
        "description": "Service, maintenance, repair, accident and inspection records with their costs.",
        "filters": ["from", "to", "maintenanceStatus", "serviceType", "categoryId", "branchId", "vehicleId"],
    },
    "maintenance_expenses": {
        "title": "Vehicle maintenance expenses",
        "description": "Service and maintenance costs by vehicle, by category or by month.",
        "filters": ["from", "to", "groupBy", "maintenanceStatus", "serviceType", "categoryId", "branchId", "vehicleId"],
    },
}


def catalog_json() -> list[dict]:
    return [
        {"kind": kind, "title": meta["title"], "description": meta["description"], "filters": meta["filters"]}
        for kind, meta in CATALOG.items()
    ]


# ─────────────────────────── filters ───────────────────────────


@dataclass
class Params:
    request: object
    category_id: int | None = None
    branch_id: int | None = None
    vehicle_id: int | None = None
    employee_id: int | None = None
    statuses: list[str] = field(default_factory=list)
    assignment_type: str = "all"
    maintenance_status: list[str] = field(default_factory=list)
    service_type: list[str] = field(default_factory=list)
    group_by: str = "vehicle"
    date_from: date | None = None
    date_to: date | None = None
    at: datetime | None = None
    labels: list[tuple[str, str]] = field(default_factory=list)


def _split(value) -> list[str]:
    return [x.strip().lower() for x in str(value or "").split(",") if x.strip()]


def parse_params(request, kind: str) -> Params:
    from ..models import Branch, Employee, Vehicle, VehicleCategory

    q = request.query_params
    p = Params(request=request)
    p.category_id = records.query_int(request, "categoryId")
    p.branch_id = records.query_int(request, "branchId")
    p.vehicle_id = records.query_int(request, "vehicleId")
    p.employee_id = records.query_int(request, "employeeId")
    p.statuses = _split(q.get("status"))
    bad = [s for s in p.statuses if s not in C.AVAILABILITY]
    if bad:
        raise VehicleError(f"Unknown availability status '{bad[0]}'.", "invalid")
    p.assignment_type = (q.get("assignmentType") or "all").strip().lower()
    if p.assignment_type not in ("all", "temporary", "permanent"):
        raise VehicleError("assignmentType is temporary, permanent or all.", "invalid")
    p.maintenance_status = _split(q.get("maintenanceStatus"))
    if any(s not in C.SERVICE_STATUSES for s in p.maintenance_status):
        raise VehicleError("maintenanceStatus is open, completed or cancelled.", "invalid")
    p.service_type = _split(q.get("serviceType"))
    if any(s not in C.SERVICE_TYPES for s in p.service_type):
        raise VehicleError("Unknown serviceType.", "invalid")
    p.group_by = (q.get("groupBy") or "vehicle").strip().lower()
    if p.group_by not in ("vehicle", "category", "month"):
        raise VehicleError("groupBy is vehicle, category or month.", "invalid")

    today = records.today()
    if kind == "daily_usage":
        default_from = today
    elif kind in ("service_history", "maintenance_expenses"):
        default_from = date(today.year, 1, 1)
    else:
        default_from = today.replace(day=1)
    p.date_from = records.parse_day(q.get("from"), "From") or default_from
    p.date_to = records.parse_day(q.get("to"), "To") or today
    if p.date_to < p.date_from:
        raise VehicleError("'To' cannot be before 'From'.", "invalid")
    span = DAILY_MAX_SPAN_DAYS if kind == "daily_usage" else MAX_SPAN_DAYS
    if kind != "availability" and (p.date_to - p.date_from).days >= span:
        raise VehicleError(f"Choose at most {span} days.", "invalid")
    p.at = records.parse_dt(q.get("at"), "At", required=False) or records.now()

    labels: list[tuple[str, str]] = []
    if kind == "availability":
        labels.append(("As of", display_datetime(fmt_dt(p.at))))
    else:
        labels.append(("Period", f"{display_date(p.date_from.isoformat())} to {display_date(p.date_to.isoformat())}"))
    if p.category_id:
        c = VehicleCategory.objects.filter(pk=p.category_id).first()
        labels.append(("Category", c.name if c else "?"))
    scoped = records.scope(request)
    if scoped is not None:
        p.branch_id = scoped
    if p.branch_id:
        b = Branch.objects.filter(pk=p.branch_id).first()
        labels.append(("Unit", b.name if b else "?"))
    if p.vehicle_id:
        v = Vehicle.objects.filter(pk=p.vehicle_id).first()
        labels.append(("Vehicle", v.registration_no if v else "?"))
    if p.employee_id:
        e = Employee.objects.filter(pk=p.employee_id).defer("photo_url").first()
        labels.append(("Employee", f"{e.first_name} {e.last_name} ({e.employee_code})" if e else "?"))
    if p.statuses:
        labels.append(("Status", ", ".join(C.AVAILABILITY_LABEL[s] for s in p.statuses)))
    if kind == "assignment_history" and p.assignment_type != "all":
        labels.append(("Assignment", p.assignment_type.title()))
    if p.maintenance_status:
        labels.append(("Record status", ", ".join(C.SERVICE_STATUS_LABEL[s] for s in p.maintenance_status)))
    if p.service_type:
        labels.append(("Type", ", ".join(C.SERVICE_TYPE_LABEL[s] for s in p.service_type)))
    if kind == "maintenance_expenses":
        labels.append(("Grouped by", p.group_by.title()))
    p.labels = labels
    return p


def _vehicles(p: Params):
    qs = records.vehicles_qs(p.request)
    if p.category_id:
        qs = qs.filter(category_id=p.category_id)
    if p.branch_id:
        qs = qs.filter(branch_id=p.branch_id)
    if p.vehicle_id:
        qs = qs.filter(pk=p.vehicle_id)
    return qs.order_by("registration_no", "id")


def _range(p: Params) -> tuple[datetime, datetime]:
    return records.day_bounds(p.date_from)[0], records.day_bounds(p.date_to)[1]


def _trips(p: Params, start: datetime, end: datetime):
    """The trips that used a vehicle in [start, end): not cancelled, started (a booking still to come is not usage)."""
    from ..models import VehicleTrip

    qs = (
        VehicleTrip.objects.filter(vehicle__in=_vehicles(p), start_at__lt=min(end, records.now()))
        .exclude(status="cancelled")
        .filter(Q(actual_return_at__isnull=True) | Q(actual_return_at__gt=start))
        .select_related("vehicle", "vehicle__category", "employee", "employee__department", "driver")
        .defer("employee__photo_url")
    )
    if p.employee_id:
        qs = qs.filter(employee_id=p.employee_id)
    return qs.order_by("start_at", "id")


def _used_until(t, at: datetime) -> datetime:
    """Where a trip's use ends for the usage figures: its actual return; when still out, its expected return, or now
    once that has passed."""
    if t.actual_return_at is not None:
        return t.actual_return_at
    if t.start_at <= at and t.expected_return_at < at:
        return at
    return t.expected_return_at


def _hours(start: datetime, end: datetime, lo: datetime, hi: datetime) -> float:
    a, b = max(start, lo), min(end, hi)
    return max(0.0, (b - a).total_seconds() / 3600)


def _distance(t) -> int | None:
    if t.start_odometer is None or t.end_odometer is None or t.end_odometer < t.start_odometer:
        return None
    return t.end_odometer - t.start_odometer


def _name(emp, fallback: str = "") -> str:
    return f"{emp.first_name} {emp.last_name}".strip() if emp else fallback


# ─────────────────────────── the reports ───────────────────────────


def _service_window(r) -> tuple[datetime, datetime | None]:
    """[from, to) of a service record as moments: its start date (from the moment it was recorded, when that was on the
    start date) to its completion date (to the moment the completion was recorded, when that was on that date); an open
    record has no end."""
    lo = records.day_bounds(r.start_date)[0]
    if r.created_at and records.ist_date(r.created_at) == r.start_date:
        lo = r.created_at
    if r.status == "open" or r.actual_completion is None:
        return lo, None
    hi = records.day_bounds(r.actual_completion)[1]
    if r.completed_at and records.ist_date(r.completed_at) == r.actual_completion:
        hi = r.completed_at
    return lo, hi


def _availability(p: Params) -> Report:
    from ..models import VehiclePermanentAssignment, VehicleServiceRecord, VehicleSettings, VehicleTrip

    at, now = p.at, records.now()
    grace = VehicleSettings.read().overdue_grace_minutes
    day = records.ist_date(at)
    vehicles = list(_vehicles(p))
    ids = [v.pk for v in vehicles]
    trips: dict[int, object] = {}
    for t in (
        VehicleTrip.objects.filter(vehicle_id__in=ids, start_at__lte=at)
        .exclude(status="cancelled")
        .filter(Q(actual_return_at__isnull=True) | Q(actual_return_at__gt=at))
        .select_related("employee", "driver")
        .defer("employee__photo_url")
        .order_by("start_at", "id")
    ):
        trips.setdefault(t.vehicle_id, t)
    service = {}
    for r in (
        VehicleServiceRecord.objects.filter(vehicle_id__in=ids, start_date__lte=day)
        .exclude(status="cancelled")
        .filter(Q(actual_completion__isnull=True) | Q(actual_completion__gte=day))
        .order_by("start_date", "id")
    ):
        lo, hi = _service_window(r)
        if lo <= at and (hi is None or at < hi):
            service.setdefault(r.vehicle_id, r)
    permanent = {}
    for a in (
        VehiclePermanentAssignment.objects.filter(vehicle_id__in=ids, from_date__lte=day)
        .filter(Q(to_date__isnull=True) | Q(to_date__gte=day))
        .select_related("employee", "driver")
        .defer("employee__photo_url")
        .order_by("-from_date", "-id")
    ):
        permanent.setdefault(a.vehicle_id, a)

    rows = []
    for v in vehicles:
        since = expected = None
        holder = driver = remarks = ""
        changed_before = v.status_changed_at is None or v.status_changed_at <= at
        trip, rec, perm = trips.get(v.pk), service.get(v.pk), permanent.get(v.pk)
        if v.status in C.OFF_FLEET and changed_before:
            status, remarks, since = v.status, v.status_reason, v.status_changed_at
        elif rec is not None:
            status, remarks = "service", f"{C.SERVICE_TYPE_LABEL.get(rec.service_type, '')}: {rec.reason}"
            since = datetime.combine(rec.start_date, datetime.min.time(), tzinfo=FACTORY_TZ)
        elif v.status in C.OUT_OF_SERVICE and changed_before and at >= now - timedelta(minutes=1):
            status, remarks, since = "service", v.status_reason, v.status_changed_at
        elif trip is not None:
            overdue = at > trip.expected_return_at + timedelta(minutes=grace)
            status = "overdue" if overdue else "in_use"
            holder, driver = _name(trip.employee, trip.employee_name), trip.driver.name if trip.driver_id else ""
            since, expected, remarks = trip.start_at, trip.expected_return_at, trip.purpose
        elif perm is not None:
            status = "permanent"
            holder = _name(perm.employee, perm.employee_name)
            driver = perm.driver.name if perm.driver_id and perm.driver else perm.driver_name
            since = datetime.combine(perm.from_date, datetime.min.time(), tzinfo=FACTORY_TZ)
            remarks = perm.reason
        else:
            status = "available"
        if p.statuses and status not in p.statuses:
            continue
        rows.append(
            {
                "registrationNo": v.registration_no,
                "vehicle": v.name,
                "category": v.category.name if v.category_id else "",
                "unit": v.branch.name if v.branch_id else "",
                "status": C.AVAILABILITY_LABEL[status],
                "statusKey": status,
                "holder": holder,
                "driver": driver,
                "since": since,
                "expectedReturn": expected,
                "remarks": remarks,
            }
        )
    columns = [
        ColumnSpec("registrationNo", "Registration no", TEXT, 1.2),
        ColumnSpec("vehicle", "Vehicle", TEXT, 1.4),
        ColumnSpec("category", "Category", TEXT, 1.0),
        ColumnSpec("unit", "Unit", TEXT, 1.0),
        ColumnSpec("status", "Status", BADGE, 1.3),
        ColumnSpec("holder", "Employee", TEXT, 1.4),
        ColumnSpec("driver", "Driver", TEXT, 1.2),
        ColumnSpec("since", "Since", DATETIME, 1.2),
        ColumnSpec("expectedReturn", "Expected return", DATETIME, 1.2),
        ColumnSpec("remarks", "Purpose / reason", TEXT, 1.8),
    ]
    counts: dict[str, int] = {}
    for r in rows:
        counts[r["statusKey"]] = counts.get(r["statusKey"], 0) + 1
    summary = [{"label": "Vehicles", "value": len(rows), "format": INTEGER}] + [
        {"label": C.AVAILABILITY_LABEL[s], "value": counts[s], "format": INTEGER} for s in C.AVAILABILITY if s in counts
    ]
    report = Report("availability", CATALOG["availability"]["title"], columns, rows, None, p.labels, summary)
    report.extra_keys = ("statusKey",)
    return report


def _daily_usage(p: Params) -> Report:
    start, end = _range(p)
    at = records.now()
    by_key: dict[tuple, dict] = {}
    for t in _trips(p, start, end):
        until = _used_until(t, at)
        first, last = max(records.ist_date(t.start_at), p.date_from), min(records.ist_date(until), p.date_to)
        day = first
        while day <= last:
            lo, hi = records.day_bounds(day)
            hours = _hours(t.start_at, until, lo, hi)
            if hours > 0 or records.ist_date(t.start_at) == day:
                row = by_key.setdefault(
                    (day, t.vehicle_id),
                    {
                        "date": day,
                        "registrationNo": t.vehicle.registration_no,
                        "vehicle": t.vehicle.name,
                        "category": t.vehicle.category.name if t.vehicle.category_id else "",
                        "trips": 0,
                        "hours": 0.0,
                        "km": 0,
                        "_names": [],
                    },
                )
                row["trips"] += 1
                row["hours"] += hours
                if records.ist_date(t.start_at) == day:
                    row["km"] += _distance(t) or 0
                name = _name(t.employee, t.employee_name)
                if name and name not in row["_names"]:
                    row["_names"].append(name)
            day += timedelta(days=1)
    rows = []
    for key in sorted(by_key, key=lambda k: (k[0], by_key[k]["registrationNo"])):
        row = by_key[key]
        row["hours"] = round(row["hours"], 2)
        row["employees"] = ", ".join(row.pop("_names"))
        rows.append(row)
    columns = [
        ColumnSpec("date", "Date", DATE, 1.0),
        ColumnSpec("registrationNo", "Registration no", TEXT, 1.2),
        ColumnSpec("vehicle", "Vehicle", TEXT, 1.4),
        ColumnSpec("category", "Category", TEXT, 1.0),
        ColumnSpec("trips", "Trips", INTEGER, 0.7, total="sum"),
        ColumnSpec("hours", "Hours used", HOURS, 0.8, total="sum"),
        ColumnSpec("km", "Km", INTEGER, 0.7, total="sum"),
        ColumnSpec("employees", "Used by", TEXT, 2.2),
    ]
    notes = [
        "A trip that runs over several days is counted on each day it used the vehicle; kilometres are counted on the "
        "day the trip started (when both odometer readings were recorded)."
    ]
    return Report("daily_usage", CATALOG["daily_usage"]["title"], columns, rows, None, p.labels, [], notes)


def _employee_usage(p: Params) -> Report:
    from ..models import VehicleSettings

    start, end = _range(p)
    at = records.now()
    grace = timedelta(minutes=VehicleSettings.read().overdue_grace_minutes)
    by_emp: dict = {}
    for t in _trips(p, start, end):
        key = t.employee_id or f"name:{t.employee_name}"
        row = by_emp.setdefault(
            key,
            {
                "employeeCode": t.employee.employee_code if t.employee_id and t.employee else "",
                "employee": _name(t.employee, t.employee_name),
                "department": t.employee.department.name
                if t.employee_id and t.employee and t.employee.department_id
                else "",
                "trips": 0,
                "hours": 0.0,
                "km": 0,
                "lateReturns": 0,
                "_vehicles": [],
            },
        )
        row["trips"] += 1
        row["hours"] += _hours(t.start_at, _used_until(t, at), start, end)
        if start <= t.start_at < end:
            row["km"] += _distance(t) or 0
        late = (t.actual_return_at and t.actual_return_at > t.expected_return_at + grace) or (
            t.actual_return_at is None and t.start_at <= at and at > t.expected_return_at + grace
        )
        if late:
            row["lateReturns"] += 1
        if t.vehicle.registration_no not in row["_vehicles"]:
            row["_vehicles"].append(t.vehicle.registration_no)
    rows = []
    for row in sorted(by_emp.values(), key=lambda r: (-r["hours"], r["employee"])):
        row["hours"] = round(row["hours"], 2)
        row["vehicles"] = ", ".join(row.pop("_vehicles"))
        rows.append(row)
    columns = [
        ColumnSpec("employeeCode", "Emp code", TEXT, 0.8),
        ColumnSpec("employee", "Employee", TEXT, 1.6),
        ColumnSpec("department", "Department", TEXT, 1.2),
        ColumnSpec("trips", "Trips", INTEGER, 0.6, total="sum"),
        ColumnSpec("hours", "Hours used", HOURS, 0.8, total="sum"),
        ColumnSpec("km", "Km", INTEGER, 0.7, total="sum"),
        ColumnSpec("lateReturns", "Late returns", INTEGER, 0.8, total="sum"),
        ColumnSpec("vehicles", "Vehicles used", TEXT, 1.8),
    ]
    notes = ["Hours are counted inside the period only; a late return is one past the expected return + grace minutes."]
    return Report("employee_usage", CATALOG["employee_usage"]["title"], columns, rows, None, p.labels, [], notes)


def _assignment_history(p: Params) -> Report:
    from ..models import VehiclePermanentAssignment, VehicleSettings, VehicleTrip

    start, end = _range(p)
    at = records.now()
    grace = VehicleSettings.read().overdue_grace_minutes
    rows: list[dict] = []
    if p.assignment_type in ("all", "temporary"):
        trips = (
            VehicleTrip.objects.filter(vehicle__in=_vehicles(p), start_at__lt=end)
            .filter(Q(actual_return_at__isnull=True) | Q(actual_return_at__gt=start))
            .filter(Q(cancelled_at__isnull=True) | Q(expected_return_at__gt=start))
            .select_related("vehicle", "vehicle__category", "employee", "driver")
            .defer("employee__photo_url")
        )
        if p.employee_id:
            trips = trips.filter(employee_id=p.employee_id)
        for t in trips:
            status = records.trip_status(t, at, grace)
            end_at = t.actual_return_at or t.expected_return_at
            rows.append(
                {
                    "_sort": t.start_at,
                    "type": "Temporary",
                    "registrationNo": t.vehicle.registration_no,
                    "vehicle": t.vehicle.name,
                    "category": t.vehicle.category.name if t.vehicle.category_id else "",
                    "employee": _name(t.employee, t.employee_name),
                    "driver": t.driver.name if t.driver_id and t.driver else "",
                    "from": display_datetime(fmt_dt(t.start_at)),
                    "to": display_datetime(fmt_dt(end_at)) + ("" if t.actual_return_at else " (expected)"),
                    "status": C.TRIP_STATUS_LABEL[status],
                    "purpose": t.purpose if status != "cancelled" else f"{t.purpose} - cancelled: {t.cancel_reason}",
                    "by": t.created_by,
                }
            )
    if p.assignment_type in ("all", "permanent"):
        perms = (
            VehiclePermanentAssignment.objects.filter(vehicle__in=_vehicles(p), from_date__lte=p.date_to)
            .filter(Q(to_date__isnull=True) | Q(to_date__gte=p.date_from))
            .select_related("vehicle", "vehicle__category", "employee", "driver")
            .defer("employee__photo_url")
        )
        if p.employee_id:
            perms = perms.filter(employee_id=p.employee_id)
        for a in perms:
            rows.append(
                {
                    "_sort": datetime.combine(a.from_date, datetime.min.time(), tzinfo=FACTORY_TZ),
                    "type": "Permanent",
                    "registrationNo": a.vehicle.registration_no,
                    "vehicle": a.vehicle.name,
                    "category": a.vehicle.category.name if a.vehicle.category_id else "",
                    "employee": _name(a.employee, a.employee_name),
                    "driver": a.driver.name if a.driver_id and a.driver else a.driver_name,
                    "from": display_date(a.from_date.isoformat()),
                    "to": display_date(a.to_date.isoformat()) if a.to_date else "Current",
                    "status": "Current" if a.to_date is None else "Ended",
                    "purpose": a.reason + (f" - ended: {a.end_reason}" if a.end_reason else ""),
                    "by": a.assigned_by,
                }
            )
    rows.sort(key=lambda r: (r.pop("_sort"), r["registrationNo"]), reverse=True)
    columns = [
        ColumnSpec("type", "Type", BADGE, 0.9),
        ColumnSpec("registrationNo", "Registration no", TEXT, 1.1),
        ColumnSpec("vehicle", "Vehicle", TEXT, 1.3),
        ColumnSpec("category", "Category", TEXT, 0.9),
        ColumnSpec("employee", "Employee", TEXT, 1.4),
        ColumnSpec("driver", "Driver", TEXT, 1.1),
        ColumnSpec("from", "From", TEXT, 1.2),
        ColumnSpec("to", "To", TEXT, 1.4),
        ColumnSpec("status", "Status", BADGE, 0.9),
        ColumnSpec("purpose", "Purpose / reason", TEXT, 2.0),
        ColumnSpec("by", "By", TEXT, 1.0),
    ]
    return Report("assignment_history", CATALOG["assignment_history"]["title"], columns, rows, None, p.labels)


def _service_qs(p: Params):
    from ..models import VehicleServiceRecord

    qs = VehicleServiceRecord.objects.filter(vehicle__in=_vehicles(p)).select_related("vehicle", "vehicle__category")
    if p.maintenance_status:
        qs = qs.filter(status__in=p.maintenance_status)
    if p.service_type:
        qs = qs.filter(service_type__in=p.service_type)
    return qs


_COSTS = [
    ColumnSpec("costParts", "Parts", CURRENCY, 0.9, total="sum"),
    ColumnSpec("costLabour", "Labour", CURRENCY, 0.9, total="sum"),
    ColumnSpec("costTotal", "Total", CURRENCY, 1.0, total="sum"),
]


def _service_history(p: Params) -> Report:
    qs = _service_qs(p).filter(start_date__gte=p.date_from, start_date__lte=p.date_to).order_by("-start_date", "-id")
    rows = [
        {
            "startDate": r.start_date,
            "registrationNo": r.vehicle.registration_no,
            "vehicle": r.vehicle.name,
            "category": r.vehicle.category.name if r.vehicle.category_id else "",
            "type": C.SERVICE_TYPE_LABEL.get(r.service_type, r.service_type),
            "reason": r.reason,
            "provider": " ".join(
                x for x in (r.provider_name, f"({r.provider_phone})" if r.provider_phone else "") if x
            ),
            "status": C.SERVICE_STATUS_LABEL.get(r.status, r.status),
            "expectedCompletion": r.expected_completion,
            "actualCompletion": r.actual_completion,
            "odometer": r.odometer,
            "costParts": r.cost_parts,
            "costLabour": r.cost_labour,
            "costTotal": r.cost_total,
        }
        for r in qs
    ]
    columns = [
        ColumnSpec("startDate", "Start", DATE, 0.9),
        ColumnSpec("registrationNo", "Registration no", TEXT, 1.1),
        ColumnSpec("vehicle", "Vehicle", TEXT, 1.2),
        ColumnSpec("category", "Category", TEXT, 0.9),
        ColumnSpec("type", "Type", BADGE, 0.9),
        ColumnSpec("reason", "Reason", TEXT, 1.6),
        ColumnSpec("provider", "Provider", TEXT, 1.3),
        ColumnSpec("status", "Status", BADGE, 0.8),
        ColumnSpec("expectedCompletion", "Expected", DATE, 0.9),
        ColumnSpec("actualCompletion", "Completed", DATE, 0.9),
        ColumnSpec("odometer", "Odometer", INTEGER, 0.8),
        *_COSTS,
    ]
    return Report("service_history", CATALOG["service_history"]["title"], columns, rows, None, p.labels)


def _maintenance_expenses(p: Params) -> Report:
    qs = _service_qs(p)
    if not p.maintenance_status:
        qs = qs.exclude(status="cancelled")
    qs = qs.filter(
        Q(actual_completion__gte=p.date_from, actual_completion__lte=p.date_to)
        | Q(actual_completion__isnull=True, start_date__gte=p.date_from, start_date__lte=p.date_to)
    )
    groups: dict = {}
    for r in qs:
        if p.group_by == "category":
            key = label = r.vehicle.category.name if r.vehicle.category_id else "-"
        elif p.group_by == "month":
            day = r.actual_completion or r.start_date
            key, label = (day.year, day.month), day.strftime("%b %Y")
        else:
            key, label = r.vehicle_id, f"{r.vehicle.registration_no} - {r.vehicle.name}"
        row = groups.setdefault(
            key, {"group": label, "records": 0, "costParts": 0.0, "costLabour": 0.0, "costTotal": 0.0}
        )
        row["records"] += 1
        row["costParts"] += float(r.cost_parts or 0)
        row["costLabour"] += float(r.cost_labour or 0)
        row["costTotal"] += float(r.cost_total or 0)
    order = sorted(groups) if p.group_by == "month" else sorted(groups, key=lambda k: groups[k]["group"])
    rows = []
    for key in order:
        row = groups[key]
        for money in ("costParts", "costLabour", "costTotal"):
            row[money] = round(row[money], 2)
        rows.append(row)
    label = {"vehicle": "Vehicle", "category": "Category", "month": "Month"}[p.group_by]
    columns = [
        ColumnSpec("group", label, TEXT, 2.0),
        ColumnSpec("records", "Records", INTEGER, 0.7, total="sum"),
        *_COSTS,
    ]
    notes = ["A completed record counts in the month it was completed; an open one in the month it started."]
    return Report(
        "maintenance_expenses", CATALOG["maintenance_expenses"]["title"], columns, rows, None, p.labels, [], notes
    )


_RUNNERS = {
    "availability": _availability,
    "daily_usage": _daily_usage,
    "employee_usage": _employee_usage,
    "assignment_history": _assignment_history,
    "service_history": _service_history,
    "maintenance_expenses": _maintenance_expenses,
}


def run(request, kind: str) -> Report:
    if kind not in _RUNNERS:
        raise VehicleError(f"Unknown report '{kind}'.", "not_found", 404)
    p = parse_params(request, kind)
    report = _RUNNERS[kind](p)
    clean = normalise_rows(report.columns, report.rows)
    for raw, row in zip(report.rows, clean):
        for key in report.extra_keys:
            row[key] = raw.get(key)
    report.rows = clean
    report.totals = compute_totals(report.columns, report.rows)
    return report
