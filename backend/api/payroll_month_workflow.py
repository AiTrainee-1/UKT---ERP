"""Staff Payroll month workflow (owner 2026-11-10): Hold / Unhold, new joiners, Payroll Done, Mark as Paid.

Everything here is added ON TOP of the staff payroll engine (payroll_views._generate_staff_payroll). Nothing in this module
works out or changes a payroll figure: it only decides which list a staff payroll shows up in, locks a finished month, and
records (and tells the employee) that a salary was paid.

    Lists of one staff month (staff = Payroll.salary_mode "monthly", active employees only, as every payroll list):
        main payroll  the Records, their totals and the bank file: not on hold, not a parked new joiner, not paid separately
        statement     the Salary Statement (screen, PDF, Excel): main + on hold (Remarks HOLD) + paid separately; a parked
                      new joiner is NOT on it
        skipped       the Skipped Employees view: not generated (the engine's skip check), on hold, new joiners (parked),
                      and, once the month is locked, the held / new people that were released and paid on their own

    Hold          HR holds one employee's salary (details page). Unhold puts them back. Kept when the month is generated
                  again. Not allowed once the month is locked.
    New joiner    a join date inside the payroll month: the engine calculates them exactly as before, but the row is
                  PARKED (park_if_new_joiner, called by the engine after it saved the row) until HR presses "Add to
                  payroll" on Skipped. Once added they stay added through every regeneration.
    Payroll Done  finalize(): the month is LOCKED for good. No generate, regenerate, bonus / deduction change, Mark as
                  Cleared, hold or unhold, add to payroll; there is no reopen. The ONE exception: release_and_pay().
    Unlock        unlock() (owner 2026-11-16): a finalized month in which NOTHING is paid (no Mark as Paid, nobody released and
                  paid separately) goes back to open, with a reason; same rights as Payroll Done. A paid month stays locked.
    Mark as Paid  mark_paid(): every employee in the main payroll gets payment status Paid with the date, and a phone
                  notification (no amount). The employee apps say Paid only from this status (mobile_pay.py): Cleared
                  (Payroll.status = "paid") is HR's own check and no longer reads as paid to the employee.
    Release & pay release_and_pay(): after the lock, one employee who was on hold or a parked new joiner leaves that list,
                  is marked Paid on their own date and notified; the page offers a bank file of just that person.

Staff Payroll pages (owner 2026-12-03; payroll_month_lists.py has the pages' lists):
    Added         StaffPayrollStanding.added_at: a staff employee is in the regular payroll only once HR pressed Add to
                  Payroll on New Joiners (apply_standing parks the row of anyone not added, whatever their join date).
                  No standing row = settings.PAYROLL_STANDING_DEFAULT_ADDED (False on a real server: not added).
    Hold          lasts UNTIL UNHOLD (StaffPayrollStanding.hold, from hold_from on): every later month is held too.
                  Hold, Unhold and Add to Payroll only while the month is OPEN (owner 2026-12-03: once it is finalized
                  nobody can go back into it; the only way to pay a held / new / skipped / inactive salary is Move to
                  Missed Payroll, and a later month's own Hold / New Joiners page changes the later months).
    Confirm       confirm(): HR checked the month; every This Month record is marked Cleared. Generate, regenerate,
                  Excess, Hold and Add are refused (assert_editable) until Undo confirm. Finalize needs it.
    This Month    MAIN_PAYROLL_Q: not held, not a parked new joiner, not released, not a Missed Payroll row (missed
                  salaries are paid and listed only on the Missed Payroll page). The Salary Statement is the same list.

Who may act: Hold / Unhold / Add to payroll need payroll EDIT rights (the permission middleware already refuses a view-only
role on every POST under /api/payroll) and only reach the caller's own unit. Payroll Done, Mark as Paid and Release & pay are
company-wide: they also need a whole-company login (no unit / branch scope). A unit login sees the status, timer and dates.
"""

from __future__ import annotations

import calendar
import logging
import threading
from datetime import date, datetime

from django.conf import settings as dj_settings
from django.db import IntegrityError, connections, transaction
from django.db.models import Max, Min, Q
from django.utils import timezone

from .branch_scope import get_branch_scope, scope_to_branch
from .clock import FACTORY_TZ, ist_today
from .compensation_shared import parse_join_date
from .models import Payroll, PayrollMonthClose, PayrollMonthConfirm, StaffPayrollStanding

logger = logging.getLogger(__name__)

MONTH_NAMES = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)

# The phone notification of a paid salary (a "Salary paid" switch on Mobile App Login > Mobile Messages, mobile_messages.py)
SALARY_PAID_SOURCE = "salary_paid"
SALARY_PAID_TITLE = "Salary Paid"


def month_label(month: int, year: int) -> str:
    return f"{MONTH_NAMES[month - 1]} {year}" if 1 <= month <= 12 else f"{month}/{year}"


# ─────────────────────────────────────────────────────────────────────────────
#  The lock
# ─────────────────────────────────────────────────────────────────────────────


class MonthLocked(Exception):
    """A write to a finalized staff month: answered as a 409 with this plain message."""


MISSED_PAYROLL_HERE = (
    "This salary was added from the Missed Payroll page: it is managed there (Clear, Done, Paid), not on this page."
)


def month_close(month: int, year: int) -> PayrollMonthClose | None:
    return PayrollMonthClose.objects.filter(month=month, year=year).first()


def is_locked(month: int, year: int) -> bool:
    return PayrollMonthClose.objects.filter(month=month, year=year).exists()


def locked_message(month: int, year: int) -> str:
    return (
        f"{month_label(month, year)} payroll is finalized (Payroll Done) and locked for good: it can no longer be "
        "generated, recomputed or changed."
    )


def assert_open(month: int, year: int) -> None:
    """Raise MonthLocked when the staff month is finalized."""
    if is_locked(month, year):
        raise MonthLocked(locked_message(month, year))


# ── Confirm (2026-12-03): HR checked the month. Until Undo confirm nothing may change who is in it or what it pays. ──


def month_confirm(month: int, year: int) -> PayrollMonthConfirm | None:
    return PayrollMonthConfirm.objects.filter(month=month, year=year).first()


def is_confirmed(month: int, year: int) -> bool:
    return PayrollMonthConfirm.objects.filter(month=month, year=year).exists()


def is_frozen(month: int, year: int) -> bool:
    """Confirmed or finalized: the month's payroll may not be generated again or changed."""
    return is_locked(month, year) or is_confirmed(month, year)


def confirmed_message(month: int, year: int) -> str:
    return (
        f"{month_label(month, year)} payroll is confirmed: press Undo confirm on the This Month page before generating it "
        "again or changing who is in it."
    )


def frozen_message(month: int, year: int) -> str:
    return locked_message(month, year) if is_locked(month, year) else confirmed_message(month, year)


def assert_editable(month: int, year: int) -> None:
    """Raise MonthLocked when the staff month is confirmed or finalized (the engine, Hold, Add to Payroll, Excess)."""
    if is_locked(month, year):
        raise MonthLocked(locked_message(month, year))
    if is_confirmed(month, year):
        raise MonthLocked(confirmed_message(month, year))


def is_staff_month_row(payroll: Payroll) -> bool:
    """A staff monthly payroll (the only kind this workflow covers; production rows are never locked by it)."""
    return payroll.salary_mode == Payroll.SALARY_MODE_MONTHLY and payroll.period_start is None


# ─────────────────────────────────────────────────────────────────────────────
#  Which list a payroll is in
# ─────────────────────────────────────────────────────────────────────────────

# This Month: the Records, totals and bank file. Production rows are never held / parked / released, so this keeps all
# of them; a staff Missed Payroll row is the Missed Payroll page's alone (owner 2026-12-03: "separate only").
MAIN_PAYROLL_Q = Q(on_hold=False, new_joiner_parked=False, released_from__isnull=True) & ~Q(
    source=Payroll.SOURCE_MISSED_PAYROLL, period_start__isnull=True
)
# The month's Salary Statement = This Month (owner 2026-12-03: held salaries are left out of every regular report, salary
# statement and bank file; before, they were on it with the remark HOLD).
ON_STATEMENT_Q = MAIN_PAYROLL_Q
# The Hold and New Joiners pages' rows of one month.
HOLD_Q = Q(on_hold=True)
NEW_JOINER_Q = Q(new_joiner_parked=True)
# The Skipped Employees' own statement and bank file (owner 2026-11-10): the payrolls NOT in the main payroll - on hold,
# new joiners not added, and those released and paid on their own. (Not generated employees have no payroll at all.)
SKIPPED_Q = Q(on_hold=True) | Q(new_joiner_parked=True) | Q(released_from__isnull=False)


def staff_month(month: int, year: int):
    """Every staff monthly payroll of the month, active employees only (as every payroll list shows them)."""
    return Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_MONTHLY,
        month=month,
        year=year,
        week_number=None,
        period_start__isnull=True,
        employee__status="active",
    )


def is_new_joiner(emp, month: int, year: int) -> bool:
    """Joined inside the payroll month (Employee.join_date is free text: unreadable = not new)."""
    joined = parse_join_date(getattr(emp, "join_date", None))
    return joined is not None and joined.year == year and joined.month == month


# ── Standing (2026-12-03): added to the regular payroll, and held until Unhold ──


def default_added() -> bool:
    """What a staff employee with no StaffPayrollStanding row counts as (settings.PAYROLL_STANDING_DEFAULT_ADDED)."""
    return bool(getattr(dj_settings, "PAYROLL_STANDING_DEFAULT_ADDED", False))


def standing_map(employee_ids) -> dict[int, StaffPayrollStanding]:
    return {s.employee_id: s for s in StaffPayrollStanding.objects.filter(employee_id__in=list(employee_ids))}


def is_added(standing: StaffPayrollStanding | None) -> bool:
    return default_added() if standing is None else standing.added_at is not None


def held_in(standing: StaffPayrollStanding | None, month: int, year: int) -> bool:
    """Is this month held by the employee's hold? (A hold covers its own month and every later one.)"""
    if standing is None or not standing.hold:
        return False
    return standing.hold_from is None or standing.hold_from <= date(year, month, 1)


def standing_for(emp) -> StaffPayrollStanding:
    """The employee's standing row, made when missing (added or not as default_added() says, never held)."""
    standing, _ = StaffPayrollStanding.objects.get_or_create(
        employee_id=emp.id, defaults={"added_at": timezone.now() if default_added() else None}
    )
    return standing


def apply_standing(payroll: Payroll, emp, month: int, year: int) -> None:
    """Called by the staff engine right after it saved the month's row: the row is PARKED (New Joiners) while the
    employee is not added to the regular payroll, and HELD while their hold covers the month. It never RELEASES a
    held row (only Unhold does): a one-month hold placed before 3 Dec 2026 stays on its row through regeneration. A row
    released and paid after the lock, or a Missed Payroll row, is left alone. Only the flags are written, never a figure,
    and with an UPDATE so the row's "last computed" time stays the engine's own."""
    if payroll.released_from or payroll.source == Payroll.SOURCE_MISSED_PAYROLL:
        return
    standing = StaffPayrollStanding.objects.filter(employee_id=emp.id).first()
    parked = not is_added(standing)
    held = held_in(standing, month, year)
    changes: dict = {}
    if bool(payroll.new_joiner_parked) != parked:
        changes["new_joiner_parked"] = parked
    if held and not payroll.on_hold:
        changes["on_hold"] = True
        changes["hold_changed_at"] = standing.hold_since or timezone.now()
        changes["hold_changed_by"] = standing.hold_by or ""
    if changes:
        Payroll.objects.filter(pk=payroll.pk).update(**changes)
        for field, value in changes.items():
            setattr(payroll, field, value)


# The old name (the engine called it before 2026-12-03).
park_if_new_joiner = apply_standing


def _iso(dt) -> str | None:
    return dt.isoformat() if dt else None


def payroll_flags(p: Payroll) -> dict:
    """The workflow keys of one payroll row in the API (the list, the details page, the employee side)."""
    return {
        "onHold": bool(p.on_hold),
        "holdChangedAt": _iso(p.hold_changed_at),
        "holdChangedBy": p.hold_changed_by or None,
        "newJoinerParked": bool(p.new_joiner_parked),
        "addedToPayrollAt": _iso(p.added_to_payroll_at),
        "addedToPayrollBy": p.added_to_payroll_by or None,
        "paymentStatus": p.payment_status or Payroll.PAYMENT_NOT_PAID,
        "paymentPaidAt": _iso(p.payment_paid_at),
        "paymentPaidBy": p.payment_paid_by or None,
        "releasedFrom": p.released_from or None,
        # "missed_payroll": added from the Missed Payroll page (2026-11-23) - in the records and the statement, but that
        # page pays it (never in the month's bank file nor its Mark as Paid); null for every other payroll
        "source": p.source or None,
    }


def employee_sees_paid(p: Payroll) -> bool:
    """Is this payroll PAID as the employee apps show it? A staff payroll: only once the month was marked paid (or the
    employee was released and paid on their own) - Cleared alone is not paid. A production PERIOD payroll (2026-12-03):
    only from its payment status too (the period's Mark as Paid, or Missed Payroll's Paid) - Confirm marks every row of
    the period Cleared, which must never read as paid on a worker's phone (0151 already turned every older Cleared
    production row into Paid). A legacy week-number production row (no period) keeps its old rule (status "paid")."""
    if is_staff_month_row(p) or p.period_start is not None:
        return p.payment_status == Payroll.PAYMENT_PAID
    return p.status == Payroll.STATUS_PAID


# ─────────────────────────────────────────────────────────────────────────────
#  Who may act
# ─────────────────────────────────────────────────────────────────────────────


def _hr_user(request):
    from .models import HRUser

    hr_user_id = (getattr(request, "jwt_user", None) or {}).get("hrUserId")
    if not hr_user_id:
        return None
    return HRUser.objects.select_related("role").filter(id=hr_user_id, is_active=True).first()


def can_edit_payroll(request) -> bool:
    """Payroll EDIT rights (a super administrator always has them)."""
    from .permission_registry import effective_permissions, resolve_permission

    hr_user = _hr_user(request)
    if hr_user is None:
        return False
    if hr_user.is_super_admin:
        return True
    return resolve_permission(effective_permissions(hr_user), "payroll") == "edit"


def may_decide(request, kind: str) -> bool:
    """The account's own switch for one of the month's decisions (Account Management -> Approvals: Payroll Done, Mark as
    Paid, Release & pay, Hold, Add to payroll; hr_access.APPROVAL_KINDS). An extra right on top of payroll Edit: an
    account with no switches, or that never set this one, keeps "edit = may" as before; the Super Admin always may."""
    from . import hr_access

    hr_user = _hr_user(request)
    return hr_user is not None and hr_access.may_approve(hr_user, kind)


def is_whole_company(request) -> bool:
    """Not limited to one unit / branch (a super administrator, or a role with no branch)."""
    return get_branch_scope(request) is None


def actor_name(request) -> str:
    from .auth import get_hr_display_name

    return get_hr_display_name(request)


# ─────────────────────────────────────────────────────────────────────────────
#  The month's status (Payroll Done / Payment Pending / Paid) and its timeline
# ─────────────────────────────────────────────────────────────────────────────


def _counts(rows) -> dict:
    """How many of the month's staff payrolls (a queryset of `staff_month`) are in each list."""
    main = rows.filter(MAIN_PAYROLL_Q)
    return {
        "inPayroll": main.count(),
        "notCleared": main.exclude(status=Payroll.STATUS_PAID).count(),
        "onHold": rows.filter(on_hold=True).count(),
        "newJoiners": rows.filter(new_joiner_parked=True).count(),
        "paidSeparately": rows.filter(released_from__isnull=False).count(),
        "paid": rows.filter(payment_status=Payroll.PAYMENT_PAID).count(),
        "notPaid": main.exclude(payment_status=Payroll.PAYMENT_PAID).count(),
    }


def days_between(start: datetime | None, end: datetime | None) -> int | None:
    """Whole days from finalizing to paying, counted on the calendar in India (the same evening = 0, next day = 1)."""
    if start is None or end is None:
        return None
    return (end.astimezone(FACTORY_TZ).date() - start.astimezone(FACTORY_TZ).date()).days


def month_status(request, month: int, year: int) -> dict:
    """GET /api/payroll/month-status: where the month stands, its timeline, the counts in the caller's scope and what the
    caller may do."""
    close = month_close(month, year)
    confirm_row = month_confirm(month, year)
    rows = scope_to_branch(staff_month(month, year), request, field="employee__branch_id")
    stamps = rows.aggregate(first=Min("created_at"), last=Max("updated_at"))
    edit = can_edit_payroll(request)
    whole = is_whole_company(request)
    locked = close is not None
    paid = bool(close and close.paid_at)
    counts = _counts(rows)
    last_day = date(year, month, calendar.monthrange(year, month)[1])
    unlock_problem = unlock_blocker(month, year, close) if locked else None
    return {
        "month": month,
        "year": year,
        "label": month_label(month, year),
        "state": "paid" if paid else "finalized" if locked else "confirmed" if confirm_row else "open",
        "locked": locked,
        # Confirm (2026-12-03): generate / hold / add / Excess refused until Undo confirm; Finalize needs it
        "confirmed": confirm_row is not None,
        "frozen": locked or confirm_row is not None,
        "confirmedAt": _iso(confirm_row.confirmed_at) if confirm_row else None,
        "confirmedBy": (confirm_row.confirmed_by or None) if confirm_row else None,
        "monthEnded": ist_today() > last_day,
        "finalizedAt": _iso(close.finalized_at) if close else None,
        "finalizedBy": (close.finalized_by or None) if close else None,
        "paidAt": _iso(close.paid_at) if paid else None,
        "paidBy": (close.paid_by or None) if paid else None,
        "daysToPay": days_between(close.finalized_at, close.paid_at) if paid else None,
        # the timeline: the month's first generation and last computation (as they stood at finalization once locked)
        "firstGeneratedAt": _iso(close.first_generated_at if close else stamps["first"]),
        "lastComputedAt": _iso(close.last_computed_at if close else stamps["last"]),
        "counts": counts,
        "snapshot": (close.snapshot or None) if close else None,
        "wholeCompany": whole,
        "can": {
            "confirm": edit
            and whole
            and confirm_row is None
            and not locked
            and counts["inPayroll"] > 0
            and may_decide(request, "payroll_mark_cleared"),
            "unconfirm": edit
            and whole
            and confirm_row is not None
            and not locked
            and may_decide(request, "payroll_mark_cleared"),
            "finalize": edit
            and whole
            and not locked
            and confirm_row is not None
            and counts["inPayroll"] > 0
            and may_decide(request, "payroll_finalize"),
            "markPaid": edit and whole and locked and not paid and may_decide(request, "payroll_mark_paid"),
            "hold": edit and not locked and confirm_row is None and may_decide(request, "payroll_hold"),
            # only while the month is open (owner 2026-12-03): a finalized month's people go to Missed Payroll
            "unhold": edit and not locked and confirm_row is None and may_decide(request, "payroll_hold"),
            "addToPayroll": edit and not locked and confirm_row is None and may_decide(request, "payroll_add"),
            "releaseAndPay": edit and whole and locked and may_decide(request, "payroll_release"),
            # added 2026-11-11: Mark as Cleared (one row's payroll as paid; staff and production)
            "markCleared": edit and not locked and confirm_row is None and may_decide(request, "payroll_mark_cleared"),
            # added 2026-11-16: a finalized month nothing of which is paid, back to open (Payroll Done's rights)
            "unlock": edit and whole and locked and unlock_problem is None and may_decide(request, "payroll_finalize"),
        },
        "unlockBlocked": unlock_problem,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  Actions
# ─────────────────────────────────────────────────────────────────────────────


def _later_rows(emp_id: int, month: int, year: int):
    """The employee's staff monthly rows of this month and every later one (never a Missed Payroll or released row)."""
    return (
        Payroll.objects.filter(
            employee_id=emp_id, salary_mode=Payroll.SALARY_MODE_MONTHLY, period_start__isnull=True, week_number=None
        )
        .filter(Q(year__gt=year) | Q(year=year, month__gte=month))
        .exclude(source=Payroll.SOURCE_MISSED_PAYROLL)
        .filter(released_from__isnull=True)
    )


def hold_employees(emps, month: int, year: int, hold: bool, actor: str, reason: str = "") -> dict:
    """Hold (until Unhold) or Unhold employees from this month on (owner 2026-12-03). Both need the month OPEN (raises
    MonthLocked when it is confirmed or finalized: a finalized month's held salaries go to Missed Payroll). The rows of
    this and later months that are not frozen follow at once (a held row leaves This Month for Hold, an unheld one comes
    back); a frozen later month's row keeps what it had. Returns counts."""
    assert_editable(month, year)
    now = timezone.now()
    first = date(year, month, 1)
    rows_changed, kept_frozen, people = 0, 0, 0
    frozen_cache: dict[tuple[int, int], bool] = {}
    with transaction.atomic():
        for emp in emps:
            standing = standing_for(emp)
            if hold:
                if not standing.hold:
                    standing.hold, standing.hold_from, standing.hold_since = True, first, now
                    standing.hold_by, standing.hold_reason = actor, (reason or "")[:500]
                elif standing.hold_from is None or standing.hold_from > first:
                    standing.hold_from = first
                standing.save()
            elif standing.hold:
                # the last hold's since / by / reason stay for tracking (the Hold page lists current holds only)
                standing.hold, standing.hold_from = False, None
                standing.save()
            people += 1
            for row in _later_rows(emp.id, month, year).exclude(on_hold=hold):
                key = (row.month, row.year)
                if key not in frozen_cache:
                    frozen_cache[key] = is_frozen(*key)
                if frozen_cache[key]:
                    kept_frozen += 1
                    continue
                Payroll.objects.filter(pk=row.pk).update(on_hold=hold, hold_changed_at=now, hold_changed_by=actor)
                rows_changed += 1
    return {"employees": people, "rowsChanged": rows_changed, "keptFrozen": kept_frozen}


def _full(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip()


def add_employees(emps, month: int, year: int, actor: str) -> dict:
    """Add to Payroll (New Joiners, owner 2026-12-03): the employees join the regular payroll for good. Only while the
    month on the page is OPEN (raises MonthLocked when it is confirmed or finalized: a finalized month's new joiners go to
    Missed Payroll, and a later month's New Joiners page adds them). Their parked rows of months that are not frozen join
    their month's This Month at once; when the month is already generated but has no row for them yet, theirs is worked
    out now (the staff engine, one by one, under the payroll run slot). A frozen month's parked row stays parked.
    Returns what happened."""
    from . import payroll_progress
    from .payroll_views import PayrollSkip, _generate_staff_payroll

    assert_editable(month, year)
    now = timezone.now()
    added, refused, generated, not_generated, kept_frozen = [], [], [], [], 0
    to_generate = []
    month_generated = staff_month(month, year).exists()
    month_open = not is_frozen(month, year)
    frozen_cache: dict[tuple[int, int], bool] = {}
    with transaction.atomic():
        for emp in emps:
            who = {"employeeId": emp.id, "employeeCode": emp.employee_code, "name": _full(emp)}
            if (emp.status or "active").lower() != "active":
                refused.append({**who, "reason": "Inactive employee: make them active first."})
                continue
            if not emp.salary_amount or emp.salary_amount <= 0:
                refused.append({**who, "reason": "No monthly salary on the profile: set the salary first."})
                continue
            standing = standing_for(emp)
            if standing.added_at is None:
                standing.added_at, standing.added_by = now, actor
                standing.save(update_fields=["added_at", "added_by", "updated_at"])
            added.append(who)
            parked = Payroll.objects.filter(
                employee_id=emp.id,
                salary_mode=Payroll.SALARY_MODE_MONTHLY,
                period_start__isnull=True,
                week_number=None,
                new_joiner_parked=True,
            )
            for row in parked:
                key = (row.month, row.year)
                if key not in frozen_cache:
                    frozen_cache[key] = is_frozen(*key)
                if frozen_cache[key]:
                    kept_frozen += 1
                    continue
                Payroll.objects.filter(pk=row.pk).update(
                    new_joiner_parked=False, added_to_payroll_at=now, added_to_payroll_by=actor
                )
            if month_open and month_generated and not staff_month(month, year).filter(employee_id=emp.id).exists():
                to_generate.append((emp, who))
    if to_generate:
        if payroll_progress.try_begin_run():
            try:
                for emp, who in to_generate:
                    try:
                        _generate_staff_payroll(emp, month, year)
                        generated.append(who)
                    except (PayrollSkip, MonthLocked) as exc:
                        not_generated.append({**who, "reason": str(exc)})
            finally:
                payroll_progress.end_run()
        else:
            not_generated.extend(
                {**who, "reason": "A payroll run is in progress: generate the month again to work them out."}
                for _, who in to_generate
            )
    return {
        "added": added,
        "refused": refused,
        "generated": generated,
        "notGenerated": not_generated,
        "keptFrozen": kept_frozen,
    }


def set_hold(payroll: Payroll, hold: bool, actor: str) -> Payroll:
    """Hold or Unhold from one payroll row (its details page): the employee's hold from that month on
    (hold_employees). Raises MonthLocked for a frozen month, and for a payroll added from the Missed Payroll page
    (managed there, 2026-11-23)."""
    if payroll.source == Payroll.SOURCE_MISSED_PAYROLL:
        raise MonthLocked(MISSED_PAYROLL_HERE)
    assert_editable(payroll.month, payroll.year)
    hold_employees([payroll.employee], payroll.month, payroll.year, hold, actor)
    payroll.refresh_from_db()
    return payroll


def add_to_payroll(payroll: Payroll, actor: str) -> Payroll:
    """A parked new joiner joins the regular payroll from one payroll row (add_employees)."""
    assert_editable(payroll.month, payroll.year)
    add_employees([payroll.employee], payroll.month, payroll.year, actor)
    payroll.refresh_from_db()
    return payroll


def confirm(month: int, year: int, actor: str) -> PayrollMonthConfirm:
    """Confirm (owner 2026-12-03): HR checked the month. Every This Month record is marked Cleared (verified); the month
    can no longer be generated, held, added to or changed until Undo confirm. Raises MonthLocked / ValueError."""
    from . import payroll_progress

    if is_locked(month, year):
        raise MonthLocked(locked_message(month, year))
    if not payroll_progress.try_begin_run():
        raise ValueError("A payroll run is in progress. Wait for it to finish, then confirm.")
    try:
        with transaction.atomic():
            main = staff_month(month, year).filter(MAIN_PAYROLL_Q)
            if not main.exists():
                raise ValueError(f"{month_label(month, year)} has no payroll in This Month yet: generate it first.")
            cleared_now = main.exclude(status=Payroll.STATUS_PAID).update(status=Payroll.STATUS_PAID)
            net = sum((p.final_salary for p in main.only("final_salary")), 0)
            try:
                with transaction.atomic():
                    return PayrollMonthConfirm.objects.create(
                        month=month,
                        year=year,
                        confirmed_at=timezone.now(),
                        confirmed_by=actor,
                        snapshot={"inPayroll": main.count(), "netTotal": float(net), "clearedNow": cleared_now},
                    )
            except IntegrityError:
                raise MonthLocked(f"{month_label(month, year)} payroll was already confirmed.") from None
    finally:
        payroll_progress.end_run()


def unconfirm(month: int, year: int, actor: str, reason: str) -> dict:
    """Undo confirm: the month is open again (generate, hold, add, Excess). Not once it is finalized (Unlock first).
    The records stay Cleared. Returns what the confirm said (for the audit log). Raises ValueError."""
    with transaction.atomic():
        row = PayrollMonthConfirm.objects.select_for_update().filter(month=month, year=year).first()
        if row is None:
            raise ValueError(f"{month_label(month, year)} payroll is not confirmed.")
        if is_locked(month, year):
            raise ValueError(f"{month_label(month, year)} payroll is finalized: unlock it first.")
        was = {
            "confirmedAt": _iso(row.confirmed_at),
            "confirmedBy": row.confirmed_by or None,
            "snapshot": row.snapshot or {},
            "undoneBy": actor,
            "reason": reason,
        }
        row.delete()
    return was


def finalize(month: int, year: int, actor: str) -> PayrollMonthClose:
    """Payroll Done: lock the month for good, with a snapshot of how it stood. Raises MonthLocked when already done."""
    rows = staff_month(month, year)
    stamps = rows.aggregate(first=Min("created_at"), last=Max("updated_at"))
    counts = _counts(rows)
    main_net = sum((p.final_salary for p in rows.filter(MAIN_PAYROLL_Q).only("final_salary")), 0)
    try:
        with transaction.atomic():
            return PayrollMonthClose.objects.create(
                month=month,
                year=year,
                finalized_at=timezone.now(),
                finalized_by=actor,
                first_generated_at=stamps["first"],
                last_computed_at=stamps["last"],
                snapshot={
                    "inPayroll": counts["inPayroll"],
                    "notCleared": counts["notCleared"],
                    "onHold": counts["onHold"],
                    "newJoiners": counts["newJoiners"],
                    "mainNet": float(main_net),
                },
            )
    except IntegrityError:
        raise MonthLocked(f"{month_label(month, year)} payroll was already finalized.") from None


UNLOCK_PAID = "Paid: locked for good. Once salaries of a month are paid its payroll can never be changed or unlocked."
UNLOCK_REASON_MIN, UNLOCK_REASON_MAX = 3, 500


def unlock_blocker(month: int, year: int, close: PayrollMonthClose | None) -> str | None:
    """Why the month cannot be unlocked (None: it can): not finalized, or anything in it is paid (the month's Mark as
    Paid, or a held / new employee released and paid separately)."""
    if close is None:
        return f"{month_label(month, year)} payroll is not finalized: there is nothing to unlock."
    paid = Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_MONTHLY,
        month=month,
        year=year,
        week_number=None,
        period_start__isnull=True,
        payment_status=Payroll.PAYMENT_PAID,
    ).exists()
    if close.paid_at is not None or paid:
        return UNLOCK_PAID
    # (2026-12-03) people moved to Missed Payroll after the lock: unlocking would let the regular payroll pay them too
    moved = missed_entries(month, year)
    if moved:
        return (
            f"{moved} employee(s) of {month_label(month, year)} were moved to Missed Payroll after it was finalized: "
            "remove them there first, then unlock."
        )
    return None


def missed_entries(month: int, year: int) -> int:
    """How many staff Missed Payroll entries the month has (any status)."""
    from .models import MissedPayroll

    return MissedPayroll.objects.filter(kind=MissedPayroll.KIND_STAFF, month=month, year=year).count()


def unlock_reason(raw) -> str:
    """The reason HR gives for unlocking: a few words. Raises ValueError."""
    text = " ".join(str(raw or "").split())
    if len(text) < UNLOCK_REASON_MIN:
        raise ValueError("Give a short reason for unlocking (a few words).")
    return text[:UNLOCK_REASON_MAX]


def unlock(month: int, year: int, actor: str, reason: str) -> dict:
    """Unlock a finalized month nothing of which is paid: it is open again (generate, recompute, adjust, hold, Payroll
    Done again). Returns what the close said (for the audit log). Raises ValueError."""
    with transaction.atomic():
        close = PayrollMonthClose.objects.select_for_update().filter(month=month, year=year).first()
        problem = unlock_blocker(month, year, close)
        if problem:
            raise ValueError(problem)
        was = {
            "finalizedAt": _iso(close.finalized_at),
            "finalizedBy": close.finalized_by or None,
            "snapshot": close.snapshot or {},
            "unlockedBy": actor,
            "reason": reason,
        }
        close.delete()
    return was


def mark_paid(month: int, year: int, actor: str) -> tuple[PayrollMonthClose, list[int]]:
    """Mark as Paid: the month is Paid, and every employee in its main payroll who is not paid yet gets payment status
    Paid with this date. Returns (the month's close, the payroll ids newly marked paid). Raises ValueError when the month
    is not finalized or already paid."""
    with transaction.atomic():
        close = PayrollMonthClose.objects.select_for_update().filter(month=month, year=year).first()
        if close is None:
            raise ValueError(f"{month_label(month, year)} payroll is not finalized yet: press Payroll Done first.")
        if close.paid_at is not None:
            raise ValueError(f"{month_label(month, year)} payroll was already marked paid.")
        now = timezone.now()
        close.paid_at, close.paid_by = now, actor
        close.save(update_fields=["paid_at", "paid_by"])
        # a payroll added from the Missed Payroll page is paid there (owner 2026-11-23), never by the month's Mark as Paid
        eligible = (
            staff_month(month, year)
            .filter(MAIN_PAYROLL_Q)
            .exclude(payment_status=Payroll.PAYMENT_PAID)
            .exclude(source=Payroll.SOURCE_MISSED_PAYROLL)
        )
        ids = list(eligible.values_list("id", flat=True))
        Payroll.objects.filter(id__in=ids).update(
            payment_status=Payroll.PAYMENT_PAID, payment_paid_at=now, payment_paid_by=actor
        )
    return close, ids


def release_and_pay(payroll: Payroll, actor: str) -> Payroll:
    """After the lock: an employee who was on hold or a parked new joiner is released and marked Paid on their own.
    Raises ValueError when the month is not finalized or the employee is neither held nor parked."""
    if not is_locked(payroll.month, payroll.year):
        raise ValueError("Release & pay is for after Payroll Done. Before that, use Unhold or Add to payroll instead.")
    from .models import MissedPayroll

    if MissedPayroll.objects.filter(
        kind=MissedPayroll.KIND_STAFF, employee_id=payroll.employee_id, month=payroll.month, year=payroll.year
    ).exists():
        raise ValueError("This employee was moved to Missed Payroll: their salary is paid there.")
    if payroll.on_hold:
        released = Payroll.RELEASED_FROM_HOLD
    elif payroll.new_joiner_parked:
        released = Payroll.RELEASED_FROM_NEW_JOINER
    else:
        raise ValueError("Only an employee on hold or a new joiner not yet in the payroll can be released and paid.")
    now = timezone.now()
    changes = dict(
        on_hold=False,
        new_joiner_parked=False,
        released_from=released,
        payment_status=Payroll.PAYMENT_PAID,
        payment_paid_at=now,
        payment_paid_by=actor,
    )
    if released == Payroll.RELEASED_FROM_HOLD:
        changes.update(hold_changed_at=now, hold_changed_by=actor)
    with transaction.atomic():
        # only while still held / parked: a double click never releases twice
        done = (
            Payroll.objects.filter(pk=payroll.pk).filter(Q(on_hold=True) | Q(new_joiner_parked=True)).update(**changes)
        )
    if not done:
        raise ValueError("This employee was already released and paid.")
    for field, value in changes.items():
        setattr(payroll, field, value)
    return payroll


# ─────────────────────────────────────────────────────────────────────────────
#  Telling the employee: one phone notification per employee and month
# ─────────────────────────────────────────────────────────────────────────────


def salary_paid_text(month: int, year: int) -> str:
    """The notification's words: the month, never the amount (a lock screen shows it)."""
    return f"Your salary for {month_label(month, year)} has been paid."


def dedupe_key(employee_id: int, month: int, year: int) -> str:
    return f"salary_paid:{employee_id}:{year}-{month:02d}"


def notify_salary_paid(payroll_ids) -> int:
    """Save a "Salary Paid" notification for the employee of each payroll (which sends the phone push, signals.py). At
    most once per employee and month (the dedupe key), so a retry never notifies twice. Returns how many were made."""
    from .models import Notification

    from . import push_recipients, push_templates

    made = 0
    rows = Payroll.objects.select_related("employee").filter(id__in=list(payroll_ids)).order_by("id")
    rows = push_recipients.narrow(rows, "employee__")  # Phone Notify Control -> Settings: the others are not processed
    for p in rows:
        try:
            title, message = push_templates.apply(  # HR's wording (Phone Notify Control -> Message Text)
                SALARY_PAID_SOURCE,
                {
                    "employee_name": f"{p.employee.first_name} {p.employee.last_name}",
                    "month": month_label(p.month, p.year),
                },
                SALARY_PAID_TITLE,
                salary_paid_text(p.month, p.year),
            )
            with transaction.atomic():
                Notification.objects.create(
                    employee=p.employee,
                    type="salary_slip",
                    title=title,
                    message=message,
                    source=SALARY_PAID_SOURCE,
                    related_module="payroll",
                    dedupe_key=dedupe_key(p.employee_id, p.month, p.year),
                )
            made += 1
        except IntegrityError:
            continue  # already told
        except Exception:
            logger.exception("Could not save the salary-paid notification of payroll %s", p.pk)
    return made


def run_in_background(job, name: str) -> None:
    """Run `job` on a thread once the current transaction has committed (never inside the request: a phone push per
    employee can take a while). Tests replace this to run the job at once."""

    def runner() -> None:
        try:
            job()
        except Exception:
            logger.exception("Background job %s failed", name)
        finally:
            connections.close_all()  # this thread's own connection

    transaction.on_commit(lambda: threading.Thread(target=runner, name=name, daemon=True).start())


def notify_later(payroll_ids, name: str) -> None:
    ids = list(payroll_ids)
    if ids:
        run_in_background(lambda: notify_salary_paid(ids), name)
