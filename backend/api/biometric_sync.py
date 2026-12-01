"""
Shared biometric device pull-sync core.

Connects to a single ZKTeco-protocol device (host/port/password), pulls
attendance punches, and writes them to AttendanceLog + Attendance. Used by
both the `sync_biometric` management command (cron/manual CLI) and the
HR Settings "Sync Biometric" API -so device connection logic lives in
exactly one place instead of being duplicated per caller.

Two device sources, both supported together:
  • backend/.env  -BIOMETRIC_DEVICE_IP / PORT / PASSWORD (legacy, always works)
  • Settings → Devices -any number of BiometricDevice rows added from the UI
"""

import os
import socket
from datetime import date as date_type, time as time_type

from .device_punch_rules import NOT_A_DEVICE, accepts, device_rules
from .models import Attendance, AttendanceLog, Employee

# Seconds to wait on a plain TCP probe before giving up on a device. Kept
# short on purpose -see _precheck_reachable for why this matters far more
# than it looks.
_PRECHECK_TIMEOUT = 3


# Status codes sent by eSSL/ZKTeco devices
# 0 = Check-In,  1 = Check-Out,  255 = undefined (treat as Check-In)
_STATUS_MAP = {
    0: AttendanceLog.PUNCH_IN,
    1: AttendanceLog.PUNCH_OUT,
    4: AttendanceLog.PUNCH_IN,   # Overtime-In → treat as IN
    5: AttendanceLog.PUNCH_OUT,  # Overtime-Out → treat as OUT
}

ENV_DEVICE_ID = "env"


class BiometricSyncError(Exception):
    pass


def get_env_device() -> dict | None:
    """
    The legacy .env-configured device (BIOMETRIC_DEVICE_IP/PORT/PASSWORD).
    Always supported -Settings-managed devices are an additional layer on
    top, not a replacement. Returns None when the IP is not set.
    """
    host = os.environ.get("BIOMETRIC_DEVICE_IP", "").strip()
    if not host:
        return None
    return {
        "id": ENV_DEVICE_ID,
        "host": host,
        "port": int(os.environ.get("BIOMETRIC_DEVICE_PORT", "4370") or 4370),
        "password": int(os.environ.get("BIOMETRIC_DEVICE_PASSWORD", "0") or 0),
        "config_error": None,
        "label": "Default Device (.env)",
        "device": None,  # not a DB row
    }


def get_sync_targets(device_id=None) -> list[dict]:
    """
    Resolve which device(s) to sync. Each target is a dict:
      {id, host, port, password, label, device (BiometricDevice row or None)}

    device_id:
      None / "" / "all" → the .env device (if configured) + every enabled
                          Settings device, merged. Duplicate hosts are
                          de-duplicated (Settings row wins).
      "env"             → only the .env device.
      <int>             → only that Settings device (must be enabled).
      <list[int]>       → exactly those Settings devices (each must be
                          enabled) -the HR Portal's multi-select device
                          checklist sends this shape.
    Raises BiometricSyncError when the selection resolves to nothing.
    """
    from .models import BiometricDevice

    def via_connector(devices) -> str:
        """A device behind a Site Connector is read by that connector (it sends the punches on its own schedule,
        and Device Control → Data Fetch reads it on demand); this server has no route to it."""
        return f"{', '.join(d.name for d in devices)} is read by a Site Connector, so it is not synced from here"

    def db_target(d: BiometricDevice) -> dict:
        raw_password = (d.connection_config or {}).get("password", 0) or 0
        try:
            password = int(raw_password)
            config_error = None
        except (TypeError, ValueError):
            # Never let one bad device config crash the whole sync -surface it
            # as a per-device error instead (caught by the sync loop).
            password = 0
            config_error = (
                f"Comm password '{raw_password}' is not valid -it must be numeric "
                f"(the device's Comm Key, usually 0). Edit this device in Settings."
            )
        return {
            "id": d.id,
            "host": d.host,
            "port": d.port or 4370,
            "password": password,
            "config_error": config_error,
            "label": d.name,
            "device": d,
        }

    if device_id == ENV_DEVICE_ID:
        env = get_env_device()
        if not env:
            raise BiometricSyncError(
                "BIOMETRIC_DEVICE_IP is not set in backend/.env -configure it "
                "or pick a device added in Settings."
            )
        return [env]

    if isinstance(device_id, (list, tuple)):
        # The checklist can include the "env" pseudo-device alongside real
        # numeric Settings device ids -split them apart before resolving.
        wants_env = ENV_DEVICE_ID in device_id
        numeric_ids = [x for x in device_id if x != ENV_DEVICE_ID]
        try:
            ids = [int(x) for x in numeric_ids]
        except (TypeError, ValueError):
            raise BiometricSyncError("Invalid device selection")
        if not ids and not wants_env:
            raise BiometricSyncError("Select at least one device to sync")

        devices = {d.id: d for d in BiometricDevice.objects.filter(pk__in=ids, is_active=True)}
        missing = [i for i in ids if i not in devices]
        if missing:
            raise BiometricSyncError(f"Device(s) not found or disabled: {', '.join(map(str, missing))}")
        behind = [d for d in devices.values() if d.connector_id]
        if behind and len(behind) == len(devices) and not wants_env:
            raise BiometricSyncError(via_connector(behind))

        # Preserve the order the caller selected them in.
        targets = []
        for x in device_id:
            if x == ENV_DEVICE_ID:
                env = get_env_device()
                if env:
                    targets.append(env)
            elif not devices[int(x)].connector_id:
                targets.append(db_target(devices[int(x)]))
        return targets

    if device_id not in (None, "", "all"):
        try:
            d = BiometricDevice.objects.get(pk=int(device_id), is_active=True)
        except (BiometricDevice.DoesNotExist, ValueError, TypeError):
            raise BiometricSyncError("Device not found or disabled")
        if d.connector_id:
            raise BiometricSyncError(via_connector([d]))
        return [db_target(d)]

    # "all" (and the no-selection default): .env device + every enabled Settings device
    targets = [
        db_target(d) for d in BiometricDevice.objects.filter(is_active=True, connector__isnull=True).order_by("id")
    ]
    env = get_env_device()
    if env and not any(t["host"] == env["host"] for t in targets):
        targets.insert(0, env)
    if not targets and BiometricDevice.objects.filter(is_active=True, connector__isnull=False).exists():
        raise BiometricSyncError(
            "Every enabled device is read by a Site Connector, which sends its punches on its own schedule: "
            "there is nothing to sync from here (Device Control → Data Fetch reads them on demand)."
        )
    if not targets:
        raise BiometricSyncError(
            "No biometric device configured -set BIOMETRIC_DEVICE_IP in backend/.env "
            "or add a device in Settings → Devices."
        )
    return targets


def _precheck_reachable(host: str, port: int) -> None:
    """Fast TCP reachability probe, run before the much slower ZK handshake.

    This exists for stability, not speed. The pull-sync path runs inside the
    HTTP request handler ("Sync Biometric" / "Download Punching Data"), so a
    device that never answers blocks a Gunicorn worker for the full ZK
    timeout. With a small default worker pool that stalls every other request
    in the app, and if the block outlasts Gunicorn's own request timeout the
    worker is killed and restarted -which presents to the user as the entire
    backend freezing or restarting after one button click.

    That is now the normal case rather than an edge case: the backend runs on
    Railway while the devices sit on a private factory LAN, so there is no
    route to them at all and every attempt hangs until it times out.

    A bare socket connect resolves that in milliseconds when there's no route
    (and is equally quick on a healthy LAN, where it succeeds immediately),
    so the request returns a clear error instead of taking the app down with
    it. Raises the same BiometricSyncError the caller already handles, so no
    call site needs to change.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.settimeout(_PRECHECK_TIMEOUT)
    try:
        sock.connect((host, port))
    except OSError as exc:
        raise BiometricSyncError(
            f"Could not reach device at {host}:{port} -{exc}. "
            "Devices on the factory LAN aren't reachable from the cloud-hosted "
            "backend; their attendance arrives via the device's own push instead."
        )
    finally:
        try:
            sock.close()
        except OSError:
            pass


def _connect_and_fetch(host: str, port: int, password: int) -> list:
    """Connect to one device and pull its raw attendance buffer. Raises
    BiometricSyncError on connection failure. Used by both the live-sync
    write path (pull_from_device) and the read-only export path
    (fetch_records_for_export) -device connection logic lives in exactly
    one place."""
    try:
        from zk import ZK
    except ImportError:
        raise BiometricSyncError("pyzk is not installed. Run: pip install pyzk")

    _precheck_reachable(host, port)

    zk = ZK(host, port=port, timeout=10, password=password, force_udp=False)
    conn = None
    try:
        conn = zk.connect()
        conn.disable_device()
        return conn.get_attendance()
    except Exception as exc:
        raise BiometricSyncError(
            f"Could not connect to device at {host}:{port} -{exc}"
        )
    finally:
        if conn:
            try:
                conn.enable_device()
                conn.disconnect()
            except Exception:
                pass


def _active_employee_lookup() -> dict:
    """Employee-Code → Employee map of active employees.

    Employee Code is the ONE AND ONLY identifier ever used to match a device
    punch to an employee. In this company, the code enrolled on the biometric
    device IS the Employee Code -always, with no exceptions -so no other
    field (not Biometric Device ID, not name, and NEVER the internal database
    row id) may participate in matching. A device user_id that doesn't equal
    an active Employee Code exactly is reported as "not found" rather than
    guessed, so a punch can never be silently attributed to the wrong person.

    History note: this used to also consult Employee.biometric_device_id as a
    fallback map, which caused real misattribution when that field held stale
    or wrong values. That field is now profile information only -it plays no
    part in attendance matching."""
    # without the photo column (base64, up to MBs per person): this runs on every geo punch and every sync
    active_employees = list(Employee.objects.filter(status="active").defer("photo_url"))
    return {str(e.employee_code).strip(): e for e in active_employees}


def _ingest_punches(punches: list[tuple[str, date_type, time_type, str]],
                     date_from: date_type | None, source_tag: str,
                     device_id=NOT_A_DEVICE) -> dict:
    """
    Write already-resolved punches to AttendanceLog + Attendance. Each punch
    is (uid, punch_date, punch_time, punch_type) -punch_type must already be
    AttendanceLog.PUNCH_IN/PUNCH_OUT. This is the single write path shared by
    live device sync (pull_from_device, status-codes mapped to IN/OUT first)
    and the manual Excel import (IN/OUT read straight from the sheet) -so
    the two can never silently diverge in how a punch gets recorded.

    uid is matched against Employee Code ONLY -see _active_employee_lookup
    for why no other identifier is ever consulted.

    `device_id` is the device the punches were read from (None = a device the HRMS cannot name; the default says they did
    not come from a device at all: Excel import, geo). An employee limited to certain devices (device_punch_rules) has a
    punch from any other device ignored: it is counted in "restricted", not written, and not reported as "not found".

    Returns {"created": int, "skipped": int, "notFound": set[str],
    "suspiciousDays": list[dict], "contract": int} -"total" is the caller's
    responsibility since it means something different for a device pull (raw
    record count) vs an Excel import (uploaded row count).

    A contract worker's device user id (Employees -> Contractor Employees) is
    checked FIRST, before any employee: its punches are recorded as contract
    punches ("contract" counts them) and never become an AttendanceLog or an
    unmatched id. Phone punches (geo / on-duty) carry employee codes only, so
    they skip that look-up.
    """
    by_code = _active_employee_lookup()
    rules = device_rules() if device_id is not NOT_A_DEVICE else {}
    from_phone = source_tag.startswith(("geo:", "on_duty:"))
    if not from_phone:
        from .contract_workforce.ingest import contract_ids

        contract = contract_ids(p[0] for p in punches)
    else:
        contract = {}
    contract_rows: list[tuple[int, date_type, time_type]] = []

    created = 0
    skipped = 0
    restricted = 0
    not_found: set[str] = set()
    daily_punch_counts: dict[tuple[int, date_type], int] = {}

    for uid, punch_date, punch_time, punch_type in punches:
        if date_from and punch_date < date_from:
            skipped += 1
            continue

        worker_id = contract.get(uid)
        if worker_id is not None:
            contract_rows.append((worker_id, punch_date, punch_time))
            continue

        emp = by_code.get(uid)
        if not emp:
            not_found.add(uid)
            skipped += 1
            # Persist alongside the in-memory set, so the Attendance page's
            # "Skipped" view shows the same unmatched IDs whether a punch
            # arrived by pull or by ADMS push. The set below only survives
            # the current request; this outlives it.
            from datetime import datetime as _dt

            from .device_health import record_unmatched_punch
            record_unmatched_punch(
                device_user_id=uid,
                device_serial="",
                punch_dt=_dt.combine(punch_date, punch_time),
            )
            continue

        if not accepts(rules, emp.pk, device_id):
            restricted += 1
            skipped += 1
            continue

        try:
            _, was_created = AttendanceLog.objects.get_or_create(
                employee=emp, date=punch_date, punch_time=punch_time, punch_type=punch_type,
                defaults={"source": source_tag},
            )
        except AttendanceLog.MultipleObjectsReturned:
            # A pre-existing duplicate for this exact punch (shouldn't happen now
            # that the table has a real unique constraint, but never let one bad
            # row abort every employee after it in this batch).
            was_created = False
        if was_created:
            created += 1
            try:
                Attendance.objects.update_or_create(
                    employee=emp, date=str(punch_date), defaults={"present": True},
                )
            except Attendance.MultipleObjectsReturned:
                # Same defensive skip as above -a real unique constraint now
                # backs this table too, so this should be unreachable.
                pass
            key = (emp.id, punch_date)
            daily_punch_counts[key] = daily_punch_counts.get(key, 0) + 1
        else:
            skipped += 1

    # A normal day has 2-4 punches (in/out, maybe a break). 6+ almost always
    # means the device has two different people sharing one Device User ID —
    # exactly the kind of silent identity merge Employee-Code-only matching
    # cannot detect on its own, since the device itself sent one uid for both.
    suspicious = [
        {"employeeId": emp_id, "date": str(d), "punches": count}
        for (emp_id, d), count in daily_punch_counts.items()
        if count >= 6
    ]

    # the days these punches belong to are judged again now, not left Absent / Half Day until a screen recomputes them
    if daily_punch_counts:
        from .attendance_refresh import refresh_after_punches

        refresh_after_punches(daily_punch_counts.keys())

    if contract_rows:
        from .contract_workforce.ingest import record_punches

        record_punches(
            contract_rows,
            source="excel" if source_tag == "biometric:excel-import" else "sync",
            device=device_id if isinstance(device_id, int) else None,
        )

    return {
        "created": created, "skipped": skipped, "restricted": restricted,
        "notFound": not_found, "suspiciousDays": suspicious, "contract": len(contract_rows),
    }


def pull_from_device(host: str, port: int, password: int, date_from: date_type | None,
                      device_label: str = "", device_id=None) -> dict:
    """
    Connect to one device, pull attendance, write logs. Returns a summary dict:
    {"created": int, "skipped": int, "notFound": set[str], "total": int,
     "suspiciousDays": list[dict]}
    Raises BiometricSyncError on connection failure.
    """
    raw_records = _connect_and_fetch(host, port, password)

    source_tag = f"biometric:{device_label}" if device_label else "biometric:essl"
    punches = [
        (
            str(rec.user_id).strip(),
            rec.timestamp.date(),
            rec.timestamp.time().replace(microsecond=0),
            _STATUS_MAP.get(rec.status, AttendanceLog.PUNCH_IN),
        )
        for rec in raw_records
    ]

    result = _ingest_punches(punches, date_from, source_tag, device_id=device_id)
    result["total"] = len(raw_records)
    return result


def fetch_records_for_export(host: str, port: int, password: int,
                              date_from: date_type | None) -> list[dict]:
    """
    Read-only pull for the manual Excel export -does NOT write to
    AttendanceLog/Attendance, purely for HR to eyeball before deciding
    whether to import. Uses the exact same employee-matching rules as
    pull_from_device, so the "Matched" column reflects precisely what a
    live sync would have matched.
    """
    raw_records = _connect_and_fetch(host, port, password)
    by_code = _active_employee_lookup()

    rows = []
    for rec in raw_records:
        punch_date = rec.timestamp.date()
        if date_from and punch_date < date_from:
            continue
        uid = str(rec.user_id).strip()
        emp = by_code.get(uid)
        punch_type = _STATUS_MAP.get(rec.status, AttendanceLog.PUNCH_IN)
        rows.append({
            "deviceUserId": uid,
            "employeeCode": emp.employee_code if emp else "",
            "employeeName": f"{emp.first_name} {emp.last_name}".strip() if emp else "",
            "matched": emp is not None,
            "date": punch_date,
            "time": rec.timestamp.time().replace(microsecond=0),
            "punchType": "IN" if punch_type == AttendanceLog.PUNCH_IN else "OUT",
        })

    rows.sort(key=lambda r: (r["employeeCode"] or "￿", r["date"], r["time"]))
    return rows
