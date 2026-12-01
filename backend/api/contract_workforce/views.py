"""Employees -> Contractor Employees: the HR API (permission key employees.contract, API prefix contract-workforce; GET needs
View, every change needs Edit, enforced by permission_middleware). Everything is branch scoped by unit: a login tied to a
unit sees and changes only that unit's workers, and the contractors that supply it (or no unit in particular).

    GET            contract-workforce/summary?date=&unitId=          the day's headcount (Overview)
    GET            contract-workforce/lookups                        contractors, units, devices, work types for the pickers
    GET            contract-workforce/devices                        the devices a worker can be enrolled on
    GET | POST     contract-workforce/contractors                    list (q, status, unitId) | create
    GET | PATCH    contract-workforce/contractors/<id>               one | change
    DELETE         contract-workforce/contractors/<id>               deactivate (kept, with its workers)
    GET | POST     contract-workforce/workers                        list (q, contractorId, unitId, status, enrolled, today,
                                                                     page, pageSize) | create (the system gives the code
                                                                     and the device user id)
    GET | PATCH    contract-workforce/workers/<id>                   one (with recent punches) | change
    POST           contract-workforce/workers/<id>/leave             {leftOn}
    POST           contract-workforce/workers/<id>/enrol             {deviceId | null, enrolled}
    GET            contract-workforce/workers/<id>/presence?month=   the month's days
    GET            contract-workforce/presence?date=&unitId=&contractorId=&status=&q=   the day's list + counts
    GET            contract-workforce/export?date=&...               the same as an Excel file

JSON is camelCase; a refusal is {"error": "<sentence>", "code": "<code>"}. Every change is audited (module
contract_workforce); an ID proof number is never returned or audited in full (masked to its last 4 characters).
"""

from __future__ import annotations

import calendar
import io
import re
from datetime import date

from django.db import transaction
from django.db.models import Count, Exists, OuterRef, Q
from django.http import HttpResponse
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from ..audit_utils import log_action
from ..auth import get_hr_display_name, require_hr
from ..branch_scope import get_branch_scope
from ..clock import FACTORY_TZ, ist_today
from ..models import (
    BiometricDevice,
    Branch,
    ContractPresenceDay,
    ContractPunch,
    Contractor,
    ContractWorker,
    ContractWorkerDevice,
)
from . import service

MODULE = "contract_workforce"
PAGE_SIZE_DEFAULT = 50
PAGE_SIZE_MAX = 200
GENDERS = ("male", "female", "other")
ID_PROOF_TYPES = ("Aadhaar", "Voter ID", "PAN", "Driving Licence", "Ration Card", "Passport", "Other")
TEXT_LIMITS = {
    "name": 120,
    "firmName": 160,
    "contactPerson": 120,
    "phone": 20,
    "email": 160,
    "gstin": 15,
    "address": 500,
    "notes": 1000,
    "workType": 60,
    "idProofType": 40,
    "idProofNumber": 40,
}
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
GSTIN_RE = re.compile(r"^[0-9]{2}[A-Z0-9]{13}$")
MONTH_RE = re.compile(r"^(\d{4})-(\d{2})$")


class Refusal(Exception):
    def __init__(self, message: str, code: str, status: int = 400):
        super().__init__(message)
        self.message, self.code, self.status = message, code, status


def _refuse(exc: Refusal) -> Response:
    return Response({"error": exc.message, "code": exc.code}, status=exc.status)


def _error(message: str, code: str, status: int = 400) -> Response:
    return Response({"error": message, "code": code}, status=status)


def _body(request: Request) -> dict:
    return request.data if isinstance(request.data, dict) else {}


def _iso(value) -> str | None:
    if value is None:
        return None
    if hasattr(value, "astimezone"):
        return value.astimezone(FACTORY_TZ).isoformat(timespec="seconds")
    return value.isoformat()


def _hms(value) -> str | None:
    return value.strftime("%H:%M:%S") if value else None


def _text(data: dict, key: str, label: str, *, required: bool = False) -> str:
    raw = data.get(key)
    if raw is None:
        raw = ""
    if not isinstance(raw, (str, int)) or isinstance(raw, bool):
        raise Refusal(f"{label} must be text.", "invalid_" + _snake(key))
    value = str(raw).strip()
    if required and not value:
        raise Refusal(f"{label} is required.", _snake(key) + "_required")
    limit = TEXT_LIMITS.get(key, 200)
    if len(value) > limit:
        raise Refusal(f"{label} can be at most {limit} characters.", "invalid_" + _snake(key))
    return value


def _snake(key: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", key).lower()


def _int(raw, label: str, code: str) -> int | None:
    if raw in (None, ""):
        return None
    if isinstance(raw, bool):
        raise Refusal(f"{label} must be a number.", code)
    try:
        return int(str(raw).strip())
    except (TypeError, ValueError):
        raise Refusal(f"{label} must be a number.", code) from None


def _date(raw, label: str, code: str) -> date | None:
    if raw in (None, ""):
        return None
    try:
        return date.fromisoformat(str(raw).strip()[:10])
    except ValueError:
        raise Refusal(f"{label} must be a date like 2026-12-01.", code) from None


def _phone(value: str) -> str:
    if value and not 6 <= len(re.sub(r"\D", "", value)) <= 15:
        raise Refusal("Enter a valid phone number.", "invalid_phone")
    if value and re.search(r"[^0-9+\-\s()]", value):
        raise Refusal("Enter a valid phone number.", "invalid_phone")
    return value


def _day_param(request: Request) -> date:
    """?date= (default today); a day that has not come yet is refused."""
    day = _date(request.query_params.get("date"), "The date", "invalid_date") or ist_today()
    if day > ist_today():
        raise Refusal("Choose today or a day before it.", "future_date")
    return day


def _audit(request, action: str, record_id, description: str, old=None, new=None) -> None:
    log_action(
        request, action, MODULE, record_id=record_id, description=description[:480], old_values=old, new_values=new
    )


# ── summary, lookups, devices ───────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def summary(request: Request) -> Response:
    try:
        day = _day_param(request)
        unit_id = _int(request.query_params.get("unitId"), "The unit", "invalid_unit")
    except Refusal as exc:
        return _refuse(exc)
    return Response(service.summary(day, branch_id=get_branch_scope(request), unit_id=unit_id))


def _devices() -> list[dict]:
    return [
        {"id": d.pk, "label": d.name, "unit": None, "isActive": d.is_active}
        for d in BiometricDevice.objects.filter(is_active=True).order_by("name", "id")
    ]


def _units(request) -> list[dict]:
    qs = Branch.objects.filter(is_active=True)
    branch_id = get_branch_scope(request)
    if branch_id is not None:
        qs = Branch.objects.filter(pk=branch_id)
    return [{"id": b.pk, "name": b.name, "code": b.code} for b in qs.order_by("name", "id")]


@api_view(["GET"])
@require_hr
def devices(request: Request) -> Response:
    return Response({"results": _devices()})


@api_view(["GET"])
@require_hr
def lookups(request: Request) -> Response:
    branch_id = get_branch_scope(request)
    contractors = service.visible_contractors(branch_id).order_by("name", "id")
    workers = ContractWorker.objects.exclude(work_type="")
    if branch_id is not None:
        workers = workers.filter(unit_id=branch_id)
    return Response(
        {
            "contractors": [{"id": c.pk, "name": c.name, "status": c.status} for c in contractors],
            "units": _units(request),
            "devices": _devices(),
            "workTypes": sorted(set(workers.values_list("work_type", flat=True)), key=str.lower),
            "idProofTypes": list(ID_PROOF_TYPES),
            "genders": list(GENDERS),
            "deviceIdStart": service.device_id_start(),
        }
    )


# ── contractors ─────────────────────────────────────────────────────────────


def _contractor_stats(contractor_ids: list[int], branch_id: int | None) -> dict[int, dict]:
    workers = ContractWorker.objects.filter(contractor_id__in=contractor_ids)
    if branch_id is not None:
        workers = workers.filter(unit_id=branch_id)
    stats = {cid: {"workerCount": 0, "activeCount": 0, "presentToday": 0} for cid in contractor_ids}
    for row in workers.values("contractor_id").annotate(
        n=Count("id"), active=Count("id", filter=Q(status=ContractWorker.STATUS_ACTIVE))
    ):
        stats[row["contractor_id"]].update(workerCount=row["n"], activeCount=row["active"])
    if contractor_ids:
        for r in service.day_rows(ist_today(), branch_id=branch_id):
            cid = r["contractor"]["id"]
            if cid in stats and r["status"] == "present":
                stats[cid]["presentToday"] += 1
    return stats


def contractor_json(c: Contractor, stats: dict | None = None) -> dict:
    units = sorted(c.units.all(), key=lambda b: (b.name or "").lower())
    out = {
        "id": c.pk,
        "name": c.name,
        "firmName": c.firm_name,
        "contactPerson": c.contact_person,
        "phone": c.phone,
        "email": c.email,
        "gstin": c.gstin,
        "address": c.address,
        "units": [{"id": b.pk, "name": b.name} for b in units],
        "unitIds": [b.pk for b in units],
        "status": c.status,
        "notes": c.notes,
        "createdBy": c.created_by,
        "createdAt": _iso(c.created_at),
        "updatedBy": c.updated_by,
        "updatedAt": _iso(c.updated_at),
    }
    out.update(stats or {"workerCount": 0, "activeCount": 0, "presentToday": 0})
    return out


def _one_contractor(request, pk: int) -> Contractor | None:
    return service.visible_contractors(get_branch_scope(request)).filter(pk=pk).prefetch_related("units").first()


def _contractor_values(data: dict, current: Contractor | None, request) -> tuple[dict, list[int] | None]:
    """The columns a create / change sets, and the unit ids (None = not sent). Refusal when something is wrong."""
    creating = current is None
    values: dict = {}
    labels = {
        "name": "The contractor name",
        "firmName": "The firm name",
        "contactPerson": "The contact person",
        "phone": "The phone number",
        "email": "The email",
        "gstin": "The GSTIN",
        "address": "The address",
        "notes": "The notes",
    }
    columns = {
        "name": "name",
        "firmName": "firm_name",
        "contactPerson": "contact_person",
        "phone": "phone",
        "email": "email",
        "gstin": "gstin",
        "address": "address",
        "notes": "notes",
    }
    for key, column in columns.items():
        if key not in data and not (creating and key == "name"):
            continue
        value = _text(data, key, labels[key], required=key == "name")
        if key == "phone":
            value = _phone(value)
        elif key == "email" and value and not EMAIL_RE.match(value):
            raise Refusal("Enter a valid email address.", "invalid_email")
        elif key == "gstin":
            value = re.sub(r"\s+", "", value).upper()
            if value and not GSTIN_RE.match(value):
                raise Refusal(
                    "A GSTIN is 15 letters and digits, starting with the 2-digit state code.", "invalid_gstin"
                )
        values[column] = value
    if "status" in data:
        status = str(data.get("status") or "").strip().lower()
        if status not in Contractor.STATUSES:
            raise Refusal("The status must be active or inactive.", "invalid_status")
        values["status"] = status
    if "name" in values:
        clash = Contractor.objects.filter(name__iexact=values["name"])
        if current is not None:
            clash = clash.exclude(pk=current.pk)
        if clash.exists():
            raise Refusal(f"A contractor named '{values['name']}' already exists.", "duplicate_name", 409)
    unit_ids = None
    if "unitIds" in data:
        raw = data.get("unitIds")
        if raw is None:
            raw = []
        if not isinstance(raw, list):
            raise Refusal("unitIds must be a list of unit ids.", "invalid_units")
        try:
            unit_ids = sorted({int(v) for v in raw if not isinstance(v, bool)})
        except (TypeError, ValueError):
            raise Refusal("unitIds must be a list of unit ids.", "invalid_units") from None
        if len(unit_ids) != Branch.objects.filter(pk__in=unit_ids).count():
            raise Refusal("A unit in the list does not exist.", "unit_not_found", 404)
    branch_id = get_branch_scope(request)
    if branch_id is not None:
        if unit_ids is not None and any(u != branch_id for u in unit_ids):
            raise Refusal("You can only choose your own unit.", "unit_out_of_scope", 403)
        keep = set(current.units.exclude(pk=branch_id).values_list("pk", flat=True)) if current else set()
        if unit_ids is None:
            unit_ids = None if current else [branch_id]
        else:
            unit_ids = sorted(keep | ({branch_id} if branch_id in unit_ids or not keep else set()))
    return values, unit_ids


def _create_contractor(request) -> Response:
    data = _body(request)
    try:
        values, unit_ids = _contractor_values(data, None, request)
    except Refusal as exc:
        return _refuse(exc)
    actor = get_hr_display_name(request)
    with transaction.atomic():
        c = Contractor.objects.create(**values, created_by=actor, updated_by=actor)
        if unit_ids:
            c.units.set(unit_ids)
    _audit(request, "create", c.pk, f"Contractor added: {c.name}", new=_audit_contractor(c))
    c = _one_contractor(request, c.pk) or c
    return Response(contractor_json(c, _contractor_stats([c.pk], get_branch_scope(request))[c.pk]), status=201)


def _audit_contractor(c: Contractor) -> dict:
    return {
        "name": c.name,
        "firmName": c.firm_name,
        "contactPerson": c.contact_person,
        "phone": c.phone,
        "email": c.email,
        "gstin": c.gstin,
        "address": c.address,
        "units": sorted(c.units.values_list("pk", flat=True)),
        "status": c.status,
        "notes": c.notes,
    }


@api_view(["GET", "POST"])
@require_hr
def contractors(request: Request) -> Response:
    if request.method == "POST":
        return _create_contractor(request)
    params = request.query_params
    branch_id = get_branch_scope(request)
    qs = service.visible_contractors(branch_id).prefetch_related("units")
    try:
        unit_id = _int(params.get("unitId"), "The unit", "invalid_unit")
    except Refusal as exc:
        return _refuse(exc)
    if unit_id is not None:
        qs = qs.filter(units__id=unit_id).distinct()
    text = (params.get("q") or params.get("search") or "").strip()
    if text:
        qs = qs.filter(
            Q(name__icontains=text)
            | Q(firm_name__icontains=text)
            | Q(contact_person__icontains=text)
            | Q(phone__icontains=text)
        )
    every = list(qs.order_by("name", "id"))
    status = (params.get("status") or "all").strip().lower()
    rows = [c for c in every if status not in Contractor.STATUSES or c.status == status]
    stats = _contractor_stats([c.pk for c in rows], branch_id)
    return Response(
        {
            "results": [contractor_json(c, stats[c.pk]) for c in rows],
            "total": len(rows),
            "counts": {
                "all": len(every),
                "active": sum(1 for c in every if c.status == Contractor.STATUS_ACTIVE),
                "inactive": sum(1 for c in every if c.status == Contractor.STATUS_INACTIVE),
            },
        }
    )


@api_view(["GET", "PATCH", "DELETE"])
@require_hr
def contractor_detail(request: Request, pk: int) -> Response:
    c = _one_contractor(request, pk)
    if c is None:
        return _error("That contractor does not exist.", "not_found", 404)
    branch_id = get_branch_scope(request)
    if request.method == "GET":
        return Response(contractor_json(c, _contractor_stats([c.pk], branch_id)[c.pk]))
    before = _audit_contractor(c)
    if request.method == "DELETE":
        if c.status != Contractor.STATUS_INACTIVE:
            c.status = Contractor.STATUS_INACTIVE
            c.updated_by = get_hr_display_name(request)
            c.save(update_fields=["status", "updated_by", "updated_at"])
            _audit(request, "update", c.pk, f"Contractor deactivated: {c.name}", old=before, new=_audit_contractor(c))
        return Response(contractor_json(c, _contractor_stats([c.pk], branch_id)[c.pk]))
    try:
        values, unit_ids = _contractor_values(_body(request), c, request)
    except Refusal as exc:
        return _refuse(exc)
    with transaction.atomic():
        for column, value in values.items():
            setattr(c, column, value)
        c.updated_by = get_hr_display_name(request)
        c.save()
        if unit_ids is not None:
            c.units.set(unit_ids)
    after = _audit_contractor(c)
    if after != before:
        changed = sorted(k for k in after if after[k] != before.get(k))
        _audit(
            request,
            "update",
            c.pk,
            f"Contractor {c.name} changed: {', '.join(changed)}",
            old={k: before[k] for k in changed},
            new={k: after[k] for k in changed},
        )
    c = _one_contractor(request, c.pk) or c
    return Response(contractor_json(c, _contractor_stats([c.pk], branch_id)[c.pk]))


# ── workers ─────────────────────────────────────────────────────────────────


def _worker_qs(request):
    qs = ContractWorker.objects.select_related("contractor", "unit")
    branch_id = get_branch_scope(request)
    return qs.filter(unit_id=branch_id) if branch_id is not None else qs


def _links(worker_ids) -> dict[int, list[ContractWorkerDevice]]:
    out: dict[int, list] = {}
    for link in ContractWorkerDevice.objects.filter(worker_id__in=list(worker_ids)).select_related("device"):
        out.setdefault(link.worker_id, []).append(link)
    return out


def _today_rows(worker_ids, today: date) -> dict[int, ContractPresenceDay]:
    return {r.worker_id: r for r in ContractPresenceDay.objects.filter(worker_id__in=list(worker_ids), date=today)}


def _link_json(link: ContractWorkerDevice) -> dict:
    return {
        "id": link.device_id,
        "name": link.device.name if link.device_id and link.device else "Any device",
        "enrolled": link.enrolled,
        "enrolledAt": _iso(link.enrolled_at),
        "enrolledBy": link.enrolled_by,
        "firstPunchAt": _iso(link.first_punch_at),
        "lastPunchAt": _iso(link.last_punch_at),
    }


def worker_json(w: ContractWorker, links: list, today_row: ContractPresenceDay | None, today: date) -> dict:
    firsts = [link.first_punch_at for link in links if link.first_punch_at]
    lasts = [link.last_punch_at for link in links if link.last_punch_at]
    if today_row is not None and today_row.status == ContractPresenceDay.STATUS_PRESENT:
        today_state = {"status": "present", "firstPunch": _hms(today_row.first_punch)}
    else:
        state = service.state_on(w, today)
        today_state = {"status": "absent" if state == "registered" else state, "firstPunch": None}
    return {
        "id": w.pk,
        "code": w.code,
        "deviceUserId": w.device_user_id,
        "name": w.name,
        "phone": w.phone,
        "gender": w.gender,
        "contractor": {"id": w.contractor_id, "name": w.contractor.name if w.contractor_id else ""},
        "unit": {"id": w.unit_id, "name": w.unit.name} if w.unit_id and w.unit else None,
        "workType": w.work_type,
        "joiningDate": _iso(w.joining_date),
        "status": w.status,
        "leftOn": _iso(w.left_on),
        "idProofType": w.id_proof_type,
        "idProofMasked": service.mask_id_proof(w.id_proof_number),
        "notes": w.notes,
        "enrolled": any(link.enrolled for link in links),
        "enrolledDevices": [_link_json(link) for link in links if link.enrolled],
        "firstPunchAt": _iso(min(firsts)) if firsts else None,
        "lastPunchAt": _iso(max(lasts)) if lasts else None,
        "today": today_state,
        "createdBy": w.created_by,
        "createdAt": _iso(w.created_at),
        "updatedBy": w.updated_by,
        "updatedAt": _iso(w.updated_at),
    }


def _worker_out(w: ContractWorker) -> dict:
    today = ist_today()
    return worker_json(w, _links([w.pk]).get(w.pk, []), _today_rows([w.pk], today).get(w.pk), today)


def _audit_worker(w: ContractWorker) -> dict:
    return {
        "name": w.name,
        "phone": w.phone,
        "gender": w.gender,
        "contractor": w.contractor_id,
        "unit": w.unit_id,
        "workType": w.work_type,
        "joiningDate": _iso(w.joining_date),
        "status": w.status,
        "leftOn": _iso(w.left_on),
        "idProofType": w.id_proof_type,
        "idProof": service.mask_id_proof(w.id_proof_number),
        "notes": w.notes,
    }


def _worker_values(data: dict, current: ContractWorker | None, request) -> dict:
    creating = current is None
    values: dict = {}
    for key, column, label in (
        ("name", "name", "The name"),
        ("phone", "phone", "The phone number"),
        ("workType", "work_type", "The work type"),
        ("idProofType", "id_proof_type", "The ID proof type"),
        ("notes", "notes", "The notes"),
    ):
        if key in data or (creating and key == "name"):
            value = _text(data, key, label, required=key == "name")
            values[column] = _phone(value) if key == "phone" else value
    if "idProofNumber" in data:
        values["id_proof_number"] = re.sub(r"\s+", "", _text(data, "idProofNumber", "The ID proof number")).upper()
    if "gender" in data:
        gender = str(data.get("gender") or "").strip().lower()
        if gender and gender not in GENDERS:
            raise Refusal("The gender must be male, female or other.", "invalid_gender")
        values["gender"] = gender
    for key in ("code", "deviceUserId"):
        if key in data and current is not None:
            sent = str(data.get(key) or "").strip()
            if sent and sent != (current.code if key == "code" else current.device_user_id):
                raise Refusal("The code and the device user ID are given by the system and cannot change.", "immutable")
    if "contractorId" in data or creating:
        cid = _int(data.get("contractorId"), "The contractor", "invalid_contractor")
        if cid is None:
            raise Refusal("Choose the contractor.", "contractor_required")
        contractor = service.visible_contractors(get_branch_scope(request)).filter(pk=cid).first()
        if contractor is None:
            raise Refusal("That contractor does not exist.", "contractor_not_found", 404)
        if contractor.status != Contractor.STATUS_ACTIVE and (creating or cid != current.contractor_id):
            raise Refusal(f"{contractor.name} is inactive: activate the contractor first.", "contractor_inactive")
        values["contractor_id"] = cid
    branch_id = get_branch_scope(request)
    if branch_id is not None:
        if "unitId" in data:
            uid = _int(data.get("unitId"), "The unit", "invalid_unit")
            if uid is not None and uid != branch_id:
                raise Refusal("You can only choose your own unit.", "unit_out_of_scope", 403)
        if creating:
            values["unit_id"] = branch_id
    elif "unitId" in data or creating:
        uid = _int(data.get("unitId"), "The unit", "invalid_unit")
        if uid is None:
            raise Refusal("Choose the unit (branch).", "unit_required")
        if not Branch.objects.filter(pk=uid).exists():
            raise Refusal("That unit does not exist.", "unit_not_found", 404)
        values["unit_id"] = uid
    if "joiningDate" in data or creating:
        joined = _date(data.get("joiningDate"), "The joining date", "invalid_joining_date")
        if joined is None:
            if not creating:
                raise Refusal("The joining date is required.", "joining_date_required")
            joined = ist_today()
        left_on = current.left_on if current is not None and current.status == ContractWorker.STATUS_LEFT else None
        if left_on and joined > left_on:
            raise Refusal("The joining date is after the leaving date.", "invalid_joining_date")
        values["joining_date"] = joined
    return values


def _device_choice(data: dict):
    """(device or None, error Response or None) from {deviceId}: null / "" / "any" = any device."""
    raw = data.get("deviceId")
    if raw in (None, "", "any"):
        return None, None
    try:
        device_id = _int(raw, "The device", "invalid_device")
    except Refusal as exc:
        return None, _refuse(exc)
    device = BiometricDevice.objects.filter(pk=device_id).first()
    if device is None:
        return None, _error("That device does not exist.", "device_not_found", 404)
    return device, None


def _set_enrolment(worker: ContractWorker, device, enrolled: bool, actor: str) -> tuple[bool, bool]:
    """(was enrolled before, changed) for the worker's link to `device` (None = any device)."""
    from django.utils import timezone

    link = ContractWorkerDevice.objects.filter(worker=worker)
    link = link.filter(device=device).first() if device is not None else link.filter(device__isnull=True).first()
    before = bool(link and link.enrolled)
    if before == enrolled:
        return before, False
    if link is None:
        link = ContractWorkerDevice(worker=worker, device=device)
    link.enrolled = enrolled
    if enrolled:
        link.enrolled_at = timezone.now()
        link.enrolled_by = actor
    link.save()
    return before, True


def _create_worker(request) -> Response:
    data = _body(request)
    try:
        values = _worker_values(data, None, request)
        enrol = data.get("enrolled")
        if enrol is not None and not isinstance(enrol, bool):
            raise Refusal("enrolled must be true or false.", "invalid_enrolled")
    except Refusal as exc:
        return _refuse(exc)
    device = None
    if enrol:
        device, refusal = _device_choice(data)
        if refusal is not None:
            return refusal
    actor = get_hr_display_name(request)
    with transaction.atomic():
        service.lock_numbering()
        code, device_user_id = service.next_identifiers()
        w = ContractWorker.objects.create(
            code=code, device_user_id=device_user_id, created_by=actor, updated_by=actor, **values
        )
        if enrol:
            _set_enrolment(w, device, True, actor)
    w = _worker_qs(request).get(pk=w.pk)
    _audit(
        request,
        "create",
        w.pk,
        f"Contract worker added: {w.code} {w.name} (device user ID {w.device_user_id}, {w.contractor.name})",
        new={"code": w.code, "deviceUserId": w.device_user_id, **_audit_worker(w)},
    )
    out = _worker_out(w)
    out["enrolMessage"] = f"Enrol this number on the device: {w.device_user_id}"
    return Response(out, status=201)


def _flag(raw) -> str:
    return str(raw or "").strip().lower()


@api_view(["GET", "POST"])
@require_hr
def workers(request: Request) -> Response:
    if request.method == "POST":
        return _create_worker(request)
    params = request.query_params
    today = ist_today()
    scoped = _worker_qs(request)
    qs = scoped
    try:
        contractor_id = _int(params.get("contractorId"), "The contractor", "invalid_contractor")
        unit_id = _int(params.get("unitId"), "The unit", "invalid_unit")
        page = _int(params.get("page"), "The page", "invalid_page") or 1
        page_size = _int(params.get("pageSize"), "The page size", "invalid_page") or PAGE_SIZE_DEFAULT
    except Refusal as exc:
        return _refuse(exc)
    page = max(1, page)
    page_size = max(1, min(PAGE_SIZE_MAX, page_size))
    if contractor_id is not None:
        qs = qs.filter(contractor_id=contractor_id)
    if unit_id is not None:
        qs = qs.filter(unit_id=unit_id)
    status = _flag(params.get("status"))
    if status in ContractWorker.STATUSES:
        qs = qs.filter(status=status)
    text = (params.get("q") or params.get("search") or "").strip()
    if text:
        qs = qs.filter(
            Q(code__icontains=text)
            | Q(device_user_id__icontains=text)
            | Q(name__icontains=text)
            | Q(phone__icontains=text)
            | Q(work_type__icontains=text)
        )
    enrolled_link = ContractWorkerDevice.objects.filter(worker_id=OuterRef("pk"), enrolled=True)
    punched_link = ContractWorkerDevice.objects.filter(worker_id=OuterRef("pk"), first_punch_at__isnull=False)
    enrolled = _flag(params.get("enrolled"))
    if enrolled in ("yes", "true", "1", "enrolled"):
        qs = qs.filter(Exists(enrolled_link))
    elif enrolled in ("no", "false", "0", "not_enrolled"):
        qs = qs.filter(~Exists(enrolled_link))
    elif enrolled in ("never_punched", "enrolled_never_punched"):
        qs = qs.filter(Exists(enrolled_link)).filter(~Exists(punched_link))
    today_filter = _flag(params.get("today"))
    present_today = ContractPresenceDay.objects.filter(
        worker_id=OuterRef("pk"), date=today, status=ContractPresenceDay.STATUS_PRESENT
    )
    if today_filter == "present":
        qs = qs.filter(Exists(present_today))
    elif today_filter == "absent":
        qs = qs.filter(service.registered_q(today)).filter(~Exists(present_today))
    elif today_filter == "not_joined":
        qs = qs.filter(joining_date__gt=today).filter(~Exists(present_today))
    elif today_filter == "left":
        qs = qs.filter(status=ContractWorker.STATUS_LEFT, left_on__lt=today).filter(~Exists(present_today))
    total = qs.count()
    page_rows = list(qs.order_by("code", "id")[(page - 1) * page_size : page * page_size])
    ids = [w.pk for w in page_rows]
    links = _links(ids)
    today_rows = _today_rows(ids, today)
    by_status = dict(scoped.values_list("status").annotate(n=Count("id")))
    return Response(
        {
            "results": [worker_json(w, links.get(w.pk, []), today_rows.get(w.pk), today) for w in page_rows],
            "total": total,
            "page": page,
            "pageSize": page_size,
            "counts": {
                "all": sum(by_status.values()),
                "active": by_status.get(ContractWorker.STATUS_ACTIVE, 0),
                "left": by_status.get(ContractWorker.STATUS_LEFT, 0),
            },
        }
    )


def _one_worker(request, pk: int) -> ContractWorker | None:
    return _worker_qs(request).filter(pk=pk).first()


@api_view(["GET", "PATCH"])
@require_hr
def worker_detail(request: Request, pk: int) -> Response:
    w = _one_worker(request, pk)
    if w is None:
        return _error("That contract worker does not exist.", "not_found", 404)
    if request.method == "GET":
        out = _worker_out(w)
        out["recentPunches"] = [
            {
                "date": _iso(p.date),
                "time": _hms(p.time),
                "source": p.source,
                "device": p.device.name if p.device_id and p.device else (p.device_serial or None),
            }
            for p in ContractPunch.objects.filter(worker=w).select_related("device").order_by("-date", "-time")[:20]
        ]
        return Response(out)
    data = _body(request)
    before = _audit_worker(w)
    try:
        values = _worker_values(data, w, request)
        status = _flag(data.get("status")) if "status" in data else None
        if status is not None and status not in ContractWorker.STATUSES:
            raise Refusal("The status must be active or left.", "invalid_status")
        left_on = None
        if status == ContractWorker.STATUS_LEFT:
            if w.status == ContractWorker.STATUS_LEFT and data.get("leftOn") in (None, ""):
                left_on = w.left_on  # the form sent back as it was: the leaving date stays
            else:
                left_on = _leaving_date(data.get("leftOn"), values.get("joining_date") or w.joining_date)
    except Refusal as exc:
        return _refuse(exc)
    for column, value in values.items():
        setattr(w, column, value)
    if status == ContractWorker.STATUS_ACTIVE:
        w.status, w.left_on = ContractWorker.STATUS_ACTIVE, None
    elif status == ContractWorker.STATUS_LEFT:
        w.status, w.left_on = ContractWorker.STATUS_LEFT, left_on
    w.updated_by = get_hr_display_name(request)
    w.save()
    service.clear_stale_absent(w)
    w = _one_worker(request, w.pk)
    after = _audit_worker(w)
    if after != before:
        changed = sorted(k for k in after if after[k] != before.get(k))
        _audit(
            request,
            "update",
            w.pk,
            f"Contract worker {w.code} {w.name} changed: {', '.join(changed)}",
            old={k: before[k] for k in changed},
            new={k: after[k] for k in changed},
        )
    return Response(_worker_out(w))


def _leaving_date(raw, joined: date | None) -> date:
    left_on = _date(raw, "The leaving date", "invalid_left_on") or ist_today()
    if left_on > ist_today():
        raise Refusal("The leaving date cannot be in the future.", "invalid_left_on")
    if joined and left_on < joined:
        raise Refusal("The leaving date is before the joining date.", "invalid_left_on")
    return left_on


@api_view(["POST"])
@require_hr
def worker_leave(request: Request, pk: int) -> Response:
    w = _one_worker(request, pk)
    if w is None:
        return _error("That contract worker does not exist.", "not_found", 404)
    try:
        left_on = _leaving_date(_body(request).get("leftOn"), w.joining_date)
    except Refusal as exc:
        return _refuse(exc)
    before = _audit_worker(w)
    w.status, w.left_on = ContractWorker.STATUS_LEFT, left_on
    w.updated_by = get_hr_display_name(request)
    w.save(update_fields=["status", "left_on", "updated_by", "updated_at"])
    service.clear_stale_absent(w)
    _audit(
        request,
        "update",
        w.pk,
        f"Contract worker {w.code} {w.name} marked as left on {left_on.isoformat()}",
        old={"status": before["status"], "leftOn": before["leftOn"]},
        new={"status": w.status, "leftOn": _iso(w.left_on)},
    )
    return Response(_worker_out(w))


@api_view(["POST"])
@require_hr
def worker_enrol(request: Request, pk: int) -> Response:
    w = _one_worker(request, pk)
    if w is None:
        return _error("That contract worker does not exist.", "not_found", 404)
    data = _body(request)
    enrolled = data.get("enrolled", True)
    if not isinstance(enrolled, bool):
        return _error("enrolled must be true or false.", "invalid_enrolled")
    device, refusal = _device_choice(data)
    if refusal is not None:
        return refusal
    before, changed = _set_enrolment(w, device, enrolled, get_hr_display_name(request))
    if changed:
        where = device.name if device is not None else "any device"
        _audit(
            request,
            "update",
            w.pk,
            f"Contract worker {w.code} {w.name} {'enrolled on' if enrolled else 'no longer enrolled on'} {where} "
            f"(device user ID {w.device_user_id})",
            old={"device": device.pk if device else None, "enrolled": before},
            new={"device": device.pk if device else None, "enrolled": enrolled},
        )
    return Response(_worker_out(w))


@api_view(["GET"])
@require_hr
def worker_presence(request: Request, pk: int) -> Response:
    w = _one_worker(request, pk)
    if w is None:
        return _error("That contract worker does not exist.", "not_found", 404)
    today = ist_today()
    raw = (request.query_params.get("month") or "").strip() or f"{today.year:04d}-{today.month:02d}"
    m = MONTH_RE.match(raw)
    if m is None or not 1 <= int(m.group(2)) <= 12 or not 2000 <= int(m.group(1)) <= 2100:
        return _error("The month must look like 2026-12.", "invalid_month")
    year, month = int(m.group(1)), int(m.group(2))
    first = date(year, month, 1)
    last = date(year, month, calendar.monthrange(year, month)[1])
    rows = {r.date: r for r in ContractPresenceDay.objects.filter(worker=w, date__gte=first, date__lte=last)}
    days = []
    for n in range(1, last.day + 1):
        d = date(year, month, n)
        rec = rows.get(d)
        if rec is not None and rec.status == ContractPresenceDay.STATUS_PRESENT:
            status = "present"
        elif d > today:
            status = "upcoming"
        else:
            state = service.state_on(w, d)
            status = "absent" if state == "registered" else state
        present = status == "present"
        days.append(
            {
                "date": d.isoformat(),
                "status": status,
                "firstPunch": _hms(rec.first_punch) if present else None,
                "lastPunch": _hms(rec.last_punch) if present else None,
                "punchCount": rec.punch_count if present else 0,
            }
        )
    return Response(
        {
            "workerId": w.pk,
            "month": f"{year:04d}-{month:02d}",
            "days": days,
            "totals": {
                "present": sum(1 for d in days if d["status"] == "present"),
                "absent": sum(1 for d in days if d["status"] == "absent"),
            },
        }
    )


# ── the day's presence ──────────────────────────────────────────────────────


def _presence(request) -> tuple[date, dict, list[dict]]:
    params = request.query_params
    day = _day_param(request)
    unit_id = _int(params.get("unitId"), "The unit", "invalid_unit")
    contractor_id = _int(params.get("contractorId"), "The contractor", "invalid_contractor")
    rows = service.day_rows(day, branch_id=get_branch_scope(request), unit_id=unit_id, contractor_id=contractor_id)
    text = (params.get("q") or params.get("search") or "").strip().lower()
    if text:
        rows = [
            r
            for r in rows
            if text in r["code"].lower() or text in r["deviceUserId"].lower() or text in r["name"].lower()
        ]
    totals = service.counts(rows)
    status = _flag(params.get("status"))
    if status in ContractPresenceDay.STATUSES:
        rows = [r for r in rows if r["status"] == status]
    return day, totals, rows


def _presence_row(r: dict) -> dict:
    out = {k: v for k, v in r.items() if k not in ("enrolled", "punchedEver")}
    return out | {"workerId": r["id"], "enrolled": r["enrolled"]}


@api_view(["GET"])
@require_hr
def presence(request: Request) -> Response:
    try:
        day, totals, rows = _presence(request)
    except Refusal as exc:
        return _refuse(exc)
    return Response({"date": day.isoformat(), "counts": totals, "results": [_presence_row(r) for r in rows]})


@api_view(["GET"])
@require_hr
def export(request: Request) -> HttpResponse:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    try:
        day, totals, rows = _presence(request)
    except Refusal as exc:
        return _refuse(exc)
    wb = Workbook()
    ws = wb.active
    ws.title = "Presence"
    ws.append([f"Contract workers - presence on {day.strftime('%d %b %Y')}"])
    ws.append([f"Registered {totals['registered']}, present {totals['present']}, absent {totals['absent']}"])
    ws.append([])
    headers = [
        "Code",
        "Device user ID",
        "Name",
        "Contractor",
        "Unit",
        "Work type",
        "Status",
        "First punch",
        "Last punch",
        "Punches",
    ]
    ws.append(headers)
    fill = PatternFill("solid", fgColor="006496")
    for cell in ws[4]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = fill
        cell.alignment = Alignment(horizontal="left", vertical="center")
    ws["A1"].font = Font(bold=True, size=13)
    for r in rows:
        ws.append(
            [
                r["code"],
                r["deviceUserId"],
                r["name"],
                r["contractor"]["name"],
                r["unit"]["name"],
                r["workType"],
                "Present" if r["status"] == "present" else "Absent",
                r["firstPunch"] or "",
                r["lastPunch"] or "",
                r["punchCount"],
            ]
        )
    for col, width in zip("ABCDEFGHIJ", (11, 15, 28, 24, 18, 18, 10, 12, 12, 9)):
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "A5"
    buf = io.BytesIO()
    wb.save(buf)
    response = HttpResponse(
        buf.getvalue(), content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    response["Content-Disposition"] = f'attachment; filename="contract-presence-{day.isoformat()}.xlsx"'
    _audit(request, "export", None, f"Exported contract worker presence of {day.isoformat()} ({len(rows)} rows)")
    return response
