"""The JSON of the Company Vehicle pages (api-database-reference.md "Company Vehicle" has every shape). Hand-built camelCase
dicts, like the rest of the HRMS."""

from __future__ import annotations

from ..employee_photo import photo_links
from ..unit_labels import unit_label
from . import constants as C
from . import files, records

iso = records.iso


def money(value) -> float:
    return round(float(value or 0), 2)


def employee_links(employee_ids) -> dict:
    """{employee id: photoUrl} for a page of rows, in one query that reads no photo out of the database."""
    return photo_links(employee_ids)


def person(emp, links: dict | None = None, fallback_name: str = "") -> dict | None:
    """An HRMS employee as the module shows one (None when there is none; a deleted one keeps its name)."""
    if emp is None:
        if not fallback_name:
            return None
        return {
            "id": None,
            "name": fallback_name,
            "employeeCode": None,
            "department": None,
            "phone": "",
            "photoUrl": None,
        }
    return {
        "id": emp.pk,
        "name": f"{emp.first_name} {emp.last_name}".strip(),
        "employeeCode": emp.employee_code,
        "department": emp.department.name if emp.department_id and emp.department else None,
        "phone": emp.phone or "",
        "photoUrl": (links or {}).get(emp.pk),
    }


def branch_json(b) -> dict | None:
    return {"id": b.pk, "name": b.name, "code": b.code, "unit": unit_label(b)} if b else None


def category_json(c, vehicle_count: int | None = None) -> dict | None:
    if c is None:
        return None
    out = {
        "id": c.pk,
        "name": c.name,
        "group": c.group,
        "groupLabel": C.CATEGORY_GROUP_LABEL.get(c.group, c.group),
        "icon": c.icon,
        "isActive": c.is_active,
        "sort": c.sort,
        "serviceIntervalDays": c.service_interval_days,
        "serviceIntervalKm": c.service_interval_km,
    }
    if vehicle_count is not None:
        out["vehicleCount"] = vehicle_count
    return out


def category_mini(c) -> dict | None:
    return {"id": c.pk, "name": c.name, "group": c.group, "icon": c.icon} if c else None


def vehicle_mini(v) -> dict | None:
    if v is None:
        return None
    return {
        "id": v.pk,
        "registrationNo": v.registration_no,
        "name": v.name,
        "category": category_mini(v.category) if v.category_id else None,
        "status": v.status,
        "branchId": v.branch_id,
    }


def driver_mini(d, fallback_name: str = "") -> dict | None:
    if d is None:
        return {"id": None, "name": fallback_name, "phone": ""} if fallback_name else None
    return {
        "id": d.pk,
        "name": d.name,
        "phone": d.phone,
        "employeeId": d.employee_id,
        "licenceNo": d.licence_no,
        "licenceExpiry": iso(d.licence_expiry),
        "photoUrl": files.photo_url("driver", d),
    }


# ─────────────────────────── trips ───────────────────────────


def trip_json(t, at, grace: int, links: dict | None = None, *, with_vehicle: bool = True) -> dict:
    status = records.trip_status(t, at, grace)
    end = t.actual_return_at or t.expected_return_at
    distance = None
    if t.start_odometer is not None and t.end_odometer is not None and t.end_odometer >= t.start_odometer:
        distance = t.end_odometer - t.start_odometer
    out = {
        "id": t.pk,
        "vehicleId": t.vehicle_id,
        "employee": person(t.employee, links, t.employee_name),
        "driver": driver_mini(t.driver),
        "startAt": iso(t.start_at),
        "expectedReturnAt": iso(t.expected_return_at),
        "actualReturnAt": iso(t.actual_return_at),
        "end": iso(end),
        "status": status,
        "statusLabel": C.TRIP_STATUS_LABEL[status],
        "colour": C.TRIP_STATUS_COLOUR[status],
        "overdueMinutes": records.overdue_minutes(t, at, grace),
        "durationMinutes": max(0, int((end - t.start_at).total_seconds() // 60)),
        "purpose": t.purpose,
        "destination": t.destination,
        "startOdometer": t.start_odometer,
        "endOdometer": t.end_odometer,
        "distanceKm": distance,
        "notes": t.notes,
        "returnRemarks": t.return_remarks,
        "holderReleased": t.holder_released,
        "createdBy": t.created_by,
        "createdAt": iso(t.created_at),
        "updatedBy": t.updated_by,
        "updatedAt": iso(t.updated_at),
        "returnedBy": t.returned_by,
        "returnedAt": iso(t.returned_at),
        "cancelledBy": t.cancelled_by,
        "cancelledAt": iso(t.cancelled_at),
        "cancelReason": t.cancel_reason,
    }
    if with_vehicle:
        out["vehicle"] = vehicle_mini(t.vehicle)
    return out


def trip_brief(t, at, grace: int, links: dict | None = None) -> dict | None:
    """A trip on a card: who, when, why, how late."""
    if t is None:
        return None
    return {
        "id": t.pk,
        "employee": person(t.employee, links, t.employee_name),
        "driver": driver_mini(t.driver),
        "startAt": iso(t.start_at),
        "expectedReturnAt": iso(t.expected_return_at),
        "purpose": t.purpose,
        "destination": t.destination,
        "status": records.trip_status(t, at, grace),
        "overdueMinutes": records.overdue_minutes(t, at, grace),
    }


# ─────────────────────────── permanent assignments ───────────────────────────


def permanent_json(a, links: dict | None = None, *, with_vehicle: bool = False) -> dict:
    out = {
        "id": a.pk,
        "vehicleId": a.vehicle_id,
        "employee": person(a.employee, links, a.employee_name),
        "driver": driver_mini(a.driver, a.driver_name),
        "fromDate": iso(a.from_date),
        "toDate": iso(a.to_date),
        "isCurrent": a.to_date is None,
        "reason": a.reason,
        "assignedBy": a.assigned_by,
        "assignedAt": iso(a.assigned_at),
        "endedBy": a.ended_by,
        "endedAt": iso(a.ended_at),
        "endReason": a.end_reason,
    }
    if with_vehicle:
        out["vehicle"] = vehicle_mini(a.vehicle)
    return out


def permanent_brief(a, links: dict | None = None) -> dict | None:
    if a is None:
        return None
    return {
        "id": a.pk,
        "employee": person(a.employee, links, a.employee_name),
        "driver": driver_mini(a.driver, a.driver_name),
        "since": iso(a.from_date),
        "reason": a.reason,
    }


# ─────────────────────────── service ───────────────────────────


def service_json(r, on=None, *, with_vehicle: bool = True) -> dict:
    on = on or records.today()
    out = {
        "id": r.pk,
        "vehicleId": r.vehicle_id,
        "type": r.service_type,
        "typeLabel": C.SERVICE_TYPE_LABEL.get(r.service_type, r.service_type),
        "reason": r.reason,
        "providerName": r.provider_name,
        "providerPhone": r.provider_phone,
        "startDate": iso(r.start_date),
        "expectedCompletion": iso(r.expected_completion),
        "actualCompletion": iso(r.actual_completion),
        "odometer": r.odometer,
        "costParts": money(r.cost_parts),
        "costLabour": money(r.cost_labour),
        "costTotal": money(r.cost_total),
        "invoiceUrl": f"/api/vehicles/service/{r.pk}/invoice" if r.invoice else None,
        "invoiceName": r.invoice_name if r.invoice else "",
        "notes": r.notes,
        "status": r.status,
        "statusLabel": C.SERVICE_STATUS_LABEL.get(r.status, r.status),
        "isOverdue": bool(r.status == "open" and r.expected_completion and r.expected_completion < on),
        "createdBy": r.created_by,
        "createdAt": iso(r.created_at),
        "updatedBy": r.updated_by,
        "updatedAt": iso(r.updated_at),
        "completedBy": r.completed_by,
        "completedAt": iso(r.completed_at),
        "cancelledBy": r.cancelled_by,
        "cancelledAt": iso(r.cancelled_at),
        "cancelReason": r.cancel_reason,
    }
    if with_vehicle:
        out["vehicle"] = vehicle_mini(r.vehicle)
    return out


# ─────────────────────────── vehicles ───────────────────────────


def availability_json(v, snap: records.Snapshot) -> dict:
    status = records.availability(v, snap)
    return {
        "status": status,
        "statusLabel": C.AVAILABILITY_LABEL[status],
        "colour": C.AVAILABILITY_COLOUR[status],
    }


def vehicle_json(v, snap: records.Snapshot, settings, links: dict | None = None, on=None) -> dict:
    """A vehicle: every field, its availability now, its holder / current trip and its alerts."""
    on = on or records.today()
    has_open = bool(snap.open_service.get(v.pk))
    alerts = []
    if v.status not in C.OFF_FLEET:
        alerts = records.document_alerts(v, on, settings.document_alert_days) + records.service_alerts(
            v, on, settings.service_alert_days, settings.service_alert_km, has_open
        )
    open_service = snap.open_service.get(v.pk) or []
    return {
        "id": v.pk,
        "registrationNo": v.registration_no,
        "name": v.name,
        "make": v.make,
        "model": v.model,
        "category": category_json(v.category),
        "photoUrl": files.photo_url("vehicle", v),
        "year": v.year,
        "fuelType": v.fuel_type,
        "fuelTypeLabel": C.FUEL_TYPE_LABEL.get(v.fuel_type, v.fuel_type),
        "colour": v.colour,
        "seatingCapacity": v.seating_capacity,
        "loadCapacity": v.load_capacity,
        "chassisNo": v.chassis_no,
        "engineNo": v.engine_no,
        "branch": branch_json(v.branch) if v.branch_id else None,
        "notes": v.notes,
        "insuranceExpiry": iso(v.insurance_expiry),
        "fitnessExpiry": iso(v.fitness_expiry),
        "pollutionExpiry": iso(v.pollution_expiry),
        "permitExpiry": iso(v.permit_expiry),
        "roadTaxExpiry": iso(v.road_tax_expiry),
        "currentOdometer": v.current_odometer,
        "lastServiceOn": iso(v.last_service_on),
        "lastServiceOdometer": v.last_service_odometer,
        "serviceDue": records.service_due(v, on),
        "status": v.status,
        "statusLabel": C.VEHICLE_STATUS_LABEL.get(v.status, v.status),
        "statusReason": v.status_reason,
        "statusChangedAt": iso(v.status_changed_at),
        "statusChangedBy": v.status_changed_by,
        "isReadOnly": v.status == "retired",
        "availability": availability_json(v, snap),
        "permanent": permanent_brief(snap.permanent.get(v.pk), links),
        "currentTrip": trip_brief(snap.current_trip(v.pk), snap.at, snap.grace, links),
        "nextTrip": trip_brief(snap.next_trip(v.pk), snap.at, snap.grace, links),
        "openService": _open_service(open_service[0]) if open_service else None,
        "alerts": alerts,
        "createdBy": v.created_by,
        "createdAt": iso(v.created_at),
        "updatedBy": v.updated_by,
        "updatedAt": iso(v.updated_at),
    }


def _open_service(r) -> dict:
    return {
        "id": r.pk,
        "type": r.service_type,
        "typeLabel": C.SERVICE_TYPE_LABEL.get(r.service_type, r.service_type),
        "reason": r.reason,
        "startDate": iso(r.start_date),
        "expectedCompletion": iso(r.expected_completion),
    }


def vehicle_card(v, snap: records.Snapshot, settings, links: dict | None = None, on=None) -> dict:
    """A dashboard card (the shape the spec names)."""
    on = on or records.today()
    av = availability_json(v, snap)
    open_service = snap.open_service.get(v.pk) or []
    alerts = []
    if v.status not in C.OFF_FLEET:
        alerts = records.document_alerts(v, on, settings.document_alert_days) + records.service_alerts(
            v, on, settings.service_alert_days, settings.service_alert_km, bool(open_service)
        )
    current = snap.current_trip(v.pk)
    return {
        "id": v.pk,
        "registrationNo": v.registration_no,
        "name": v.name,
        "make": v.make,
        "model": v.model,
        "vehicleColour": v.colour,
        "category": category_mini(v.category),
        "branch": branch_json(v.branch) if v.branch_id else None,
        "photoUrl": files.photo_url("vehicle", v),
        "status": av["status"],
        "statusLabel": av["statusLabel"],
        "colour": av["colour"],
        "operationalStatus": v.status,
        "permanent": permanent_brief(snap.permanent.get(v.pk), links),
        "currentTrip": trip_brief(current, snap.at, snap.grace, links),
        "nextTrip": trip_brief(snap.next_trip(v.pk), snap.at, snap.grace, links),
        "openService": _open_service(open_service[0]) if open_service else None,
        "alerts": alerts,
    }


# ─────────────────────────── drivers ───────────────────────────


def driver_json(d, settings, links: dict | None = None, on=None) -> dict:
    on = on or records.today()
    left = records.days_left(d.licence_expiry, on)
    return {
        "id": d.pk,
        "employee": person(d.employee, links) if d.employee_id else None,
        "isExternal": d.employee_id is None,
        "name": d.name,
        "phone": d.phone,
        "licenceNo": d.licence_no,
        "licenceClass": d.licence_class,
        "licenceExpiry": iso(d.licence_expiry),
        "licenceDaysLeft": left,
        "licenceStatus": records.licence_status(d.licence_expiry, on, settings.licence_alert_days),
        "photoUrl": files.photo_url("driver", d),
        "branch": branch_json(d.branch) if d.branch_id else None,
        "isActive": d.is_active,
        "notes": d.notes,
        "createdBy": d.created_by,
        "createdAt": iso(d.created_at),
        "updatedBy": d.updated_by,
        "updatedAt": iso(d.updated_at),
    }


# ─────────────────────────── activity, settings ───────────────────────────


def activity_json(a) -> dict:
    return {
        "id": a.pk,
        "vehicleId": a.vehicle_id,
        "registrationNo": a.vehicle.registration_no if a.vehicle_id and a.vehicle else None,
        "event": a.event,
        "title": a.title,
        "detail": a.detail,
        "actor": a.actor,
        "data": a.data or {},
        "refType": a.ref_type,
        "refId": a.ref_id,
        "createdAt": iso(a.created_at),
    }


def settings_json(s, categories) -> dict:
    return {
        "maxTripHours": s.max_trip_hours,
        "overdueGraceMinutes": s.overdue_grace_minutes,
        "requirePurpose": s.require_purpose,
        "allowTempOnPermanent": s.allow_temp_on_permanent,
        "oneActivePerEmployee": s.one_active_per_employee,
        "bookingDaysAhead": s.booking_days_ahead,
        "documentAlertDays": s.document_alert_days,
        "licenceAlertDays": s.licence_alert_days,
        "serviceAlertDays": s.service_alert_days,
        "serviceAlertKm": s.service_alert_km,
        "notifyOverdueEmail": s.notify_overdue_email,
        "notifyEmails": list(s.notify_emails or []),
        "serviceIntervals": [
            {
                "categoryId": c.pk,
                "categoryName": c.name,
                "isActive": c.is_active,
                "days": c.service_interval_days,
                "km": c.service_interval_km,
            }
            for c in categories
        ],
        "updatedBy": s.updated_by,
        "updatedAt": iso(s.updated_at) if s.pk and s.updated_at else None,
    }
