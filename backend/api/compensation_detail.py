"""
Compensation request details everywhere (owner brief 2026-12-02): ONE block, `compDetail`, built here and nowhere else,
that every screen showing a compensation request reads (the employee's own claim, the Department Head's approvals in the
mobile app / Employee Web App / MD portal, HR's Compensation pages and the Requests hub). The full contract is in
api-database-reference.md ("Compensation request details (2026-12-02)").

It covers every compensation request:
  * a HolidayWorkClaim of any kind: holiday_work (Sunday / holiday / off Saturday worked: type sunday_work or
    holiday_work), ot_allowance (Type 1), ot_shift (Type 2, HR's placements included), birthday (an older birthday credit),
    use_balance (a day off from the balance, HR's placements from a credit or the balance included);
  * a BirthdayCompensationUse (Birthday Compensation placed on a date).

    compDetail: {type, typeLabel, earned {date, label, sources?}, requested {date, label, portion, shifts} | null,
                 submittedAt, submittedBy {name, role}, raisedByRole, reason, why, value {shifts, minutes, text},
                 evidence {earnedDay | null, requestedDay | null}, status, statusLabel, stage, trail [...], decidedAt,
                 remarks, expiresOn, claimBy, usableFrom, usableUntil, expiryLabel}
    expiresOn = claimBy = the claim deadline (2026-12-02, comp_window: the 8th of the next month by default),
    usableFrom / usableUntil = the days it may be used on, expiryLabel "Claim by 8 Dec (for a November day)"; all null
    when no rule covers it (a use of the balance: the source credit with the latest deadline).

Rules: dates YYYY-MM-DD, times HH:MM, datetimes ISO with the India offset (+05:30); nothing is invented (null when the data
is not there); the punches are the stored ones of that date (AttendanceLog, the On-Duty punches still with HR or turned
down, the On-Duty OT punches: what the attendance calendar shows); no salary figure is ever part of it. Nothing here writes.

Cost: `details_for(claims, uses)` reads everything a whole list needs in a fixed number of queries (the employees, OT
records and source credits a list did not select, the balance's credit book when a use of the balance needs it, the shift
assignments, the holidays, then the stored days, punches, held On-Duty punches and OT punches of every (employee, date)
at once), whatever the number of rows. A block that cannot be built is null (logged): a screen then keeps its old view.
"""

from __future__ import annotations

import datetime as dt
import logging
from collections import defaultdict
from contextlib import nullcontext
from decimal import Decimal

from django.db import connection, transaction
from django.db.models import Q
from django.utils import timezone

from . import approval_workflow as approval
from .clock import FACTORY_TZ, ist_today
from .compensation_shared import day_kind, full_name, holiday_names, shifts_text

logger = logging.getLogger(__name__)

TYPE_OT_ALLOWANCE = "ot_allowance"
TYPE_OT_SHIFT = "ot_shift"
TYPE_SUNDAY_WORK = "sunday_work"
TYPE_HOLIDAY_WORK = "holiday_work"
TYPE_BIRTHDAY_CREDIT = "birthday_credit"
TYPE_BIRTHDAY_COMPENSATION = "birthday_compensation"
TYPE_USE_BALANCE = "use_balance"
TYPE_LABELS = {
    TYPE_OT_ALLOWANCE: "OT allowance (Type 1)",
    TYPE_OT_SHIFT: "OT shift compensation (Type 2)",
    TYPE_SUNDAY_WORK: "Sunday work",
    TYPE_HOLIDAY_WORK: "Holiday work",
    TYPE_BIRTHDAY_CREDIT: "Birthday credit",
    TYPE_BIRTHDAY_COMPENSATION: "Birthday Compensation",
    TYPE_USE_BALANCE: "Compensation day off (from balance)",
}

STAGE_HOD = "Waiting for the Department Head"
STAGE_HR = "Waiting for HR"
STAGE_EITHER = "Waiting for the Department Head or HR"

ROLE_LABELS = {"employee": "Employee", "hr": "HR", "hod": "Department Head", "system": "System"}
DAY_STATUS_LABELS = {
    "present": "Present",
    "absent": "Absent",
    "half_shift": "Half Day",
    "on_leave": "On Leave",
    "holiday": "Holiday / week off",
}
EXPIRED_LABEL = "Expired: cancelled when its claim window ended"
WITHDRAWN_LABEL = "Withdrawn"
HELD_PUNCH_LABELS = {"pending": "On-Duty (awaiting HR)", "rejected": "On-Duty (rejected)"}
FULL = "full"
ONE = Decimal("1.00")
# the look-ahead of the next working day an older (dateless) Type 1 allowance applies on (compensation_rules.LOOKBACK_DAYS)
NEXT_WORKING_LOOKAHEAD = 10
# the comp_window rule kind of each claim kind (comp_expiry.CLAIM_KINDS)
WINDOW_KINDS = {
    "ot_allowance": "otAllowance",
    "ot_shift": "otShift",
    "holiday_work": "holidayWork",
    "use_balance": "balance",
}
EXPIRY_KEYS = ("expiresOn", "claimBy", "usableFrom", "usableUntil", "expiryLabel")


# ─────────────────────────── small helpers ───────────────────────────


def _ymd(d) -> str | None:
    return d.isoformat() if d else None


def _hm(t) -> str | None:
    return t.strftime("%H:%M") if t else None


def day_label(d: dt.date) -> str:
    """'Wed 3 Dec 2026'."""
    return f"{d.strftime('%a')} {d.day} {d.strftime('%b %Y')}"


def _plain_day(d: dt.date) -> str:
    """'12 Nov 2026'."""
    return f"{d.day} {d.strftime('%b %Y')}"


def _number(value) -> float | None:
    if value is None:
        return None
    return float(Decimal(value).quantize(Decimal("0.01")))


def ist_iso(value) -> str | None:
    """A datetime (or the ISO text an approval trail keeps) as ISO with the India offset; None when there is none or it
    cannot be read."""
    if not value:
        return None
    if isinstance(value, str):
        try:
            value = dt.datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, dt.datetime):
        return None
    if timezone.is_naive(value):
        value = timezone.make_aware(value, dt.UTC)
    return value.astimezone(FACTORY_TZ).replace(microsecond=0).isoformat()


def duration_text(minutes) -> str:
    """160 -> '2 h 40 min', 45 -> '45 min', 120 -> '2 h'."""
    minutes = max(0, int(minutes or 0))
    hours, rest = divmod(minutes, 60)
    if hours and rest:
        return f"{hours} h {rest} min"
    return f"{hours} h" if hours else f"{rest} min"


def _and_list(parts: list[str]) -> str:
    if len(parts) <= 1:
        return "".join(parts)
    return ", ".join(parts[:-1]) + " and " + parts[-1]


def _is_cached(descriptor_owner, field: str, obj) -> bool:
    return getattr(descriptor_owner, field).is_cached(obj)


def _ot_next_day(record) -> bool:
    end = getattr(record, "shift_end_time", None)
    if end is None or record.ot_minutes is None:
        return False
    return end.hour * 60 + end.minute + int(record.ot_minutes) >= 24 * 60


# ─────────────────────────── the batch ───────────────────────────


class _Batch:
    """Everything a list of claims and Birthday Compensation uses needs, read once (see the module docstring)."""

    def __init__(self, claims, uses, today: dt.date | None = None):
        self.today = today or ist_today()
        self.claims = [c for c in claims if c is not None and getattr(c, "pk", None)]
        self.uses = [u for u in uses if u is not None and getattr(u, "pk", None)]
        self.employees: dict[int, object] = {}
        self.overtime: dict[int, object] = {}
        self.source_claims: dict[int, object] = {}
        self.book_sources: dict[int, list] = {}  # use_balance claim id -> [(Credit, shifts)]
        self.assignments: dict[int, list] = defaultdict(list)
        self.holidays: dict[dt.date, str] = {}
        self.records: dict = {}
        self.logs: dict = defaultdict(list)
        self.held: dict = defaultdict(list)
        self.ot_punches: dict = defaultdict(list)
        self.rules = None
        self.cfg = None  # CompensationConfig, read once when a Birthday Compensation use needs its deadline
        self.plans: dict = {}

    # ── loading ──
    def load(self) -> None:
        from .models import HolidayWorkClaim

        self._load_employees()
        self._load_overtime()
        needs_rules = any(c.kind in WINDOW_KINDS for c in self.claims)
        if needs_rules:
            from . import comp_window
            from .models import CompensationConfig

            self.rules = comp_window.rules_for(CompensationConfig.get())
        if self.uses:
            from .models import CompensationConfig

            self.cfg = CompensationConfig.get()
        self._load_sources()
        self._load_assignments()
        dates: set = set()
        for c in self.claims:
            dates.add(c.work_date)
            if c.use_date:
                dates.add(c.use_date)
            if c.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE and not c.use_date:
                dates.add(c.work_date + dt.timedelta(days=NEXT_WORKING_LOOKAHEAD + 1))
        for u in self.uses:
            dates.update((u.birthday, u.use_date))
        for src in self.source_claims.values():
            dates.add(src.work_date)
        for parts in self.book_sources.values():
            dates.update(credit.earned for credit, _part in parts)
        dates.discard(None)
        if dates:
            self.holidays = holiday_names(min(dates), max(dates))
        self._plan()
        self._load_days()

    def _load_employees(self) -> None:
        from .models import BirthdayCompensationUse, Employee, HolidayWorkClaim

        missing: set = set()
        for c in self.claims:
            if _is_cached(HolidayWorkClaim, "employee", c):
                self.employees[c.employee_id] = c.employee
            else:
                missing.add(c.employee_id)
        for u in self.uses:
            if _is_cached(BirthdayCompensationUse, "employee", u):
                self.employees[u.employee_id] = u.employee
            else:
                missing.add(u.employee_id)
        missing -= set(self.employees)
        if missing:
            for emp in Employee.objects.filter(pk__in=missing).defer("photo_url"):
                self.employees[emp.pk] = emp

    def _load_overtime(self) -> None:
        from .models import HolidayWorkClaim, OvertimeRecord

        missing: set = set()
        for c in self.claims:
            if not c.overtime_record_id:
                continue
            if _is_cached(HolidayWorkClaim, "overtime_record", c):
                if c.overtime_record is not None:
                    self.overtime[c.overtime_record_id] = c.overtime_record
            else:
                missing.add(c.overtime_record_id)
        if missing:
            for r in OvertimeRecord.objects.filter(pk__in=missing):
                self.overtime[r.pk] = r

    def _load_sources(self) -> None:
        """The credit a use of the balance comes from: the source claim HR placed it from, else (a waiting or approved use
        of the balance as a whole) the credits the balance's credit book gives it (comp_expiry.credit_book)."""
        from .models import HolidayWorkClaim

        missing: set = set()
        book_emps: set = set()
        for c in self.claims:
            if c.kind != HolidayWorkClaim.KIND_USE_BALANCE:
                continue
            if c.source_claim_id:
                if _is_cached(HolidayWorkClaim, "source_claim", c):
                    if c.source_claim is not None:
                        self.source_claims[c.source_claim_id] = c.source_claim
                else:
                    missing.add(c.source_claim_id)
            elif c.status in HolidayWorkClaim.OPEN_STATUSES:
                book_emps.add(c.employee_id)
        if missing:
            for src in HolidayWorkClaim.objects.filter(pk__in=missing).only(
                "id", "kind", "work_date", "shifts", "employee_id"
            ):
                self.source_claims[src.pk] = src
        if not book_emps:
            return
        from . import comp_expiry

        book = comp_expiry.credit_book(book_emps, self.rules)
        wanted = {
            c.id: c
            for c in self.claims
            if c.kind == HolidayWorkClaim.KIND_USE_BALANCE and not c.source_claim_id and c.employee_id in book_emps
        }
        for credits in book.values():
            for credit in credits:
                # an approved use consumed its credits (used_by), a waiting one holds them (reserved_by)
                for which, entries in (("approved", credit.used_by), ("pending", credit.reserved_by)):
                    for claim_id, part in entries:
                        claim = wanted.get(claim_id)
                        if claim is not None and claim.status == which:
                            self.book_sources.setdefault(claim_id, []).append((credit, Decimal(part)))
        for parts in self.book_sources.values():
            parts.sort(key=lambda p: (p[0].earned, p[0].key))

    def _load_assignments(self) -> None:
        from .models import EmployeeShiftAssignment

        if not self.employees:
            return
        for a in EmployeeShiftAssignment.objects.filter(employee_id__in=list(self.employees)).select_related("shift"):
            self.assignments[a.employee_id].append(a)

    def _load_days(self) -> None:
        """The stored day, the punches, the On-Duty punches still with HR (or turned down) and the On-Duty OT punches of
        every (employee, date) the plans name: four queries for the whole batch."""
        from .models import AttendanceDayRecord, AttendanceLog, OnDutyOvertimePunch, OnDutyPunchVerification

        wanted: dict[int, set] = defaultdict(set)
        for plan in self.plans.values():
            for d in plan["days"]:
                wanted[plan["employee_id"]].add(d)
        if not wanted:
            return

        def q(field: str) -> Q:
            out = Q()
            for emp_id, days in wanted.items():
                out |= Q(employee_id=emp_id, **{f"{field}__in": sorted(days)})
            return out

        for rec in AttendanceDayRecord.objects.filter(q("date")):
            self.records[(rec.employee_id, rec.date)] = rec
        for log in AttendanceLog.objects.filter(q("date")).order_by("date", "punch_time", "id"):
            self.logs[(log.employee_id, log.date)].append(log)
        held = OnDutyPunchVerification.objects.filter(
            q("punch_date"),
            status__in=[OnDutyPunchVerification.STATUS_PENDING, OnDutyPunchVerification.STATUS_REJECTED],
        ).only("employee_id", "punch_date", "punch_time", "punch_type", "status")
        for v in held.order_by("punch_date", "punch_time", "id"):
            self.held[(v.employee_id, v.punch_date)].append(v)
        ot = OnDutyOvertimePunch.objects.filter(q("punch_date")).exclude(status=OnDutyOvertimePunch.STATUS_REJECTED)
        for p in ot.only("employee_id", "punch_date", "punch_time", "sequence", "status").order_by(
            "punch_date", "punch_time", "id"
        ):
            self.ot_punches[(p.employee_id, p.punch_date)].append(p)

    # ── planning: which day was earned, which day is asked for ──
    def _plan(self) -> None:
        from .models import HolidayWorkClaim

        for c in self.claims:
            emp = self.employees.get(c.employee_id)
            kind = c.kind or HolidayWorkClaim.KIND_HOLIDAY_WORK
            requested, req_shifts = None, None
            if kind == HolidayWorkClaim.KIND_USE_BALANCE:
                requested, req_shifts = c.work_date, Decimal(c.shifts or 0)
            elif kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
                # placed on a chosen date (OT claims v2), else the older rule: the next working day after the OT date
                requested = c.use_date or (self._next_working_day(emp, c.work_date) if emp is not None else None)
            elif c.use_date and kind in HolidayWorkClaim.CREDIT_KINDS:
                requested, req_shifts = c.use_date, Decimal(c.use_shifts or 0)
            sources = self._sources_of(c) if kind == HolidayWorkClaim.KIND_USE_BALANCE else None
            if kind == HolidayWorkClaim.KIND_USE_BALANCE:
                source_days = sorted({s["day"] for s in sources})
                earned = source_days[0] if source_days else None
                earned_day = earned if len(source_days) == 1 else None
            else:
                earned = earned_day = c.work_date
            self.plans[("claim", c.id)] = {
                "employee_id": c.employee_id,
                "earned": earned,
                "earned_day": earned_day,
                "requested": requested,
                "requested_shifts": req_shifts,
                "sources": sources,
                "days": {d for d in (earned_day, requested) if d is not None},
            }
        for u in self.uses:
            self.plans[("use", u.id)] = {
                "employee_id": u.employee_id,
                "earned": u.birthday,
                "earned_day": u.birthday,
                "requested": u.use_date,
                "requested_shifts": Decimal(u.days or 0),
                "sources": None,
                "days": {u.birthday, u.use_date},
            }

    def _off_day(self, emp, d: dt.date) -> bool:
        """compensation_engine.is_off_day on the batch's own holidays and assignments."""
        from .shift_engine import _get_assignment_for_date

        if d.weekday() == 6 or d in self.holidays:
            return True
        if d.weekday() == 5:
            a = _get_assignment_for_date(emp, d, assignments=self.assignments.get(emp.pk, []))
            return bool(a is not None and a.saturday_off)
        return False

    def _next_working_day(self, emp, d: dt.date) -> dt.date | None:
        cursor = d + dt.timedelta(days=1)
        for _ in range(NEXT_WORKING_LOOKAHEAD):
            if not self._off_day(emp, cursor):
                return cursor
            cursor += dt.timedelta(days=1)
        return None

    def _credit_label(self, source: str, earned: dt.date) -> str:
        when = day_label(earned)
        if source == "holiday_work":
            kind = day_kind(earned, self.holidays)
            if kind == "sunday":
                return f"Sunday worked on {when}"
            if kind == "holiday":
                return f"Holiday worked on {when} ({self.holidays[earned]})"
            if earned.weekday() == 5:
                return f"Off Saturday worked on {when}"
            return f"Holiday work on {when}"
        return {
            "ot_shift": f"OT shift credit of {when}",
            "birthday": f"Birthday credit of {when}",
            "legacy_credit": f"Alternative Day credit of {when}",
        }.get(source, f"Compensation credit of {when}")

    def _sources_of(self, c) -> list[dict]:
        """[{day, label, shifts}] the credits a use of the balance takes (see _load_sources)."""
        if c.source_claim_id:
            src = self.source_claims.get(c.source_claim_id)
            if src is None:
                return []
            return [{"day": src.work_date, "label": self._credit_label(src.kind, src.work_date), "shifts": c.shifts}]
        return [
            {"day": credit.earned, "label": self._credit_label(credit.source, credit.earned), "shifts": part}
            for credit, part in self.book_sources.get(c.id, [])
        ]

    # ── a day as evidence ──
    def _shift(self, emp, d: dt.date):
        from .shift_engine import _get_shift_for_date

        return _get_shift_for_date(emp, d, assignments=self.assignments.get(emp.pk, []))

    def _punches(self, emp_id: int, d: dt.date) -> list[dict]:
        from .geo_attendance_views import source_label

        key = (emp_id, d)
        rows = []
        for i, log in enumerate(self.logs.get(key, ())):
            rows.append(
                (
                    log.punch_time,
                    {
                        "time": _hm(log.punch_time),
                        "type": "in" if i % 2 == 0 else "out",
                        "source": log.source,
                        "sourceLabel": source_label(log.source),
                        "counted": True,
                    },
                )
            )
        for v in self.held.get(key, ()):
            rows.append(
                (
                    v.punch_time,
                    {
                        "time": _hm(v.punch_time),
                        "type": (v.punch_type or "").lower() or None,
                        "source": f"on_duty:{v.status}",
                        "sourceLabel": HELD_PUNCH_LABELS.get(v.status, "On-Duty"),
                        "counted": False,
                    },
                )
            )
        for p in self.ot_punches.get(key, ()):
            rows.append(
                (
                    p.punch_time,
                    {
                        "time": _hm(p.punch_time),
                        "type": "ot",
                        "source": "on_duty_ot",
                        "sourceLabel": f"OT Punch {p.sequence}",
                        "counted": False,
                    },
                )
            )
        rows.sort(key=lambda r: r[0])
        return [r[1] for r in rows]

    def _day_facts(self, emp, d: dt.date) -> dict:
        rec = self.records.get((emp.pk, d))
        future = d > self.today
        punches = [] if future else self._punches(emp.pk, d)
        counted = [p for p in punches if p["counted"]]
        first = (
            _hm(rec.first_punch) if rec is not None and rec.first_punch else (counted[0]["time"] if counted else None)
        )
        last = (
            _hm(rec.last_punch)
            if rec is not None and rec.last_punch
            else (counted[-1]["time"] if len(counted) > 1 else None)
        )
        if future:
            status, label = "future", "Still to come"
        elif rec is not None:
            status, label = rec.status, DAY_STATUS_LABELS.get(rec.status, (rec.status or "").replace("_", " ").title())
        else:
            status, label = None, "Not worked out yet"
        notes = []
        if future:
            notes.append("Still to come")
        elif rec is None:
            notes.append("The attendance of this day has not been worked out yet")
        else:
            if rec.source == "manual":
                notes.append(f"Set by HR: {rec.override_note}" if rec.override_note else "Set by HR")
            if rec.provisional_until is not None and rec.provisional_until > timezone.now():
                notes.append("The day is still running")
            if rec.compensation_note:
                notes.append(rec.compensation_note)
        return {
            "rec": rec,
            "future": future,
            "date": d.isoformat(),
            "status": status,
            "statusLabel": label,
            "firstPunch": first,
            "lastPunch": last,
            "punches": punches,
            "notes": notes,
        }

    def _shift_json(self, emp, d: dt.date) -> dict | None:
        shift = self._shift(emp, d)
        if shift is None:
            return None
        return {"name": shift.name, "start": _hm(shift.start_time), "end": _hm(shift.end_time)}

    def earned_day(self, emp, d: dt.date | None, *, record=None, ot_kind: bool = False) -> dict | None:
        if emp is None or d is None:
            return None
        facts = self._day_facts(emp, d)
        rec = facts["rec"]
        notes = list(facts["notes"])
        if ot_kind and record is not None:
            extra = record.ot_minutes
            if _ot_next_day(record):
                notes.append(f"Last punch {_hm(record.last_punch_out)} on the next day")
        else:
            extra = rec.ot_extra_minutes if rec is not None else None
        return {
            "date": facts["date"],
            "shift": self._shift_json(emp, d),
            "status": facts["status"],
            "statusLabel": facts["statusLabel"],
            "firstPunch": facts["firstPunch"],
            "lastPunch": facts["lastPunch"],
            "punches": facts["punches"],
            "extraMinutes": extra,
            "note": " · ".join(notes) or None,
        }

    def requested_day(self, emp, d: dt.date | None) -> dict | None:
        if emp is None or d is None:
            return None
        from .ot_claims import _late_minutes

        facts = self._day_facts(emp, d)
        rec = facts["rec"]
        shift = self._shift(emp, d)
        late = None
        if rec is not None:
            late = (_late_minutes(rec, shift) if rec.is_late else 0) if rec.first_punch else None
        return {
            "date": facts["date"],
            "status": facts["status"],
            "statusLabel": facts["statusLabel"],
            "firstPunch": facts["firstPunch"],
            "lastPunch": facts["lastPunch"],
            "punches": facts["punches"],
            "isLate": bool(rec.is_late) if rec is not None else None,
            "lateMinutes": late,
            "earns": _number(rec.shifts_earned) if rec is not None and rec.shifts_earned is not None else None,
            "note": " · ".join(facts["notes"]) or None,
            # additive: the shift in force that day (what Late was judged against)
            "shift": self._shift_json(emp, d),
        }

    # ── the approval ──
    def _stage(self, key: str, obj) -> str | None:
        if getattr(obj, "status", None) != "pending":
            return None
        key = approval.routed_key(key, obj)
        cfg = approval.get_config(key)
        if not cfg.steps:
            return None
        roles = approval.holding_roles(cfg.steps, approval.approved_roles(approval.trail_of(key, obj)))
        if approval.HOD in roles and approval.HR in roles:
            return STAGE_EITHER
        if approval.HR in roles:
            return STAGE_HR
        if approval.HOD in roles:
            return STAGE_HOD
        return None

    def _trail(self, key: str, obj, *, submitted: dict, legacy: dict | None = None, closing: dict | None = None):
        out = [submitted]
        stored = getattr(obj, "approval_trail", None)
        for e in approval.trail_of(approval.routed_key(key, obj), obj):
            decision = e.get("decision")
            if decision not in ("approved", "rejected"):
                continue
            role = e.get("role")
            action = decision
            if role == "system":
                action = "cancelled" if decision == "rejected" else decision
            elif (
                decision == "approved"
                and role == approval.HR
                and str(e.get("comment") or "").startswith("Assigned by HR")
            ):
                action = "assigned"  # HR assigned it at once (ot_claims.create_claim assign)
            out.append(
                {
                    "role": role,
                    "roleLabel": ROLE_LABELS.get(role),
                    "name": e.get("by"),
                    "action": action,
                    "at": ist_iso(e.get("at")),
                    "comment": e.get("comment") or None,
                }
            )
        if stored is None and legacy is not None:
            out.append(legacy)  # decided before the approval trail existed: the row's own stamps
        if closing is not None:
            out.append(closing)
        return out

    @staticmethod
    def _closing(trail: list[dict], status: str) -> tuple[str | None, str | None]:
        """(decidedAt, remarks): when the request reached its final state, and the latest remark of a decision."""
        decisions = [e for e in trail[1:] if e.get("action") != "submitted"]
        decided_at = decisions[-1]["at"] if (decisions and status != "pending") else None
        remark = next((e["comment"] for e in reversed(decisions) if e.get("comment")), None)
        return decided_at, remark

    # ── one claim ──
    def claim(self, c) -> dict:
        from . import comp_expiry
        from .compensation_claims import status_label
        from .models import HolidayWorkClaim

        emp = self.employees.get(c.employee_id)
        plan = self.plans[("claim", c.id)]
        kind = c.kind or HolidayWorkClaim.KIND_HOLIDAY_WORK
        record = self.overtime.get(c.overtime_record_id) if c.overtime_record_id else None

        if kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
            ctype = TYPE_OT_ALLOWANCE
        elif kind == HolidayWorkClaim.KIND_OT_SHIFT:
            ctype = TYPE_OT_SHIFT
        elif kind == HolidayWorkClaim.KIND_BIRTHDAY:
            ctype = TYPE_BIRTHDAY_CREDIT
        elif kind == HolidayWorkClaim.KIND_USE_BALANCE:
            ctype = TYPE_USE_BALANCE
        else:
            ctype = TYPE_SUNDAY_WORK if day_kind(c.work_date, self.holidays) == "sunday" else TYPE_HOLIDAY_WORK

        # earned
        if kind == HolidayWorkClaim.KIND_USE_BALANCE:
            sources = plan["sources"] or []
            days = sorted({s["day"] for s in sources})
            label = (
                f"From the balance (earned on {_and_list([day_label(d) for d in days])})"
                if days
                else "From the balance"
            )
            earned = {
                "date": _ymd(plan["earned"]),
                "label": label,
                "sources": [
                    {"date": s["day"].isoformat(), "label": s["label"], "shifts": _number(s["shifts"])} for s in sources
                ],
            }
        elif ctype in (TYPE_OT_ALLOWANCE, TYPE_OT_SHIFT):
            earned = {"date": c.work_date.isoformat(), "label": f"OT on {day_label(c.work_date)}"}
        elif ctype == TYPE_BIRTHDAY_CREDIT:
            earned = {"date": c.work_date.isoformat(), "label": f"Birthday on {_plain_day(c.work_date)}"}
        else:
            earned = {"date": c.work_date.isoformat(), "label": f"Worked on {day_label(c.work_date)}"}

        requested = None
        if plan["requested"] is not None:
            shifts = plan["requested_shifts"]
            requested = {
                "date": plan["requested"].isoformat(),
                "label": day_label(plan["requested"]),
                "portion": FULL if shifts is not None and shifts == ONE else None,
                "shifts": _number(shifts) if shifts is not None else None,
            }

        earned_day = self.earned_day(emp, plan["earned_day"], record=record, ot_kind=kind in HolidayWorkClaim.OT_KINDS)
        requested_day = self.requested_day(emp, plan["requested"])

        if kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
            value = {"shifts": None, "minutes": c.minutes, "text": f"{int(c.minutes or 0)} min late-in allowance"}
        else:
            value = {"shifts": _number(c.shifts), "minutes": None, "text": f"{shifts_text(c.shifts or 0)} shift"}

        expired = c.status == HolidayWorkClaim.STATUS_REJECTED and (
            c.reviewed_by == comp_expiry.SYSTEM_ACTOR
            or any(e.get("role") == "system" for e in (c.approval_trail or []) if e.get("decision") == "rejected")
        )
        status = "expired" if expired else c.status
        applies_on = plan["requested"] if kind == HolidayWorkClaim.KIND_OT_ALLOWANCE else None
        status_text = EXPIRED_LABEL if expired else status_label(c, applies_on)

        role = c.raised_by_role or HolidayWorkClaim.RAISED_BY_HR
        name = c.requested_by or (full_name(emp) if role == HolidayWorkClaim.RAISED_BY_EMPLOYEE and emp else None)
        submitted = {
            "role": role,
            "roleLabel": ROLE_LABELS.get(role),
            "name": name,
            "action": "submitted",
            "at": ist_iso(c.created_at),
            "comment": None,
        }
        legacy = None
        if c.status != HolidayWorkClaim.STATUS_PENDING and c.reviewed_by:
            legacy = {
                "role": None,
                "roleLabel": None,
                "name": c.reviewed_by,
                "action": c.status,
                "at": ist_iso(c.reviewed_at),
                "comment": c.review_comment or None,
            }
        # (the trail follows the claim's own pipeline: approval.routed_key sends an hr_step claim to compensation_placement)
        trail = self._trail("holiday_work", c, submitted=submitted, legacy=legacy)
        decided_at, remarks = self._closing(trail, c.status)
        if c.status != HolidayWorkClaim.STATUS_PENDING:
            decided_at = decided_at or ist_iso(c.reviewed_at)
            remarks = remarks or c.review_comment or None

        return {
            "type": ctype,
            "typeLabel": TYPE_LABELS[ctype],
            "earned": earned,
            "requested": requested,
            "submittedAt": ist_iso(c.created_at),
            "submittedBy": {"name": name, "role": role},
            "raisedByRole": role,
            "reason": c.reason or None,
            "why": self._claim_why(c, ctype, record, earned_day, plan),
            "value": value,
            "evidence": {"earnedDay": earned_day, "requestedDay": requested_day},
            "status": status,
            "statusLabel": status_text,
            "stage": self._stage("holiday_work", c),
            "trail": trail,
            "decidedAt": decided_at,
            "remarks": remarks,
            **self._claim_expiry(c, kind, plan),
        }

    def _claim_expiry(self, c, kind: str, plan: dict) -> dict:
        """{expiresOn, claimBy, usableFrom, usableUntil, expiryLabel} (EXPIRY_KEYS): the claim deadline and the usable
        days of what the request is for; a use of the balance: those of its source credit with the latest deadline."""
        none = dict.fromkeys(EXPIRY_KEYS)
        rule_kind = WINDOW_KINDS.get(kind)
        if rule_kind is None or self.rules is None:
            return none
        if kind != "use_balance":
            return self.rules.expiry_json(c.work_date, rule_kind)
        days = [src["day"] for src in (plan["sources"] or [])]
        ends = [self.rules.claim_by(d, rule_kind) for d in days]
        if not ends or any(e is None for e in ends):
            return none
        latest = max(zip(ends, days))[1]
        return self.rules.expiry_json(latest, rule_kind)

    def _day_phrase(self, day: dict | None) -> str | None:
        if not day:
            return None
        first, last = day.get("firstPunch"), day.get("lastPunch")
        if first and last and first != last:
            return f"Punched {first}-{last}"
        if first:
            return f"Punched in at {first} (no later punch)"
        return None

    def _claim_why(self, c, ctype: str, record, earned_day: dict | None, plan: dict) -> str:
        if ctype in (TYPE_OT_ALLOWANCE, TYPE_OT_SHIFT):
            if record is not None:
                tail = " on the next day" if _ot_next_day(record) else ""
                end = f" {_hm(record.shift_end_time)}" if record.shift_end_time else ""
                return (
                    f"Worked {duration_text(record.ot_minutes)} past the shift end{end} "
                    f"(last punch {_hm(record.last_punch_out)}{tail})"
                )
            rec = self.records.get((c.employee_id, c.work_date))
            shift = earned_day.get("shift") if earned_day else None
            if rec is not None and rec.ot_extra_minutes and shift and shift.get("end"):
                return (
                    f"Worked {duration_text(rec.ot_extra_minutes)} past the shift end {shift['end']} "
                    f"(last punch {_hm(rec.last_punch) or '-'})"
                )
            return (
                f"The overtime record of {day_label(c.work_date)} is no longer on record (the punches were corrected)"
            )
        if ctype in (TYPE_SUNDAY_WORK, TYPE_HOLIDAY_WORK):
            kind = day_kind(c.work_date, self.holidays)
            if kind == "sunday":
                what = "a Sunday"
            elif kind == "holiday":
                what = f"a holiday ({self.holidays[c.work_date]})"
            elif c.work_date.weekday() == 5:
                what = "an off Saturday"
            else:
                what = "a day off"
            phrase = self._day_phrase(earned_day)
            if phrase:
                return f"{phrase} on {what}"
            if earned_day and earned_day.get("status") in ("present", "half_shift"):
                return f"Marked {earned_day['statusLabel']} on {what}"
            return f"No punches on record on {what} ({day_label(c.work_date)})"
        if ctype == TYPE_BIRTHDAY_CREDIT:
            return self._birthday_why(c.work_date, earned_day)
        # a day off from the balance
        sources = plan["sources"] or []
        if not sources:
            return "A day off taken from the compensation balance"
        parts = [f"{shifts_text(s['shifts'])} shift: {s['label']}" for s in sources]
        return f"A day off taken from the compensation balance ({'; '.join(parts)})"

    def _birthday_why(self, birthday: dt.date, earned_day: dict | None) -> str:
        phrase = self._day_phrase(earned_day)
        if phrase:
            return f"{phrase} on the birthday ({day_label(birthday)})"
        if earned_day and earned_day.get("status") in ("present", "half_shift"):
            return f"Marked {earned_day['statusLabel']} on the birthday ({day_label(birthday)})"
        return f"No punches on record on the birthday ({day_label(birthday)})"

    # ── one Birthday Compensation use ──
    def use(self, u) -> dict:
        from . import birthday_compensation as rules

        emp = self.employees.get(u.employee_id)
        earned_day = self.earned_day(emp, u.birthday)
        requested_day = self.requested_day(emp, u.use_date)
        role = u.raised_by_role
        name = u.requested_by or (full_name(emp) if role == "employee" and emp else None)
        submitted = {
            "role": role,
            "roleLabel": ROLE_LABELS.get(role),
            "name": name,
            "action": "submitted",
            "at": ist_iso(u.created_at),
            "comment": None,
        }
        closing = None
        if u.status == "withdrawn":
            # only the one who raised it can withdraw it (birthday_compensation_service.withdraw_use)
            closing = {
                "role": role,
                "roleLabel": ROLE_LABELS.get(role),
                "name": u.withdrawn_by,
                "action": "withdrawn",
                "at": ist_iso(u.withdrawn_at),
                "comment": None,
            }
        trail = self._trail(rules.WORKFLOW, u, submitted=submitted, closing=closing)
        decided_at, remarks = self._closing(trail, u.status)
        if u.status != "pending":
            decided_at = decided_at or ist_iso(u.hr_reviewed_at or u.hod_reviewed_at or u.withdrawn_at)
            remarks = remarks or u.hr_review_comment or u.hod_review_comment or None
        days = Decimal(u.days or 0)
        _first, month_end = rules.month_bounds(u.birthday)
        claim_by = rules.claim_deadline(u.birthday, self.cfg)
        return {
            "type": TYPE_BIRTHDAY_COMPENSATION,
            "typeLabel": TYPE_LABELS[TYPE_BIRTHDAY_COMPENSATION],
            "earned": {"date": u.birthday.isoformat(), "label": f"Birthday on {_plain_day(u.birthday)}"},
            "requested": {
                "date": u.use_date.isoformat(),
                "label": day_label(u.use_date),
                "portion": u.portion,
                "shifts": _number(days),
            },
            "submittedAt": ist_iso(u.created_at),
            "submittedBy": {"name": name, "role": role},
            "raisedByRole": role,
            "reason": u.reason or None,
            "why": self._birthday_why(u.birthday, earned_day),
            "value": {"shifts": _number(days), "minutes": None, "text": f"{days:.2f} day"},
            "evidence": {"earnedDay": earned_day, "requestedDay": requested_day},
            "status": u.status,
            "statusLabel": WITHDRAWN_LABEL if u.status == "withdrawn" else rules.status_label(u),
            "stage": self._stage(rules.WORKFLOW, u),
            "trail": trail,
            "decidedAt": decided_at,
            "remarks": remarks,
            # Birthday Compensation: requested until its claim deadline (2026-12-02: the 8th of the next month by
            # default), used on a day of the birthday month (birthday_compensation.py)
            "expiresOn": claim_by.isoformat(),
            "claimBy": claim_by.isoformat(),
            "usableFrom": _first.isoformat(),
            "usableUntil": month_end.isoformat(),
            "expiryLabel": (
                f"Claim by {claim_by.day} {claim_by.strftime('%b')} "
                f"(for {'an' if month_end.strftime('%B')[0] in 'AEIOU' else 'a'} {month_end.strftime('%B')} day)"
            ),
        }


# ─────────────────────────── the entry points ───────────────────────────


def details_for(claims=(), uses=(), *, today: dt.date | None = None) -> tuple[dict, dict]:
    """({claim id: compDetail | None}, {use id: compDetail | None}) for a list of HolidayWorkClaim rows and
    BirthdayCompensationUse rows, read in a fixed number of queries. Never raises: a block that cannot be built is None
    (logged), so a screen keeps its old view."""
    claims, uses = list(claims or ()), list(uses or ())
    by_claim: dict = {c.pk: None for c in claims if c is not None}
    by_use: dict = {u.pk: None for u in uses if u is not None}
    if not by_claim and not by_use:
        return by_claim, by_use
    batch = _Batch(claims, uses, today)
    # inside a transaction (a write path, a test) a failed read must not poison it: its own savepoint then
    guard = transaction.atomic() if connection.in_atomic_block else nullcontext()
    try:
        with guard:
            batch.load()
    except Exception:
        logger.exception("Loading the compensation details failed")
        return by_claim, by_use
    for c in batch.claims:
        try:
            by_claim[c.pk] = batch.claim(c)
        except Exception:
            logger.exception("The compensation details of claim %s failed", c.pk)
    for u in batch.uses:
        try:
            by_use[u.pk] = batch.use(u)
        except Exception:
            logger.exception("The compensation details of Birthday Compensation %s failed", u.pk)
    return by_claim, by_use


def claim_details(claims, *, today: dt.date | None = None) -> dict:
    """{claim id: compDetail | None} for a list of claims (see details_for)."""
    return details_for(claims, (), today=today)[0]


def use_details(uses, *, today: dt.date | None = None) -> dict:
    """{use id: compDetail | None} for a list of Birthday Compensation uses (see details_for)."""
    return details_for((), uses, today=today)[1]


def claim_detail(claim, *, today: dt.date | None = None) -> dict | None:
    """The compDetail of one claim (a detail endpoint, a decision's answer)."""
    if claim is None:
        return None
    return claim_details([claim], today=today).get(claim.pk)


def use_detail(use, *, today: dt.date | None = None) -> dict | None:
    """The compDetail of one Birthday Compensation use."""
    if use is None:
        return None
    return use_details([use], today=today).get(use.pk)
