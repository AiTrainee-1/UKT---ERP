"""GET vehicles/dashboard: the live board - count tiles, one card per vehicle, today's timeline, the two small charts and
the alerts (documents, driving licences, service due). Read-only; a handful of queries whatever the fleet size."""

from __future__ import annotations

from datetime import timedelta

from django.db.models import Q

from . import constants as C
from . import records, serializers

# the order cards come in: what needs attention first
CARD_ORDER = {"overdue": 0, "in_use": 1, "available": 2, "permanent": 3, "service": 4, "inactive": 5, "retired": 6}


def filtered_vehicles(request, *, with_status_filter: bool = False):
    """The vehicles of the login's unit after the page's filters: q, categoryId, branchId."""
    qs = records.vehicles_qs(request)
    category = records.query_int(request, "categoryId")
    branch = records.query_int(request, "branchId")
    if category:
        qs = qs.filter(category_id=category)
    if branch:
        qs = qs.filter(branch_id=branch)
    q = (request.query_params.get("q") or "").strip()
    if q:
        key = "".join(ch for ch in q.upper() if ch.isalnum())
        match = Q(name__icontains=q) | Q(make__icontains=q) | Q(model__icontains=q) | Q(registration_no__icontains=q)
        if key:
            match |= Q(registration_key__icontains=key)
        qs = qs.filter(match)
    return qs.order_by("registration_no", "id")


def wanted_statuses(request) -> list[str]:
    wanted = [s.strip().lower() for s in (request.query_params.get("status") or "").split(",") if s.strip()]
    bad = [s for s in wanted if s not in C.AVAILABILITY]
    if bad:
        raise records.VehicleError(f"Unknown status '{bad[0]}'.", "invalid")
    return wanted


def _bar_end(t, at):
    """Where a trip's bar on the timeline ends: its actual return; when it is out past its expected return, now."""
    if t.actual_return_at is not None:
        return t.actual_return_at
    if t.start_at <= at and t.expected_return_at < at:
        return at
    return t.expected_return_at


def _urgency(alert: dict):
    """Alerts sorted most urgent first: by days left, a km alert by its km left (100 km ~ a day)."""
    if alert.get("daysLeft") is not None:
        return alert["daysLeft"]
    return (alert.get("kmLeft") or 0) // 100


def snapshot_links(snap: records.Snapshot) -> dict:
    ids = {a.employee_id for a in snap.permanent.values()}
    for trips in snap.open_trips.values():
        ids.update(t.employee_id for t in trips)
    return serializers.employee_links(ids)


def build(request) -> dict:
    from ..models import VehicleSettings, VehicleTrip

    settings = VehicleSettings.read()
    at = records.now()
    today = records.today()
    day = records.parse_day(request.query_params.get("date"), "Date") or today
    statuses = wanted_statuses(request)
    vehicles = list(filtered_vehicles(request))
    ids = [v.pk for v in vehicles]
    snap = records.snapshot(ids, at, settings.overdue_grace_minutes)
    links = snapshot_links(snap)
    status_of = {v.pk: records.availability(v, snap) for v in vehicles}

    # ── tiles ──
    counts = {s: 0 for s in C.AVAILABILITY}
    for s in status_of.values():
        counts[s] += 1
    lo, hi = records.day_bounds(day)
    day_trips = list(
        VehicleTrip.objects.filter(vehicle_id__in=ids, start_at__lt=hi)
        .exclude(status="cancelled")
        .filter(Q(actual_return_at__gt=lo) | Q(actual_return_at__isnull=True, expected_return_at__gt=lo))
        .select_related("employee", "employee__department", "driver")
        .defer("employee__photo_url")
        .order_by("start_at", "id")
    )
    # an overdue trip still out is on the board until it comes back, whatever its expected return said
    seen = {t.pk for t in day_trips}
    if day == today:
        for trips in snap.open_trips.values():
            for t in trips:
                if t.pk not in seen and t.start_at < hi:
                    day_trips.append(t)
                    seen.add(t.pk)
    if day == today:
        booked = {t.vehicle_id for t in day_trips if records.trip_is_open(t)}
    else:
        booked = {t.vehicle_id for t in day_trips}
    links.update(serializers.employee_links({t.employee_id for t in day_trips} - set(links)))
    tiles = {
        "total": len(vehicles),
        "available": counts["available"],
        "inUse": counts["in_use"] + counts["overdue"],
        "permanent": counts["permanent"],
        "temporaryToday": len(booked),
        "service": counts["service"],
        "retired": counts["retired"] + counts["inactive"],
        "inactive": counts["inactive"],
        "overdue": counts["overdue"],
    }

    # ── cards ──
    shown = [v for v in vehicles if not statuses or status_of[v.pk] in statuses]
    shown.sort(key=lambda v: (CARD_ORDER.get(status_of[v.pk], 9), v.registration_no))
    cards = [serializers.vehicle_card(v, snap, settings, links, today) for v in shown]

    # ── today's timeline ──
    by_vehicle: dict[int, list] = {}
    for t in day_trips:
        by_vehicle.setdefault(t.vehicle_id, []).append(t)
    timeline = []
    for v in vehicles:
        trips = by_vehicle.get(v.pk)
        if not trips:
            continue
        timeline.append(
            {
                "vehicleId": v.pk,
                "registrationNo": v.registration_no,
                "name": v.name,
                "category": serializers.category_mini(v.category),
                "status": status_of[v.pk],
                "trips": [
                    {
                        "id": t.pk,
                        "startAt": records.iso(t.start_at),
                        "end": records.iso(_bar_end(t, at)),
                        "expectedReturnAt": records.iso(t.expected_return_at),
                        "actualReturnAt": records.iso(t.actual_return_at),
                        "employee": serializers.person(t.employee, links, t.employee_name),
                        "driver": serializers.driver_mini(t.driver),
                        "purpose": t.purpose,
                        "status": records.trip_status(t, at, snap.grace),
                        "colour": C.TRIP_STATUS_COLOUR[records.trip_status(t, at, snap.grace)],
                    }
                    for t in sorted(trips, key=lambda x: x.start_at)
                ],
            }
        )

    # ── charts ──
    by_status = [
        {"status": s, "label": C.AVAILABILITY_LABEL[s], "colour": C.AVAILABILITY_COLOUR[s], "count": counts[s]}
        for s in C.AVAILABILITY
    ]
    first = day - timedelta(days=6)
    week_lo, week_hi = records.day_bounds(first)[0], hi
    week = list(
        VehicleTrip.objects.filter(vehicle_id__in=ids, start_at__lt=week_hi)
        .exclude(status="cancelled")
        .filter(Q(actual_return_at__gt=week_lo) | Q(actual_return_at__isnull=True))
        .only("id", "start_at", "expected_return_at", "actual_return_at", "status")
    )
    per_day = []
    for i in range(7):
        d = first + timedelta(days=i)
        d_lo, d_hi = records.day_bounds(d)
        trips = hours = 0
        for t in week:
            if d_lo <= t.start_at < d_hi:
                trips += 1
            if t.start_at > at:
                continue
            until = t.actual_return_at or (at if t.expected_return_at < at else t.expected_return_at)
            a, b = max(t.start_at, d_lo), min(until, d_hi, at)
            if b > a:
                hours += (b - a).total_seconds() / 3600
        per_day.append({"date": d.isoformat(), "label": d.strftime("%a"), "trips": trips, "hours": round(hours, 1)})

    # ── alerts ──
    documents, service_due = [], []
    for v in vehicles:
        if v.status in C.OFF_FLEET:
            continue
        mini = {"vehicleId": v.pk, "registrationNo": v.registration_no, "vehicleName": v.name}
        for a in records.document_alerts(v, today, settings.document_alert_days):
            documents.append({**mini, **a})
        for a in records.service_alerts(
            v, today, settings.service_alert_days, settings.service_alert_km, bool(snap.open_service.get(v.pk))
        ):
            service_due.append({**mini, **a})
    licences = []
    for d in records.drivers_qs(request).filter(is_active=True, licence_expiry__isnull=False):
        a = records.licence_alert(d, today, settings.licence_alert_days)
        if a is not None:
            licences.append({"driverId": d.pk, "driverName": d.name, "licenceNo": d.licence_no, **a})
    return {
        "date": day.isoformat(),
        "generatedAt": records.iso(at),
        "graceMinutes": settings.overdue_grace_minutes,
        "counts": tiles,
        "vehicles": cards,
        "today": timeline,
        "charts": {"byStatus": by_status, "tripsPerDay": per_day},
        "alerts": {
            "documents": sorted(documents, key=_urgency),
            "licences": sorted(licences, key=_urgency),
            "serviceDue": sorted(service_due, key=_urgency),
        },
    }
