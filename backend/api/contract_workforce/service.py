"""The rules of Contractor Employees: who counts on a day, the headcount, device ids and codes, the nightly absent rows.

Who counts on a day D ("registered" that day): joined on or before D (no joining date = always) and not left before D
(left_on is the last working day). A registered worker is PRESENT on D when any punch of theirs was recorded that day (a
ContractPresenceDay with status present, written as the punch arrives) and ABSENT otherwise. Today's absent is worked out
live; the days that are over get an absent row from the nightly job (write_absent_days), so a past day keeps the unit and
contractor the worker had then. Headcount by unit / contractor uses that snapshot when the day has a row.

Device user ids are the system's: the next number of its own range (CONTRACT_WORKER_DEVICE_ID_START, 900001 by default),
skipping every number already used as an Employee code, an employee's biometric device id, a user id read from a device
(Device Control) or an id that punched with no employee (Skipped). HR enrols that number on the device.
"""

from __future__ import annotations

import os
import re
from datetime import date, timedelta

from django.conf import settings
from django.db import connection
from django.db.models import Q
from django.utils import timezone

from ..clock import FACTORY_TZ, ist_today

DEFAULT_DEVICE_ID_START = 900001
CODE_PREFIX = "CW-"
CODE_RE = re.compile(r"^CW-(\d+)$")
ADVISORY_LOCK_KEY = 71400412  # one worker is numbered at a time, across web workers
ABSENT_CATCH_UP_DAYS = 7

NO_UNIT = {"id": None, "name": "No unit"}


def device_id_start() -> int:
    """The first number of the contract workers' device id range: settings / env CONTRACT_WORKER_DEVICE_ID_START."""
    raw = getattr(settings, "CONTRACT_WORKER_DEVICE_ID_START", None) or os.environ.get(
        "CONTRACT_WORKER_DEVICE_ID_START"
    )
    try:
        value = int(str(raw).strip()) if raw not in (None, "") else DEFAULT_DEVICE_ID_START
    except (TypeError, ValueError):
        value = DEFAULT_DEVICE_ID_START
    return value if value > 0 else DEFAULT_DEVICE_ID_START


# ── who counts on a day ─────────────────────────────────────────────────────


def registered_q(day: date, prefix: str = "") -> Q:
    """The workers who count on `day`: joined by then and not left before it."""
    p = prefix
    joined = Q(**{f"{p}joining_date__isnull": True}) | Q(**{f"{p}joining_date__lte": day})
    staying = Q(**{f"{p}status": "active"}) | Q(**{f"{p}status": "left", f"{p}left_on__gte": day})
    return joined & staying


def state_on(worker, day: date) -> str:
    """'not_joined' | 'left' | 'registered' for one worker on one day (the same rule as registered_q)."""
    if worker.joining_date and day < worker.joining_date:
        return "not_joined"
    if worker.status == "left" and (worker.left_on is None or day > worker.left_on):
        return "left"
    return "registered"


# ── device ids and codes ────────────────────────────────────────────────────


def taken_device_ids() -> set[str]:
    """Every id a new contract worker must not get: employee codes, employees' biometric device ids, user ids read from
    the devices, ids that punched with no employee, and the contract workers' own."""
    from ..models import BiometricDeviceUser, ContractWorker, Employee, UnmatchedPunch

    taken: set[str] = set()
    for qs in (
        Employee.objects.values_list("employee_code", flat=True),
        Employee.objects.exclude(biometric_device_id__isnull=True).values_list("biometric_device_id", flat=True),
        BiometricDeviceUser.objects.values_list("user_id", flat=True).distinct(),
        UnmatchedPunch.objects.values_list("device_user_id", flat=True),
        ContractWorker.objects.values_list("device_user_id", flat=True),
    ):
        taken.update(str(v).strip() for v in qs if v is not None)
    return taken


def lock_numbering() -> None:
    """Serialise numbering for the rest of the current transaction (call inside transaction.atomic)."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [ADVISORY_LOCK_KEY])


def next_identifiers() -> tuple[str, str]:
    """(the next code CW-0001.., the next free device user id). Call under lock_numbering()."""
    from ..models import ContractWorker

    max_code = 0
    max_device = 0
    for code, device_user_id in ContractWorker.objects.values_list("code", "device_user_id"):
        m = CODE_RE.match(code or "")
        if m:
            max_code = max(max_code, int(m.group(1)))
        if (device_user_id or "").isdigit():
            max_device = max(max_device, int(device_user_id))
    candidate = max(device_id_start(), max_device + 1)
    taken = taken_device_ids()
    while str(candidate) in taken:
        candidate += 1
    return f"{CODE_PREFIX}{max_code + 1:04d}", str(candidate)


def employee_code_conflict(code, cache: dict | None = None) -> str | None:
    """Why `code` cannot be an Employee code (None = it can): it is a contract worker's device user id, so every device
    punch under it is that worker's. `cache` (a dict kept by a bulk upload) holds the ids after the first look."""
    from ..models import ContractWorker

    code = str(code or "").strip()
    if not code:
        return None
    if cache is not None:
        if "ids" not in cache:
            cache["ids"] = set(ContractWorker.objects.values_list("device_user_id", flat=True))
        clash = code in cache["ids"]
    else:
        clash = ContractWorker.objects.filter(device_user_id=code).exists()
    if not clash:
        return None
    return (
        f"Employee code '{code}' is a contract worker's device user ID (Employees -> Contractor Employees): "
        "choose another code"
    )


def mask_id_proof(number: str) -> str:
    """The ID proof number as the API shows it: everything but the last 4 characters hidden."""
    value = re.sub(r"\s+", "", str(number or ""))
    if not value:
        return ""
    if len(value) <= 4:
        return "*" * len(value)
    return "*" * min(len(value) - 4, 8) + value[-4:]


# ── enrolment ───────────────────────────────────────────────────────────────


def enrolment(worker_ids) -> dict[int, dict]:
    """{worker id: {"enrolled", "punched", "firstPunchAt", "lastPunchAt"}} from the device links (one query)."""
    from ..models import ContractWorkerDevice

    out: dict[int, dict] = {}
    for worker_id, enrolled, first, last in ContractWorkerDevice.objects.filter(
        worker_id__in=list(worker_ids)
    ).values_list("worker_id", "enrolled", "first_punch_at", "last_punch_at"):
        row = out.setdefault(
            worker_id, {"enrolled": False, "punched": False, "firstPunchAt": None, "lastPunchAt": None}
        )
        row["enrolled"] = row["enrolled"] or bool(enrolled)
        if first:
            row["punched"] = True
            row["firstPunchAt"] = min(row["firstPunchAt"], first) if row["firstPunchAt"] else first
        if last:
            row["lastPunchAt"] = max(row["lastPunchAt"], last) if row["lastPunchAt"] else last
    return out


# ── one day ─────────────────────────────────────────────────────────────────


def _hms(value) -> str | None:
    return value.strftime("%H:%M:%S") if value else None


def visible_contractors(branch_id: int | None):
    """Contractors a login of `branch_id` sees (None = every one): those supplying that unit, or tied to no unit."""
    from ..models import Contractor

    qs = Contractor.objects.all()
    if branch_id is None:
        return qs
    return qs.filter(Q(units__id=branch_id) | Q(units__isnull=True)).distinct()


def day_rows(
    day: date, *, branch_id: int | None = None, unit_id: int | None = None, contractor_id: int | None = None
) -> list[dict]:
    """One dict per worker who counts on `day`, with the unit and contractor of that day (the day's snapshot when it has a
    row, else the worker's own) and the day's status, punches and enrolment. Filters apply to that day's unit /
    contractor; `branch_id` is the caller's branch scope."""
    from ..models import Branch, ContractPresenceDay, Contractor, ContractWorker

    workers = list(
        ContractWorker.objects.filter(registered_q(day)).only(
            "id", "code", "device_user_id", "name", "work_type", "unit_id", "contractor_id", "status", "joining_date"
        )
    )
    days = {r.worker_id: r for r in ContractPresenceDay.objects.filter(date=day, worker_id__in=[w.pk for w in workers])}
    flags = enrolment(w.pk for w in workers)
    units = dict(Branch.objects.values_list("id", "name"))
    contractors = dict(Contractor.objects.values_list("id", "name"))
    out = []
    for w in workers:
        rec = days.get(w.pk)
        w_unit = (rec.unit_id if rec is not None and rec.unit_id else None) or w.unit_id
        w_contractor = (rec.contractor_id if rec is not None and rec.contractor_id else None) or w.contractor_id
        if branch_id is not None and w_unit != branch_id:
            continue
        if unit_id is not None and w_unit != unit_id:
            continue
        if contractor_id is not None and w_contractor != contractor_id:
            continue
        present = rec is not None and rec.status == ContractPresenceDay.STATUS_PRESENT
        flag = flags.get(w.pk, {})
        out.append(
            {
                "id": w.pk,
                "code": w.code,
                "deviceUserId": w.device_user_id,
                "name": w.name,
                "workType": w.work_type,
                "unit": {"id": w_unit, "name": units.get(w_unit, "")} if w_unit else dict(NO_UNIT),
                "contractor": {"id": w_contractor, "name": contractors.get(w_contractor, "")},
                "status": "present" if present else "absent",
                "firstPunch": _hms(rec.first_punch) if present else None,
                "lastPunch": _hms(rec.last_punch) if present else None,
                "punchCount": rec.punch_count if present else 0,
                "enrolled": bool(flag.get("enrolled")),
                "punchedEver": bool(flag.get("punched")),
            }
        )
    out.sort(key=lambda r: (r["contractor"]["name"].lower(), r["name"].lower(), r["code"]))
    return out


def counts(rows: list[dict]) -> dict:
    present = sum(1 for r in rows if r["status"] == "present")
    return {"registered": len(rows), "present": present, "absent": len(rows) - present}


def summary(day: date, *, branch_id: int | None = None, unit_id: int | None = None) -> dict:
    """The headcount of one day: totals, enrolment, by contractor and by unit (the Overview tab and the ERP dataset)."""
    rows = day_rows(day, branch_id=branch_id, unit_id=unit_id)
    contractors = list(visible_contractors(branch_id).only("id", "name", "status"))
    by_contractor: dict[int, dict] = {
        c.pk: {"id": c.pk, "name": c.name, "registered": 0, "present": 0, "absent": 0}
        for c in contractors
        if c.status == "active"
    }
    by_unit: dict = {}
    for r in rows:
        c = by_contractor.setdefault(
            r["contractor"]["id"],
            {"id": r["contractor"]["id"], "name": r["contractor"]["name"], "registered": 0, "present": 0, "absent": 0},
        )
        u = by_unit.setdefault(
            r["unit"]["id"],
            {"id": r["unit"]["id"], "name": r["unit"]["name"], "registered": 0, "present": 0, "absent": 0},
        )
        for group in (c, u):
            group["registered"] += 1
            group["present" if r["status"] == "present" else "absent"] += 1
    total = counts(rows)
    return {
        "date": day.isoformat(),
        **total,
        "notEnrolled": sum(1 for r in rows if not r["enrolled"]),
        "enrolledNeverPunched": sum(1 for r in rows if r["enrolled"] and not r["punchedEver"]),
        "byContractor": sorted(by_contractor.values(), key=lambda g: (g["name"] or "").lower()),
        "byUnit": sorted(by_unit.values(), key=lambda g: (g["id"] is None, (g["name"] or "").lower())),
        "contractors": sum(1 for c in contractors if c.status == "active"),
        "asOf": timezone.now().astimezone(FACTORY_TZ).isoformat(timespec="seconds"),
    }


# ── the ERP dataset (Endpoint Sharing: contract_headcount) ──────────────────


def headcount_rows(values: dict) -> list[dict]:
    """The /summary counts as flat rows for Endpoint Sharing: the total first, then one row per contractor, then one per
    unit. `values` are the dataset's parsed filters: date (default today, never in the future) and unitId."""
    from ..shared_datasets import FilterError

    today = ist_today()
    day = values.get("date") or today
    if day > today:
        raise FilterError("date", "Parameter 'date' cannot be in the future.")
    s = summary(day, unit_id=values.get("unitId"))
    base = {"date": s["date"]}
    out = [
        {
            **base,
            "scope": "total",
            "id": None,
            "name": "All contract workers",
            "registered": s["registered"],
            "present": s["present"],
            "absent": s["absent"],
            "notEnrolled": s["notEnrolled"],
            "enrolledNeverPunched": s["enrolledNeverPunched"],
        }
    ]
    for scope, groups in (("contractor", s["byContractor"]), ("unit", s["byUnit"])):
        for g in groups:
            out.append(
                {
                    **base,
                    "scope": scope,
                    "id": g["id"],
                    "name": g["name"],
                    "registered": g["registered"],
                    "present": g["present"],
                    "absent": g["absent"],
                    "notEnrolled": None,
                    "enrolledNeverPunched": None,
                }
            )
    return out


# ── absent rows (the nightly job) ───────────────────────────────────────────


def write_absent_days(day: date) -> int:
    """An absent row for every worker who counts on `day` and has no row for it (idempotent). Only for a day that is
    over: today's absent is worked out live. Returns the rows written."""
    from ..models import ContractPresenceDay, ContractWorker

    if day >= ist_today():
        return 0
    have = ContractPresenceDay.objects.filter(date=day).values_list("worker_id", flat=True)
    missing = ContractWorker.objects.filter(registered_q(day)).exclude(pk__in=have).only("id", "unit", "contractor")
    rows = [
        ContractPresenceDay(
            worker_id=w.pk,
            date=day,
            status=ContractPresenceDay.STATUS_ABSENT,
            unit_id=w.unit_id,
            contractor_id=w.contractor_id,
        )
        for w in missing
    ]
    if rows:
        ContractPresenceDay.objects.bulk_create(rows, batch_size=500, ignore_conflicts=True)
    return len(rows)


def catch_up_absent(days: int = ABSENT_CATCH_UP_DAYS, today: date | None = None) -> int:
    """write_absent_days for yesterday and the days before it (a night missed while the server was down costs nothing)."""
    today = today or ist_today()
    return sum(write_absent_days(today - timedelta(days=n)) for n in range(1, days + 1))


def clear_stale_absent(worker) -> int:
    """Absent rows of days the worker no longer counts on (the joining date moved later, or a leaving date was set):
    removed, so a past day's headcount and the worker's calendar agree. Present rows are facts and are kept."""
    from ..models import ContractPresenceDay

    rows = ContractPresenceDay.objects.filter(worker=worker, status=ContractPresenceDay.STATUS_ABSENT)
    stale = Q()
    if worker.joining_date:
        stale |= Q(date__lt=worker.joining_date)
    if worker.status == "left" and worker.left_on:
        stale |= Q(date__gt=worker.left_on)
    if not stale:
        return 0
    return rows.filter(stale).delete()[0]
