"""Production Payroll period workflow (owner 2026-11-16; pages 2026-12-03): the Staff Payroll month workflow, per pay
period of a cycle.

Everything here is added ON TOP of the production engine (payroll_views._generate_production_payroll). Nothing in this module
works out or changes a payroll figure: it decides which list a production payroll shows up in, freezes and locks a pay
period, and records that the period was paid (in a payment batch).

WEEKLY SOURCE OF TRUTH (owner 2026-12-04, production_consolidation.py): only WEEKS are generated and finalized here, for
every production worker of every category (rows stamped Payroll.pay_category). There is NO Confirm step any more (confirm /
unconfirm refuse, a Confirm row freezes nothing, Unlock goes back to Generated); a week's Payroll Done is refused while This
Period holds a worker with no category; its Mark as Paid pays the rows stamped Weekly only (payable_rows); a week inside a
finalized BiWeekly / Monthly window cannot be unlocked. BiWeekly / Monthly periods here are the OLD per-cycle ones (history);
their windows are finalized, unlocked and paid by production_consolidation. What follows about Confirm describes history.

    The rows of one period of a cycle: the production payrolls generated for exactly that period on the cycle (and older rows
    with no cycle stamped whose worker is on the cycle now), active workers only, as every payroll list shows them.

    This Period   MAIN_Q: the Records, their totals, the bank file, the Salary Statement and its reports - every row that is
                  not held, not parked, not released and not a Missed Payroll row (owner 2026-12-03, "separate only").
    Hold          (owner 2026-12-03, reversing "no hold for production") the worker's hold lasts UNTIL UNHOLD: it lives on
                  StaffPayrollStanding (hold / hold_from / hold_since / hold_by / hold_reason), the same row staff use, and
                  covers every period whose last day is on or after hold_from. The engine holds such a row when it saves it
                  (apply_hold) and never releases one; only Unhold does. Hold / Unhold only while the period is OPEN.
    New Joiners   rows PARKED by the engine (park_if_needed): the worker joined during the period ("new_joiner"), or this
                  is their first period on the cycle after a move from another cycle ("transfer"). Calculated as usual, out
                  of This Period until HR presses Add to payroll (only while the period is OPEN); added stays added.
    Confirm       confirm(): HR checked the period; every This Period row is marked Cleared. Generate, regenerate, adjust,
                  Mark as Cleared, Excess, Hold, Unhold and Add are refused (is_frozen / assert_editable) until Undo
                  confirm (with a reason). Payroll Done needs it.
    Payroll Done  finalize(): the period is LOCKED. Refused before the period has ended, with nothing in This Period, or
                  before Confirm. Held / parked / skipped / inactive workers of a finalized period can only be moved to
                  Missed Payroll (missed_payroll/service.move_production), never back into the period.
    Mark as Paid  mark_paid(): HR enters the day the money was paid; every This Period row not paid yet gets payment status
                  Paid AND goes into ONE new payment batch (production_payment_batches.py), in one transaction: the bank file
                  is made per batch only, nobody is ever in two batches, a double click never pays twice.
    Unlock        unlock(): a finalized period nothing of which is paid goes back to Confirmed (with a reason; Payroll
                  Done's rights). Refused once paid, once someone of it was moved to Missed Payroll, and once a worker of it
                  is confirmed / finalized / paid on Missed Payroll for the period's month.

What the employee apps call Paid (payroll_month_workflow.employee_sees_paid): a production period row is Paid only from its
payment status (Mark as Paid, or Missed Payroll's Paid) - never from Cleared, which Confirm sets on every row.

Who may act (permission_tree.py, production_payroll.*, all at Edit): Confirm / Undo confirm = .confirm plus the account's
"Mark a salary as cleared" switch; Payroll Done = .finalize, Mark as Paid = .mark_paid (these three also need a whole-company
login: a period is one schedule for every unit); Hold / Unhold = .hold; Add to payroll = .new_joiners; Adjust = .adjust;
Mark as Cleared = Production Payroll edit plus the "Mark a salary as cleared" switch.
"""

from __future__ import annotations

from datetime import date, datetime

from django.db import IntegrityError, transaction
from django.db.models import Count, Max, Min, Q, Sum
from django.utils import timezone

from .branch_scope import get_branch_scope, scope_to_branch
from .clock import FACTORY_TZ, ist_today
from .compensation_shared import parse_join_date
from .models import (
    Employee,
    MissedPayroll,
    Payroll,
    ProductionCycleTransfer,
    ProductionMissedMove,
    ProductionPaymentBatch,
    ProductionPeriodClose,
    ProductionPeriodConfirm,
    StaffPayrollStanding,
)
from .production_coverage import fmt_day, fmt_range
from .production_cycles import CATEGORY_LABELS, CONSOLIDATED, CYCLE_LABELS, UNASSIGNED, WEEKLY, category_of
from .production_period import period_ended

# Which list a production payroll of a period is in (owner 2026-12-03)
MISSED_Q = Q(source=Payroll.SOURCE_MISSED_PAYROLL)
# This Period: the records, totals, bank file, statement and reports
MAIN_Q = Q(new_joiner_parked=False, on_hold=False, released_from__isnull=True) & ~MISSED_Q
# parked by the engine (New Joiners, held or not)
PARKED_Q = Q(new_joiner_parked=True)
# the Hold page's rows (a held new joiner is on Hold)
HOLD_Q = Q(on_hold=True) & ~MISSED_Q
# the New Joiners page's rows
NEW_JOINER_Q = Q(new_joiner_parked=True, on_hold=False) & ~MISSED_Q

# The permission keys of the workflow (permission_tree.py)
KEY_SECTION = "production_payroll"
KEY_FINALIZE = "production_payroll.finalize"
KEY_MARK_PAID = "production_payroll.mark_paid"
KEY_NEW_JOINERS = "production_payroll.new_joiners"
KEY_ADJUST = "production_payroll.adjust"
KEY_GENERATE = "production_payroll.generate"
KEY_EXPORTS = "production_payroll.exports"
KEY_CONFIRM = "production_payroll.confirm"
KEY_HOLD = "production_payroll.hold"
KEY_BATCHES = "production_payroll.batches"
KEY_MISSED = "missed_payroll"

NOTE_BACKFILL = "Cleared before the period workflow"

WHOLE_COMPANY_ONLY = (
    "Only a whole-company login can do this: a pay period is one schedule for every unit. A unit login can see the "
    "period's status but not change it."
)


def cycle_label(cycle: str | None) -> str:
    return CYCLE_LABELS.get(cycle or "", "No pay cycle")


def period_label(cycle: str, start: date, end: date) -> str:
    """'BiWeekly 2 Nov – 15 Nov 2026'."""
    return f"{cycle_label(cycle)} {fmt_range(start, end)}"


# ─────────────────────────────────────────────────────────────────────────────
#  The rows of a period
# ─────────────────────────────────────────────────────────────────────────────


def cycle_q(cycle: str, prefix: str = "") -> Q:
    """Rows of a cycle: generated on it, or generated before the cycles existed (none stamped) for a worker on it now."""
    return Q(**{f"{prefix}pay_cycle": cycle}) | Q(
        **{f"{prefix}pay_cycle__isnull": True, f"{prefix}employee__production_pay_cycle": cycle}
    )


def period_rows(cycle: str, start: date, end: date):
    """Every production payroll of one period of a cycle, company-wide, active workers only."""
    return Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_SHIFT, period_start=start, period_end=end, employee__status="active"
    ).filter(cycle_q(cycle))


def category_q(category: str, prefix: str = "") -> Q:
    """Rows of a WEEKLY-grid period stamped with a pay category (owner 2026-12-04, Payroll.pay_category): "weekly" also
    takes the rows from before the stamp existed (NULL: they were the Weekly cycle's own rows)."""
    if category == WEEKLY:
        return Q(**{f"{prefix}pay_category": WEEKLY}) | Q(**{f"{prefix}pay_category__isnull": True})
    return Q(**{f"{prefix}pay_category": category})


def row_category(payroll: Payroll) -> str:
    """The pay category of a production row: its stamp (2026-12-04), else the cycle it was generated on (a row from
    before the stamp), else its worker's category now (a row from before the cycles)."""
    if payroll.pay_category:
        return payroll.pay_category
    if payroll.pay_cycle:
        return payroll.pay_cycle
    return category_of(getattr(payroll, "employee", None))


def category_label(category: str | None) -> str:
    return CATEGORY_LABELS.get(category or "", "No pay category")


def all_period_rows(cycle: str, start: date, end: date):
    """Every production payroll of one period of a cycle, active or not (Not Included, the unlock checks)."""
    return Payroll.objects.filter(salary_mode=Payroll.SALARY_MODE_SHIFT, period_start=start, period_end=end).filter(
        cycle_q(cycle)
    )


def row_cycle(payroll: Payroll) -> str | None:
    """The cycle a production row belongs to: the one it was generated on, or (an older row) its worker's cycle now."""
    if payroll.pay_cycle:
        return payroll.pay_cycle
    emp = getattr(payroll, "employee", None)
    return getattr(emp, "production_pay_cycle", None)


def is_production_period_row(payroll: Payroll) -> bool:
    return payroll.period_start is not None and payroll.period_end is not None


def month_of(end: date) -> tuple[int, int]:
    """The calendar month a period belongs to: the month of its last day (Payroll.month / year, the advance schedule, a
    Missed Payroll entry)."""
    return end.month, end.year


# ─────────────────────────────────────────────────────────────────────────────
#  The lock (Payroll Done) and the freeze (Confirm)
# ─────────────────────────────────────────────────────────────────────────────


class PeriodLocked(Exception):
    """A write to a frozen (confirmed or finalized) production period: answered as a 409 with this plain message."""


def period_close(cycle: str, start: date, end: date) -> ProductionPeriodClose | None:
    return ProductionPeriodClose.objects.filter(cycle=cycle, period_start=start, period_end=end).first()


def is_locked(cycle: str | None, start: date | None, end: date | None) -> bool:
    """Finalized (Payroll Done)."""
    if not cycle or start is None or end is None:
        return False
    return ProductionPeriodClose.objects.filter(cycle=cycle, period_start=start, period_end=end).exists()


def locked_message(cycle: str, start: date, end: date) -> str:
    return (
        f"{period_label(cycle, start, end)} is finalized (Payroll Done) and locked: its payroll can no longer be "
        "generated, recomputed, adjusted or changed."
    )


def assert_open(cycle: str, start: date, end: date) -> None:
    if is_locked(cycle, start, end):
        raise PeriodLocked(locked_message(cycle, start, end))


def period_confirm(cycle: str, start: date, end: date) -> ProductionPeriodConfirm | None:
    return ProductionPeriodConfirm.objects.filter(cycle=cycle, period_start=start, period_end=end).first()


def is_confirmed(cycle: str | None, start: date | None, end: date | None) -> bool:
    if not cycle or start is None or end is None:
        return False
    return ProductionPeriodConfirm.objects.filter(cycle=cycle, period_start=start, period_end=end).exists()


def is_frozen(cycle: str | None, start: date | None, end: date | None) -> bool:
    """Finalized: the period's payroll may not be generated again or changed, and nobody joins or leaves it. (Confirm froze
    a period too from 2026-12-03; production has no Confirm step since 2026-12-04, so a Confirm row left from those days
    freezes nothing.)"""
    return is_locked(cycle, start, end)


def confirmed_message(cycle: str, start: date, end: date) -> str:
    return (
        f"{period_label(cycle, start, end)} is confirmed: press Undo confirm on This Period before generating it again "
        "or changing who is in it."
    )


def frozen_message(cycle: str, start: date, end: date) -> str:
    return locked_message(cycle, start, end)


def assert_editable(cycle: str, start: date, end: date) -> None:
    """Raise PeriodLocked when the period is finalized (the engine, generate, adjust, Excess, Hold, Add)."""
    if is_locked(cycle, start, end):
        raise PeriodLocked(locked_message(cycle, start, end))


def row_locked(payroll: Payroll) -> bool:
    """Is this production row in a finalized period? (Attendance edits of its days are refused.)"""
    if not is_production_period_row(payroll):
        return False
    return is_locked(row_cycle(payroll), payroll.period_start, payroll.period_end)


def row_locked_message(payroll: Payroll) -> str:
    return locked_message(row_cycle(payroll) or "", payroll.period_start, payroll.period_end)


def row_frozen(payroll: Payroll) -> bool:
    """Is this production row in a confirmed or finalized period? (Adjust and Mark as Cleared are refused.)"""
    if not is_production_period_row(payroll):
        return False
    return is_frozen(row_cycle(payroll), payroll.period_start, payroll.period_end)


def row_frozen_message(payroll: Payroll) -> str:
    return frozen_message(row_cycle(payroll) or "", payroll.period_start, payroll.period_end)


# ─────────────────────────────────────────────────────────────────────────────
#  New joiners and workers who moved here: parked until HR adds them
# ─────────────────────────────────────────────────────────────────────────────


def joined_in(emp, start: date, end: date) -> date | None:
    """The join date when it falls inside [start, end] (Employee.join_date is free text: unreadable = not new)."""
    joined = parse_join_date(getattr(emp, "join_date", None))
    return joined if joined is not None and start <= joined <= end else None


def latest_move_in(employee_id: int, cycle: str) -> ProductionCycleTransfer | None:
    """The worker's latest move INTO this cycle."""
    return (
        ProductionCycleTransfer.objects.filter(employee_id=employee_id, to_cycle=cycle)
        .order_by("-changed_at", "-id")
        .first()
    )


def came_from(move: ProductionCycleTransfer) -> str | None:
    """The cycle a move into a cycle came from: its own from-cycle, or -a move from Unassigned- the cycle the worker was
    taken off before that (Weekly -> Unassigned -> BiWeekly came from Weekly). None: the worker had no cycle before."""
    if move.from_cycle:
        return move.from_cycle
    before = (
        ProductionCycleTransfer.objects.filter(employee_id=move.employee_id, changed_at__lte=move.changed_at)
        .exclude(pk=move.pk)
        .exclude(from_cycle__isnull=True)
        .order_by("-changed_at", "-id")
        .first()
    )
    return before.from_cycle if before is not None else None


def is_first_after_move(payroll: Payroll, cycle: str, move: ProductionCycleTransfer) -> bool:
    """Is this the worker's first payroll on the cycle since the move: generated after it, and no other row of the cycle
    generated after it is for an earlier period?"""
    if payroll.created_at is None or payroll.created_at < move.changed_at:
        return False
    earlier = (
        Payroll.objects.filter(
            employee_id=payroll.employee_id,
            salary_mode=Payroll.SALARY_MODE_SHIFT,
            pay_cycle=cycle,
            created_at__gte=move.changed_at,
            period_start__lt=payroll.period_start,
        )
        .exclude(pk=payroll.pk)
        .exists()
    )
    return not earlier


def moved_in_for(payroll: Payroll, cycle: str) -> ProductionCycleTransfer | None:
    """The move that makes this row the worker's first period here after coming from ANOTHER cycle, or None."""
    move = latest_move_in(payroll.employee_id, cycle)
    if move is None:
        return None
    previous = came_from(move)
    if previous is None or previous == cycle:
        return None
    return move if is_first_after_move(payroll, cycle, move) else None


def park_if_needed(payroll: Payroll, emp, cycle: str | None) -> None:
    """Called by the production engine right after it saved a period row. A worker who joined during the period, or whose
    first period on this cycle this is after a move from another cycle, is PARKED until HR adds them (added_to_payroll_at)
    -never a paid row, never one HR already added. Only the two flags are written (an UPDATE, so the row's "last computed"
    time stays the engine's own), never a figure.

    Weekly source of truth (2026-12-04): a WEEKLY row is parked for a new joiner only. A move between pay categories does
    not change the grid (every worker is generated on the weekly grid), so it parks nobody; the stamp follows the move.
    """
    if not cycle or not is_production_period_row(payroll):
        return
    reason = ""
    if payroll.added_to_payroll_at is None and payroll.payment_status != Payroll.PAYMENT_PAID:
        if cycle != WEEKLY and moved_in_for(payroll, cycle) is not None:
            reason = Payroll.PARKED_TRANSFER
        elif joined_in(emp, payroll.period_start, payroll.period_end) is not None:
            reason = Payroll.PARKED_NEW_JOINER
    parked = bool(reason)
    if bool(payroll.new_joiner_parked) != parked or (payroll.parked_reason or "") != reason:
        Payroll.objects.filter(pk=payroll.pk).update(new_joiner_parked=parked, parked_reason=reason)
        payroll.new_joiner_parked, payroll.parked_reason = parked, reason


# ─────────────────────────────────────────────────────────────────────────────
#  Hold until Unhold (owner 2026-12-03): StaffPayrollStanding, shared with staff
# ─────────────────────────────────────────────────────────────────────────────


def held_in_period(standing: StaffPayrollStanding | None, start: date, end: date) -> bool:
    """Is a period held by the worker's hold? A hold covers every period whose last day is on or after hold_from."""
    if standing is None or not standing.hold:
        return False
    return standing.hold_from is None or standing.hold_from <= end


def standing_map(employee_ids) -> dict[int, StaffPayrollStanding]:
    return {s.employee_id: s for s in StaffPayrollStanding.objects.filter(employee_id__in=list(employee_ids))}


def _hold_changeable(payroll: Payroll) -> bool:
    """A row Hold / Unhold may flip: not paid, not released, not a Missed Payroll row."""
    return (
        payroll.payment_status != Payroll.PAYMENT_PAID
        and not payroll.released_from
        and payroll.source != Payroll.SOURCE_MISSED_PAYROLL
    )


def apply_hold(payroll: Payroll, emp, cycle: str | None = None) -> None:
    """Called by the production engine right after it saved a period row (next to park_if_needed): the row is HELD while
    the worker's hold covers its period. It never RELEASES a held row (only Unhold does). A paid, released or Missed
    Payroll row is left alone. Only the flags are written (an UPDATE), never a figure."""
    if not is_production_period_row(payroll) or payroll.on_hold or not _hold_changeable(payroll):
        return
    standing = StaffPayrollStanding.objects.filter(employee_id=emp.id).first()
    if not held_in_period(standing, payroll.period_start, payroll.period_end):
        return
    changes = {
        "on_hold": True,
        "hold_changed_at": standing.hold_since or timezone.now(),
        "hold_changed_by": standing.hold_by or "",
    }
    Payroll.objects.filter(pk=payroll.pk).update(**changes)
    for field, value in changes.items():
        setattr(payroll, field, value)


def _who(emp) -> dict:
    return {
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "name": f"{emp.first_name} {emp.last_name}".strip(),
    }


MISSED_BUSY = (MissedPayroll.STATUS_CLEARED, MissedPayroll.STATUS_DONE, MissedPayroll.STATUS_PAID)
MISSED_STATUS_WORDS = {
    MissedPayroll.STATUS_MOVED: "waiting to generate",
    MissedPayroll.STATUS_GENERATED: "generated",
    MissedPayroll.STATUS_CLEARED: "cleared",
    MissedPayroll.STATUS_DONE: "done",
    MissedPayroll.STATUS_PAID: "paid",
}


def missed_entries(employee_ids, month: int, year: int) -> dict[int, MissedPayroll]:
    """employee id -> their production Missed Payroll entry of the month."""
    return {
        e.employee_id: e
        for e in MissedPayroll.objects.filter(
            kind=MissedPayroll.KIND_PRODUCTION, month=month, year=year, employee_id__in=list(employee_ids)
        )
    }


def hold_workers(emps, cycle: str, start: date, end: date, hold: bool, actor: str, reason: str = "") -> dict:
    """Hold (until Unhold) or Unhold workers from this period on. Only while the period is OPEN (raises PeriodLocked when
    it is confirmed or finalized: a finalized period's held salaries go to Missed Payroll). The rows of this and later
    periods that are not frozen follow at once (a held row leaves This Period for Hold, an unheld one comes back); a frozen
    period's row keeps what it had; a paid, released or Missed Payroll row never changes. A worker whose month is already
    cleared / done / paid on Missed Payroll cannot be held in it (that salary would be left behind). Returns counts."""
    assert_editable(cycle, start, end)
    now = timezone.now()
    month, year = month_of(end)
    busy = {
        emp_id: e for emp_id, e in missed_entries([e.id for e in emps], month, year).items() if e.status in MISSED_BUSY
    }
    from . import payroll_month_workflow as staff_workflow

    rows_changed, kept_frozen, people, refused = 0, 0, 0, []
    frozen_cache: dict[tuple, bool] = {}
    in_period = set(
        all_period_rows(cycle, start, end)
        .filter(employee_id__in=[e.id for e in emps])
        .values_list("employee_id", flat=True)
    )
    with transaction.atomic():
        for emp in emps:
            # the Weekly page generates every production worker (2026-12-04): any of them may be held there
            if cycle != WEEKLY and emp.production_pay_cycle != cycle and emp.id not in in_period:
                refused.append(
                    {**_who(emp), "reason": f"Not on the {cycle_label(cycle)} cycle and not in this period."}
                )
                continue
            if hold and emp.id in busy:
                word = MISSED_STATUS_WORDS[busy[emp.id].status]
                refused.append(
                    {
                        **_who(emp),
                        "reason": f"Their {end:%B %Y} salary is already {word} on Missed Payroll: it can no longer be held.",
                    }
                )
                continue
            standing = staff_workflow.standing_for(emp)
            if hold:
                if not standing.hold:
                    standing.hold, standing.hold_from, standing.hold_since = True, start, now
                    standing.hold_by, standing.hold_reason = actor, (reason or "")[:500]
                elif standing.hold_from is None or standing.hold_from > start:
                    standing.hold_from = start
                standing.save()
            elif standing.hold:
                # the last hold's since / by / reason stay for tracking (the Hold page lists current holds only)
                standing.hold, standing.hold_from = False, None
                standing.save()
            people += 1
            rows = Payroll.objects.filter(
                employee_id=emp.id,
                salary_mode=Payroll.SALARY_MODE_SHIFT,
                period_start__isnull=False,
                period_end__gte=start,
            ).exclude(on_hold=hold)
            for row in rows.select_related("employee"):
                if not _hold_changeable(row):
                    continue
                if hold_kept(row, hold, frozen_cache):
                    kept_frozen += 1
                    continue
                Payroll.objects.filter(pk=row.pk).update(on_hold=hold, hold_changed_at=now, hold_changed_by=actor)
                rows_changed += 1
    return {"employees": people, "rowsChanged": rows_changed, "keptFrozen": kept_frozen, "refused": refused}


def hold_kept(row: Payroll, hold: bool, cache: dict) -> bool:
    """Must Hold / Unhold leave this (changeable) row as it is? A row of a finalized period keeps what it had - except a
    BiWeekly / Monthly-stamped weekly row (2026-12-04) whose consolidated window is not finalized yet: that category's
    lock is its window, so the row still follows the worker's hold. Unhold never brings back a row moved to Missed Payroll
    from its week (it is paid there), and no row already in a payment batch changes."""
    if hasattr(row, "production_batch_row") and getattr(row, "production_batch_row", None) is not None:
        return True
    key = (row_cycle(row), row.period_start, row.period_end)
    if key not in cache:
        cache[key] = is_frozen(*key)
    if not cache[key]:
        return False
    category = row_category(row)
    if key[0] != WEEKLY or category not in CONSOLIDATED:
        return True
    from . import production_consolidation as consolidation

    win_key = ("window", category, row.period_start, row.period_end)
    if win_key not in cache:
        cache[win_key] = consolidation.closed_window_holding(category, row.period_start, row.period_end) is not None
    if cache[win_key]:
        return True
    if (
        not hold
        and ProductionMissedMove.objects.filter(
            entry__employee_id=row.employee_id, cycle=WEEKLY, period_start=row.period_start, period_end=row.period_end
        ).exists()
    ):
        return True
    return False


def add_workers(emps, cycle: str, start: date, end: date, actor: str) -> dict:
    """Add to Payroll (New Joiners, bulk): the workers' parked rows of this period join This Period. Only while the period
    is OPEN (raises PeriodLocked). A worker with no parked row of the period is refused with the reason."""
    assert_editable(cycle, start, end)
    rows = {
        p.employee_id: p
        for p in period_rows(cycle, start, end)
        .select_related("employee")
        .filter(employee_id__in=[e.id for e in emps])
        .filter(PARKED_Q)
    }
    refused = [
        {**_who(emp), "reason": "Not waiting in New Joiners for this period."} for emp in emps if emp.id not in rows
    ]
    ids = add_to_payroll(list(rows.values()), actor)
    added = [_who(rows[emp.id].employee) for emp in emps if emp.id in rows and rows[emp.id].pk in ids]
    return {"added": added, "payrollIds": ids, "refused": refused}


# ─────────────────────────────────────────────────────────────────────────────
#  Who may act
# ─────────────────────────────────────────────────────────────────────────────


def _hr_user(request):
    from .models import HRUser

    cached = getattr(request, "_pp_hr_user", False)
    if cached is not False:
        return cached
    hr_user_id = (getattr(request, "jwt_user", None) or {}).get("hrUserId")
    hr = HRUser.objects.select_related("role").filter(id=hr_user_id, is_active=True).first() if hr_user_id else None
    try:
        request._pp_hr_user = hr
    except AttributeError:
        pass
    return hr


def level(request, key: str) -> str:
    """hidden / view / edit of one permission key for the caller (a super administrator: edit)."""
    from .permission_registry import effective_permissions, resolve_permission

    hr = _hr_user(request)
    if hr is None:
        return "hidden"
    if hr.is_super_admin:
        return "edit"
    return resolve_permission(effective_permissions(hr), key)


def can(request, key: str) -> bool:
    return level(request, key) == "edit"


def may_clear(request) -> bool:
    """Mark as Cleared on a production payroll: Production Payroll edit, and the account's own "Mark a salary as cleared"
    switch (hr_access, kind payroll_mark_cleared: staff and production) judged against the PRODUCTION payroll's level, so a
    login that may edit production payroll but not staff payroll can still clear, and a switch set off still says no."""
    from . import hr_access
    from .permission_registry import effective_permissions, resolve_permission

    hr = _hr_user(request)
    if hr is None:
        return False
    if hr.is_super_admin:
        return True
    perms = effective_permissions(hr)
    production = resolve_permission(perms, KEY_SECTION)
    if production != "edit":
        return False
    return bool(hr_access.effective_approvals(hr, {**perms, "payroll": production}).get("payroll_mark_cleared"))


def may_confirm(request) -> bool:
    """Confirm / Undo confirm: the .confirm key and the "Mark a salary as cleared" switch (Confirm clears every row)."""
    return can(request, KEY_CONFIRM) and may_clear(request)


def is_whole_company(request) -> bool:
    return get_branch_scope(request) is None


def actor_name(request) -> str:
    from .auth import get_hr_display_name

    return get_hr_display_name(request)


# ─────────────────────────────────────────────────────────────────────────────
#  Where a period stands
# ─────────────────────────────────────────────────────────────────────────────


def _iso(dt) -> str | None:
    return dt.isoformat() if dt else None


def days_between(start: datetime | None, end: datetime | None) -> int | None:
    """Whole calendar days in India from finalizing to paying (the same evening = 0, the next day = 1)."""
    if start is None or end is None:
        return None
    return (end.astimezone(FACTORY_TZ).date() - start.astimezone(FACTORY_TZ).date()).days


def state_of(close: ProductionPeriodClose | None, generated: int, confirmed: bool = False) -> str:
    """not_generated | generated | finalized | paid ("confirmed" is gone with the Confirm step, 2026-12-04; the argument
    is kept for old callers and ignored)."""
    if close is not None:
        return "paid" if close.paid_at else "finalized"
    return "generated" if generated else "not_generated"


STATE_LABELS = {
    "not_generated": "Not generated",
    "generated": "Generated",
    # kept so an old caller reading a label never fails; no period is in this state since 2026-12-04
    "confirmed": "Confirmed",
    "finalized": "Payroll Done",
    "paid": "Paid",
}


def is_consolidated_close(close: ProductionPeriodClose | None) -> bool:
    """A BiWeekly / Monthly window finalized on its consolidated page (production_consolidation.py), not a period of the
    old per-cycle generation."""
    return bool(close is not None and isinstance(close.snapshot, dict) and close.snapshot.get("consolidated"))


def period_states(cycle: str, periods, request=None) -> dict[tuple[date, date], dict]:
    """{(start, end): {"state", "generated", "parked", "held"}} for many periods of a cycle in two queries (the period
    picker). `generated` / `parked` / `held` count the caller's scope when a request is given; the state is company-wide."""
    periods = list(periods)
    if not periods:
        return {}
    first, last = min(p[0] for p in periods), max(p[1] for p in periods)
    rows = Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_SHIFT,
        period_start__gte=first,
        period_end__lte=last,
        employee__status="active",
    ).filter(cycle_q(cycle))
    if request is not None:
        rows = scope_to_branch(rows, request, field="employee__branch_id")
    counted = {
        (r["period_start"], r["period_end"]): r
        for r in rows.values("period_start", "period_end").annotate(
            total=Count("id"), parked=Count("id", filter=PARKED_Q), held=Count("id", filter=HOLD_Q)
        )
    }
    closes = {
        (c.period_start, c.period_end): c
        for c in ProductionPeriodClose.objects.filter(cycle=cycle, period_start__gte=first, period_end__lte=last)
    }
    out = {}
    for start, end in periods:
        row = counted.get((start, end)) or {}
        close = closes.get((start, end))
        generated = int(row.get("total") or 0)
        out[(start, end)] = {
            "state": state_of(close, generated),
            "generated": generated,
            "parked": int(row.get("parked") or 0),
            "held": int(row.get("held") or 0),
        }
    return out


def _counts(rows) -> dict:
    """How many of a period's payrolls (a queryset of period_rows, maybe branch-scoped) are in each list."""
    agg = rows.aggregate(
        total=Count("id"),
        parked=Count("id", filter=PARKED_Q),
        parked_new=Count("id", filter=PARKED_Q & Q(parked_reason=Payroll.PARKED_NEW_JOINER)),
        parked_moved=Count("id", filter=PARKED_Q & Q(parked_reason=Payroll.PARKED_TRANSFER)),
        held=Count("id", filter=HOLD_Q),
        missed=Count("id", filter=MISSED_Q),
        main=Count("id", filter=MAIN_Q),
        not_cleared=Count("id", filter=MAIN_Q & ~Q(status=Payroll.STATUS_PAID)),
        paid=Count("id", filter=MAIN_Q & Q(payment_status=Payroll.PAYMENT_PAID)),
        main_net=Sum("final_salary", filter=MAIN_Q),
        added=Count("id", filter=Q(added_to_payroll_at__isnull=False)),
    )
    parked = int(agg["parked"] or 0)
    new = int(agg["parked_new"] or 0)
    moved = int(agg["parked_moved"] or 0)
    return {
        "generated": int(agg["total"] or 0),
        "inPayroll": int(agg["main"] or 0),
        "notCleared": int(agg["not_cleared"] or 0),
        "parked": parked,
        # an older row parked before the reason was recorded counts as a new joiner
        "newJoiners": new + max(0, parked - new - moved),
        "movedIn": moved,
        "onHold": int(agg["held"] or 0),
        "missedPayroll": int(agg["missed"] or 0),
        "addedToPayroll": int(agg["added"] or 0),
        "paid": int(agg["paid"] or 0),
        "notPaid": int(agg["main"] or 0) - int(agg["paid"] or 0),
        "mainNet": float(agg["main_net"] or 0),
    }


def category_counts(rows) -> dict[str, dict]:
    """The WEEKLY page's This Period split by pay category (2026-12-04): {category: {inPayroll, net, paid, generated}} for
    weekly / biweekly / monthly / unassigned. Only the weekly ones are paid by the Weekly page's Mark as Paid; BiWeekly /
    Monthly are paid by their consolidated window; unassigned ones by nobody until assigned."""
    from .production_cycles import CATEGORIES

    out = {}
    for category in CATEGORIES:
        mine = rows.filter(category_q(category))
        agg = mine.aggregate(
            generated=Count("id"),
            main=Count("id", filter=MAIN_Q),
            net=Sum("final_salary", filter=MAIN_Q),
            paid=Count("id", filter=MAIN_Q & Q(payment_status=Payroll.PAYMENT_PAID)),
        )
        out[category] = {
            "label": category_label(category),
            "generated": int(agg["generated"] or 0),
            "inPayroll": int(agg["main"] or 0),
            "net": float(agg["net"] or 0),
            "paid": int(agg["paid"] or 0),
            # which page pays these rows
            "paidOn": "weekly" if category == WEEKLY else (category if category in CONSOLIDATED else None),
        }
    return out


def stamp_changes(rows) -> list[dict]:
    """Workers of the week whose row is stamped with a pay category other than their category NOW (moved after the row
    was generated): a draft is re-stamped by Generate again; a finalized week keeps its stamp (that page pays it)."""
    out = []
    for p in rows.select_related("employee").only(
        "id",
        "pay_category",
        "pay_cycle",
        "employee_id",
        "employee__first_name",
        "employee__last_name",
        "employee__employee_code",
        "employee__production_pay_cycle",
    ):
        stamped = row_category(p)
        now = category_of(p.employee)
        if p.pay_category and stamped != now:
            out.append(
                {
                    **_who(p.employee),
                    "payrollId": p.pk,
                    "stamped": stamped,
                    "stampedLabel": category_label(stamped),
                    "current": now,
                    "currentLabel": category_label(now),
                }
            )
    return out


def schedule_problems(cycle: str, start: date, end: date) -> list[str]:
    """Why the period's schedule refuses Payroll Done (production_schedule.finalize_problems: it overlaps another
    finalized period, or it is not a period of the cycle's schedule any more). Empty when nothing is in the way."""
    try:
        from .production_schedule import finalize_problems
    except ImportError:
        return []
    return list(finalize_problems(cycle, start, end))


CONSOLIDATED_HERE = (
    "{label} is not generated or finalized per period any more (4 Dec 2026): its payroll is the weekly payroll, finalized "
    "on the Weekly page and paid per {label} window on the {label} page."
)


def unassigned_blocker(rows) -> str | None:
    """A WEEK cannot be finalized while This Period holds a worker with no pay category (nobody would pay them)."""
    count = rows.filter(MAIN_Q).filter(category_q(UNASSIGNED)).count()
    if not count:
        return None
    return (
        f"{count} worker(s) in This Period have no pay category (Weekly / BiWeekly / Monthly): nobody would pay them. "
        "Assign them on Employees -> Production Employees and generate them again, or Hold them, then finalize."
    )


def finalize_blockers(
    cycle: str, start: date, end: date, company_counts: dict, today: date | None = None, confirmed: bool | None = None
) -> list[str]:
    """Why Payroll Done cannot be pressed for the period now (empty: it can), in plain words. Workers on Hold or in New
    Joiners do not block it (2026-12-03): once finalized they can be moved to Missed Payroll. No Confirm step since
    2026-12-04 (`confirmed` is ignored). Only a WEEK is finalized here: BiWeekly / Monthly windows on their own page."""
    out = []
    label = period_label(cycle, start, end)
    if cycle in CONSOLIDATED:
        return [CONSOLIDATED_HERE.format(label=cycle_label(cycle))]
    if not period_ended(end, today):
        out.append(f"{label} has not ended yet: it can be finalized from {fmt_day(end_plus_one(end))}.")
    if company_counts["inPayroll"] == 0:
        out.append(f"There is no payroll for {label} in This Period yet: generate it first.")
    if cycle == WEEKLY:
        problem = unassigned_blocker(period_rows(cycle, start, end))
        if problem:
            out.append(problem)
    out.extend(schedule_problems(cycle, start, end))
    return out


def end_plus_one(end: date) -> date:
    from datetime import timedelta

    return end + timedelta(days=1)


def period_status(request, cycle: str, start: date, end: date) -> dict:
    """GET /api/payroll/production/period-workflow: where the period stands, its timeline, the counts in the caller's
    scope, why Payroll Done is blocked and what the caller may do. For the WEEKLY page (2026-12-04) also This Period split
    by pay category (only Weekly is paid here) and the workers whose stamp differs from their category now."""
    from . import production_payment_batches as batches

    close = period_close(cycle, start, end)
    company = period_rows(cycle, start, end)
    rows = scope_to_branch(company, request, field="employee__branch_id")
    counts = _counts(rows)
    company_counts = counts if get_branch_scope(request) is None else _counts(company)
    stamps = rows.aggregate(first=Min("created_at"), last=Max("updated_at"))
    locked = close is not None
    paid = bool(close and close.paid_at)
    whole = is_whole_company(request)
    ended = period_ended(end)
    consolidated_close = is_consolidated_close(close)
    history = cycle in CONSOLIDATED
    blockers = [] if locked else finalize_blockers(cycle, start, end, company_counts)
    state = state_of(close, company_counts["generated"])
    unlock_problem = unlock_blocker(cycle, start, end, close) if locked else None
    period_batches = batches.period_batches(cycle, start, end, request)
    out = {
        "cycle": cycle,
        "label": cycle_label(cycle),
        "periodStart": start.isoformat(),
        "periodEnd": end.isoformat(),
        "periodLabel": fmt_range(start, end),
        "state": state,
        "stateLabel": STATE_LABELS[state],
        "locked": locked,
        # finalized (no Confirm step since 2026-12-04): no generate, adjust, Excess, hold or add
        "frozen": locked,
        "periodEnded": ended,
        "finalizedAt": _iso(close.finalized_at) if close else None,
        "finalizedBy": (close.finalized_by or None) if close else None,
        "paidAt": _iso(close.paid_at) if paid else None,
        "paidBy": (close.paid_by or None) if paid else None,
        "paidOn": close.paid_on.isoformat() if paid and close.paid_on else None,
        "daysToPay": days_between(close.finalized_at, close.paid_at) if paid else None,
        "firstGeneratedAt": _iso(close.first_generated_at if close else stamps["first"]),
        "lastComputedAt": _iso(close.last_computed_at if close else stamps["last"]),
        "counts": counts,
        "snapshot": (close.snapshot or None) if close else None,
        "finalizeBlockers": blockers,
        # a finalized period: why it cannot be unlocked (paid: locked for good), or null
        "unlockBlocked": unlock_problem,
        "wholeCompany": whole,
        # the period's payment batches (one per Mark as Paid), newest first
        "batches": period_batches,
        # BiWeekly / Monthly (2026-12-04): this endpoint serves their OLD per-cycle periods (history) only; a window is
        # on GET payroll/production/consolidated/window
        "history": history,
        "consolidatedClose": consolidated_close,
        "can": {
            "finalize": whole and not history and not locked and not blockers and can(request, KEY_FINALIZE),
            "markPaid": whole and locked and not paid and not consolidated_close and can(request, KEY_MARK_PAID),
            "addToPayroll": not locked and not history and can(request, KEY_NEW_JOINERS),
            "hold": not locked and not history and can(request, KEY_HOLD),
            "unhold": not locked and not history and can(request, KEY_HOLD),
            "adjust": not locked and not history and can(request, KEY_ADJUST),
            "markCleared": not locked and not history and may_clear(request),
            "generate": not locked and not history and ended and can(request, KEY_GENERATE),
            # a finalized, unpaid period back to Generated (same rights as Payroll Done)
            "unlock": whole
            and locked
            and not consolidated_close
            and unlock_problem is None
            and can(request, KEY_FINALIZE),
            # Move to Missed Payroll (Hold / New Joiners / Skipped / Not Included): only once finalized
            "moveToMissed": locked and not consolidated_close and can(request, KEY_MISSED),
            "batches": level(request, KEY_BATCHES) != "hidden",
        },
    }
    if cycle == WEEKLY:
        # This Period by pay category: only "weekly" is paid by this page's Mark as Paid (2026-12-04)
        out["categories"] = category_counts(rows)
        out["stampChanges"] = stamp_changes(rows.filter(MAIN_Q))
        out["unassignedBlocked"] = bool(not locked and unassigned_blocker(company))
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  Actions
# ─────────────────────────────────────────────────────────────────────────────


class WorkflowRefused(ValueError):
    """An action that cannot be done now (answered as a 409 with this plain message)."""


CONFIRM_RETIRED = (
    "Production payroll has no Confirm step any more (4 Dec 2026): Generate -> Payroll Done (Finalize) -> Mark as Paid."
)


def confirm_blockers(cycle: str, start: date, end: date, company_counts: dict, today: date | None = None) -> list[str]:
    """(Retired 2026-12-04) The production Confirm step is gone; kept for old imports."""
    return [CONFIRM_RETIRED]


def confirm(cycle: str, start: date, end: date, actor: str) -> ProductionPeriodConfirm:
    """(Retired 2026-12-04) Refused: production has no Confirm step any more."""
    raise WorkflowRefused(CONFIRM_RETIRED)


def unconfirm(cycle: str, start: date, end: date, actor: str, reason: str) -> dict:
    """(Retired 2026-12-04) Refused: production has no Confirm step any more."""
    raise WorkflowRefused(CONFIRM_RETIRED)


def finalize(cycle: str, start: date, end: date, actor: str) -> ProductionPeriodClose:
    """Payroll Done of a WEEK: lock it for every worker of every pay category, with a snapshot of how it stood (This Period
    per category). Raises WorkflowRefused (not ended, nothing in This Period, a worker with no category, the schedule
    refuses it, a BiWeekly / Monthly period: those are windows of their own page) or PeriodLocked (already done)."""
    rows = period_rows(cycle, start, end)
    counts = _counts(rows)
    if is_locked(cycle, start, end):
        raise PeriodLocked(f"{period_label(cycle, start, end)} was already finalized.")
    blockers = finalize_blockers(cycle, start, end, counts)
    if blockers:
        raise WorkflowRefused(" ".join(blockers))
    stamps = rows.aggregate(first=Min("created_at"), last=Max("updated_at"))
    snapshot = {
        "inPayroll": counts["inPayroll"],
        "notCleared": counts["notCleared"],
        "onHold": counts["onHold"],
        "newJoiners": counts["parked"],
        "addedToPayroll": counts["addedToPayroll"],
        "mainNet": counts["mainNet"],
    }
    if cycle == WEEKLY:
        snapshot["categories"] = {
            k: {"inPayroll": v["inPayroll"], "net": v["net"]} for k, v in category_counts(rows).items()
        }
    try:
        with transaction.atomic():
            return ProductionPeriodClose.objects.create(
                cycle=cycle,
                period_start=start,
                period_end=end,
                finalized_at=timezone.now(),
                finalized_by=actor,
                first_generated_at=stamps["first"],
                last_computed_at=stamps["last"],
                snapshot=snapshot,
            )
    except IntegrityError:
        raise PeriodLocked(f"{period_label(cycle, start, end)} was already finalized.") from None


UNLOCK_PAID = "Paid: locked for good. Once a pay period is paid its payroll can never be changed or unlocked."
REASON_MIN, REASON_MAX = 3, 500


def any_paid(cycle: str, start: date, end: date) -> bool:
    """Is any payroll of the period (any worker, active or not, any pay category) marked Paid, or in a payment batch?"""
    return (
        all_period_rows(cycle, start, end).filter(payment_status=Payroll.PAYMENT_PAID).exists()
        or ProductionPaymentBatch.objects.filter(cycle=cycle, period_start=start, period_end=end).exists()
    )


def unlock_blocker(cycle: str, start: date, end: date, close: ProductionPeriodClose | None) -> str | None:
    """Why the period cannot be unlocked (None: it can): not finalized; anything in it paid; someone of it moved to Missed
    Payroll after it was finalized; a worker of it already cleared / done / paid on Missed Payroll for the period's month
    (an unlocked period could hold them again in a month that is already paid there); a WEEK inside a BiWeekly / Monthly
    window that is finalized (2026-12-04: unlock the window on its page first, so its figures never change under it).
    A BiWeekly / Monthly window is unlocked on its own page."""
    label = period_label(cycle, start, end)
    if close is None:
        return f"{label} is not finalized: there is nothing to unlock."
    if is_consolidated_close(close):
        return f"{label} is a consolidated window: unlock it on the {cycle_label(cycle)} page."
    if close.paid_at is not None or any_paid(cycle, start, end):
        return UNLOCK_PAID
    moved = ProductionMissedMove.objects.filter(cycle=cycle, period_start=start, period_end=end).count()
    if moved:
        return (
            f"{moved} worker(s) of {label} were moved to Missed Payroll after it was finalized: remove them there first, "
            "then unlock."
        )
    month, year = month_of(end)
    busy = MissedPayroll.objects.filter(
        kind=MissedPayroll.KIND_PRODUCTION,
        month=month,
        year=year,
        status__in=MISSED_BUSY,
        employee_id__in=all_period_rows(cycle, start, end).values("employee_id"),
    ).count()
    if busy:
        return (
            f"{busy} worker(s) of {label} are already cleared, done or paid on Missed Payroll for {end:%B %Y}: this period "
            "can no longer be unlocked."
        )
    if cycle == WEEKLY:
        from . import production_consolidation as consolidation

        for category in CONSOLIDATED:
            window = consolidation.closed_window_holding(category, start, end)
            if window is not None:
                return (
                    f"This week is inside the {cycle_label(category)} window {fmt_range(*window)}, which is finalized: "
                    f"unlock that window on the {cycle_label(category)} page first."
                )
    return None


def clean_reason(raw) -> str:
    text = " ".join(str(raw or "").split())
    if len(text) < REASON_MIN:
        raise WorkflowRefused("Give a short reason (a few words).")
    return text[:REASON_MAX]


def unlock(cycle: str, start: date, end: date, actor: str, reason: str) -> dict:
    """Unlock a finalized, unpaid period: it is Generated again (open: generate, adjust, hold, add; Payroll Done can be
    pressed again). No Confirm step since 2026-12-04. Returns what the close said (for the audit log). Raises
    WorkflowRefused."""
    with transaction.atomic():
        close = (
            ProductionPeriodClose.objects.select_for_update()
            .filter(cycle=cycle, period_start=start, period_end=end)
            .first()
        )
        problem = unlock_blocker(cycle, start, end, close)
        if problem:
            raise WorkflowRefused(problem)
        was = {
            "finalizedAt": _iso(close.finalized_at),
            "finalizedBy": close.finalized_by or None,
            "snapshot": close.snapshot or {},
            "unlockedBy": actor,
            "reason": reason,
        }
        close.delete()
        # a Confirm row left from 2026-12-03 / 04 means nothing now: removed with the lock so the period reads plainly
        ProductionPeriodConfirm.objects.filter(cycle=cycle, period_start=start, period_end=end).delete()
    return was


def check_paid_on(raw, start: date, end: date, today: date | None = None) -> date:
    """The day HR says the money was paid: a real date, not in the future and not before the period's last day."""
    today = today or ist_today()
    try:
        paid_on = date.fromisoformat(str(raw or "").strip()[:10])
    except ValueError:
        raise WorkflowRefused("Enter the date the salaries were paid (YYYY-MM-DD).") from None
    if paid_on > today:
        raise WorkflowRefused("The paid date cannot be in the future.")
    if paid_on < end:
        raise WorkflowRefused(f"The paid date cannot be before the period's last day ({fmt_day(end)}).")
    return paid_on


def payable_rows(cycle: str, start: date, end: date):
    """The rows a Mark as Paid of the period pays: This Period, not paid yet, in no batch. On the WEEKLY page only the rows
    stamped Weekly (2026-12-04): BiWeekly / Monthly-stamped rows are paid by their window, unassigned ones by nobody."""
    rows = (
        period_rows(cycle, start, end)
        .filter(MAIN_Q)
        .exclude(payment_status=Payroll.PAYMENT_PAID)
        .filter(production_batch_row__isnull=True)
    )
    if cycle == WEEKLY:
        rows = rows.filter(category_q(WEEKLY))
    return rows


def mark_paid(
    cycle: str, start: date, end: date, paid_on: date, actor: str
) -> tuple[ProductionPeriodClose, int, ProductionPaymentBatch | None]:
    """Mark as Paid: the period is Paid on `paid_on`; every row payable_rows() names gets payment status Paid AND goes into
    ONE new payment batch, in the same transaction (the period's close is locked first, so a second request waits and is
    then refused: nothing is ever paid or batched twice; a row already in a batch never goes into another). Returns (the
    close, how many rows were newly paid, the batch or None when nobody was left to pay). Raises WorkflowRefused. A
    BiWeekly / Monthly window is paid on its own page (production_consolidation.mark_paid)."""
    from . import production_payment_batches as batches

    with transaction.atomic():
        close = (
            ProductionPeriodClose.objects.select_for_update()
            .filter(cycle=cycle, period_start=start, period_end=end)
            .first()
        )
        label = period_label(cycle, start, end)
        if close is None:
            raise WorkflowRefused(f"{label} is not finalized yet: press Payroll Done first.")
        if is_consolidated_close(close):
            raise WorkflowRefused(
                f"{label} is a consolidated window: mark it as paid on the {cycle_label(cycle)} page."
            )
        if close.paid_at is not None:
            raise WorkflowRefused(f"{label} was already marked as paid.")
        now = timezone.now()
        close.paid_at, close.paid_by, close.paid_on = now, actor, paid_on
        close.save(update_fields=["paid_at", "paid_by", "paid_on"])
        rows = list(payable_rows(cycle, start, end).only("id", "employee_id", "final_salary").order_by("id"))
        Payroll.objects.filter(id__in=[p.pk for p in rows]).update(
            payment_status=Payroll.PAYMENT_PAID, payment_paid_at=now, payment_paid_by=actor
        )
        batch = batches.make_batch(cycle, start, end, rows, actor, paid_on, now) if rows else None
    return close, len(rows), batch


def add_to_payroll(payrolls, actor: str) -> list[int]:
    """Parked rows join their period's payroll (and stay in it through every regeneration). Raises PeriodLocked when one of
    their periods is confirmed or finalized. Returns the ids that were added (rows not parked are left as they are)."""
    payrolls = [p for p in payrolls if p.new_joiner_parked]
    for p in payrolls:
        if row_frozen(p):
            raise PeriodLocked(row_frozen_message(p))
    ids = [p.pk for p in payrolls]
    if ids:
        Payroll.objects.filter(id__in=ids, new_joiner_parked=True).update(
            new_joiner_parked=False, parked_reason="", added_to_payroll_at=timezone.now(), added_to_payroll_by=actor
        )
    return ids


# ─────────────────────────────────────────────────────────────────────────────
#  Workers who moved here, and who moved away
# ─────────────────────────────────────────────────────────────────────────────


def move_json(move: ProductionCycleTransfer | None, previous: str | None = None) -> dict | None:
    if move is None:
        return None
    came = previous if previous is not None else move.from_cycle
    return {
        "id": move.pk,
        "fromCycle": move.from_cycle,
        "fromLabel": cycle_label(move.from_cycle) if move.from_cycle else "Unassigned",
        # the cycle the worker came from when the move was from Unassigned (Weekly -> Unassigned -> BiWeekly)
        "cameFrom": came,
        "cameFromLabel": cycle_label(came) if came else "Unassigned",
        "toCycle": move.to_cycle,
        "toLabel": cycle_label(move.to_cycle) if move.to_cycle else "Unassigned",
        "changedAt": _iso(move.changed_at),
        "changedOn": timezone.localtime(move.changed_at, FACTORY_TZ).date().isoformat(),
        "changedBy": move.changed_by or None,
        "reason": move.reason or "",
        "lastPaidThrough": move.last_paid_through.isoformat() if move.last_paid_through else None,
        "paysFrom": move.pays_from.isoformat() if move.pays_from else None,
        "paidPeriods": move.paid_periods,
        "paidNet": float(move.paid_net or 0),
    }


def moves_in(employee_ids, cycle: str) -> dict[int, tuple[ProductionCycleTransfer, str | None, bool]]:
    """{employee id: (their latest move into `cycle`, the cycle they came from, whether no payroll was generated on the
    cycle since)} for the workers whose latest move into the cycle came from ANOTHER cycle. Three queries."""
    ids = [int(i) for i in employee_ids]
    if not ids:
        return {}
    every = list(
        ProductionCycleTransfer.objects.filter(employee_id__in=ids).order_by("employee_id", "changed_at", "id")
    )
    by_emp: dict[int, list[ProductionCycleTransfer]] = {}
    for t in every:
        by_emp.setdefault(t.employee_id, []).append(t)
    latest: dict[int, tuple[ProductionCycleTransfer, str]] = {}
    for emp_id, moves in by_emp.items():
        into = [m for m in moves if m.to_cycle == cycle]
        if not into:
            continue
        move = into[-1]
        previous = move.from_cycle
        if previous is None:
            before = [m for m in moves if m.changed_at <= move.changed_at and m.pk != move.pk and m.from_cycle]
            previous = before[-1].from_cycle if before else None
        if previous is not None and previous != cycle:
            latest[emp_id] = (move, previous)
    if not latest:
        return {}
    since = min(m.changed_at for m, _p in latest.values())
    generated = set()
    for emp_id, created in Payroll.objects.filter(
        employee_id__in=list(latest), salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle=cycle, created_at__gte=since
    ).values_list("employee_id", "created_at"):
        if created >= latest[emp_id][0].changed_at:
            generated.add(emp_id)
    return {emp_id: (move, prev, emp_id not in generated) for emp_id, (move, prev) in latest.items()}


def first_generations(cycle: str) -> list[datetime]:
    """When each generated period of a cycle was first generated (company-wide), oldest first."""
    rows = (
        Payroll.objects.filter(salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle=cycle, period_start__isnull=False)
        .values("period_start", "period_end")
        .annotate(first=Min("created_at"))
    )
    return sorted(r["first"] for r in rows if r["first"] is not None)


# A worker who moved away stays on the old cycle's "Moved out" tab for this many of its payroll generations after the move
MOVED_OUT_VISIBLE_GENERATIONS = 2


def moved_out(request, cycle: str, include_older: bool = False) -> dict:
    """The workers who moved FROM this cycle to another (or off every cycle), newest first, with what this cycle had paid
    them. A move stays listed until this cycle has generated two more pay periods after it; older ones only with
    include_older ("Show older")."""
    moves = scope_to_branch(
        ProductionCycleTransfer.objects.select_related("employee", "employee__department"),
        request,
        field="employee__branch_id",
    ).filter(from_cycle=cycle)
    moves = list(moves.order_by("-changed_at", "-id"))
    firsts = first_generations(cycle)
    emp_ids = {m.employee_id for m in moves}
    # the worker's latest payroll generated on this cycle (a row from before the cycles, none stamped, when that is all)
    last_rows: dict[int, Payroll] = {}
    legacy_rows: dict[int, Payroll] = {}
    if emp_ids:
        for p in (
            Payroll.objects.filter(
                employee_id__in=emp_ids, salary_mode=Payroll.SALARY_MODE_SHIFT, period_start__isnull=False
            )
            .filter(Q(pay_cycle=cycle) | Q(pay_cycle__isnull=True))
            .order_by("employee_id", "-period_end", "-id")
        ):
            (last_rows if p.pay_cycle else legacy_rows).setdefault(p.employee_id, p)
    shown, older = [], 0
    for m in moves:
        since = sum(1 for f in firsts if f > m.changed_at)
        hidden = since >= MOVED_OUT_VISIBLE_GENERATIONS
        if hidden:
            older += 1
            if not include_older:
                continue
        emp = m.employee
        last = last_rows.get(m.employee_id) or legacy_rows.get(m.employee_id)
        shown.append(
            {
                **move_json(m),
                "employeeId": emp.id,
                "employeeCode": emp.employee_code,
                "name": f"{emp.first_name} {emp.last_name}".strip(),
                "departmentName": emp.department.name if emp.department_id else None,
                "employeeStatus": emp.status,
                "currentCycle": emp.production_pay_cycle,
                "generationsSince": since,
                "hidden": hidden,
                "lastPayroll": {
                    "payrollId": last.pk,
                    "periodStart": last.period_start.isoformat(),
                    "periodEnd": last.period_end.isoformat(),
                    "status": last.status,
                    "paymentStatus": last.payment_status or Payroll.PAYMENT_NOT_PAID,
                    "net": float(last.final_salary),
                }
                if last is not None and last.period_start is not None
                else None,
            }
        )
    return {
        "cycle": cycle,
        "label": cycle_label(cycle),
        "visibleGenerations": MOVED_OUT_VISIBLE_GENERATIONS,
        "includeOlder": include_older,
        "olderCount": older,
        "moves": shown,
    }


def employees_by_id(ids) -> dict[int, Employee]:
    return {e.id: e for e in Employee.objects.filter(id__in=list(ids))}
