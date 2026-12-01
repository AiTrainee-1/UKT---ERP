"""The contract-worker side of every biometric punch path.

Each path that turns a device punch into an AttendanceLog asks `contract_ids()` FIRST, before it looks for an employee and
before it reports an id as unmatched (device_health.record_unmatched_punch). A contract worker's id is handed to
`record_punches()` and to nothing else, so it can never become an employee punch, not even if an Employee with the same
code appeared later (Employee create / edit refuse such a code: service.employee_code_conflict).

The paths (owner brief 2026-12-01):
    biometric_sync._ingest_punches      Sync Biometric, Auto Sync, Attendance -> Manual Import   source sync / excel
    adms_views._handle_attlog           the devices' ADMS push (/iclock/cdata)                    source adms
    device_fetch._process_device        Device Control -> Data Fetch (direct or via a connector)  source fetch
                                        and the Site Connector's own scheduled reads               source connector
    attendance_views.biometric_punch    the JSON push (/api/biometric/punch)                       source push
    punch_views.punch_import            Punch View's Excel upload                                  source excel
    device_health.record_unmatched_punch  refuses to record a contract id as unmatched (a backstop)

A punch is recorded once per worker, day and time: the same punch read again (a re-fetch, or a punch that arrives by push
AND by a read) adds nothing. Writing a punch also writes the worker's present day (first / last punch, count, the unit and
contractor of that moment) and the device link's first / last punch; the first punch from a device marks the worker as
enrolled on it. Never raises: a failure is logged and the employee punches of the same batch are unaffected.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from datetime import date, datetime, time

from django.db import transaction
from django.db.models import Count, Max, Min
from django.utils import timezone

from ..clock import FACTORY_TZ

logger = logging.getLogger(__name__)

AUTO_ENROLLED_BY = "First punch (automatic)"


def contract_ids(uids: Iterable) -> dict[str, int]:
    """{device user id: contract worker id} for those of `uids` that are contract workers' ids. One query (none for an
    empty input). Ids are matched exactly, as employee codes are."""
    from ..models import ContractWorker

    wanted = {str(u).strip() for u in uids if u is not None and str(u).strip()}
    if not wanted:
        return {}
    return dict(ContractWorker.objects.filter(device_user_id__in=wanted).values_list("device_user_id", "id"))


def is_contract_id(uid) -> bool:
    return bool(contract_ids([uid]))


def _device_row(device=None, device_serial: str = ""):
    """(device id or None, serial) for a BiometricDevice, its id, or a serial the device reported. Anything else (None,
    biometric_sync's NOT_A_DEVICE) names no device."""
    from ..models import BiometricDevice

    if hasattr(device, "pk") and hasattr(device, "serial_number"):
        return device.pk, (device.serial_number or device_serial or "")
    if isinstance(device, int) and not isinstance(device, bool):
        serial = BiometricDevice.objects.filter(pk=device).values_list("serial_number", flat=True).first()
        if serial is None:
            return None, device_serial or ""
        return device, (serial or device_serial or "")
    serial = (device_serial or "").strip()
    if serial:
        found = BiometricDevice.objects.filter(serial_number=serial).values_list("pk", flat=True).first()
        return found, serial
    return None, ""


def _aware(day: date, at: time) -> datetime:
    return datetime.combine(day, at).replace(tzinfo=FACTORY_TZ)


def record_punches(
    punches: Iterable[tuple[int, date, time]], *, source: str, device=None, device_serial: str = ""
) -> dict:
    """Write contract workers' punches: (worker id, day, time) each. `device` is a BiometricDevice, its id or None;
    `device_serial` the serial the device reported (ADMS SN), used when `device` is not given. Returns {"recorded": new
    punches, "already": punches held before}. Never raises."""
    rows: list[tuple[int, date, time]] = []
    seen: set = set()
    for worker_id, day, at in punches:
        key = (worker_id, day, at.replace(microsecond=0))
        if key not in seen:
            seen.add(key)
            rows.append(key)
    out = {"recorded": 0, "already": 0}
    if not rows:
        return out
    try:
        with transaction.atomic():
            out = _write(rows, source, device, device_serial)
    except Exception:  # noqa: BLE001 - a contract punch must never break the employee punches of the same batch
        logger.exception("Could not record %d contract worker punch(es) (%s)", len(rows), source)
    return out


def _write(rows: list[tuple[int, date, time]], source: str, device, device_serial: str) -> dict:
    from ..models import ContractPunch

    device_id, serial = _device_row(device, device_serial)
    workers = {w for w, _d, _t in rows}
    days = [d for _w, d, _t in rows]
    # recognised by worker, day and time whatever the device or road it came by (a punch is never made twice in a second)
    held = set(
        ContractPunch.objects.filter(worker_id__in=workers, date__gte=min(days), date__lte=max(days)).values_list(
            "worker_id", "date", "time"
        )
    )
    new = [r for r in rows if r not in held]
    if new:
        ContractPunch.objects.bulk_create(
            [
                ContractPunch(worker_id=w, date=d, time=t, device_serial=serial, device_id=device_id, source=source)
                for w, d, t in new
            ],
            batch_size=500,
            ignore_conflicts=True,
        )
        refresh_days({(w, d) for w, d, _t in new})
        _touch_links(new, device_id)
    return {"recorded": len(new), "already": len(rows) - len(new)}


def refresh_days(pairs: set[tuple[int, date]]) -> None:
    """Work the present day of each (worker id, day) out again from its punches: first / last punch and count. A new day
    takes the worker's unit and contractor of now as its snapshot; an absent day written earlier becomes present."""
    from ..models import ContractPresenceDay, ContractPunch, ContractWorker

    if not pairs:
        return
    workers = {w for w, _d in pairs}
    lo = min(d for _w, d in pairs)
    hi = max(d for _w, d in pairs)
    agg = {
        (r["worker_id"], r["date"]): r
        for r in ContractPunch.objects.filter(worker_id__in=workers, date__gte=lo, date__lte=hi)
        .values("worker_id", "date")
        .annotate(first=Min("time"), last=Max("time"), n=Count("id"))
    }
    existing = {
        (r.worker_id, r.date): r
        for r in ContractPresenceDay.objects.filter(worker_id__in=workers, date__gte=lo, date__lte=hi)
    }
    snap = {
        w.pk: (w.unit_id, w.contractor_id)
        for w in ContractWorker.objects.filter(pk__in=workers).only("unit", "contractor")
    }
    now = timezone.now()
    create, update = [], []
    for pair in pairs:
        punched = agg.get(pair)
        if punched is None:
            continue
        row = existing.get(pair)
        if row is None:
            unit_id, contractor_id = snap.get(pair[0], (None, None))
            create.append(
                ContractPresenceDay(
                    worker_id=pair[0],
                    date=pair[1],
                    status=ContractPresenceDay.STATUS_PRESENT,
                    first_punch=punched["first"],
                    last_punch=punched["last"],
                    punch_count=punched["n"],
                    unit_id=unit_id,
                    contractor_id=contractor_id,
                )
            )
        else:
            row.status = ContractPresenceDay.STATUS_PRESENT
            row.first_punch, row.last_punch, row.punch_count = punched["first"], punched["last"], punched["n"]
            row.updated_at = now
            update.append(row)
    if create:
        ContractPresenceDay.objects.bulk_create(create, batch_size=500, ignore_conflicts=True)
    if update:
        ContractPresenceDay.objects.bulk_update(
            update, ["status", "first_punch", "last_punch", "punch_count", "updated_at"], batch_size=500
        )


def _touch_links(rows: list[tuple[int, date, time]], device_id: int | None) -> None:
    """The device link of each worker who punched: first / last punch seen from that device (NULL device = a punch whose
    device the HRMS cannot name), and the first punch marks the worker as enrolled on it."""
    from ..models import ContractWorkerDevice

    span: dict[int, tuple[datetime, datetime]] = {}
    for w, d, t in rows:
        at = _aware(d, t)
        lo, hi = span.get(w, (at, at))
        span[w] = (min(lo, at), max(hi, at))
    links = ContractWorkerDevice.objects.filter(worker_id__in=span)
    links = links.filter(device_id=device_id) if device_id is not None else links.filter(device__isnull=True)
    by_worker = {link.worker_id: link for link in links}
    now = timezone.now()
    create, update = [], []
    for w, (first, last) in span.items():
        link = by_worker.get(w)
        if link is None:
            create.append(
                ContractWorkerDevice(
                    worker_id=w,
                    device_id=device_id,
                    enrolled=True,
                    enrolled_at=now,
                    enrolled_by=AUTO_ENROLLED_BY,
                    first_punch_at=first,
                    last_punch_at=last,
                )
            )
            continue
        if not link.enrolled:
            link.enrolled = True
            link.enrolled_at = link.enrolled_at or now
            link.enrolled_by = link.enrolled_by or AUTO_ENROLLED_BY
        link.first_punch_at = min(link.first_punch_at, first) if link.first_punch_at else first
        link.last_punch_at = max(link.last_punch_at, last) if link.last_punch_at else last
        link.updated_at = now
        update.append(link)
    if create:
        ContractWorkerDevice.objects.bulk_create(create, ignore_conflicts=True)
    if update:
        ContractWorkerDevice.objects.bulk_update(
            update, ["enrolled", "enrolled_at", "enrolled_by", "first_punch_at", "last_punch_at", "updated_at"]
        )
