"""
Compensation expiry and the balance by claim window (owner brief 2026-12-01; the window and its stored rules are
comp_window.py, Settings -> Compensation -> `expiry`).

Every credit in the compensation balance carries the day it was EARNED: a ledger credit its `date` (the work date of its
claim: the Sunday / holiday worked, the OT day, the birthday), a legacy Alternative Day credit (CompensationLeaveCredit)
the date of its OT record (else the day it was made). Under the rules (kind "balance") a credit can only be used on its
usable days (the earned month, 2026-12-02), and only while its claim deadline (the 8th of the next month by default) has
not passed on the day the use is REQUESTED. "Its window allows" below = both.

What is left of each credit is worked out here, the same way every time (`credit_book`):
  1. an `expired` debit (source "expired") removes the remainder of the one credit it names (expires_entry /
     expires_leave_credit);
  2. every other counted debit (a use of the balance, a credit placed at once, HR's Redeem now), oldest first, consumes:
     the credit of its own claim first (a credit placed at once), then the credit its use was placed from (source_claim),
     then the credits whose window allows both the day it was requested and the day it was used, the one expiring first
     first (FIFO by window end), then any left (a debit from before these rules that no window covers: every shift is
     counted once);
  3. a use request still waiting (use_balance pending) RESERVES what it will consume the same way: a request sent in time
     stays valid until it is decided, so the expiry never takes what it holds.

`available_for(employee, today, day)` = what can be asked for now for `day`: the unreserved remainder of the credits whose
window allows both. `expire_due(today)` (the daily job, comp_expiry_scheduler.py) writes, for every credit whose claim
deadline was before today with an unreserved remainder, ONE `expired` debit of that remainder (date = the claim deadline, a
note saying what expired and when). It is idempotent: a second run finds nothing left; a reserved part freed later (the request
rejected after the window) is expired by the next run. With `pending_survives` off it also cancels (rejects, with a note)
the requests still waiting when their window ended. With the rules switched off it writes nothing. What already expired is
never restored. Birthday Compensation is not part of the balance and is not touched.
"""

from __future__ import annotations

import datetime as dt
import logging
from dataclasses import dataclass, field
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from . import comp_window as win
from .clock import FACTORY_TZ, ist_today

logger = logging.getLogger(__name__)

ZERO = Decimal("0.00")
SOURCE_EXPIRED = "expired"
SYSTEM_ACTOR = "System (compensation expiry)"
BALANCE = win.KIND_BALANCE
# the claim kinds a waiting request is cancelled for (pending_survives off), and the rule kind each follows
CLAIM_KINDS = {
    "ot_allowance": win.KIND_OT_ALLOWANCE,
    "ot_shift": win.KIND_OT_SHIFT,
    "holiday_work": win.KIND_HOLIDAY_WORK,
    "use_balance": win.KIND_BALANCE,
}


def local_date(value) -> dt.date | None:
    if value is None:
        return None
    if isinstance(value, dt.datetime):
        if value.tzinfo is not None:
            value = value.astimezone(FACTORY_TZ)
        return value.date()
    return value


@dataclass
class Credit:
    """One credit of the balance and what is left of it."""

    key: str  # "L<ledger id>" | "C<legacy credit id>"
    employee_id: int
    earned: dt.date
    shifts: Decimal
    source: str
    rules: win.ExpiryRules = field(default_factory=win.ExpiryRules, repr=False)
    ledger_id: int | None = None
    leave_credit_id: int | None = None
    claim_id: int | None = None
    used: Decimal = ZERO  # consumed by counted debits
    expired: Decimal = ZERO  # removed by expired debits
    reserved: Decimal = ZERO  # held by use requests still waiting
    reserved_by: list = field(default_factory=list)  # [(claim id, shifts)]
    # [(claim id | None, shifts)] the counted debits that consumed it (compensation_detail: the credits a use took)
    used_by: list = field(default_factory=list)

    @property
    def window(self) -> tuple[dt.date, dt.date] | None:
        return self.rules.window(self.earned, BALANCE)

    @property
    def expires_on(self) -> dt.date | None:
        """The claim deadline (2026-12-02: no longer the last usable day, see usable)."""
        w = self.window
        return w[1] if w else None

    @property
    def usable(self) -> tuple[dt.date, dt.date] | None:
        """The days it may be used on (None: any day)."""
        return self.rules.use_range(self.earned, BALANCE)

    @property
    def remainder(self) -> Decimal:
        return max(ZERO, self.shifts - self.used - self.expired)

    @property
    def free(self) -> Decimal:
        """What is left and not held by a waiting request."""
        return max(ZERO, self.remainder - self.reserved)

    def allows(self, request_day: dt.date | None = None, use_day: dt.date | None = None) -> bool:
        return self.rules.covers(self.earned, BALANCE, request_day=request_day, use_day=use_day)

    def open_on(self, today: dt.date) -> bool:
        return self.rules.request_open(self.earned, today, BALANCE)

    @property
    def label(self) -> str:
        when = f"{self.earned.strftime('%a')} {self.earned.day} {self.earned.strftime('%b')}"
        return {
            "holiday_work": ("Sunday worked on " if self.earned.weekday() == 6 else "Holiday worked on ") + when,
            "ot_shift": f"OT shift credit of {when}",
            "birthday": f"Birthday credit of {when}",
            "legacy_credit": f"Alternative Day credit of {when}",
        }.get(self.source, f"Compensation credit of {when}")

    def to_json(self) -> dict:
        return {
            "key": self.key,
            "ledgerEntryId": self.ledger_id,
            "legacyCreditId": self.leave_credit_id,
            "claimId": self.claim_id,
            "source": self.source,
            "label": self.label,
            "earnedOn": self.earned.isoformat(),
            # expiresOn = claimBy = the claim deadline; usableFrom / usableUntil = the days it may be used on (2026-12-02)
            **self.rules.expiry_json(self.earned, BALANCE),
            "shifts": float(self.shifts),
            "used": float(self.used),
            "expired": float(self.expired),
            "reserved": float(self.reserved),
            "left": float(self.remainder),
            "free": float(self.free),
        }


def _order(credit: Credit):
    return (credit.expires_on or dt.date.max, credit.earned, credit.key)


def _consume(credits: list[Credit], amount, *, request_day, use_day, preferred=(), reserve=False, claim_id=None):
    """Take `amount` from `credits` (in place): the preferred credits first, then the ones whose window allows both days
    (FIFO by window end), then any left (an older entry no window covers). `reserve` holds instead of consuming. Returns
    what could not be taken."""
    need = Decimal(amount)

    def take(c: Credit):
        nonlocal need
        room = c.free
        if room <= 0 or need <= 0:
            return
        part = min(room, need)
        if reserve:
            c.reserved += part
            c.reserved_by.append((claim_id, part))
        else:
            c.used += part
            c.used_by.append((claim_id, part))
        need -= part

    for c in preferred:
        take(c)
    for c in sorted((c for c in credits if c.allows(request_day, use_day)), key=_order):
        take(c)
    for c in sorted(credits, key=_order):
        take(c)
    return need


def credit_book(employee_ids, rules: win.ExpiryRules | None = None) -> dict[int, list[Credit]]:
    """{employee_id: [Credit]} with what is used, expired and reserved of each (module docstring). A handful of queries
    for any number of employees."""
    from .models import CompensationLeaveCredit, CompensationLedger, HolidayWorkClaim

    rules = rules or win.ExpiryRules.current()
    ids = list(employee_ids)
    book: dict[int, list[Credit]] = {i: [] for i in ids}
    if not ids:
        return book
    by_ledger: dict[int, Credit] = {}
    by_leave: dict[int, Credit] = {}
    by_claim: dict[int, Credit] = {}
    for e in CompensationLedger.objects.filter(
        employee_id__in=ids, entry_type=CompensationLedger.ENTRY_CREDIT
    ).order_by("date", "id"):
        c = Credit(
            f"L{e.id}", e.employee_id, e.date, Decimal(e.shifts), e.source, rules, ledger_id=e.id, claim_id=e.claim_id
        )
        book[e.employee_id].append(c)
        by_ledger[e.id] = c
        if e.claim_id:
            by_claim[e.claim_id] = c
    for lc in (
        CompensationLeaveCredit.objects.filter(employee_id__in=ids, status=CompensationLeaveCredit.STATUS_AVAILABLE)
        .select_related("source_overtime_record")
        .order_by("id")
    ):
        earned = lc.source_overtime_record.date if lc.source_overtime_record else local_date(lc.created_at)
        c = Credit(f"C{lc.id}", lc.employee_id, earned, Decimal("1.00"), "legacy_credit", rules, leave_credit_id=lc.id)
        book[lc.employee_id].append(c)
        by_leave[lc.id] = c

    debits = list(
        CompensationLedger.objects.filter(employee_id__in=ids, entry_type=CompensationLedger.ENTRY_DEBIT)
        .exclude(source=CompensationLedger.SOURCE_LEGACY_CREDIT)
        .select_related("claim")
        .order_by("created_at", "id")
    )
    # 1. expiries first: they name their credit
    for d in debits:
        if d.source != SOURCE_EXPIRED:
            continue
        target = by_ledger.get(d.expires_entry_id) or by_leave.get(d.expires_leave_credit_id)
        if target is not None:
            target.expired += Decimal(d.shifts)
    # 2. the counted debits, oldest first
    for d in debits:
        if d.source == SOURCE_EXPIRED:
            continue
        claim = d.claim
        preferred = []
        if claim is not None:
            own = by_claim.get(claim.id)  # a credit placed at once: its own credit
            if own is not None:
                preferred.append(own)
            if claim.source_claim_id and claim.source_claim_id in by_claim:
                preferred.append(by_claim[claim.source_claim_id])
        requested = local_date(claim.created_at if claim is not None else d.created_at)
        _consume(
            book[d.employee_id],
            Decimal(d.shifts),
            request_day=requested,
            use_day=d.date,
            preferred=preferred,
            claim_id=claim.id if claim is not None else None,
        )
    # 3. what the use requests still waiting hold
    for c in HolidayWorkClaim.objects.filter(
        employee_id__in=ids, kind=HolidayWorkClaim.KIND_USE_BALANCE, status=HolidayWorkClaim.STATUS_PENDING
    ).order_by("created_at", "id"):
        preferred = [by_claim[c.source_claim_id]] if c.source_claim_id in by_claim else []
        _consume(
            book[c.employee_id],
            Decimal(c.shifts),
            request_day=local_date(c.created_at),
            use_day=c.work_date,
            preferred=preferred,
            reserve=True,
            claim_id=c.id,
        )
    return book


def credits_of(employee, rules: win.ExpiryRules | None = None) -> list[Credit]:
    emp_id = getattr(employee, "pk", employee)
    return credit_book([emp_id], rules)[emp_id]


def available_for(employee, today: dt.date, day: dt.date, credits: list[Credit] | None = None) -> Decimal:
    """What of the balance can be asked for today for a day off on `day`: the unreserved remainder of the credits whose
    window allows both (every credit, when the rules do not cover the balance)."""
    credits = credits if credits is not None else credits_of(employee)
    return sum((c.free for c in credits if c.allows(today, day)), ZERO)


def credit_of_claim(credits: list[Credit], claim_id: int) -> Credit | None:
    return next((c for c in credits if c.claim_id == claim_id), None)


def open_credits(credits: list[Credit], today: dt.date) -> list[Credit]:
    """The credits that can still be asked for today (window open, something unreserved left), soonest-expiring first."""
    return sorted((c for c in credits if c.free > 0 and c.open_on(today)), key=_order)


def use_refusal(employee, today: dt.date, day: dt.date, shifts, credits: list[Credit] | None = None):
    """(code, sentence) when `shifts` of the balance cannot be asked for on `day` today because of the window rule, else
    None. Codes: expired (what is left can no longer be asked for), day_outside_window (some can, but not for that day),
    not_eligible (not enough for that day). The plain "not enough balance" answer stays the caller's."""
    from .compensation_shared import shifts_text

    credits = credits if credits is not None else credits_of(employee)
    here = available_for(employee, today, day, credits)
    if Decimal(shifts) <= here:
        return None
    if sum((c.free for c in credits), ZERO) < Decimal(shifts):
        return None  # not enough balance at all: the caller's own answer
    still_open = open_credits(credits, today)
    if not still_open:
        late = next((c for c in sorted(credits, key=_order) if c.free > 0), None)
        when = f" {late.label} expired on {win.long(late.expires_on)}." if late and late.expires_on else ""
        return (
            "expired",
            f"The compensation left in the balance can no longer be used: {late.rules.rule_text() if late else ''}"
            f"{when}".strip(),
        )
    if here <= 0:
        parts = []
        for c in still_open[:3]:
            u = c.usable
            span = f"from {win.short(u[0])} to {win.short(u[1])}" if u else "on any day"
            parts.append(f"{shifts_text(c.free)} shift ({c.label}) can be used {span}")
        return (
            "day_outside_window",
            f"{win.long(day)} is outside the window of the compensation left: {'; '.join(parts)}.",
        )
    return (
        "not_eligible",
        f"Only {shifts_text(here)} shift of the balance can be used on {win.long(day)} (compensation whose window "
        f"includes this day), so {shifts_text(shifts)} cannot be used.",
    )


def expiring(credits: list[Credit], today: dt.date, limit: int = 5) -> list[dict]:
    """[{shifts, expiresOn, claimBy, usableFrom, usableUntil, label, credits}] the next expiries of the balance (what is
    left and not held, by claim deadline). label "Claim by 8 Dec (for a November day)"; the usable days only when every
    credit of the group shares them (else null and the label names the deadline alone)."""
    groups: dict[dt.date, Decimal] = {}
    members: dict[dt.date, list] = {}
    for c in open_credits(credits, today):
        if c.expires_on is None:
            continue
        groups[c.expires_on] = groups.get(c.expires_on, ZERO) + c.free
        members.setdefault(c.expires_on, []).append(c)
    out = []
    for day in sorted(groups)[:limit]:
        group = members[day]
        spans = {c.usable for c in group}
        first = group[0]
        same = len(spans) == 1 and first.usable is not None
        out.append(
            {
                "shifts": float(groups[day].quantize(Decimal("0.01"))),
                "expiresOn": day.isoformat(),
                "claimBy": day.isoformat(),
                "usableFrom": first.usable[0].isoformat() if same else None,
                "usableUntil": first.usable[1].isoformat() if same else None,
                "label": first.rules.expiry_text(first.earned, BALANCE) if same else f"Claim by {win.short(day)}",
                "credits": [c.label for c in group],
            }
        )
    return out


# ─────────────────────────── the daily expiry ───────────────────────────


def _note(c: Credit, amount: Decimal) -> str:
    from .compensation_shared import shifts_text

    return f"Expired: {c.label}, {shifts_text(amount)} shift not claimed by {win.short(c.expires_on)}"


def expire_employee(employee_id: int, today: dt.date, rules: win.ExpiryRules, actor: str = SYSTEM_ACTOR) -> list[dict]:
    """Expire what is due for ONE employee, under the employee-row lock (the lock every balance change takes)."""
    from .models import CompensationLedger, Employee

    written = []
    with transaction.atomic():
        if Employee.objects.select_for_update().filter(pk=employee_id).first() is None:
            return written
        for c in credits_of(employee_id, rules):
            if c.expires_on is None or c.open_on(today):
                continue  # no deadline, or still open (the deadline is today at the earliest)
            amount = c.free
            if amount <= 0:
                continue
            CompensationLedger.objects.create(
                employee_id=employee_id,
                entry_type=CompensationLedger.ENTRY_DEBIT,
                shifts=amount,
                date=c.expires_on,
                source=SOURCE_EXPIRED,
                note=_note(c, amount),
                created_by=actor,
                expires_entry_id=c.ledger_id,
                expires_leave_credit_id=c.leave_credit_id,
            )
            written.append({"credit": c.key, "label": c.label, "shifts": amount, "expiresOn": c.expires_on})
    return written


def candidates() -> set[int]:
    """The employees that may have something to expire: any ledger credit or available legacy credit."""
    from .models import CompensationLeaveCredit, CompensationLedger

    ids = set(
        CompensationLedger.objects.filter(entry_type=CompensationLedger.ENTRY_CREDIT).values_list(
            "employee_id", flat=True
        )
    )
    ids |= set(
        CompensationLeaveCredit.objects.filter(status=CompensationLeaveCredit.STATUS_AVAILABLE).values_list(
            "employee_id", flat=True
        )
    )
    return ids


def pending_window_end(claim, rules: win.ExpiryRules, book: dict | None = None) -> dt.date | None:
    """The day a waiting request's window ends (None: no window). An OT / holiday-work claim: the window of its work
    date; a use of the balance: the latest window among the credits it holds."""
    kind = CLAIM_KINDS.get(claim.kind)
    if kind is None:
        return None
    if claim.kind != "use_balance":
        return rules.expires_on(claim.work_date, kind)
    book = book if book is not None else credit_book([claim.employee_id], rules)
    ends = [
        c.expires_on for c in book.get(claim.employee_id, []) if any(cid == claim.id for cid, _part in c.reserved_by)
    ]
    if not ends or any(e is None for e in ends):
        return None
    return max(ends)


def cancel_expired_requests(today: dt.date, rules: win.ExpiryRules) -> list[int]:
    """`pending_survives` off: reject (with a note) every request still waiting whose window ended before today."""
    from .models import HolidayWorkClaim

    if rules.pending_survives or not rules.enabled:
        return []
    waiting = list(
        HolidayWorkClaim.objects.filter(status=HolidayWorkClaim.STATUS_PENDING, kind__in=list(CLAIM_KINDS)).order_by(
            "id"
        )
    )
    book = credit_book({c.employee_id for c in waiting if c.kind == "use_balance"}, rules)
    cancelled = []
    for c in waiting:
        end = pending_window_end(c, rules, book)
        if end is None or today <= end:
            continue
        note = (
            f"Cancelled automatically: still waiting when its claim window ended on {win.long(end)} "
            "(Settings > Compensation: requests waiting at the window end are cancelled)."
        )
        with transaction.atomic():
            locked = HolidayWorkClaim.objects.select_for_update().filter(pk=c.pk, status="pending").first()
            if locked is None:
                continue
            now = timezone.now()
            locked.status = HolidayWorkClaim.STATUS_REJECTED
            locked.reviewed_by = SYSTEM_ACTOR
            locked.reviewed_at = now
            locked.review_comment = note
            locked.approval_trail = list(locked.approval_trail or []) + [
                {"role": "system", "decision": "rejected", "by": SYSTEM_ACTOR, "at": now.isoformat(), "comment": note}
            ]
            locked.save()
            cancelled.append(locked.pk)
    return cancelled


def expire_due(today: dt.date | None = None, employee_ids=None, actor: str = SYSTEM_ACTOR) -> dict:
    """The daily job: cancel the requests whose window ended (only with pending_survives off), then one `expired` debit
    for every credit whose window ended before `today` with an unreserved remainder. Idempotent. Returns {today,
    enabled, employees, credits, shifts, cancelled, items}."""
    today = today or ist_today()
    rules = win.ExpiryRules.current()
    summary = {"today": today.isoformat(), "enabled": rules.enabled, "employees": 0, "credits": 0, "shifts": 0.0}
    if not rules.enabled:
        return {**summary, "cancelled": [], "items": []}
    cancelled = cancel_expired_requests(today, rules)
    ids = sorted(candidates() if employee_ids is None else set(employee_ids))
    items = []
    employees = set()
    for emp_id in ids:
        try:
            done = expire_employee(emp_id, today, rules, actor)
        except Exception:
            logger.exception("Expiring the compensation of employee %s failed", emp_id)
            continue
        if done:
            employees.add(emp_id)
            items.extend({**i, "employeeId": emp_id} for i in done)
    total = sum((i["shifts"] for i in items), ZERO)
    return {
        **summary,
        "employees": len(employees),
        "credits": len(items),
        "shifts": float(total),
        "cancelled": cancelled,
        "items": [{**i, "shifts": float(i["shifts"]), "expiresOn": i["expiresOn"].isoformat()} for i in items],
    }
