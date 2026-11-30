"""/api/vehicles/... (HR and the Company Vehicle portal). Every view is auth.require_hr_or_vehicle_portal:

* an HR token is exactly require_hr: permission keys under Company Vehicle (vehicles and its tabs, permission_tree.py),
  GET = View, everything else = Edit (HrPermissionMiddleware);
* a Company Vehicle portal token (/vehicle-login, api/vehicle_portal/) is checked against the portal login's own
  permissions for the tab of the path (the same URL -> key map; vehicle_portal/access.py) and scoped to its branch.

A login for one unit (an HR user's branch, a portal login's branch) sees and acts on its unit's vehicles, trips, service
records and drivers only (404 otherwise); categories and settings are company-wide (403 branch_scope for a unit login's
change). Refusals: {error, code, ...} with the status. Every shape: api-database-reference.md "Company Vehicle" and
"Company Vehicle - dedicated portal".
"""

from __future__ import annotations

from functools import wraps

from django.db.models import Count, Q, Sum
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from ..auth import require_hr_or_vehicle_portal
from . import constants as C
from . import dashboard, exports, files, records, reports, serializers, services
from .records import VehicleError

_PARSERS = [JSONParser, MultiPartParser, FormParser]


def _answer(view):
    """Turn a VehicleError into its {error, code, ...} answer."""

    @wraps(view)
    def wrapper(request, *args, **kwargs):
        try:
            return view(request, *args, **kwargs)
        except VehicleError as exc:
            return Response({"error": exc.message, "code": exc.code, **exc.extra}, status=exc.status)

    return wrapper


def _data(request: Request):
    return request.data if hasattr(request.data, "get") else {}


def _settings():
    from ..models import VehicleSettings

    return VehicleSettings.read()


def _paged(items: list, request) -> tuple[list, dict]:
    page, size = records.page_args(request)
    return items[(page - 1) * size : page * size], {"total": len(items), "page": page, "pageSize": size}


# ─────────────────────────── lookups ───────────────────────────


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def lookups_view(request: Request) -> Response:
    """Everything the pickers and filters of every tab need, under the page's own key: categories, vehicles, drivers,
    units, the vocabularies and the booking rules."""
    from ..models import Branch, VehicleCategory

    settings = _settings()
    branches = Branch.objects.filter(is_active=True).order_by("name")
    if records.scope(request) is not None:
        branches = branches.filter(pk=records.scope(request))
    return Response(
        {
            "categories": [serializers.category_json(c) for c in VehicleCategory.objects.all()],
            "vehicles": [serializers.vehicle_mini(v) for v in records.vehicles_qs(request).order_by("registration_no")],
            "drivers": [serializers.driver_mini(d) | {"isActive": d.is_active} for d in records.drivers_qs(request)],
            "branches": [serializers.branch_json(b) for b in branches],
            "availabilityStatuses": [
                {"key": k, "label": C.AVAILABILITY_LABEL[k], "colour": C.AVAILABILITY_COLOUR[k]} for k in C.AVAILABILITY
            ],
            "vehicleStatuses": [{"key": k, "label": C.VEHICLE_STATUS_LABEL[k]} for k in C.VEHICLE_STATUSES],
            "tripStatuses": [
                {"key": k, "label": C.TRIP_STATUS_LABEL[k], "colour": C.TRIP_STATUS_COLOUR[k]} for k in C.TRIP_STATUSES
            ],
            "serviceTypes": [{"key": k, "label": C.SERVICE_TYPE_LABEL[k]} for k in C.SERVICE_TYPES],
            "serviceStatuses": [{"key": k, "label": C.SERVICE_STATUS_LABEL[k]} for k in C.SERVICE_STATUSES],
            "categoryGroups": [{"key": k, "label": C.CATEGORY_GROUP_LABEL[k]} for k in C.CATEGORY_GROUPS],
            "fuelTypes": [{"key": k, "label": C.FUEL_TYPE_LABEL[k]} for k in C.FUEL_TYPES],
            "documentKinds": [{"key": k, "field": f, "label": label} for k, f, label in C.DOCUMENTS],
            "reports": reports.catalog_json(),
            "rules": {
                "maxTripHours": settings.max_trip_hours,
                "overdueGraceMinutes": settings.overdue_grace_minutes,
                "requirePurpose": settings.require_purpose,
                "allowTempOnPermanent": settings.allow_temp_on_permanent,
                "oneActivePerEmployee": settings.one_active_per_employee,
                "bookingDaysAhead": settings.booking_days_ahead,
            },
            "unitScoped": records.scope(request) is not None,
        }
    )


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def people_view(request: Request) -> Response:
    """GET people?q=&ids=1,2&limit=: active HRMS employees of the login's unit, for the employee pickers (the booking and
    permanent forms, the driver form) without needing the Employees page."""
    qs = records.employees_qs(request).filter(status="active")
    ids = records.query_ints(request, "ids")
    q = (request.query_params.get("q") or "").strip()
    if ids:
        qs = qs.filter(pk__in=ids)
    elif q:
        match = Q(employee_code__icontains=q) | Q(first_name__icontains=q) | Q(last_name__icontains=q)
        parts = q.split()
        if len(parts) > 1:
            match |= Q(first_name__icontains=parts[0], last_name__icontains=parts[-1])
        qs = qs.filter(match)
    limit = max(1, min(50, records.query_int(request, "limit") or 20))
    rows = list(qs.order_by("first_name", "last_name", "id")[:limit])
    links = serializers.employee_links([e.pk for e in rows])
    return Response(
        [
            {
                **serializers.person(e, links),
                "designation": e.designation.title if e.designation_id and e.designation else (e.role or ""),
                "branch": serializers.branch_json(e.branch) if e.branch_id else None,
            }
            for e in rows
        ]
    )


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def dashboard_view(request: Request) -> Response:
    return Response(dashboard.build(request))


# ─────────────────────────── vehicles ───────────────────────────


@api_view(["GET", "POST"])
@parser_classes(_PARSERS)
@require_hr_or_vehicle_portal
@_answer
def vehicles_view(request: Request) -> Response:
    settings = _settings()
    if request.method == "POST":
        v = services.create_vehicle(request, _data(request), request.FILES.get("photo"))
        v = records.get_vehicle(request, v.pk)
        snap = records.snapshot([v.pk], grace=settings.overdue_grace_minutes)
        return Response(serializers.vehicle_json(v, snap, settings), status=201)
    qs = dashboard.filtered_vehicles(request)
    operational = [s.strip() for s in (request.query_params.get("operationalStatus") or "").split(",") if s.strip()]
    if operational:
        qs = qs.filter(status__in=operational)
    if (request.query_params.get("includeRetired") or "true").lower() in ("0", "false", "no"):
        qs = qs.exclude(status="retired")
    vehicles = list(qs)
    snap = records.snapshot([v.pk for v in vehicles], grace=settings.overdue_grace_minutes)
    statuses = dashboard.wanted_statuses(request)
    status_of = {v.pk: records.availability(v, snap) for v in vehicles}
    counts = {s: 0 for s in C.AVAILABILITY}
    for s in status_of.values():
        counts[s] += 1
    if statuses:
        vehicles = [v for v in vehicles if status_of[v.pk] in statuses]
    page, meta = _paged(vehicles, request)
    links = dashboard.snapshot_links(snap)
    return Response({"items": [serializers.vehicle_json(v, snap, settings, links) for v in page], **meta,
                     "counts": counts})  # fmt: skip


@api_view(["GET", "PATCH"])
@parser_classes(_PARSERS)
@require_hr_or_vehicle_portal
@_answer
def vehicle_view(request: Request, pk: int) -> Response:
    from ..models import VehiclePermanentAssignment, VehicleServiceRecord, VehicleTrip

    settings = _settings()
    if request.method == "PATCH":
        services.update_vehicle(request, pk, _data(request), request.FILES.get("photo"))
    v = records.get_vehicle(request, pk)
    at = records.now()
    grace = settings.overdue_grace_minutes
    snap = records.snapshot([v.pk], at, grace)
    if request.method == "PATCH":
        return Response(serializers.vehicle_json(v, snap, settings, dashboard.snapshot_links(snap)))
    history = list(
        VehiclePermanentAssignment.objects.filter(vehicle=v)
        .select_related("employee", "employee__department", "driver")
        .defer("employee__photo_url")
    )
    trips = list(
        VehicleTrip.objects.filter(vehicle=v)
        .select_related("vehicle", "vehicle__category", "employee", "employee__department", "driver")
        .defer("employee__photo_url")
        .order_by("-start_at", "-id")[:100]
    )
    service = list(VehicleServiceRecord.objects.filter(vehicle=v).select_related("vehicle", "vehicle__category"))
    activity = list(v.activity.select_related("vehicle").order_by("-created_at", "-id")[:100])
    ids = (
        {a.employee_id for a in history}
        | {t.employee_id for t in trips}
        | {a.employee_id for a in snap.permanent.values()}
    )
    links = serializers.employee_links(ids)
    spent = (
        VehicleServiceRecord.objects.filter(vehicle=v).exclude(status="cancelled").aggregate(total=Sum("cost_total"))
    )
    return Response(
        {
            **serializers.vehicle_json(v, snap, settings, links),
            "permanentHistory": [serializers.permanent_json(a, links) for a in history],
            "trips": [serializers.trip_json(t, at, grace, links, with_vehicle=False) for t in trips],
            "service": [serializers.service_json(r, with_vehicle=False) for r in service],
            "activity": [serializers.activity_json(a) for a in activity],
            "stats": {
                "trips": VehicleTrip.objects.filter(vehicle=v).exclude(status="cancelled").count(),
                "serviceRecords": len(service),
                "serviceCostTotal": serializers.money(spent["total"]),
            },
        }
    )


@api_view(["POST"])
@require_hr_or_vehicle_portal
@_answer
def vehicle_status_view(request: Request, pk: int) -> Response:
    settings = _settings()
    services.set_status(request, pk, _data(request))
    v = records.get_vehicle(request, pk)
    snap = records.snapshot([v.pk], grace=settings.overdue_grace_minutes)
    return Response(serializers.vehicle_json(v, snap, settings, dashboard.snapshot_links(snap)))


def _photo(request: Request, kind: str, instance_qs, pk: int, scoped_qs):
    """A photo by its signed link (no token: an <img>), else with an HR (or portal) token in the login's unit."""
    version, signature = request.query_params.get("v"), request.query_params.get("s")
    if version is not None and signature is not None:
        instance = instance_qs.filter(pk=pk).first()
        if not files.link_is_valid(kind, instance, version, signature):
            return Response({"error": "Not found", "code": "not_found"}, status=404)
        return files.photo_response(instance, files.LINK_CACHE_CONTROL)
    return _photo_with_token(request, kind, scoped_qs, pk)


# (an employee token: 403 "HR access required", as before - require_hr says exactly that)
@require_hr_or_vehicle_portal
def _photo_with_token(request: Request, kind: str, scoped_qs, pk: int):
    instance = scoped_qs(request).filter(pk=pk).first()
    if instance is None or not instance.photo:
        return Response({"error": "Not found", "code": "not_found"}, status=404)
    return files.photo_response(instance, "private, no-store")


@api_view(["GET"])
def vehicle_photo_view(request: Request, pk: int):
    from ..models import Vehicle

    return _photo(request, "vehicle", Vehicle.objects.all(), pk, records.vehicles_qs)


# ─────────────────────────── permanent assignments ───────────────────────────


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def permanent_list_view(request: Request) -> Response:
    """GET permanent?current=1&vehicleId=&employeeId=&driverId=: permanent assignments (newest first)."""
    from ..models import VehiclePermanentAssignment

    qs = VehiclePermanentAssignment.objects.select_related(
        "vehicle", "vehicle__category", "employee", "employee__department", "driver"
    ).defer("employee__photo_url")
    if records.scope(request) is not None:
        qs = qs.filter(vehicle__branch_id=records.scope(request))
    if records.parse_bool(request.query_params.get("current")):
        qs = qs.filter(to_date__isnull=True)
    for key, attr in (("vehicleId", "vehicle_id"), ("employeeId", "employee_id"), ("driverId", "driver_id")):
        value = records.query_int(request, key)
        if value:
            qs = qs.filter(**{attr: value})
    rows = list(qs.order_by("-from_date", "-id"))
    page, meta = _paged(rows, request)
    links = serializers.employee_links({a.employee_id for a in page})
    return Response({"items": [serializers.permanent_json(a, links, with_vehicle=True) for a in page], **meta})


@api_view(["GET", "POST"])
@require_hr_or_vehicle_portal
@_answer
def permanent_view(request: Request, pk: int) -> Response:
    """GET: the vehicle's permanent assignments (newest first). POST: assign / change the permanent holder."""
    from ..models import VehiclePermanentAssignment

    if request.method == "POST":
        a = services.assign_permanent(request, pk, _data(request))
        a = VehiclePermanentAssignment.objects.select_related("vehicle", "vehicle__category", "employee", "driver").get(
            pk=a.pk
        )
        links = serializers.employee_links([a.employee_id])
        return Response(serializers.permanent_json(a, links, with_vehicle=True), status=201)
    v = records.get_vehicle(request, pk)
    rows = list(
        VehiclePermanentAssignment.objects.filter(vehicle=v)
        .select_related("employee", "employee__department", "driver")
        .defer("employee__photo_url")
    )
    links = serializers.employee_links({a.employee_id for a in rows})
    return Response([serializers.permanent_json(a, links) for a in rows])


@api_view(["POST"])
@require_hr_or_vehicle_portal
@_answer
def permanent_end_view(request: Request, pk: int) -> Response:
    from ..models import VehiclePermanentAssignment

    a = services.end_permanent(request, pk, _data(request))
    a = VehiclePermanentAssignment.objects.select_related("vehicle", "vehicle__category", "employee", "driver").get(
        pk=a.pk
    )
    return Response(serializers.permanent_json(a, serializers.employee_links([a.employee_id]), with_vehicle=True))


# ─────────────────────────── trips ───────────────────────────


def _trip_answer(request, trip_id: int, status: int = 200, **extra) -> Response:
    settings = _settings()
    t = records.trips_qs(request).get(pk=trip_id)
    links = serializers.employee_links([t.employee_id])
    return Response(
        {**serializers.trip_json(t, records.now(), settings.overdue_grace_minutes, links), **extra}, status=status
    )


@api_view(["GET", "POST"])
@require_hr_or_vehicle_portal
@_answer
def trips_view(request: Request) -> Response:
    """GET trips?status=&vehicleId=&employeeId=&driverId=&categoryId=&branchId=&from=&to=&q=&page=&pageSize=&order=
    POST trips {vehicleId, employeeId, driverId?, startAt, expectedReturnAt, purpose, destination?, startOdometer?,
    notes?, holderReleased?}."""
    if request.method == "POST":
        trip, warnings = services.create_trip(request, _data(request))
        return _trip_answer(request, trip.pk, 201, warnings=warnings)
    settings = _settings()
    at = records.now()
    grace = settings.overdue_grace_minutes
    qs = records.trips_qs(request)
    for key, attr in (
        ("vehicleId", "vehicle_id"),
        ("employeeId", "employee_id"),
        ("driverId", "driver_id"),
        ("categoryId", "vehicle__category_id"),
        ("branchId", "vehicle__branch_id"),
    ):
        value = records.query_int(request, key)
        if value:
            qs = qs.filter(**{attr: value})
    day_from = records.parse_day(request.query_params.get("from"), "From")
    day_to = records.parse_day(request.query_params.get("to"), "To")
    if day_from:
        lo = records.day_bounds(day_from)[0]
        qs = qs.filter(
            Q(actual_return_at__gt=lo)
            | Q(actual_return_at__isnull=True, expected_return_at__gt=lo)
            | Q(actual_return_at__isnull=True, start_at__lte=at, status__in=("scheduled", "active"))
        )
    if day_to:
        qs = qs.filter(start_at__lt=records.day_bounds(day_to)[1])
    q = (request.query_params.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(employee_name__icontains=q)
            | Q(employee__employee_code__icontains=q)
            | Q(vehicle__registration_no__icontains=q)
            | Q(vehicle__name__icontains=q)
            | Q(purpose__icontains=q)
            | Q(destination__icontains=q)
        )
    counts = {s: qs.filter(records.status_q(s, at, grace)).count() for s in C.TRIP_STATUSES}
    wanted = [s.strip().lower() for s in (request.query_params.get("status") or "").split(",") if s.strip()]
    if wanted:
        match = Q()
        for s in wanted:
            match |= records.status_q(s, at, grace)
        qs = qs.filter(match)
    ascending = (request.query_params.get("order") or "").lower() == "asc"
    qs = qs.order_by("start_at", "id") if ascending else qs.order_by("-start_at", "-id")
    page, size = records.page_args(request)
    total = qs.count()
    rows = list(qs[(page - 1) * size : page * size])
    links = serializers.employee_links({t.employee_id for t in rows})
    return Response(
        {
            "items": [serializers.trip_json(t, at, grace, links) for t in rows],
            "total": total,
            "page": page,
            "pageSize": size,
            "counts": counts,
        }
    )


@api_view(["GET", "PATCH"])
@require_hr_or_vehicle_portal
@_answer
def trip_view(request: Request, pk: int) -> Response:
    if request.method == "PATCH":
        services.update_trip(request, pk, _data(request))
    if not records.trips_qs(request).filter(pk=pk).exists():
        raise records.not_found("Trip")
    return _trip_answer(request, pk)


@api_view(["POST"])
@require_hr_or_vehicle_portal
@_answer
def trip_return_view(request: Request, pk: int) -> Response:
    services.return_trip(request, pk, _data(request))
    return _trip_answer(request, pk)


@api_view(["POST"])
@require_hr_or_vehicle_portal
@_answer
def trip_cancel_view(request: Request, pk: int) -> Response:
    services.cancel_trip(request, pk, _data(request))
    return _trip_answer(request, pk)


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def availability_view(request: Request) -> Response:
    """GET availability?start=&end=&categoryId=&branchId=&employeeId=&excludeTripId=: every vehicle (retired left out)
    with whether it is free for [start, end) and, when not, why (reason + the conflicting trip)."""
    from ..models import VehiclePermanentAssignment, VehicleTrip

    settings = _settings()
    grace = settings.overdue_grace_minutes
    start = records.parse_dt(request.query_params.get("start"), "Start")
    end = records.parse_dt(request.query_params.get("end"), "End")
    exclude = records.query_int(request, "excludeTripId")
    services.check_window(start, end, settings, check_ahead=exclude is None)
    at = records.now()
    vehicles = list(dashboard.filtered_vehicles(request).exclude(status="retired"))
    ids = [v.pk for v in vehicles]
    permanent = {
        a.vehicle_id: a
        for a in VehiclePermanentAssignment.objects.filter(vehicle_id__in=ids, to_date__isnull=True)
        .select_related("employee", "employee__department", "driver")
        .defer("employee__photo_url")
    }
    trips: dict[int, list] = {}
    for t in (
        VehicleTrip.objects.filter(vehicle_id__in=ids, start_at__lt=end)
        .filter(records.candidate_trips_q(start))
        .select_related("vehicle", "vehicle__category", "employee", "employee__department", "driver")
        .defer("employee__photo_url")
    ):
        trips.setdefault(t.vehicle_id, []).append(t)
    employee_id = records.query_int(request, "employeeId")
    links = serializers.employee_links({a.employee_id for a in permanent.values()})
    rows, free = [], 0
    for v in vehicles:
        reason = label = None
        conflict = None
        why = records.unavailable_reason(v)
        perm = permanent.get(v.pk)
        holder_is_booker = perm is not None and employee_id and perm.employee_id == employee_id
        if why is not None:
            reason, label = why
        elif perm is not None and not holder_is_booker and not settings.allow_temp_on_permanent:
            reason, label = "permanent", "Permanently assigned"
        else:
            clash = records.conflict_in(trips.get(v.pk, ()), start, end, at, exclude)
            if clash is not None:
                reason, label = "overlap", f"Booked for {clash.employee_name or 'another trip'}"
                conflict = serializers.trip_json(clash, at, grace)
        available = reason is None
        free += available
        rows.append(
            {
                **serializers.vehicle_mini(v),
                "photoUrl": files.photo_url("vehicle", v),
                "branch": serializers.branch_json(v.branch) if v.branch_id else None,
                "available": available,
                "needsHolderRelease": bool(
                    available and perm is not None and not holder_is_booker and settings.allow_temp_on_permanent
                ),
                "reason": reason,
                "reasonLabel": label,
                "conflict": conflict,
                "permanent": serializers.permanent_brief(perm, links),
            }
        )
    rows.sort(key=lambda r: (not r["available"], r["registrationNo"]))
    employee_conflict = None
    if employee_id and settings.one_active_per_employee:
        mine = (
            VehicleTrip.objects.filter(employee_id=employee_id, start_at__lt=end)
            .filter(records.candidate_trips_q(start))
            .select_related("vehicle", "vehicle__category", "employee", "employee__department", "driver")
            .defer("employee__photo_url")
        )
        clash = records.conflict_in(mine, start, end, at, exclude)
        employee_conflict = serializers.trip_json(clash, at, grace) if clash is not None else None
    return Response(
        {
            "start": records.iso(start),
            "end": records.iso(end),
            "vehicles": rows,
            "availableCount": free,
            "employeeConflict": employee_conflict,
        }
    )


# ─────────────────────────── service & maintenance ───────────────────────────


def _service_answer(request, record_id: int, status: int = 200, **extra) -> Response:
    r = records.service_qs(request).get(pk=record_id)
    return Response({**serializers.service_json(r), **extra}, status=status)


@api_view(["GET", "POST"])
@parser_classes(_PARSERS)
@require_hr_or_vehicle_portal
@_answer
def service_list_view(request: Request) -> Response:
    """GET service?vehicleId=&status=&type=&categoryId=&branchId=&from=&to=&q=&page=&pageSize=
    POST service (JSON or multipart with `invoice`)."""
    if request.method == "POST":
        rec, conflicts = services.create_service(request, _data(request), request.FILES.get("invoice"))
        return _service_answer(request, rec.pk, 201, conflictingTrips=conflicts)
    settings = _settings()
    qs = records.service_qs(request)
    for key, attr in (
        ("vehicleId", "vehicle_id"),
        ("categoryId", "vehicle__category_id"),
        ("branchId", "vehicle__branch_id"),
    ):
        value = records.query_int(request, key)
        if value:
            qs = qs.filter(**{attr: value})
    types = [t.strip().lower() for t in (request.query_params.get("type") or "").split(",") if t.strip()]
    if types:
        qs = qs.filter(service_type__in=types)
    day_from = records.parse_day(request.query_params.get("from"), "From")
    day_to = records.parse_day(request.query_params.get("to"), "To")
    if day_from:
        qs = qs.filter(Q(actual_completion__isnull=True) | Q(actual_completion__gte=day_from))
    if day_to:
        qs = qs.filter(start_date__lte=day_to)
    q = (request.query_params.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(reason__icontains=q)
            | Q(provider_name__icontains=q)
            | Q(vehicle__registration_no__icontains=q)
            | Q(vehicle__name__icontains=q)
        )
    counts = {s: 0 for s in C.SERVICE_STATUSES}
    for row in qs.order_by().values("status").annotate(n=Count("id")):
        counts[row["status"]] = row["n"]
    statuses = [s.strip().lower() for s in (request.query_params.get("status") or "").split(",") if s.strip()]
    if statuses:
        qs = qs.filter(status__in=statuses)
    sums = qs.exclude(status="cancelled").aggregate(
        parts=Sum("cost_parts"), labour=Sum("cost_labour"), total=Sum("cost_total")
    )
    page, size = records.page_args(request)
    total = qs.count()
    rows = list(qs.order_by("-start_date", "-id")[(page - 1) * size : page * size])
    today = records.today()
    upcoming = []
    open_ids = set(records.service_qs(request).filter(status="open").values_list("vehicle_id", flat=True))
    for v in records.vehicles_qs(request).exclude(status__in=C.OFF_FLEET):
        alerts = records.service_alerts(
            v, today, settings.service_alert_days, settings.service_alert_km, v.pk in open_ids
        )
        if alerts:
            upcoming.append(
                {"vehicle": serializers.vehicle_mini(v), "serviceDue": records.service_due(v, today), "alerts": alerts}
            )
    return Response(
        {
            "items": [serializers.service_json(r, today) for r in rows],
            "total": total,
            "page": page,
            "pageSize": size,
            "counts": counts,
            "totals": {
                "costParts": serializers.money(sums["parts"]),
                "costLabour": serializers.money(sums["labour"]),
                "costTotal": serializers.money(sums["total"]),
            },
            "upcomingDue": upcoming,
        }
    )


@api_view(["GET", "PATCH"])
@parser_classes(_PARSERS)
@require_hr_or_vehicle_portal
@_answer
def service_view(request: Request, pk: int) -> Response:
    if request.method == "PATCH":
        services.update_service(request, pk, _data(request), request.FILES.get("invoice"))
    if not records.service_qs(request).filter(pk=pk).exists():
        raise records.not_found("Service record")
    return _service_answer(request, pk)


@api_view(["POST"])
@require_hr_or_vehicle_portal
@_answer
def service_complete_view(request: Request, pk: int) -> Response:
    services.complete_service(request, pk, _data(request))
    return _service_answer(request, pk)


@api_view(["POST"])
@require_hr_or_vehicle_portal
@_answer
def service_cancel_view(request: Request, pk: int) -> Response:
    services.cancel_service(request, pk, _data(request))
    return _service_answer(request, pk)


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def service_invoice_view(request: Request, pk: int):
    r = records.service_qs(request).filter(pk=pk).first()
    if r is None or not r.invoice:
        raise records.not_found("Invoice")
    return files.invoice_response(r, request.query_params.get("download") in ("1", "true"))


# ─────────────────────────── drivers ───────────────────────────


def _driver_answer(request, driver_id: int, status: int = 200) -> Response:
    d = records.drivers_qs(request).get(pk=driver_id)
    links = serializers.employee_links([d.employee_id])
    return Response(serializers.driver_json(d, _settings(), links), status=status)


@api_view(["GET", "POST"])
@parser_classes(_PARSERS)
@require_hr_or_vehicle_portal
@_answer
def drivers_view(request: Request) -> Response:
    """GET drivers?q=&active=true|false&branchId=&employeeId= ; POST drivers (JSON or multipart with `photo`)."""
    if request.method == "POST":
        d = services.create_driver(request, _data(request), request.FILES.get("photo"))
        return _driver_answer(request, d.pk, 201)
    qs = records.drivers_qs(request)
    active = (request.query_params.get("active") or "").strip().lower()
    if active in ("true", "1", "yes"):
        qs = qs.filter(is_active=True)
    elif active in ("false", "0", "no"):
        qs = qs.filter(is_active=False)
    for key, attr in (("branchId", "branch_id"), ("employeeId", "employee_id")):
        value = records.query_int(request, key)
        if value:
            qs = qs.filter(**{attr: value})
    q = (request.query_params.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(name__icontains=q)
            | Q(phone__icontains=q)
            | Q(licence_no__icontains=q)
            | Q(employee__employee_code__icontains=q)
        )
    rows = list(qs.order_by("name", "id"))
    settings = _settings()
    links = serializers.employee_links({d.employee_id for d in rows})
    today = records.today()
    return Response({"items": [serializers.driver_json(d, settings, links, today) for d in rows], "total": len(rows)})


@api_view(["GET", "PATCH"])
@parser_classes(_PARSERS)
@require_hr_or_vehicle_portal
@_answer
def driver_view(request: Request, pk: int) -> Response:
    if request.method == "PATCH":
        services.update_driver(request, pk, _data(request), request.FILES.get("photo"))
    if not records.drivers_qs(request).filter(pk=pk).exists():
        raise records.not_found("Driver")
    return _driver_answer(request, pk)


@api_view(["GET"])
def driver_photo_view(request: Request, pk: int):
    from ..models import VehicleDriver

    return _photo(request, "driver", VehicleDriver.objects.all(), pk, records.drivers_qs)


# ─────────────────────────── reports ───────────────────────────


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def reports_catalog_view(request: Request) -> Response:
    return Response(reports.catalog_json())


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def report_view(request: Request, kind: str) -> Response:
    return Response(reports.run(request, kind).payload())


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def report_export_view(request: Request, kind: str):
    report = reports.run(request, kind)
    return exports.file_response(request, report, request.query_params.get("fmt"))


# ─────────────────────────── categories, settings, activity ───────────────────────────


def _category_counts() -> dict:
    from ..models import Vehicle

    return dict(Vehicle.objects.order_by().values_list("category_id").annotate(n=Count("id")))


@api_view(["GET", "POST"])
@require_hr_or_vehicle_portal
@_answer
def categories_view(request: Request) -> Response:
    from ..models import VehicleCategory

    if request.method == "POST":
        c = services.create_category(request, _data(request))
        return Response(serializers.category_json(c, 0), status=201)
    qs = VehicleCategory.objects.all()
    if (request.query_params.get("active") or "").lower() in ("1", "true", "yes"):
        qs = qs.filter(is_active=True)
    counts = _category_counts()
    return Response([serializers.category_json(c, counts.get(c.pk, 0)) for c in qs])


@api_view(["GET", "PATCH"])
@require_hr_or_vehicle_portal
@_answer
def category_view(request: Request, pk: int) -> Response:
    from ..models import VehicleCategory

    if request.method == "PATCH":
        c = services.update_category(request, pk, _data(request))
    else:
        c = VehicleCategory.objects.filter(pk=pk).first()
        if c is None:
            raise records.not_found("Category")
    return Response(serializers.category_json(c, _category_counts().get(c.pk, 0)))


@api_view(["GET", "PUT"])
@require_hr_or_vehicle_portal
@_answer
def settings_view(request: Request) -> Response:
    from ..models import VehicleCategory, VehicleSettings

    if request.method == "PUT":
        services.update_settings(request, _data(request))
    return Response(serializers.settings_json(VehicleSettings.read(), VehicleCategory.objects.all()))


@api_view(["GET"])
@require_hr_or_vehicle_portal
@_answer
def activity_view(request: Request) -> Response:
    """GET activity?vehicleId=&event=&refType=&refId=&page=&pageSize=: the module's history, newest first. A login for
    one unit sees its unit's vehicles' lines only."""
    from ..models import VehicleActivity

    qs = VehicleActivity.objects.select_related("vehicle")
    if records.scope(request) is not None:
        qs = qs.filter(vehicle__branch_id=records.scope(request))
    vehicle_id = records.query_int(request, "vehicleId")
    if vehicle_id:
        qs = qs.filter(vehicle_id=vehicle_id)
    for key, attr in (("event", "event"), ("refType", "ref_type")):
        value = (request.query_params.get(key) or "").strip()
        if value:
            qs = qs.filter(**{attr: value})
    ref_id = records.query_int(request, "refId")
    if ref_id:
        qs = qs.filter(ref_id=ref_id)
    qs = qs.order_by("-created_at", "-id")
    page, size = records.page_args(request)
    total = qs.count()
    rows = qs[(page - 1) * size : page * size]
    return Response({"items": [serializers.activity_json(a) for a in rows], "total": total, "page": page,
                     "pageSize": size})  # fmt: skip
