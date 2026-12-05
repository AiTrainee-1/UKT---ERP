"""
Enterprise Payroll Engine -UKTextiles HRMS
============================================
Two salary modes:
  • Staff    → monthly, pro-rated by working days (leave-aware, late-tracking)
  • Production → bi-weekly, session-based (morning + afternoon sessions)

All calculations are stored with full day-by-day breakdown in SalarySlip.breakdown_details
so every rupee can be explained to the employee.
"""


# A payroll added from the Missed Payroll page (Payroll.source "missed_payroll") belongs to that page (2026-11-23).
MISSED_PAYROLL_OWNS = (
    "Added to this month's payroll from the Missed Payroll page: it is managed there and not worked out again here."
)


class PayrollSkip(Exception):
    """Raised by the payroll engines with a precise, user-facing reason an
    employee was skipped -so the Generate Payroll result always tells HR
    exactly what to fix, instead of one generic catch-all message covering
    unrelated conditions (no salary configured vs. no working days vs. a
    real computation error)."""


import calendar
import math
import re
import threading
from datetime import date, datetime, time, timedelta
from decimal import Decimal, ROUND_HALF_UP

from django.db import transaction
from django.db.models import Q
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .view_common import error_response as _error, paginate
from .auth import require_hr
from .branch_scope import scope_to_branch
from .audit_utils import log_action
from .user_settings import (
    _SettingsOverlay, persist_overlay, settings_for, settings_for_employee,
)
from .geo_attendance_views import source_label
from .permission_registry import resolve_permission
from .support_contact_views import FIELDS as SUPPORT_CONTACT_FIELDS, clean_updates
from .clock import ist_today
from .compensation_shared import parse_join_date
from . import payroll_month_workflow as month_workflow
from .pf_esi import production_statutory, round_up_rupee, staff_statutory
from .production_cycles import (
    LATE_SLAB_MAX_SHIFTS,
    PLAIN_DECIMAL,
    PLAIN_WHOLE,
    cycle_late_rules,
    merge_prod_cycles,
    prod_cycles_response,
)
from .models import (
    AdvanceRepayment,
    Attendance,
    AttendanceLog,
    Employee,
    EmployeeShiftAssignment,
    Holiday,
    Payroll,
    ProductionShiftConfig,
    SalarySlip,
    SessionConfig,
    WorkSession,
)


# ─────────────────────────────────────────────────────────────────────────────
#  Utilities
# ─────────────────────────────────────────────────────────────────────────────

def _d2(value) -> Decimal:
    """Round to 2 decimal places."""
    return Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _time_to_str(t: time | None) -> str | None:
    return t.strftime("%H:%M") if t else None


def _compute_hours(check_in: time, check_out: time) -> Decimal:
    dt_in = datetime.combine(ist_today(), check_in)
    dt_out = datetime.combine(ist_today(), check_out)
    if dt_out <= dt_in:
        dt_out += timedelta(days=1)
    return _d2((dt_out - dt_in).total_seconds() / 3600)


# ─────────────────────────────────────────────────────────────────────────────
#  Shift assignment lookup
# ─────────────────────────────────────────────────────────────────────────────

def _get_active_assignment(emp: Employee, ref_date: date) -> EmployeeShiftAssignment | None:
    """Return the shift assignment active on ref_date, or the most recent one."""
    qs = (
        EmployeeShiftAssignment.objects
        .select_related("shift")
        .filter(employee=emp, effective_from__lte=ref_date)
        .filter(models_effective_to_null_or_after(ref_date))
        .order_by("-effective_from")
    )
    return qs.first()


def models_effective_to_null_or_after(ref_date: date):
    """Returns a Q object: effective_to is null OR effective_to >= ref_date."""
    from django.db.models import Q
    return Q(effective_to__isnull=True) | Q(effective_to__gte=ref_date)


def _effective_shift_times(assignment: EmployeeShiftAssignment):
    """Return (start_time, end_time, grace_minutes, saturday_off) for an assignment."""
    shift = assignment.shift
    start = assignment.custom_start_time or shift.start_time
    end = assignment.custom_end_time or shift.end_time
    # `or` would turn an explicit 0-minute grace into a phantom default —
    # the shift's configured value is authoritative, including zero.
    grace = shift.grace_period_minutes if shift.grace_period_minutes is not None else 0
    sat_off = assignment.saturday_off
    return start, end, grace, sat_off


# ─────────────────────────────────────────────────────────────────────────────
#  Working-day calendar (staff)
# ─────────────────────────────────────────────────────────────────────────────

def _build_working_days(month: int, year: int, saturday_off: bool, holiday_dates: set[date]) -> list[date]:
    """
    Return all working dates in the month for a staff employee.
    Excludes: Sundays (always), Saturdays (if saturday_off), public holidays.
    """
    first = date(year, month, 1)
    last = date(year, month, calendar.monthrange(year, month)[1])
    days = []
    cur = first
    while cur <= last:
        wd = cur.weekday()  # 0=Mon … 6=Sun
        if wd == 6:  # Sunday
            cur += timedelta(days=1)
            continue
        if wd == 5 and saturday_off:
            cur += timedelta(days=1)
            continue
        if cur in holiday_dates:
            cur += timedelta(days=1)
            continue
        days.append(cur)
        cur += timedelta(days=1)
    return days


def company_month_days(year: int, month: int) -> int:
    """The company's own count of the month: every day but Sundays, the declared holidays INCLUDED (October 2026 = 27
    while 2 holidays leave 25 working days). The month every staff salary is divided by (see staff_pay_days)."""
    return len(_build_working_days(month, year, False, set()))


def company_month_holidays(year: int, month: int) -> int:
    """The declared holidays of the month that fall on a day the company month counts (not a Sunday): October 2026 = 2."""
    holidays = set(Holiday.objects.filter(date__year=year, date__month=month).values_list("date", flat=True))
    return company_month_days(year, month) - len(_build_working_days(month, year, False, holidays))


def staff_pay_days(emp: Employee, month: int, year: int) -> int:
    """
    The days a staff month's salary is divided by (company policy, owner 2026-11-04): the employee's calendar month minus
    Sundays (and Saturdays on a Saturday-off shift), the declared holidays INCLUDED -- 27 in October 2026 whatever the
    holidays. The per-day salary is salary / these days, so declaring a holiday never raises it; every late, permission
    and overtime amount is priced from that rate, and each holiday is paid at it. Same shift pick as the payroll engine.
    """
    assignment = _get_active_assignment(emp, date(year, month, 15))
    saturday_off = _effective_shift_times(assignment)[3] if assignment else False
    return len(_build_working_days(month, year, saturday_off, set()))


def staff_daily_rate(emp: Employee, month: int, year: int) -> Decimal | None:
    """The per-day salary of a staff month exactly as payroll prices it (salary / staff_pay_days, rounded half-up to the
    paisa); None without a salary. Every screen that previews a late / permission deduction uses this."""
    from .salary_revision.history import staff_salary_for_month

    # the salary in force for THIS month (Promotion & Increment, 2026-12-04), not just today's profile figure
    salary = staff_salary_for_month(emp, month, year).amount
    days = staff_pay_days(emp, month, year)
    return _d2(Decimal(str(salary)) / Decimal(days)) if salary and days else None


def staff_working_days(emp: Employee, month: int, year: int) -> list[date]:
    """
    The working days payroll pays a staff employee for in this month -built exactly as the payroll
    engine builds them (the shift assignment in force on the 15th decides Saturday-off, plus the
    company holidays). Every screen that previews or stores a late deduction uses THIS, so the
    number can never differ from the payslip it previews.
    """
    assignment = _get_active_assignment(emp, date(year, month, 15))
    saturday_off = _effective_shift_times(assignment)[3] if assignment else False
    holiday_dates = set(Holiday.objects.filter(date__year=year, date__month=month).values_list("date", flat=True))
    return _build_working_days(month, year, saturday_off, holiday_dates)


# ─────────────────────────────────────────────────────────────────────────────
#  Per-day attendance status -sourced entirely from attendance_final's
#  compute_month_records (see _generate_staff_payroll below). This used to
#  have its own independent classifier here (_classify_day, reading raw
#  AttendanceLog/Attendance rows directly) for strict-mode staff, running
#  alongside -and capable of disagreeing with -the engine every other
#  screen uses. Retired 2026-07-25: one engine, one answer, everywhere.
# ─────────────────────────────────────────────────────────────────────────────


# ─────────────────────────────────────────────────────────────────────────────
#  Advance deductions helper
# ─────────────────────────────────────────────────────────────────────────────

def _mark_repayments_processed(advance_details: list[dict]) -> None:
    """After payroll slip is saved, mark the deducted repayments as processed."""
    from decimal import Decimal as D
    for detail in advance_details:
        try:
            rep = AdvanceRepayment.objects.select_related("advance").get(pk=detail["repaymentId"])
            if rep.is_processed:
                continue
            rep.is_processed = True
            rep.save(update_fields=["is_processed"])
            adv = rep.advance
            adv.total_repaid = D(str(adv.total_repaid)) + D(str(rep.amount))
            adv.outstanding = max(D("0"), D(str(adv.amount)) - D(str(adv.total_repaid)))
            if adv.outstanding == 0:
                adv.status = "closed"
            adv.save(update_fields=["total_repaid", "outstanding", "status"])
        except AdvanceRepayment.DoesNotExist:
            pass


def late_shift_deduction(
    billable_late: int, settings, slabs_field: str = "late_deduction_slabs", slabs: list | None = None
) -> Decimal:
    """
    Shifts deducted for `billable_late` chargeable occurrences, per an
    HR-editable slab table (Settings → Late Detection). `slabs_field` picks
    which PayrollSettings JSON field to read -defaults to the staff Late
    Detection pool (Morning Late-In + Evening Early-Out + excess
    Permissions, combined); pass "prod_late_deduction_slabs" for the
    separate Production Late Detection pool instead. Same shape/semantics
    either way.

    Each slab row is {"fromLates": N, "deductionShifts": D} -"once the
    billable count reaches N, deduct D shifts". Rows are evaluated in
    ascending order and the HIGHEST matching row wins; the last row's value
    holds for any count beyond it. An empty table means no deduction at all,
    which is how HR switches a pool's penalty off entirely.

    The shipped default for the staff pool (see _default_late_deduction_slabs
    in models.py) reproduces the formula this replaced -every 3 billable
    lates costs a quarter shift -so existing payroll math is unchanged out
    of the box. The Production pool ships empty.
    """
    rows: list[tuple[int, Decimal]] = []
    # `slabs` (a production cycle's own table) wins over the settings field when it is given.
    for row in (slabs if slabs is not None else (getattr(settings, slabs_field, None) or [])):
        if not isinstance(row, dict):
            continue
        try:
            rows.append((int(row["fromLates"]), Decimal(str(row["deductionShifts"]))))
        except (KeyError, TypeError, ValueError, ArithmeticError):
            continue  # skip malformed rows rather than failing the whole run
    if not rows:
        return Decimal("0")

    rows.sort(key=lambda r: r[0])
    deduction = Decimal("0")
    for from_lates, shifts in rows:
        if billable_late >= from_lates:
            deduction = shifts
        else:
            break
    return deduction


def permission_shift_deduction(billable_permissions: int, settings) -> Decimal:
    """
    Shifts deducted for `billable_permissions` excess permissions, per the HR-editable Permission Deduction Slabs
    (Settings -> Late Detection -> Staff). It is late_shift_deduction with the permission table plugged into its
    `slabs=` hook, so the lookup is the very same one (highest row reached wins, the last row holds beyond it, an empty
    table deducts nothing): each stored row {"fromPermissions": N, "deductionShifts": D} is handed over as
    {"fromLates": N, ...} for this one call only, and the stored settings are never changed.
    """
    rows = [
        {"fromLates": row["fromPermissions"], "deductionShifts": row["deductionShifts"]}
        for row in (getattr(settings, "permission_deduction_slabs", None) or [])
        if isinstance(row, dict) and "fromPermissions" in row and "deductionShifts" in row
    ]
    return late_shift_deduction(billable_permissions, settings, slabs=rows)


def late_pool_pricing(pool: dict, settings, daily_rate=None) -> dict:
    """
    What ONE attendance_final.late_pool_summary result costs: THE pricing every caller shares (payroll, the monthly
    shift summary, the employee shift-stats preview, the reports, the insights, the demo data), so they can never
    disagree about a deduction.

      late_shifts / late_penalty              the late pool (late-in + early-out [+ excess permissions while the
                                              Permission Deduction Slabs switch is OFF]) through the late slabs;
      permission_shifts / permission_penalty  the excess permissions priced on their own (always 0 while the switch is OFF);
      shifts / penalty                        both together.

    A penalty is shifts x `daily_rate`, rounded half-up to the paisa per line (like payroll); no `daily_rate` (an
    employee payroll would skip) = no rupee figure, only shifts.
    """
    late_shifts = late_shift_deduction(pool["billable"], settings)
    permission_shifts = Decimal("0")
    if pool.get("permission_pricing"):
        permission_shifts = permission_shift_deduction(pool.get("permission_billable", 0), settings)

    def penalty(shifts: Decimal) -> Decimal:
        return _d2(shifts * daily_rate) if shifts > 0 and daily_rate else Decimal("0")

    late_penalty = penalty(late_shifts)
    permission_penalty = penalty(permission_shifts)
    return {
        "late_shifts": late_shifts,
        "permission_shifts": permission_shifts,
        "late_penalty": late_penalty,
        "permission_penalty": permission_penalty,
        "shifts": late_shifts + permission_shifts,
        "penalty": late_penalty + permission_penalty,
    }


def permission_summary_json(pool: dict, settings, approved: int, pricing: dict) -> dict:
    """The `deductions.permissionSummary` block of a staff payslip (and what every other screen shows about permission
    pricing): the same keys everywhere. `excess` is always the plain fact max(0, approved - cap); with the switch ON it
    splits into `absorbedByLate` (the permissions that are the same incident as a late / early-out day, counted once in
    the late pool) and `priced` (the ones the permission slabs price): excess == absorbedByLate + priced. All additive;
    every figure but approved / cap / excess is 0 while the switch is OFF."""
    return {
        "enabled": bool(pool.get("permission_pricing")),
        "approved": int(approved or 0),
        "cap": max(0, int(getattr(settings, "permission_monthly_cap", 3) or 0)),
        "excess": int(pool["excess_permissions"]),
        "absorbedByLate": int(pool.get("permission_absorbed", 0)),
        "priced": int(pool.get("permission_pool", 0)),
        "freeAllowance": max(0, int(getattr(settings, "permission_free_allowance", 0) or 0)),
        "freeUsed": int(pool.get("permission_free_used", 0)),
        "billable": int(pool.get("permission_billable", 0)),
        "shifts": float(pricing["permission_shifts"]),
        "penalty": float(pricing["permission_penalty"]),
    }


def _production_late_days(emp: Employee, records, ps, prod_config=None) -> tuple[int, dict]:
    """
    Per-day late check for Production Late Detection (Settings → Payroll →
    Production).

    Days on/after the date the shift-table rules take over
    (ProductionShiftConfig.rules_effective_from, Settings → Production shifts)
    use the day record's own verdict: late = the resolved first punch is after
    the shift group's start + the rules' grace (AttendanceDayRecord.is_late,
    from production_shift_rules), and, in strict mode, early = the record's
    early_leave flag. So the payroll deduction and every screen and report can
    never disagree about a day. `prod_config` lets a payroll loop share one
    config object (and so one load of the rule tables) between employees.

    Every EARLIER day keeps the original check, entirely independent of
    AttendanceDayRecord.is_late (which reflects the global
    ProductionShiftConfig singleton and drives shifts_earned/pay, left
    completely untouched here). That check keys off the employee's
    Manage-Shift-assigned Production ShiftTemplate, per explicit user
    instruction ("shift calculation and late detection should be based on the
    Production shift rules configured there").

    Returns (late_count, {date: reason}). A day with no first_punch
    (absent) or (before the effective date) no assigned shift for that date is
    skipped entirely -no reference to check against, so no penalty is ever
    applied blindly.
    """
    from . import production_shift_rules as psr
    from .shift_engine import _get_shift_for_date, _t2s, _s2t

    config = prod_config
    late_count = 0
    reasons: dict = {}
    for rec in records:
        if not rec.first_punch:
            continue
        if config is None:
            config = ProductionShiftConfig.get()
        ruleset = psr.rules_for_day(config, rec.date)
        if ruleset is not None:
            judged = psr.judge_day(ruleset, rec.date, rec.first_punch, rec.last_punch, emp.id)
            if judged.group is not None:
                # The day record's own verdict, with the rule that produced it.
                parts = []
                if rec.is_late:
                    parts.append(
                        f"First punch {rec.first_punch.strftime('%H:%M')} after {judged.group.label} "
                        f"start {judged.start_time.strftime('%H:%M')} + {judged.grace_minutes} "
                        f"min grace ({psr.hhmm(psr.time_to_s(judged.start_time) + judged.grace_minutes * 60)})"
                    )
                late = bool(rec.is_late)
                if ps.prod_attendance_mode == "strict" and rec.last_punch and rec.early_leave:
                    late = True
                    out_s = psr.time_to_s(judged.main_out_time) if judged.main_out_time else 0
                    parts.append(
                        f"Last punch {rec.last_punch.strftime('%H:%M')} before {judged.group.label} "
                        f"end {judged.main_out_time.strftime('%H:%M')} - {judged.grace_minutes} "
                        f"min grace ({psr.hhmm(out_s - judged.grace_minutes * 60)})"
                        if judged.main_out_time
                        else f"Last punch {rec.last_punch.strftime('%H:%M')} before the shift end"
                    )
                if late:
                    late_count += 1
                    reasons[rec.date] = " / ".join(parts) if parts else "Marked late by the production shift rules"
                continue
        shift = _get_shift_for_date(emp, rec.date)
        if shift is None:
            continue
        grace = (shift.grace_period_minutes or 0) * 60
        deadline_start = _t2s(shift.start_time) + grace
        is_late = _t2s(rec.first_punch) > deadline_start
        parts = []
        if is_late:
            parts.append(
                f"First punch {rec.first_punch.strftime('%H:%M')} after {shift.name} "
                f"start {shift.start_time.strftime('%H:%M')} + {shift.grace_period_minutes} "
                f"min grace ({_s2t(deadline_start).strftime('%H:%M')})"
            )
        if ps.prod_attendance_mode == "strict" and rec.last_punch:
            deadline_end = _t2s(shift.end_time) - grace
            if _t2s(rec.last_punch) < deadline_end:
                is_late = True
                parts.append(
                    f"Last punch {rec.last_punch.strftime('%H:%M')} before {shift.name} "
                    f"end {shift.end_time.strftime('%H:%M')} - {shift.grace_period_minutes} "
                    f"min grace ({_s2t(deadline_end).strftime('%H:%M')})"
                )
        if is_late:
            late_count += 1
            reasons[rec.date] = " / ".join(parts)
    return late_count, reasons


def _deducted_before(**slip_key) -> list[int]:
    """The advance repayments this same payroll deducted when it was generated before: the ids its slip recorded."""
    slip = SalarySlip.objects.filter(**slip_key).only("breakdown_details").first()
    deductions = ((slip.breakdown_details or {}).get("deductions") or {}) if slip is not None else {}
    ids = []
    for detail in deductions.get("advanceDetails") or []:
        try:
            ids.append(int(detail["repaymentId"]))
        except (KeyError, TypeError, ValueError):
            continue
    return ids


def _pending_advance_repayments(
    emp: Employee, month: int, year: int, again=(), whole_month: bool = False
) -> tuple[Decimal, list[dict]]:
    """
    The advance repayments (Salary Advance and Term Loan instalments alike) this payroll deducts for the month:
    (total_amount, list_of_details).

    The month's repayments not deducted yet, PLUS the ones this same payroll already deducted when it was generated before.
    Generation marks a repayment processed (and closes a repaid advance), so before 2026-11-05 a second run of the same
    month found nothing and silently dropped the deduction: the advance showed "Completed" while the payroll, the slip and
    the Salary Statement deducted 0 (defect pinned 2026-09-24 in tests_payroll_engine).

    `whole_month` (staff): a staff payroll is the employee's only payroll of the month, so every payroll-deduction repayment
    of the month is its own -- including one an earlier run (before this fix) already dropped. `again` (production): the
    repayment ids this period's own slip recorded; a production month can hold several periods, and a repayment another
    period deducted is never taken twice. Already-processed repayments are not added to the advance's repaid total again
    (_mark_repayments_processed skips them).
    """
    taken = Q(is_processed=False)
    if whole_month:
        taken |= Q(is_processed=True, payment_method=AdvanceRepayment.PAYMENT_PAYROLL)
    again = [i for i in again if i]
    if again:
        taken |= Q(pk__in=again)
    repayments = (
        AdvanceRepayment.objects
        .select_related("advance")
        .filter(taken, advance__employee=emp, month=month, year=year)
        .order_by("id")
    )
    total = Decimal("0")
    details = []
    for r in repayments:
        total += r.amount
        details.append({
            "advanceId": r.advance_id,
            "repaymentId": r.id,
            "amount": float(r.amount),
            "notes": r.notes,
        })
    return total, details


# ─────────────────────────────────────────────────────────────────────────────
#  STAFF payroll engine
# ─────────────────────────────────────────────────────────────────────────────

def _generate_staff_payroll(emp: Employee, month: int, year: int, settings=None, *, allow_locked: bool = False) -> dict:
    """
    Pro-rated monthly payroll for a staff employee.
    Returns a dict with 'payroll' and 'slip' keys (model instances).
    Raises PayrollSkip with a precise reason if this employee can't be paid
    for this month (no salary configured, no working days, etc).

    A month finalized with Payroll Done (payroll_month_workflow.py) is locked: this raises MonthLocked and writes
    nothing. `allow_locked` is only for the dry runs (skip check, Missed Payroll), which are always rolled back.

    A payroll added from the Missed Payroll page (source "missed_payroll", 2026-11-23) is that page's: it is never worked
    out again here (PayrollSkip), whoever calls the engine.
    """
    if not allow_locked:
        # confirmed or finalized (2026-12-03): never worked out again until Undo confirm / Unlock
        month_workflow.assert_editable(month, year)
    if Payroll.objects.filter(
        employee=emp, month=month, year=year, week_number=None, source=Payroll.SOURCE_MISSED_PAYROLL
    ).exists():
        raise PayrollSkip(MISSED_PAYROLL_OWNS)
    # Promotion & Increment (2026-12-04): the salary and split in force for THIS month from the approved change history
    # (an unsaved copy when it differs from the profile; never saved here)
    from .salary_revision.history import staff_employee_for_month

    emp = staff_employee_for_month(emp, month, year)
    if not emp.salary_amount:
        raise PayrollSkip("No Salary Amount set on this employee's profile")

    # 1. Get shift assignment for middle of month (representative date).
    #    Shift start and grace come solely from the assigned shift -there is
    #    no global default. Without an assignment, late detection is disabled
    #    (grace_minutes=None) because there is no basis to judge lateness.
    mid_month = date(year, month, 15)
    assignment = _get_active_assignment(emp, mid_month)
    shift_start: time | None = None
    grace_minutes: int | None = None
    saturday_off = False

    if assignment:
        shift_start, _, grace_minutes, saturday_off = _effective_shift_times(assignment)
        shift_name = assignment.shift.name
        shift_id = assignment.shift_id
    else:
        shift_name = "No shift assigned"
        shift_id = None

    # 2. Get holidays for this month
    holiday_dates = set(
        Holiday.objects.filter(date__year=year, date__month=month).values_list("date", flat=True)
    )

    # 3. Build working-day calendar
    working_days_list = _build_working_days(month, year, saturday_off, holiday_dates)
    total_working_days = len(working_days_list)

    if total_working_days == 0:
        raise PayrollSkip(
            f"No working days found in {month}/{year} for this employee's shift "
            "(check Holidays and Saturday-off configuration)"
        )

    # 3b. The days the salary is divided by (company policy, owner 2026-11-04): the calendar month minus Sundays (and
    #     Saturdays on a Saturday-off shift), the declared holidays INCLUDED -- 27 in October 2026 whatever the holidays.
    #     It used to be the working days (25 with two holidays), so every holiday declared raised the per-day salary and
    #     with it every late / permission deduction. Each declared holiday on a working weekday is now paid at that same
    #     per-day rate, from the joining date on; attendance (late pool, absences) is still counted on the working days.
    pay_days_list = _build_working_days(month, year, saturday_off, set())
    company_days = len(pay_days_list)
    joined = parse_join_date(emp.join_date)
    paid_holidays = [d for d in pay_days_list if d in holiday_dates and (joined is None or d >= joined)]
    holiday_count = len(paid_holidays)

    month_start = date(year, month, 1)
    month_end = date(year, month, calendar.monthrange(year, month)[1])

    # 5. Final attendance records -the ONE engine every screen in the app
    #    uses (attendance_final.compute_month_records), for every day and
    #    every attendance mode. Internally this already applies the correct
    #    strict/simple classification and manual HR overrides (source="manual"
    #    rows are returned untouched) -payroll no longer needs (or has) its
    #    own separate classification path.
    from .models import PayrollSettings as _PS
    from .attendance_final import compensation_marker_json, compute_month_records
    _settings = _PS.get()
    use_simple = _settings.attendance_mode == "simple"
    final_records = compute_month_records(emp, year, month, _settings)
    final_by_date = {r.date: r for r in final_records}

    # 6. Classify each working day
    DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    days_detail = []
    present_count = 0
    paid_leave_count = 0
    unpaid_leave_count = 0
    absent_count = 0
    late_count = 0
    early_out_count = 0
    # Penalty Early Out (owner 2026-11-13): days that lost a part of a shift for leaving more than the penalty minutes
    # early. Already inside the shifts earned (so inside paid_days); counted here only to show it separately.
    penalty_early_out_count = 0
    penalty_early_out_shifts = Decimal("0")
    half_shift_count = 0
    full_shift_count = 0
    effective_present = Decimal("0")  # accumulates 0.5 or 1.0 per present day

    from .day_progress import IN_PROGRESS_PAYROLL_NOTE, is_in_progress

    in_progress_dates: set = set()  # left out of the late pool / My Shift summary below too, until they are final
    for d in working_days_list:
        fr = final_by_date.get(d)
        # TODAY while its shift is still running (owner 2026-11-26): not yet earned, like a day still to come - its
        # Present 1.00 is only provisional until the background refresh judges the evening (day_progress.py)
        day_in_progress = fr is not None and is_in_progress(fr.provisional_until)
        if day_in_progress:
            in_progress_dates.add(d)
        if fr is not None and not day_in_progress:
            fr_status = fr.status
            if fr_status in ("present", "half_shift"):
                status = "present"
            elif fr_status == "on_leave":
                # Approved Leave Requests (mobile/web "Leave" feature) are
                # informational only, not a paid-leave entitlement -the only
                # paid leave this company has is Casual Leave, which is a
                # separate system (CasualLeaveRequest) that already marks the
                # day Present directly and never reaches this branch. So an
                # on_leave day here counts as Absent for pay while still
                # displaying as "Unpaid Leave" (not a bare Absent) so HR can
                # see it was a declared leave.
                status = "unpaid_leave"
            elif fr_status == "holiday":
                # A day marked holiday by override shouldn't reduce pay
                status = "paid_leave"
            else:
                status = "absent"
            info = {
                "status": status,
                "is_late": fr.is_late,
                "is_early_out": fr.early_leave,
                "is_penalty_early_out": bool(getattr(fr, "penalty_early_out", False)),
                "penalty_deduction": Decimal(str(getattr(fr, "penalty_deduction", 0) or 0)),
                "early_out_minutes": int(getattr(fr, "early_out_minutes", 0) or 0),
                "late_reason": fr.late_reason,
                "arrival_zone": fr.arrival_zone or None,
                "first_in": fr.first_punch.strftime("%H:%M") if fr.first_punch else None,
                "last_out": fr.last_punch.strftime("%H:%M") if fr.last_punch else None,
                "leave_type": None,
            }
            forced_shifts = Decimal(str(fr.shifts_earned or 0))
            forced_half = fr.is_half_shift or fr_status == "half_shift"
        else:
            # A working day beyond what compute_month_records has reached yet
            # (it only computes up to today) -nothing has happened there,
            # so simply absent for now; this in-progress-month preview gets
            # recalculated once those days actually elapse. A day still in
            # progress is counted the same way (its punches are still shown).
            status = "absent"
            info = {"status": "absent", "is_late": False, "is_early_out": False, "late_reason": None, "first_in": None, "last_out": None, "leave_type": None}
            if day_in_progress:
                info["first_in"] = fr.first_punch.strftime("%H:%M") if fr.first_punch else None
            info.update(is_penalty_early_out=False, penalty_deduction=Decimal("0"), early_out_minutes=0)
            forced_shifts = Decimal("0")
            forced_half = False

        is_late = info["is_late"]
        is_early_out = info["is_early_out"]
        is_half = False
        day_shifts = Decimal("1.00")

        if status == "present":
            present_count += 1
            if is_late:
                late_count += 1
            if is_early_out:
                early_out_count += 1
            if info["is_penalty_early_out"]:
                penalty_early_out_count += 1
                penalty_early_out_shifts += info["penalty_deduction"]
            day_shifts = forced_shifts if forced_shifts > 0 else Decimal("1.00")
            if forced_half or day_shifts == Decimal("0.50"):
                is_half = True
                half_shift_count += 1
            else:
                full_shift_count += 1
            effective_present += day_shifts
        elif status == "paid_leave":
            paid_leave_count += 1
        elif status == "unpaid_leave":
            unpaid_leave_count += 1
        else:
            absent_count += 1

        days_detail.append({
            "date": d.isoformat(),
            "day": DAY_NAMES[d.weekday()],
            "status": status,
            "isLate": is_late,
            "isEarlyOut": is_early_out,
            # Penalty Early Out: the shift it took off this day is already out of shiftsCompleted
            "isPenaltyEarlyOut": info["is_penalty_early_out"] if status == "present" else False,
            "penaltyDeduction": float(info["penalty_deduction"]) if status == "present" else 0.0,
            "earlyOutMinutes": info["early_out_minutes"],
            "lateReason": info["late_reason"],
            "arrivalZone": info.get("arrival_zone"),
            "firstIn": info["first_in"],
            "lastOut": info["last_out"],
            "leaveType": info["leave_type"],
            "shiftsCompleted": float(day_shifts) if status == "present" else 0.0,
            "isHalfShift": is_half,
            # What compensation shaped the day (OT allowance used, announced window, birthday leave, relaxation).
            # Information only: the pay above follows the shifts earned, never this marker.
            **compensation_marker_json(fr),
            # additive: the day was still running when this payroll was generated, so it was not paid (yet)
            "inProgress": day_in_progress,
            "note": IN_PROGRESS_PAYROLL_NOTE if day_in_progress else None,
        })

    # 7. Salary calculation
    # effective_days = sum of shifts_completed for present days + paid leave days
    # (half shift days contribute 0.5 instead of 1.0); paid_days = those + the paid holidays (3b): what the salary pays
    effective_days = effective_present + Decimal(str(paid_leave_count))
    paid_days = effective_days + Decimal(holiday_count)
    # Keep full precision through the division AND the multiplication —
    # rounding the daily rate first (then multiplying back by the same
    # working-days count) silently loses a few paise per day, so a fully
    # present employee's gross salary came out short of their actual
    # configured salary_amount (e.g. 8000/26=307.6923..., rounded to
    # 307.69, x26 = 7999.94 instead of exactly 8000). Round only the final
    # result, once. `daily_rate` (rounded) is kept for display/breakdown
    # and the late-penalty calc below -those are fine to round, since
    # neither one needs to algebraically reconstruct the full salary.
    daily_rate_exact = emp.salary_amount / Decimal(str(company_days))
    base_gross = _d2(daily_rate_exact * paid_days)
    daily_rate = _d2(daily_rate_exact)

    # Basic = 50% of full monthly salary (not prorated -this is the component base)
    basic_full = _d2(emp.salary_amount * Decimal("0.50"))
    hra_full = _d2(emp.salary_amount * Decimal("0.20"))

    # Prorate basic and HRA by the same factor
    prorate_factor = paid_days / Decimal(str(company_days))
    basic = _d2(basic_full * prorate_factor)
    hra = _d2(hra_full * prorate_factor)
    allowances = _d2(base_gross - basic - hra)

    # PF / ESI / TDS rules (pf_esi.py) -read live from PayrollSettings.
    # Resolved from the EMPLOYEE's branch, not from whoever is logged in.
    # That is what makes an Admin regeneration reproduce exactly what the
    # branch login would have produced, and lets one Admin run spanning
    # several branches apply each branch's own rules.
    ps = settings if settings is not None else settings_for_employee(emp)

    # OT (Overtime) compensation, Pay type only -one day's equivalent salary
    # per announced OT day falling in this period. Recomputed fresh on every
    # generation/regeneration (same convention as every other pool in this
    # function) -period-keyed, so re-running never double-counts. Relaxation-
    # type OT never touches payroll -it's a CompensationLeaveCredit instead
    # (see compensation_views.py). Master off-switch: when the Compensation
    # feature is disabled in Settings, no OT pay is added regardless of any
    # already-announced records -mirrors _compensation_day_for's own gate.
    #
    # Compensation overhaul: a Type 2 (shift-based) record HR assigned as PAY pays `shifts x daily_rate` (0.25 / 0.50 /
    # 0.75 / 1 shift); a record made before the overhaul has no shifts and pays ONE day, exactly as it always did. Type 1
    # (the next-day allowance, never HR-assigned and never given a compensation type) and relaxation records never pay.
    ot_amount = Decimal("0")
    ot_days = 0
    ot_shifts = Decimal("0")
    if ps.compensation_feature_enabled:
        from .models import OvertimeRecord
        ot_pay_shifts = list(OvertimeRecord.objects.filter(
            employee=emp, status=OvertimeRecord.STATUS_ANNOUNCED, compensation_type=OvertimeRecord.TYPE_PAY,
            date__gte=month_start, date__lte=month_end,
        ).exclude(ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE).values_list("shifts", flat=True))
        ot_days = len(ot_pay_shifts)
        ot_shifts = sum((Decimal(s) if s is not None else Decimal("1") for s in ot_pay_shifts), Decimal("0"))
        ot_amount = _d2(daily_rate * ot_shifts) if ot_shifts else Decimal("0")

    # PF / ESI / TDS. Only a Co Emp employee can have PF and ESI (rate of the first rule whose range holds the
    # employee's full monthly Basic / first portion / salary, x the first 50% portion prorated by attendance); only a
    # TDS employee has TDS (tds_percent % of everything earned this month); everybody else has neither.
    statutory = staff_statutory(emp, ps, prorate_factor=prorate_factor, earned_gross=_d2(base_gross + ot_amount))
    pf_deduction = statutory.pf
    esi_deduction = statutory.esi
    tds_deduction = statutory.tds

    # 8. Late Detection penalty -free allowance and deduction slabs are both
    #    HR-editable (Settings → Late Detection). ONE combined monthly pool:
    #    Morning Late-In occurrences (late_count), Evening Early-Out
    #    occurrences when enabled (early_out_count -both from the day loop
    #    above, sourced entirely from compute_month_records, so both modes
    #    share one formula), and approved Permissions BEYOND
    #    PayrollSettings.permission_monthly_cap that month (an in-cap
    #    approved permission already prevented the underlying lateness by
    #    shifting the boundary -see attendance_final.py -so only the excess
    #    ones ever reach this pool, exactly like an ordinary unexcused
    #    occurrence). The old separate "Without Permission" pool is retired
    #    -there is nothing left for it to count that isn't already either an
    #    excused (boundary-shifted, never flagged) or an ordinary billable
    #    occurrence here.
    #
    #    The counting itself lives in attendance_final.late_pool_summary -the ONE
    #    formula payroll, MonthlyShiftSummary and the employee shift-stats screen
    #    share, so they can never disagree. It also counts a day that was late AND
    #    carried an excess permission on the same edge as ONE occurrence (the
    #    excess permission is that occurrence), not two.
    from .models import EmployeePermission
    from .attendance_final import late_pool_summary
    approved_permissions = EmployeePermission.objects.filter(
        employee=emp, date__year=year, date__month=month, status="approved",
    ).count()
    pool = late_pool_summary(
        final_records, approved_permissions, _settings, counted_dates=set(working_days_list) - in_progress_dates,
    )
    excess_permissions = pool["excess_permissions"]
    total_late = pool["total"]
    free_allowance = max(0, int(getattr(_settings, "late_free_allowance", 3) or 0))
    billable_late = pool["billable"]
    # The late pool and (Permission Deduction Slabs switch ON) the excess permissions priced on their own: one shared
    # pricing for every caller. OFF: permission_penalty is 0 and nothing below differs from before the slabs existed.
    pricing = late_pool_pricing(pool, _settings, daily_rate)
    shift_deductions = pricing["late_shifts"]
    late_penalty = pricing["late_penalty"]
    permission_penalty = pricing["permission_penalty"]
    permission_summary = permission_summary_json(pool, _settings, approved_permissions, pricing)
    late_summary_data = {
        "lateInCount": pool["late_in"],
        "earlyOutCount": pool["early_out"],
        "excessPermissionCount": excess_permissions,
        "totalLateCount": total_late,
        "freeAllowanceUsed": pool["free_used"],
        "billableLateCount": billable_late,
        "shiftDeductions": float(shift_deductions),
        # Flagged days, before the "excess permission already is the occurrence" de-duplication --
        # so the breakdown can show why lateInCount/earlyOutCount may be lower than the days list.
        "lateInDays": late_count,
        "earlyOutDays": early_out_count,
        "freeAllowance": free_allowance,
        "permissionMonthlyCap": max(0, int(getattr(_settings, "permission_monthly_cap", 3) or 0)),
    }

    if not use_simple:
        # Strict mode still gets its DailyShiftLog/MonthlyShiftSummary
        # refreshed here (mirrors what compute_month_records already did to
        # DailyShiftLog as a side effect of computing each day above) -the
        # mobile/web "My Shift" screens read MonthlyShiftSummary directly.
        # It now shares this exact same combined-pool formula (see
        # shift_engine.compute_monthly_shift_summary) rather than a second,
        # separately-drifting one -passing `final_records` skips a repeat
        # compute_month_records call for this employee/month.
        from .shift_engine import compute_monthly_shift_summary
        compute_monthly_shift_summary(
            emp, year, month, daily_rate, records=final_records,
            counted_dates=set(working_days_list) - in_progress_dates,
        )

    # 9. Advances
    # the month's advance / term-loan repayments, kept when the month is generated again
    advance_total, advance_details = _pending_advance_repayments(emp, month, year, whole_month=True)
    # the month's Emergency Term Loan EMIs (owner 2026-12-05, api/emergency_loan/): a deduction line of their own (never in
    # the advances), kept when the month is generated again like the advance repayments
    from .emergency_loan import service as _emergency_loans

    emergency_total, emergency_details = _emergency_loans.payroll_lines(emp, month, year)

    total_deductions = _d2(
        pf_deduction
        + esi_deduction
        + tds_deduction
        + advance_total
        + emergency_total
        + late_penalty
        + permission_penalty
    )
    # The month's Excess / Detection entries (Staff Payroll -> Excess tab, payroll_excess.py; owner 2026-11-20): HR's
    # amounts added to / taken off the earned salary, kept in their own table so every Generate / Generate again carries
    # them. This used to be a hard-coded bonus of 0, so an amount HR had set on the payroll disappeared on a regeneration.
    # Nothing else of the calculation changes.
    from .payroll_excess import amounts_for as _excess_amounts, breakdown_json as _excess_json

    excess = _excess_amounts(emp, month, year)
    bonus_amount = excess.net

    # NET rounded UP to the next whole rupee (owner 2026-11-10): the stored net is what the statement prints and the bank
    # file pays, to the rupee. The ESI inside total_deductions is already a whole rupee (pf_esi.round_up_rupee).
    net_salary = round_up_rupee(base_gross + ot_amount + bonus_amount - total_deductions)

    # 9. Build breakdown JSON (full traceability)
    breakdown = {
        "type": "staff",
        "attendanceMode": "simple" if use_simple else "strict",
        "simpleHalfShiftCutoff": str(_settings.simple_half_shift_cutoff)[:5] if use_simple else None,
        "halfDayFirstHalfEndTime": str(_settings.half_day_first_half_end_time)[:5],
        "halfDaySecondHalfStartTime": str(_settings.half_day_second_half_start_time)[:5],
        "arrivalTimeline": {
            "lateWindowMinutes": _settings.arrival_late_window_minutes,
            "permissionWindowMinutes": _settings.arrival_permission_window_minutes,
            "extraMinutes": _settings.arrival_extra_minutes,
            "quarterDeduction": float(_settings.arrival_quarter_deduction),
        },
        "shift": {
            "id": shift_id,
            "name": shift_name,
            "startTime": shift_start.strftime("%H:%M") if shift_start else None,
            "gracePeriodMinutes": grace_minutes,
            "saturdayOff": saturday_off,
        },
        "days": days_detail,
        "summary": {
            # what the salary is divided by (the company month, holidays included; 2026-11-04). The days attendance
            # was expected are `workingDays`, the paid holidays `holidayDays`; `effectivePaidDays` = what was paid
            # (worked + paid leave + paid holidays) and `workedDays` = without the holidays. A payroll from before has
            # no `workingDays`: there totalWorkingDays was the working days and effectivePaidDays had no holidays.
            "totalWorkingDays": company_days,
            "workingDays": total_working_days,
            "holidayDays": holiday_count,
            "companyDays": company_days,
            "presentDays": present_count,
            "paidLeaveDays": paid_leave_count,
            "unpaidLeaveDays": unpaid_leave_count,
            "absentDays": absent_count,
            "lateDays": late_count,
            "earlyOutDays": early_out_count,
            # Penalty Early Out days and the shifts they took off (already out of workedDays / effectivePaidDays)
            "penaltyEarlyOutDays": penalty_early_out_count,
            "penaltyEarlyOutShifts": float(penalty_early_out_shifts),
            "halfShiftDays": half_shift_count,
            "fullShiftDays": full_shift_count,
            "workedDays": float(effective_days),
            "effectivePaidDays": float(paid_days),
        },
        "earnings": {
            "monthlySalary": float(emp.salary_amount),
            "dailyRate": float(daily_rate),
            "effectiveDays": float(paid_days),
            "holidayDays": holiday_count,
            "basic": float(basic),
            "hra": float(hra),
            "allowances": float(allowances),
            "grossSalary": float(base_gross),
            "otDays": ot_days,
            "otShifts": float(ot_shifts),
            "otAmount": float(ot_amount),
        },
        "deductions": {
            "pf": float(pf_deduction),
            "pfRate": float(statutory.pf_rate),
            "esi": float(esi_deduction),
            "esiRate": float(statutory.esi_rate),
            "tds": float(tds_deduction),
            "tdsPercent": float(statutory.tds_percent) if statutory.tds_percent is not None else None,
            "statutory": statutory.breakdown(),
            "advances": float(advance_total),
            "advanceDetails": advance_details,
            # Emergency Term Loan (2026-12-05): its own line; [] and 0 when the employee has none this month
            "emergencyTermLoan": float(emergency_total),
            "emergencyLoanDetails": emergency_details,
            "lateShiftPenalty": float(late_penalty),
            "lateSummary": late_summary_data,
            # Permission Deduction Slabs (staff, additive): the excess permissions priced on their own. Always present on a
            # new slip; 0 / enabled False while the switch is off (then they are marks in lateSummary's pool instead).
            "permissionPenalty": float(permission_penalty),
            "permissionSummary": permission_summary,
            "total": float(total_deductions),
        },
        # Penalty Early Out (additive, information only): NOT part of `total` - the shifts it took off are already out
        # of the paid days, so `amount` (shifts x daily rate) is what those days cost, shown so HR can explain it.
        "penaltyEarlyOut": {
            "enabled": bool(getattr(_settings, "early_out_penalty_enabled", False)),
            "days": penalty_early_out_count,
            "shifts": float(penalty_early_out_shifts),
            "amount": float(_d2(daily_rate * penalty_early_out_shifts)),
            "thresholdMinutes": int(getattr(_settings, "early_out_penalty_minutes", 75) or 0),
            "deductionPerDay": float(getattr(_settings, "early_out_penalty_deduction", 0) or 0),
            "measuredFrom": getattr(_settings, "early_out_penalty_from", "shift_end") or "shift_end",
            "inLatePool": bool(getattr(_settings, "early_out_penalty_in_late_pool", False)),
            # before this time the early exit is a Half Day instead (2026-11-30; "" = that rule is off)
            "halfDayBefore": (
                _settings.early_out_half_day_before.strftime("%H:%M")
                if getattr(_settings, "early_out_half_day_before", None) else ""
            ),
            "inPaidDays": True,
        },
        # HR's Excess / Detection of the month (payroll_excess.py): their net is the payroll's bonus, inside netSalary
        "excess": _excess_json(excess),
        "netSalary": float(net_salary),
    }

    # 10. Upsert Payroll record
    # A payroll HR marked Cleared ("I verified this employee's salary") STAYS Cleared when the month is generated again
    # (owner 2026-11-05): the verification is kept independently of regeneration; only the figures are worked out again.
    # Before, every run saved "pending" and the Mark as Cleared button came back.
    cleared = Payroll.objects.filter(
        employee=emp, month=month, year=year, week_number=None, status=Payroll.STATUS_PAID
    ).exists()
    payroll, _ = Payroll.objects.update_or_create(
        employee=emp, month=month, year=year, week_number=None,
        defaults=dict(
            salary_mode="monthly",
            total_working_days=company_days,
            present_days=Decimal(str(present_count + paid_leave_count)),
            absent_days=Decimal(str(absent_count + unpaid_leave_count)),
            completed_sessions=0,
            ot_hours=Decimal("0"),
            ot_amount=ot_amount,
            base_salary=emp.salary_amount,
            gross_salary=base_gross,
            deductions=total_deductions,
            tds_deduction=tds_deduction,
            tds_percent=statutory.tds_percent,
            bonus=bonus_amount,
            final_salary=net_salary,
            status=Payroll.STATUS_PAID if cleared else Payroll.STATUS_PENDING,
            notes=(
                f"Staff monthly: {present_count} present + {paid_leave_count} paid leave "
                f"+ {holiday_count} paid holidays = {float(paid_days)} paid days / {company_days} days "
                f"({total_working_days} working + {company_days - total_working_days} holidays). "
                f"Late: {late_count}. Early-Out: {early_out_count}. Excess permissions: {excess_permissions}. "
                f"Absent: {absent_count}. Unpaid leave: {unpaid_leave_count}."
                + (
                    f" Permission slabs: {permission_summary['priced']} priced excess permission(s), "
                    f"{pricing['permission_shifts']} shift(s) deducted."
                    if pool["permission_pricing"]
                    else ""
                )
            ),
        ),
    )
    # A new joiner (joined inside this month) is parked until HR adds them to the payroll (owner 2026-11-10); Hold, the
    # payment status and "added to payroll" are not in the defaults above, so a regeneration keeps them. No figure moves.
    # (2026-12-03) parked while the employee is not added to the regular payroll (New Joiners), held while their hold
    # covers the month (a hold lasts until Unhold)
    month_workflow.apply_standing(payroll, emp, month, year)

    # 11. Upsert SalarySlip
    slip_number = f"SS/{emp.employee_code}/{year}/{str(month).zfill(2)}"
    slip, _ = SalarySlip.objects.update_or_create(
        employee=emp, month=month, year=year, week_number=None,
        defaults=dict(
            payroll_run=None,
            slip_number=slip_number,
            basic=basic,
            hra=hra,
            allowances=allowances,
            incentives=Decimal("0"),
            bonuses=bonus_amount,
            ot_amount=ot_amount,
            gross_salary=base_gross,
            pf_deduction=pf_deduction,
            esi_deduction=esi_deduction,
            tds_deduction=tds_deduction,
            tds_percent=statutory.tds_percent,
            advance_deduction=advance_total,
            emergency_loan_deduction=emergency_total,
            other_deductions=_d2(late_penalty + permission_penalty),
            total_deductions=total_deductions,
            net_salary=net_salary,
            working_days=company_days,
            present_days=Decimal(str(present_count)),
            absent_days=Decimal(str(absent_count + unpaid_leave_count)),
            paid_leave_days=Decimal(str(paid_leave_count)),
            unpaid_leave_days=Decimal(str(unpaid_leave_count)),
            late_days=late_count,
            completed_sessions=0,
            breakdown_details=breakdown,
        ),
    )

    # Mark advance repayments as processed and update advance outstanding totals
    if advance_details:
        _mark_repayments_processed(advance_details)
    if emergency_details:
        _emergency_loans.mark_processed(emergency_details)

    return {"payroll": payroll, "slip": slip}


# ─────────────────────────────────────────────────────────────────────────────
#  PRODUCTION payroll engine (bi-weekly, session-based)
# ─────────────────────────────────────────────────────────────────────────────

def _session_completed(first_in: time, last_out: time | None, min_checkout: time) -> bool:
    """
    A session is counted as completed when:
      - The employee arrived on or before min_checkout time
      - AND punched out on or after min_checkout time
    This handles:
      Morning session (min_checkout=12:40): arrived by 12:40 AND left after 12:40
      Afternoon session (min_checkout=17:30): arrived by 17:30 AND left after 17:30
    """
    if last_out is None:
        return False
    in_secs = first_in.hour * 3600 + first_in.minute * 60
    out_secs = last_out.hour * 3600 + last_out.minute * 60
    cutoff_secs = min_checkout.hour * 3600 + min_checkout.minute * 60
    return in_secs <= cutoff_secs and out_secs >= cutoff_secs


def _generate_production_payroll(
    emp: Employee,
    period_start: date,
    period_end: date,
    settings=None,
    pay_cycle: str | None = None,
    prod_config=None,
    pay_ranges=None,
    replace_drafts: bool = False,
    allow_locked: bool = False,
) -> dict:
    """
    Shift-based payroll for production employees -completely separate from
    the staff engine. No monthly salary, no proration, no leave/permission/
    CL: pay = total shifts earned x salary_per_shift.

    period_start/period_end (both inclusive) come from
    production_period.py::resolve_cycle_period, driven by Settings →
    Production Payroll (one period rule per pay cycle). `pay_cycle` is the
    cycle (Weekly / BiWeekly / Monthly, production_cycles.py) the row is
    generated on: it is stamped on the payroll and the slip, picks the
    cycle's own late rules and scales the period's gross to a month for the
    PF/ESI rules. Without one (older callers, tests) the shared late rules
    and the BiWeekly x2 apply, exactly as before the cycles existed.
    Callers are responsible for confirming period_end has already elapsed
    before calling this.

    The days come from compute_range_records, i.e. from the shift-table rules
    (production_shift_rules.py: groups, ladder, breaks, grace, night
    sessions) for every day on/after ProductionShiftConfig.rules_effective_from
    and from the legacy calculation for every earlier day, so a period that
    spans the date mixes the two correctly and pay stays exactly
    sum(shifts_earned) x salary_per_shift. `prod_config` (optional) is a
    ProductionShiftConfig a generating loop shares between employees so the
    rule tables are read once for the loop by the late detection below.

    `pay_ranges` (2026-11-06, production_coverage.py): the days this row
    pays when the employee changed pay cycle -a PeriodPlan, or a plain list
    of (from, to) pairs. Days of the period another payroll already paid are
    left out, and catch-up days before the period (paid by no cycle) are
    added; records, late detection and every total cover exactly those days,
    and Payroll.paid_ranges records them. None (every ordinary run) = the
    whole period, computed exactly as before. A part period is judged for
    PF / ESI on its month-equivalent (28 / days paid).

    A payroll HR marked Cleared STAYS Cleared when it is generated again
    (owner 2026-11-05/06, as on Staff Payroll): only the figures are worked
    out again.

    `allow_locked` (2026-11-23) is only for the Missed Payroll page's dry run, which is always rolled back. A payroll that
    page added (source "missed_payroll") is never worked out again here.
    """
    from . import production_period_workflow as period_workflow

    # A period finalized with Payroll Done is locked for good, and a salary marked Paid is never worked out again (owner
    # 2026-11-16, production_period_workflow.py): checked here too, whoever calls the engine.
    # Confirmed (2026-12-03) freezes it too, until Undo confirm.
    if pay_cycle and not allow_locked and period_workflow.is_frozen(pay_cycle, period_start, period_end):
        raise PayrollSkip(period_workflow.frozen_message(pay_cycle, period_start, period_end))
    if Payroll.objects.filter(
        employee=emp, period_start=period_start, period_end=period_end, source=Payroll.SOURCE_MISSED_PAYROLL
    ).exists():
        raise PayrollSkip(MISSED_PAYROLL_OWNS)
    if Payroll.objects.filter(
        employee=emp, period_start=period_start, period_end=period_end, payment_status=Payroll.PAYMENT_PAID
    ).exists():
        raise PayrollSkip("This salary is already marked Paid: a paid salary is never worked out again.")

    # Promotion & Increment (2026-12-04): the rate per shift in force for THIS period from the approved change history -
    # a change dated anywhere inside the period pays the whole period (an unsaved copy when it differs; never saved here)
    from .salary_revision.history import production_employee_for_period

    emp = production_employee_for_period(emp, period_start, period_end)
    if not emp.salary_per_shift or emp.salary_per_shift <= 0:
        raise PayrollSkip("No Salary Per Shift set on this employee's profile")

    from .attendance_final import compute_range_records
    from . import production_coverage as coverage

    ps = settings if settings is not None else settings_for_employee(emp)
    if isinstance(pay_ranges, coverage.PeriodPlan):
        plan = pay_ranges
    elif pay_ranges is not None:
        plan = coverage.PeriodPlan.from_ranges(period_start, period_end, pay_ranges, pay_cycle)
    else:
        plan = coverage.PeriodPlan.plain(period_start, period_end, pay_cycle)
    if plan.refused:
        raise PayrollSkip(plan.refusal_reason())
    # DRAFT payrolls of other periods that share a day with this one (owner 2026-11-16, production_drafts.py): replaced
    # (deleted, their advance repayments released) only when the run is told to; the plan already leaves them out, so the
    # period is never worked out while they still pay the same days
    replaced = {"rows": [], "days": [], "carryAdded": None}
    if plan.drafts:
        if not replace_drafts:
            raise PayrollSkip(plan.drafts_reason())
        from .production_drafts import DraftReplaceRefused
        from .production_drafts import replace_drafts as _replace_drafts

        try:
            # their Excess / Detection entries move to this period with the days (2026-12-03, payroll_excess.py)
            replaced = _replace_drafts(
                emp, [d.payroll_id for d in plan.drafts], pay_cycle, target=(period_start, period_end)
            )
        except DraftReplaceRefused as exc:
            raise PayrollSkip(str(exc)) from None
    paid = plan.paid_ranges
    date_from, date_to = paid[0][0], paid[-1][1]
    records = []
    for range_from, range_to in paid:
        records.extend(compute_range_records(emp, range_from, range_to))

    DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    days_detail = []
    total_shifts = Decimal("0")
    days_worked = 0
    days_absent = 0

    from .day_progress import IN_PROGRESS_PAYROLL_NOTE, is_in_progress

    for rec in records:
        # TODAY while its shift is still running (owner 2026-11-26): not yet earned, nothing paid for it yet
        day_in_progress = is_in_progress(rec.provisional_until)
        shifts = Decimal("0") if day_in_progress else (rec.shifts_earned or Decimal("0"))
        total_shifts += shifts
        if day_in_progress:
            pass
        elif rec.status in ("present", "half_shift"):
            days_worked += 1
        elif rec.status == "absent":
            days_absent += 1
        days_detail.append({
            "date": rec.date.isoformat(),
            "day": DAY_NAMES[rec.date.weekday()],
            "firstPunch": rec.first_punch.strftime("%H:%M") if rec.first_punch else None,
            "lastPunch": rec.last_punch.strftime("%H:%M") if rec.last_punch else None,
            # A night worker's closing punch is the next morning's clock time (05:30 after a 21:00 arrival): true when
            # the last punch is on the calendar date AFTER the shift day. Always false on a legacy day.
            "lastPunchNextDay": bool(rec.first_punch and rec.last_punch and rec.last_punch < rec.first_punch),
            "shiftsEarned": float(shifts),
            "status": rec.status,
            # Overwritten below (with lateReason) when Production Late
            # Detection is enabled -otherwise this stays the
            # ProductionShiftConfig-based flag AttendanceDayRecord already
            # carries, purely informational and never fed into pay either way.
            "isLate": rec.is_late,
            "lateReason": None,
            # additive: the day was still running when this payroll was generated, so it was not paid (yet)
            "inProgress": day_in_progress,
            "note": IN_PROGRESS_PAYROLL_NOTE if day_in_progress else None,
        })

    # Production Late Detection (Settings → Payroll → Production) -entirely
    # additive: shifts_earned/gross above is computed exactly as before this
    # feature existed. Off by default (prod_late_detection_enabled=False),
    # so this block is a no-op until HR explicitly configures it.
    late_penalty = Decimal("0")
    late_summary = None
    if ps.prod_late_detection_enabled:
        late_count, late_reasons = _production_late_days(emp, records, ps, prod_config)
        allowance, slabs = cycle_late_rules(ps, pay_cycle)
        billable_late = max(0, late_count - (allowance or 0))
        deduction_shifts = late_shift_deduction(billable_late, ps, slabs_field="prod_late_deduction_slabs", slabs=slabs)
        if deduction_shifts > 0:
            late_penalty = _d2(deduction_shifts * emp.salary_per_shift)
        late_summary = {
            "totalLateCount": late_count,
            "billableLateCount": billable_late,
            "shiftDeductions": float(deduction_shifts),
        }
        for day in days_detail:
            reason = late_reasons.get(date.fromisoformat(day["date"]))
            day["isLate"] = reason is not None
            day["lateReason"] = reason

    salary_per_shift = emp.salary_per_shift
    gross_amount = _d2(total_shifts * salary_per_shift)
    # The salary structure (owner 2026-12-05, salary_revision/production_split.py): the Overall Shift Salary is the
    # Per-Day Shift Salary + Others. Pay stays shifts x the overall rate (above); the split of what was paid is recorded
    # for the payslip, statements and reports, and PF / ESI below are worked out on the Per-Day Shift Salary part.
    from .salary_revision import production_split as _rate_split

    rate_split = _rate_split.breakdown_json(total_shifts, _rate_split.effective_split(emp))

    # PF / ESI / TDS for production (pf_esi.py). A production month is four weeks: the period's gross is scaled to one
    # (Weekly x4, BiWeekly x2, Monthly x1) before the employee's Basic / first portion / total share of it is tested
    # against the PF and ESI rules. Only a Co Emp employee gets PF and ESI (rate x the period's first-portion share of
    # the gross); only a TDS employee gets TDS (tds_percent % of the period's gross).
    # A row that pays a different number of days than its cycle has (days already paid on another cycle left out, or
    # catch-up days added) is scaled by 28 / the days it pays instead (production_coverage.monthly_factor).
    monthly_factor = coverage.monthly_factor(pay_cycle, None if plan.is_plain else plan.paid_days)
    monthly_equiv = _d2(gross_amount * monthly_factor)
    statutory = production_statutory(emp, ps, period_gross=gross_amount, monthly_factor=monthly_factor)
    pf_deduction = statutory.pf
    esi_deduction = statutory.esi
    tds_deduction = statutory.tds

    # Advance-repayment lookups stay month/year-keyed (that schedule is
    # itself a monthly concept) -a period is attributed to the month it
    # ENDS in. If a company's period frequency ever produces two periods
    # ending in the same month, the second one simply finds nothing left
    # pending (the first already claimed it via _mark_repayments_processed).
    # Generating THIS period again keeps what it deducted the first time.
    month, year = period_end.month, period_end.year
    again = _deducted_before(employee=emp, period_start=period_start, period_end=period_end)
    advance_total, advance_details = _pending_advance_repayments(emp, month, year, again=again)

    total_deductions = _d2(pf_deduction + esi_deduction + tds_deduction + advance_total + late_penalty)
    # The period's Excess / Detection entries (Production Payroll -> Excess tab, payroll_excess.py; owner 2026-11-20): HR's
    # amounts added to / taken off the earned salary, kept in their own table so every Generate / Generate again carries
    # them (the bonus used to be a hard-coded 0 here). Nothing else of the calculation changes.
    from .payroll_excess import amounts_for_period as _excess_for_period, breakdown_json as _excess_json

    excess = _excess_for_period(emp, period_start, period_end)
    bonus_amount = excess.net

    # Weekly source of truth (owner 2026-12-04, production_consolidation.py): a row of the weekly grid is stamped with the
    # worker's pay category NOW (weekly / biweekly / monthly / unassigned), which decides the page that pays it; generating
    # a draft again re-stamps it (a finalized week is never generated again, so its stamp is fixed).
    from .production_cycles import WEEKLY as _WEEKLY, category_of as _category_of

    pay_category = _category_of(emp) if pay_cycle == _WEEKLY else None

    # Tiffin Allowance (owner 2026-12-05, production_tiffin.py): the rate for every day of THIS row that earned at least the
    # minimum shifts, when the rule covers the row's pay category. Judged on the very days and shifts the wages pay (a day
    # in progress earns nothing), so a day is never paid twice; added to the NET, outside the gross (PF / ESI / bonus stay
    # on the wages).
    from .production_tiffin import TiffinRule, mark_days as _mark_tiffin_days

    tiffin = TiffinRule.current().work_out(days_detail, pay_category or pay_cycle or emp.production_pay_cycle)
    _mark_tiffin_days(days_detail, tiffin)
    tiffin_amount = tiffin.amount

    # NET rounded UP to the next whole rupee, as on staff payroll (owner 2026-11-10)
    net_salary = round_up_rupee(gross_amount + bonus_amount + tiffin_amount - total_deductions)

    # The days this row pays: the whole period on an ordinary run; after a pay-cycle change the period's unpaid days plus
    # any catch-up days (production_coverage.py). `periodDays` is always the period's own length.
    total_days = plan.paid_days

    breakdown = {
        "type": "production",
        "payCycle": pay_cycle,
        "payCategory": pay_category,
        "periodStart": period_start.isoformat(),
        "periodEnd": period_end.isoformat(),
        "dateFrom": date_from.isoformat(),
        "dateTo": date_to.isoformat(),
        "periodDays": plan.period_days,
        # the days of the period this row pays, the days of it another payroll already paid, and the days before it that
        # no cycle paid (added here because the employee changed cycle)
        "payRanges": coverage.ranges_json(plan.pay_ranges),
        "alreadyPaid": [part.json() for part in plan.already_paid],
        "catchUp": [part.json() for part in plan.catch_up],
        # the draft payslips of other periods this run replaced (deleted) before working the period out
        "replacedDrafts": [
            {k: v for k, v in row.items() if k != "releasedRepayments"} for row in replaced["rows"]
        ],
        "salaryPerShift": float(salary_per_shift),
        # Per-Day Shift Salary + Others = the Overall Shift Salary, and what each part paid (adds up to grossSalary)
        "rateSplit": rate_split,
        "days": days_detail,
        "summary": {
            "totalDays": total_days,
            "periodDays": plan.period_days,
            "daysWorked": days_worked,
            "daysAbsent": days_absent,
            "totalShifts": float(total_shifts),
        },
        "earnings": {
            "totalShifts": float(total_shifts),
            "salaryPerShift": float(salary_per_shift),
            "shiftSalaryRate": rate_split["shiftSalary"],
            "othersRate": rate_split["others"],
            "shiftSalaryAmount": rate_split["shiftSalaryAmount"],
            "othersAmount": rate_split["othersAmount"],
            "grossSalary": float(gross_amount),
            # added to the NET, not part of the gross (production_tiffin.py)
            "tiffinAllowance": float(tiffin_amount),
        },
        "deductions": {
            "pf": float(pf_deduction),
            "pfRate": float(statutory.pf_rate),
            "esi": float(esi_deduction),
            "esiRate": float(statutory.esi_rate),
            "tds": float(tds_deduction),
            "tdsPercent": float(statutory.tds_percent) if statutory.tds_percent is not None else None,
            "statutory": statutory.breakdown(),
            "monthlyEquivalent": float(monthly_equiv),
            "monthlyEquivalentFactor": coverage.factor_json(monthly_factor),
            "advances": float(advance_total),
            "advanceDetails": advance_details,
            "lateShiftPenalty": float(late_penalty) if late_summary is not None else None,
            "lateSummary": late_summary,
            "total": float(total_deductions),
        },
        # HR's Excess / Detection of the period (payroll_excess.py): their net is the payroll's bonus, inside netSalary
        "excess": _excess_json(excess),
        # the Tiffin Allowance rule this row was worked out with, its eligible dates and amount (inside netSalary)
        "tiffin": tiffin.json(),
        "netSalary": float(net_salary),
    }

    # Stamped only when a cycle is given, so regenerating a row from an older caller never wipes its cycle.
    cycle_stamp = {"pay_cycle": pay_cycle} if pay_cycle else {}
    category_stamp = {"pay_category": pay_category} if pay_category else {}
    # Cleared stays Cleared on Generate again (as Staff Payroll does since 2026-11-05).
    cleared = Payroll.objects.filter(
        employee=emp, period_start=period_start, period_end=period_end, status=Payroll.STATUS_PAID
    ).exists()
    coverage_note = None if plan.is_plain else plan.note()  # an ordinary run keeps its note exactly as before

    payroll, _ = Payroll.objects.update_or_create(
        employee=emp, period_start=period_start, period_end=period_end,
        defaults=dict(
            **cycle_stamp,
            **category_stamp,
            paid_ranges=plan.stored_ranges(),
            salary_mode="shift",
            month=month, year=year, week_number=None,
            total_working_days=total_days,
            present_days=total_shifts,
            absent_days=Decimal(str(days_absent)),
            completed_sessions=0,
            ot_hours=Decimal("0"),
            ot_amount=Decimal("0"),
            base_salary=gross_amount,
            gross_salary=gross_amount,
            deductions=total_deductions,
            tds_deduction=tds_deduction,
            tds_percent=statutory.tds_percent,
            bonus=bonus_amount,
            tiffin_allowance=tiffin_amount,
            final_salary=net_salary,
            status=Payroll.STATUS_PAID if cleared else Payroll.STATUS_PENDING,
            notes=(
                f"Production period ({date_from} to {date_to}): "
                f"{total_shifts} shifts x Rs{salary_per_shift} = Rs{gross_amount}."
                + (
                    f" Tiffin allowance {tiffin.days} day{'' if tiffin.days == 1 else 's'} x "
                    f"Rs{tiffin.rule.amount_per_day} = Rs{tiffin_amount}."
                    if tiffin_amount
                    else ""
                )
                + (f" {coverage_note}" if coverage_note else "")
            ),
        ),
    )

    slip_number = f"SS/{emp.employee_code}/{period_start.isoformat()}_{period_end.isoformat()}"
    slip, _ = SalarySlip.objects.update_or_create(
        employee=emp, period_start=period_start, period_end=period_end,
        defaults=dict(
            **cycle_stamp,
            month=month, year=year, week_number=None,
            payroll_run=None,
            slip_number=slip_number,
            basic=gross_amount,
            hra=Decimal("0"),
            allowances=tiffin_amount,  # the Tiffin Allowance (production_tiffin.py); added to the net, not the gross
            incentives=Decimal("0"),
            bonuses=bonus_amount,
            ot_amount=Decimal("0"),
            gross_salary=gross_amount,
            pf_deduction=pf_deduction,
            esi_deduction=esi_deduction,
            tds_deduction=tds_deduction,
            tds_percent=statutory.tds_percent,
            advance_deduction=advance_total,
            other_deductions=Decimal("0"),
            total_deductions=total_deductions,
            net_salary=net_salary,
            working_days=total_days,
            present_days=total_shifts,
            absent_days=Decimal(str(days_absent)),
            paid_leave_days=Decimal("0"),
            unpaid_leave_days=Decimal("0"),
            late_days=sum(1 for d in days_detail if d["isLate"]),
            completed_sessions=0,
            breakdown_details=breakdown,
        ),
    )

    if advance_details:
        _mark_repayments_processed(advance_details)

    # A worker who joined during the period, or whose first period on this cycle this is after moving here from another
    # cycle, is parked in the period's New Joiners until HR adds them (owner 2026-11-16); "added" survives regeneration.
    # A replaced draft of this same cycle that HR had already added to the payroll hands "added" on to its replacement.
    if replaced["carryAdded"] and payroll.added_to_payroll_at is None:
        added_at, added_by = replaced["carryAdded"]
        Payroll.objects.filter(pk=payroll.pk).update(added_to_payroll_at=added_at, added_to_payroll_by=added_by)
        payroll.added_to_payroll_at, payroll.added_to_payroll_by = added_at, added_by
    period_workflow.park_if_needed(payroll, emp, pay_cycle)
    period_workflow.apply_hold(payroll, emp, pay_cycle)  # held until Unhold (2026-12-03): never released here
    # A new joiner is judged by the days the row PAYS, not by the period's label (2026-12-03, production_schedule.py): a
    # worker who joined before them (a period cut after a schedule change, a part period) is not new to this row.
    from .production_schedule import settle_new_joiner

    settle_new_joiner(payroll, emp)

    return {"payroll": payroll, "slip": slip, "replaced": replaced}


# ─────────────────────────────────────────────────────────────────────────────
#  Serialisers
# ─────────────────────────────────────────────────────────────────────────────

def _session_config_json(sc: SessionConfig) -> dict:
    return {
        "id": sc.id,
        "name": sc.name,
        "startTime": _time_to_str(sc.start_time),
        "endTime": _time_to_str(sc.end_time),
        "minimumCheckoutTime": _time_to_str(sc.minimum_checkout_time),
        "payAmount": float(sc.pay_amount),
        "isOvertime": sc.is_overtime,
        "order": sc.order,
    }


def _att_log_json(log: AttendanceLog) -> dict:
    return {
        "id": log.id,
        "employeeId": log.employee_id,
        "date": log.date.isoformat(),
        "punchTime": log.punch_time.strftime("%H:%M"),
        "punchType": log.punch_type,
        "source": log.source,
        "sourceLabel": source_label(log.source),
    }


def _work_session_json(ws: WorkSession, employee_name: str | None = None) -> dict:
    return {
        "id": ws.id,
        "employeeId": ws.employee_id,
        "employeeName": employee_name,
        "date": ws.date.isoformat(),
        "sessionName": ws.session_name,
        "sessionConfigId": ws.session_config_id,
        "checkIn": ws.check_in.strftime("%H:%M"),
        "checkOut": ws.check_out.strftime("%H:%M"),
        "hoursWorked": float(ws.hours_worked),
        "sessionAmount": float(ws.session_amount),
        "isOvertime": ws.is_overtime,
        "notes": ws.notes,
    }


def _payroll_json(p: Payroll, employee_name: str | None = None, holidays_by_month: dict | None = None) -> dict:
    """One payroll row. `holidays_by_month`: a cache {(year, month): holidays} a list passes so it reads each month's
    holidays once."""
    staff = p.salary_mode not in ("shift", "session") and p.month and p.year
    holidays = None
    if staff:
        cache = holidays_by_month if holidays_by_month is not None else {}
        if (p.year, p.month) not in cache:
            cache[(p.year, p.month)] = company_month_holidays(p.year, p.month)
        holidays = cache[(p.year, p.month)]
    return {
        "id": p.id,
        "employeeId": p.employee_id,
        "employeeName": employee_name,
        "salaryMode": p.salary_mode,
        "month": p.month,
        "year": p.year,
        "weekNumber": p.week_number,
        "periodStart": p.period_start.isoformat() if p.period_start else None,
        "periodEnd": p.period_end.isoformat() if p.period_end else None,
        "payCycle": p.pay_cycle,
        # production only (2026-12-04): the pay category the row was stamped with (which page pays it): weekly / biweekly /
        # monthly / unassigned; null for a row from before (its category is its payCycle) and for staff
        "payCategory": p.pay_category,
        # production only (2026-11-06): the days the row really pays when the employee changed pay cycle, as
        # [{"from", "to"}]; null = the whole period (and always null for staff)
        "paidRanges": p.paid_ranges,
        "totalWorkingDays": p.total_working_days,
        # added 2026-11-04, display only: the company's count of the month (holidays included), e.g. 27 beside 25 working
        # days; None for a production (shift / session) row
        "companyDays": company_month_days(p.year, p.month) if staff else None,
        # the month's declared holidays among those days ("27 = 25 Working Days + 2 Holidays"); None for production
        "holidayDays": holidays,
        "presentDays": float(p.present_days),
        "absentDays": float(p.absent_days),
        "completedSessions": p.completed_sessions,
        "otHours": float(p.ot_hours),
        "otAmount": float(p.ot_amount),
        "baseSalary": float(p.base_salary),
        "grossSalary": float(p.gross_salary),
        "deductions": float(p.deductions),
        "tdsDeduction": float(p.tds_deduction),
        "tdsPercent": float(p.tds_percent) if p.tds_percent is not None else None,
        "bonus": float(p.bonus),
        "finalSalary": float(p.final_salary),
        "status": p.status,
        "notes": p.notes,
        "createdAt": p.created_at.isoformat() if p.created_at else None,
        # Staff month workflow (2026-11-10): on hold, parked new joiner, paid as the employee sees it, released after the
        # lock. Never figures. Production (2026-11-16) uses the parked new joiner and the payment status too.
        **month_workflow.payroll_flags(p),
        # production only: why the row is parked in the period's New Joiners ("new_joiner" | "transfer"), else null
        "parkedReason": p.parked_reason or None,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  Session Config CRUD
# ─────────────────────────────────────────────────────────────────────────────

@api_view(["GET", "POST"])
@require_hr
def session_configs(request: Request) -> Response:
    if request.method == "GET":
        return Response([_session_config_json(sc) for sc in SessionConfig.objects.all()])
    return _create_session_config(request)


def _create_session_config(request: Request) -> Response:
    d = request.data
    try:
        start = time.fromisoformat(d["startTime"])
        end = time.fromisoformat(d["endTime"])
    except (KeyError, ValueError):
        return _error("startTime and endTime required (HH:MM)")
    min_co = None
    if d.get("minimumCheckoutTime"):
        try:
            min_co = time.fromisoformat(d["minimumCheckoutTime"])
        except ValueError:
            return _error("minimumCheckoutTime must be HH:MM")
    sc = SessionConfig.objects.create(
        name=d.get("name", "Session"),
        start_time=start,
        end_time=end,
        minimum_checkout_time=min_co,
        pay_amount=Decimal(str(d.get("payAmount", 0))),
        is_overtime=bool(d.get("isOvertime", False)),
        order=int(d.get("order", 99)),
    )
    return Response(_session_config_json(sc), status=201)


@api_view(["PATCH", "DELETE"])
@require_hr
def session_config_detail(request: Request, pk: int) -> Response:
    sc = SessionConfig.objects.filter(pk=pk).first()
    if not sc:
        return _error("Not found", 404)
    if request.method == "DELETE":
        sc.delete()
        return Response(status=204)
    d = request.data
    if "name" in d:
        sc.name = d["name"]
    if "startTime" in d:
        sc.start_time = time.fromisoformat(d["startTime"])
    if "endTime" in d:
        sc.end_time = time.fromisoformat(d["endTime"])
    if "minimumCheckoutTime" in d:
        raw = d["minimumCheckoutTime"]
        sc.minimum_checkout_time = time.fromisoformat(raw) if raw else None
    if "payAmount" in d:
        sc.pay_amount = Decimal(str(d["payAmount"]))
    if "isOvertime" in d:
        sc.is_overtime = bool(d["isOvertime"])
    if "order" in d:
        sc.order = int(d["order"])
    sc.save()
    return Response(_session_config_json(sc))


# ─────────────────────────────────────────────────────────────────────────────
#  Attendance Logs
# ─────────────────────────────────────────────────────────────────────────────

@api_view(["GET", "POST"])
@require_hr
def attendance_logs(request: Request) -> Response:
    if request.method == "GET":
        qs = AttendanceLog.objects.select_related("employee").order_by("-date", "punch_time")
        emp_id = request.query_params.get("employeeId")
        date_str = request.query_params.get("date")
        month = request.query_params.get("month")
        year = request.query_params.get("year")
        if emp_id:
            qs = qs.filter(employee_id=int(emp_id))
        if date_str:
            qs = qs.filter(date=date_str)
        if year:
            qs = qs.filter(date__year=int(year))
        if month:
            qs = qs.filter(date__month=int(month))
        return Response([_att_log_json(l) for l in qs[:500]])

    d = request.data
    try:
        log_date = date.fromisoformat(d["date"])
        punch_time_val = time.fromisoformat(d["punchTime"])
    except (KeyError, ValueError):
        return _error("date (YYYY-MM-DD) and punchTime (HH:MM) required")
    log = AttendanceLog.objects.create(
        employee_id=d["employeeId"],
        date=log_date,
        punch_time=punch_time_val,
        punch_type=d.get("punchType", "IN"),
        source="manual",
    )
    return Response(_att_log_json(log), status=201)


# Manual Excel-import of attendance punches now lives in
# manual_attendance_import_views.py (routed at attendance/manual-import/upload)
# -it matches by Employee Code rather than internal id, also writes the
# Attendance presence table, and shares its write path with live biometric
# sync via biometric_sync._ingest_punches.


# ─────────────────────────────────────────────────────────────────────────────
#  Work Sessions -list / edit
# ─────────────────────────────────────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def work_sessions(request: Request) -> Response:
    qs = WorkSession.objects.select_related("employee").order_by("-date", "check_in")
    emp_id = request.query_params.get("employeeId")
    month = request.query_params.get("month")
    year = request.query_params.get("year")
    if emp_id:
        qs = qs.filter(employee_id=int(emp_id))
    if year:
        qs = qs.filter(date__year=int(year))
    if month:
        qs = qs.filter(date__month=int(month))
    result = []
    for ws in qs[:500]:
        emp = ws.employee
        name = f"{emp.first_name} {emp.last_name}" if emp else None
        result.append(_work_session_json(ws, name))
    return Response(result)


@api_view(["PATCH", "DELETE"])
@require_hr
def work_session_detail(request: Request, pk: int) -> Response:
    ws = WorkSession.objects.select_related("employee").filter(pk=pk).first()
    if not ws:
        return _error("Not found", 404)
    if request.method == "DELETE":
        ws.delete()
        return Response(status=204)
    d = request.data
    if "checkIn" in d:
        ws.check_in = time.fromisoformat(d["checkIn"])
    if "checkOut" in d:
        ws.check_out = time.fromisoformat(d["checkOut"])
    if "sessionAmount" in d:
        ws.session_amount = Decimal(str(d["sessionAmount"]))
    if "sessionName" in d:
        ws.session_name = d["sessionName"]
    if "notes" in d:
        ws.notes = d["notes"]
    ws.hours_worked = _compute_hours(ws.check_in, ws.check_out)
    ws.save()
    emp = ws.employee
    return Response(_work_session_json(ws, f"{emp.first_name} {emp.last_name}" if emp else None))


# ─────────────────────────────────────────────────────────────────────────────
#  Payroll list
# ─────────────────────────────────────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def payroll_list(request: Request) -> Response:
    qs = Payroll.objects.select_related("employee", "employee__department").order_by("-year", "-month", "employee__first_name")
    qs = scope_to_branch(qs, request, field="employee__branch_id")
    emp_id = request.query_params.get("employeeId")
    month = request.query_params.get("month")
    year = request.query_params.get("year")
    status_filter = request.query_params.get("status")
    if emp_id:
        qs = qs.filter(employee_id=int(emp_id))
    else:
        # The Payroll page (its records, totals, Salary tab and the bank file built from this list) shows active employees
        # only (owner 2026-11-10): a payroll generated before someone was deactivated stays stored, but is not listed or
        # paid from here. One employee's own history (employeeId) still lists every row.
        qs = qs.filter(employee__status="active")
        # ... and the month's MAIN payroll only (owner 2026-11-10): a held salary, a new joiner not added to the payroll
        # yet and an employee released and paid on their own after the month was locked are listed under Skipped
        # Employees (GET /api/payroll/month-skipped), never in the records, their totals or the month's bank file.
        qs = qs.filter(month_workflow.MAIN_PAYROLL_Q)
    if month:
        qs = qs.filter(month=int(month))
    if year:
        qs = qs.filter(year=int(year))
    if status_filter:
        qs = qs.filter(status=status_filter)

    holidays_by_month: dict = {}

    # Ordered on a unique tiebreaker (id) so pages never overlap or skip rows.
    # A payroll export for one month is a few hundred to a few thousand rows,
    # so the legacy (no `page`) cap is set well above a whole-company month.
    return paginate(
        request,
        qs.order_by("-year", "-month", "employee__first_name", "id"),
        lambda p: payroll_list_row(p, holidays_by_month),
        cap=5000,
    )


def payroll_list_row(p: Payroll, holidays_by_month: dict | None = None) -> dict:
    """One row of the Payroll list: the payroll with the employee's code, department and bank details (the bank file is
    built from these rows). `p` must have its employee (and the employee's department) loaded."""
    emp = p.employee
    name = f"{emp.first_name} {emp.last_name}" if emp else None
    row = _payroll_json(p, name, holidays_by_month)
    # Include bank details for Excel export
    row["bankAccount"] = emp.bank_account or ""
    row["bankIfsc"] = emp.bank_ifsc or ""
    row["bankName"] = emp.bank_name or ""
    row["employeeCode"] = emp.employee_code or ""
    row["email"] = emp.email or ""
    row["departmentId"] = emp.department_id
    row["departmentName"] = emp.department.name if emp.department_id and emp.department else None
    return row


# ─────────────────────────────────────────────────────────────────────────────
#  Skip-check preview (read-only, dry-run -reuses the real engines)
# ─────────────────────────────────────────────────────────────────────────────

class _DryRunAbort(Exception):
    """Internal-only -used purely to force a rollback of a savepoint we
    always intend to discard, never surfaced to a caller."""


def _dry_run_skip_reason(fn, *args) -> str | None:
    """
    Call a payroll-generation function inside a transaction that is always
    rolled back, to discover whether it would succeed or exactly why it
    would be skipped -without ever persisting anything. Returns None if it
    would succeed, or the skip/error reason string otherwise.
    """
    try:
        with transaction.atomic():
            fn(*args)
            raise _DryRunAbort()
    except _DryRunAbort:
        return None
    except PayrollSkip as e:
        return str(e)
    except Exception as e:
        return str(e)


@api_view(["GET"])
@require_hr
def payroll_skip_check(request: Request) -> Response:
    """
    GET /api/payroll/skip-check?month=&year=
    Read-only preview of exactly which active STAFF employees Generate
    Payroll would currently skip, and why. Runs the exact same engine
    function generate_payroll uses, each inside its own savepoint that's
    always rolled back -so this can be called any time, as often as
    needed, without ever writing to the database. This is what powers the
    "Skipped Employees" view on the Payroll page -unlike the transient
    post-generation toast, it works whenever HR wants to check, not only
    immediately after a run.

    Staff only -see production_payroll_views.py::production_skip_check
    for the Production equivalent (period-based, not month/year-based).
    """
    month = request.query_params.get("month")
    year = request.query_params.get("year")

    if not month or not year:
        return _error("month and year are required")
    try:
        month, year = int(month), int(year)
    except ValueError:
        return _error("month and year must be integers")

    employees = list(
        scope_to_branch(Employee.objects, request)
        .filter(status="active", employment_type=Employee.EMPLOYMENT_TYPE_STAFF)
        .order_by("first_name", "last_name")
    )

    # The Payroll and Salary pages ask for this on arrival, and the dry run is a whole month's payroll for every active
    # staff member (seconds of work, during which the single server worker served no one else). The answer is kept
    # and reused while nothing it depends on has changed: see _skip_check_fingerprint. "fresh=1" (the page's Re-check)
    # always works it out again.
    # A month finalized with Payroll Done (payroll_month_workflow.py) is never generated again, so its "not generated"
    # list is simply the active staff with no payroll for it: each with the engine's reason when it would skip them, or
    # the plain fact that the month was locked before their payroll was made. An open month is checked exactly as before.
    locked = month_workflow.is_locked(month, year)
    with_payroll: set = set()
    if locked:
        with_payroll = set(
            Payroll.objects.filter(
                salary_mode=Payroll.SALARY_MODE_MONTHLY, month=month, year=year, week_number=None,
                employee_id__in=[e.id for e in employees],
            ).values_list("employee_id", flat=True)
        )
    key = (month, year, _skip_check_fingerprint(employees, month, year), locked, tuple(sorted(with_payroll)))
    fresh = request.query_params.get("fresh") in ("1", "true")
    if not fresh:
        cached = _skip_check_cache_get(key)
        if cached is not None:
            return Response(cached)

    # the dry run reads a locked month too (it is always rolled back, so it never writes into it)
    def dry_engine(emp, month, year):
        return _generate_staff_payroll(emp, month, year, allow_locked=True)

    skipped = []
    for emp in employees:
        if locked and emp.id in with_payroll:
            continue
        emp_name = f"{emp.first_name} {emp.last_name}".strip()
        reason = _dry_run_skip_reason(dry_engine, emp, month, year)
        if locked and not reason:
            reason = (
                f"No payroll was generated for this employee before {month_workflow.month_label(month, year)} was "
                "finalized (Payroll Done), and a finalized month cannot be generated again"
            )
        if reason:
            skipped.append({
                "employeeId": emp.id,
                "employeeCode": emp.employee_code,
                "name": emp_name,
                "reason": reason,
            })

    result = {
        "totalChecked": len(employees),
        "skippedCount": len(skipped),
        "skipped": skipped,
        "locked": locked,
    }
    _skip_check_cache_put(key, result)
    return Response(result)


# The skip check's kept answers: {(month, year, fingerprint): (time, result)}. Process-local (each server process keeps
# its own), bounded, thread-safe.
_SKIP_CHECK_TTL_SECONDS = 600
_SKIP_CHECK_MAX = 32
_skip_check_cache: dict = {}
_skip_check_lock = threading.Lock()


def _skip_check_fingerprint(employees, month: int, year: int) -> str:
    """What the skip check's answer depends on, as a short hash: who is checked (the list is already branch-scoped,
    so two scopes never share an answer) with the fields behind the engine's skip reasons -- the salary ("No Salary
    Amount"), the employee's name and code as shown, the joining date and branch -- and the month's holidays ("no
    working days"). A change to any of these gives a new fingerprint, so a fixed salary shows at once. Anything else
    that could make the engine fail (an error in someone's attendance data) is caught by the time limit and by the
    page's Re-check, which always runs the engine again."""
    import hashlib

    rows = [
        (e.id, str(e.salary_amount), e.first_name, e.last_name, e.employee_code, str(e.join_date), e.branch_id)
        for e in employees
    ]
    holidays = sorted(
        str(d) for d in Holiday.objects.filter(date__year=year, date__month=month).values_list("date", flat=True)
    )
    return hashlib.sha1(repr((rows, holidays)).encode("utf-8")).hexdigest()


def _skip_check_cache_get(key):
    import time as _time

    with _skip_check_lock:
        hit = _skip_check_cache.get(key)
        if hit is None:
            return None
        at, result = hit
        if _time.monotonic() - at > _SKIP_CHECK_TTL_SECONDS:
            _skip_check_cache.pop(key, None)
            return None
        return result


def _skip_check_cache_put(key, result) -> None:
    import time as _time

    with _skip_check_lock:
        _skip_check_cache[key] = (_time.monotonic(), result)
        while len(_skip_check_cache) > _SKIP_CHECK_MAX:
            oldest = min(_skip_check_cache, key=lambda k: _skip_check_cache[k][0])
            _skip_check_cache.pop(oldest, None)


# ─────────────────────────────────────────────────────────────────────────────
#  Generate payroll (main entry point)
# ─────────────────────────────────────────────────────────────────────────────

def run_staff_generation(month: int, year: int, employees, *, progress: bool = True) -> dict:
    """
    Work out the staff payroll of month/year for each of `employees`, one by one (the engine, _generate_staff_payroll,
    which applies Hold, the New Joiners parking and refuses a confirmed / finalized month by itself).

    The CALLER holds the payroll run slot (payroll_progress.try_begin_run) and has checked the month is not frozen.
    `progress` drives the live progress the Generate dialog polls (the manual run); the automatic run leaves it alone.
    Returns {"generated": [payroll json, ...], "skipped": [{"employeeId", "name", "reason"}, ...]}.

    Used by Generate Payroll (generate_payroll below) and Automatic Payroll Generation (payroll_auto_generation.py).
    """
    from . import payroll_progress

    generated = []
    skipped = []
    if progress:
        payroll_progress.start(len(employees))

    for emp in employees:
        emp_name = f"{emp.first_name} {emp.last_name}"
        before_count = len(generated)
        try:
            result = _generate_staff_payroll(emp, month, year)
            generated.append(_payroll_json(result["payroll"], emp_name))
        except PayrollSkip as e:
            skipped.append({"employeeId": emp.id, "name": emp_name, "reason": str(e)})
        except Exception as e:
            skipped.append({"employeeId": emp.id, "name": emp_name, "reason": str(e)})
        if progress:
            payroll_progress.step(emp_name, len(generated) > before_count)

    if progress:
        payroll_progress.finish()
    return {"generated": generated, "skipped": skipped}


@api_view(["POST"])
@require_hr
def generate_payroll(request: Request) -> Response:
    """
    Generate monthly payroll for all active STAFF employees.

    Body: { month, year }

    Staff only -see production_payroll_views.py::production_generate_payroll
    for Production, which is period-based (Settings → Payroll → Production)
    rather than month/year-based and lives on its own dedicated page.
    """
    data = request.data
    month = data.get("month")
    year = data.get("year")

    if not month or not year:
        return _error("month and year are required")
    try:
        month, year = int(month), int(year)
    except ValueError:
        return _error("month and year must be integers")

    employees = list(
        scope_to_branch(Employee.objects, request)
        .filter(status="active", employment_type=Employee.EMPLOYMENT_TYPE_STAFF)
    )

    from . import payroll_progress
    if not payroll_progress.try_begin_run():
        return _error("A payroll run is already in progress. Wait for it to finish, then try again.", 409)
    # A month finalized with Payroll Done is locked for good (checked while holding the run slot, which Payroll Done
    # also takes, so a month can never be locked half way through a run).
    if month_workflow.is_frozen(month, year):  # finalized, or confirmed (2026-12-03)
        payroll_progress.end_run()
        return _error(month_workflow.frozen_message(month, year), 409)
    try:
        # the per-employee loop is shared with Automatic Payroll Generation (2026-12-03)
        outcome = run_staff_generation(month, year, employees)
    finally:
        payroll_progress.end_run()
    generated = outcome["generated"]
    skipped = outcome["skipped"]

    from .audit_utils import log_action as _log
    _log(request, "create", "payroll", description=(
        f"Generated staff payroll {month}/{year} -"
        f"{len(generated)} generated, {len(skipped)} skipped"
    ))
    return Response({
        "message": (
            f"Payroll generated for {month}/{year}. "
            f"{len(generated)} records computed, {len(skipped)} skipped."
        ),
        "generated": len(generated),
        "skipped": len(skipped),
        "skippedDetails": skipped,
    }, status=201)


@api_view(["GET"])
@require_hr
def generate_payroll_progress(request: Request) -> Response:
    """Poll target for the live payroll generation progress UI."""
    from . import payroll_progress
    return Response(payroll_progress.snapshot())


# ─────────────────────────────────────────────────────────────────────────────
#  Payroll detail PATCH (status / bonus / deductions)
# ─────────────────────────────────────────────────────────────────────────────

def _money_field(data, key: str) -> Decimal | None:
    """A bonus / deductions amount from a PATCH body: a finite number of at most two decimals, never negative. Raises
    ValueError with a plain message."""
    raw = data.get(key)
    try:
        value = Decimal(str(raw))
    except Exception:
        raise ValueError(f"{key} must be a number") from None
    if not value.is_finite() or value < 0:
        raise ValueError(f"{key} must be a number that is not negative")
    if value != value.quantize(Decimal("0.01")) or value > Decimal("99999999"):
        raise ValueError(f"{key} must be an amount in rupees with at most two decimals")
    return value


def patch_production_payroll(request: Request, p: Payroll) -> Response:
    """A change to one PRODUCTION payroll (owner 2026-11-16), from either PATCH /api/payroll/production/<id> or the staff
    route. Production Payroll rights decide, not the staff payroll's: Mark as Cleared / back to pending needs Production
    Payroll edit and the account's "Mark a salary as cleared" switch; bonus, deductions and notes need
    production_payroll.adjust. A finalized period and a salary marked Paid are never changed. The deductions can never
    drop below what PF, ESI, TDS and the advance already took (that would make the statement's "Others" negative), and
    the payslip (SalarySlip) follows the change so the payslip and the statement always agree."""
    from . import production_period_workflow as period_workflow

    if period_workflow.level(request, period_workflow.KEY_SECTION) != "edit":
        return _error("You do not have access to this section.", 403)
    if p.source == Payroll.SOURCE_MISSED_PAYROLL:
        return _error(month_workflow.MISSED_PAYROLL_HERE, 409)
    if period_workflow.row_frozen(p):  # confirmed or finalized (2026-12-03)
        return _error(period_workflow.row_frozen_message(p), 409)
    if p.payment_status == Payroll.PAYMENT_PAID:
        return _error("This salary is already marked Paid: it can no longer be changed.", 409)
    d = request.data
    status_change = "status" in d and d["status"] != p.status
    if "status" in d and d["status"] not in (Payroll.STATUS_PENDING, Payroll.STATUS_PAID):
        return _error("status must be pending or paid (Cleared)")
    if status_change and not period_workflow.may_clear(request):
        return _error(
            "Your login may not mark a salary as cleared (Account Management -> Approvals -> Mark a salary as cleared).",
            403,
        )
    adjusting = any(k in d for k in ("bonus", "deductions", "notes"))
    if adjusting and not period_workflow.can(request, period_workflow.KEY_ADJUST):
        return _error("Your role may not adjust production payroll (bonus, deductions or notes).", 403)
    try:
        bonus = _money_field(d, "bonus") if "bonus" in d else p.bonus
        deductions = _money_field(d, "deductions") if "deductions" in d else p.deductions
    except ValueError as exc:
        return _error(str(exc))
    if bonus != (p.bonus or 0):
        # A period's bonus is its Excess / Detection entries (Excess tab, payroll_excess.py, owner 2026-11-20): a bonus typed
        # here would be gone on the next Generate again. The same value (an old client re-sending it) is accepted.
        return _error("Add an excess or a detection on the Excess tab instead (a remark is required there).", 400)
    slip = SalarySlip.objects.filter(
        employee_id=p.employee_id, period_start=p.period_start, period_end=p.period_end
    ).first()
    if "deductions" in d and slip is not None:
        floor = _d2(
            Decimal(slip.pf_deduction or 0)
            + Decimal(slip.esi_deduction or 0)
            + Decimal(p.tds_deduction or 0)
            + Decimal(slip.advance_deduction or 0)
            + Decimal(slip.emergency_loan_deduction or 0)
        )
        if deductions < floor:
            return _error(
                f"Deductions cannot be less than Rs {floor} (PF, ESI, TDS and the advance already deducted from this pay)."
            )
    if "status" in d:
        p.status = d["status"]
    p.bonus = bonus
    p.deductions = deductions
    if "notes" in d:
        p.notes = d["notes"]
    # the Tiffin Allowance (production_tiffin.py) stays in the NET: it is worked out by the engine, never typed here
    p.final_salary = round_up_rupee(p.gross_salary + p.ot_amount + p.bonus + (p.tiffin_allowance or 0) - p.deductions)
    with transaction.atomic():
        p.save()
        if slip is not None and ("bonus" in d or "deductions" in d):
            slip.bonuses = p.bonus
            slip.total_deductions = p.deductions
            slip.other_deductions = _d2(
                p.deductions
                - Decimal(slip.pf_deduction or 0)
                - Decimal(slip.esi_deduction or 0)
                - Decimal(p.tds_deduction or 0)
                - Decimal(slip.advance_deduction or 0)
                - Decimal(slip.emergency_loan_deduction or 0)
            )
            slip.net_salary = p.final_salary
            slip.save(update_fields=["bonuses", "total_deductions", "other_deductions", "net_salary"])
    emp = p.employee
    return Response(_payroll_json(p, f"{emp.first_name} {emp.last_name}" if emp else None))


@api_view(["PATCH"])
@require_hr
def payroll_detail(request: Request, pk: int) -> Response:
    p = scope_to_branch(
        Payroll.objects.select_related("employee"), request, field="employee__branch_id",
    ).filter(pk=pk).first()
    if not p:
        return _error("Not found", 404)
    if p.source == Payroll.SOURCE_MISSED_PAYROLL:
        # added from the Missed Payroll page (2026-11-23): managed there only
        return _error(month_workflow.MISSED_PAYROLL_HERE, 409)
    if p.period_start is not None and p.salary_mode == Payroll.SALARY_MODE_SHIFT:
        # a production period row follows the Production Payroll rights and its period's lock (2026-11-16), also here
        return patch_production_payroll(request, p)
    # a staff month finalized with Payroll Done is locked: no bonus / deduction change, no Mark as Cleared (2026-11-10)
    # ... and, since 2026-12-03, while it is confirmed (Undo confirm first)
    if month_workflow.is_staff_month_row(p) and month_workflow.is_frozen(p.month, p.year):
        return _error(month_workflow.frozen_message(p.month, p.year), 409)
    d = request.data
    if "status" in d and d["status"] != p.status:
        # marking a payroll cleared (paid) is a decision of its own: Account Management -> Approvals -> "Mark a salary
        # as cleared" (an extra right on top of payroll Edit; an account that never set it keeps "edit = may")
        from . import hr_access

        if refused := hr_access.approval_refusal(request, "payroll_mark_cleared"):
            return refused
    if "bonus" in d and month_workflow.is_staff_month_row(p):
        # A staff month's bonus is its Excess / Detection entries (Excess tab, payroll_excess.py, owner 2026-11-20): a bonus
        # typed here would be gone on the next Generate again. The same value (an old client re-sending it) is accepted.
        try:
            same = Decimal(str(d["bonus"])) == Decimal(str(p.bonus or 0))
        except (ArithmeticError, TypeError, ValueError):
            same = False
        if not same:
            return _error("Add an excess or a detection on the Excess tab instead (a remark is required there).", 400)
    if "status" in d:
        p.status = d["status"]
    if "bonus" in d:
        p.bonus = Decimal(str(d["bonus"]))
    if "deductions" in d:
        p.deductions = Decimal(str(d["deductions"]))
    if "notes" in d:
        p.notes = d["notes"]
    # Same net as the engine (gross + OT - deductions) plus HR's bonus. OT used to be left out here, so even marking a
    # payroll paid dropped the employee's overtime pay (owner approved the fix 2026-10-31). Production rows store
    # ot_amount 0 (their OT is inside the gross), so this is unchanged for them.
    # ...rounded UP to the next whole rupee, exactly as the engine stores it (owner 2026-11-10)
    p.final_salary = round_up_rupee(p.gross_salary + p.ot_amount + p.bonus - p.deductions)
    p.save()
    emp = p.employee
    return Response(_payroll_json(p, f"{emp.first_name} {emp.last_name}" if emp else None))


# ─────────────────────────────────────────────────────────────────────────────
#  Payroll breakdown -full traceability for one employee-month
# ─────────────────────────────────────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def payroll_breakdown(request: Request, pk: int) -> Response:
    """Return the full day-by-day breakdown stored in the associated SalarySlip."""
    p = scope_to_branch(
        Payroll.objects.select_related("employee"), request, field="employee__branch_id",
    ).filter(pk=pk).first()
    if not p:
        return _error("Not found", 404)
    if p.period_start is not None:
        # a production row is Production Payroll's (2026-11-16): its rights decide, also on this route
        from . import production_period_workflow as period_workflow

        if period_workflow.level(request, period_workflow.KEY_SECTION) == "hidden":
            return _error("You do not have access to this section.", 403)
    return breakdown_response(p)


def breakdown_response(p: Payroll) -> Response:
    """The breakdown of one payroll (staff or production) as GET .../breakdown answers it."""
    if p.period_start:
        # New-style, configurable-period production row -period_start/end
        # is the identity, not month/year/week_number (week_number is null).
        slip = SalarySlip.objects.filter(
            employee=p.employee, period_start=p.period_start, period_end=p.period_end
        ).first()
    else:
        slip = SalarySlip.objects.filter(
            employee=p.employee, month=p.month, year=p.year, week_number=p.week_number
        ).first()

    emp = p.employee
    emp_info = {
        "id": emp.id,
        "code": emp.employee_code,
        "name": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department else None,
        "designation": emp.designation.title if emp.designation else None,
        "employmentType": emp.employment_type,
        "salary": float(emp.salary_amount or 0),
    }

    breakdown = slip.breakdown_details if slip else None

    return Response({
        "payrollId": p.id,
        "employee": emp_info,
        "month": p.month,
        "year": p.year,
        "weekNumber": p.week_number,
        "periodStart": p.period_start.isoformat() if p.period_start else None,
        "periodEnd": p.period_end.isoformat() if p.period_end else None,
        "salaryMode": p.salary_mode,
        "status": p.status,
        "summary": {
            "grossSalary": float(p.gross_salary),
            "deductions": float(p.deductions),
            "bonus": float(p.bonus),
            "netSalary": float(p.final_salary),
        },
        "breakdown": breakdown,
    })


# ─────────────────────────────────────────────────────────────────────────────
#  Seed test attendance data (dev/staging use only)
# ─────────────────────────────────────────────────────────────────────────────

@api_view(["POST"])
@require_hr
def seed_attendance(request: Request) -> Response:
    """
    Create realistic test attendance records for all active employees.

    Body (all optional):
      { month, year, days: 10, includeLateDays: 2, includeAbsentDays: 1 }

    Creates records in BOTH Attendance (simple) AND AttendanceLog (punch-based)
    so the payroll engine can detect presence AND late arrivals.
    """
    data = request.data
    month = int(data.get("month", ist_today().month))
    year = int(data.get("year", ist_today().year))
    target_days = int(data.get("days", 10))
    late_day_count = int(data.get("includeLateDays", 1))
    absent_day_count = int(data.get("includeAbsentDays", 1))

    employees = Employee.objects.filter(status="active")
    holiday_dates: set[date] = set(
        Holiday.objects.filter(date__year=year, date__month=month).values_list("date", flat=True)
    )

    # Build all working days in month (Mon–Sat) excluding holidays
    first_day = date(year, month, 1)
    last_day = date(year, month, calendar.monthrange(year, month)[1])
    all_working = []
    cur = first_day
    while cur <= last_day and cur <= ist_today():
        if cur.weekday() < 6 and cur not in holiday_dates:
            all_working.append(cur)
        cur += timedelta(days=1)

    # Limit to the requested number of days
    seed_days = all_working[:target_days]
    if not seed_days:
        return _error(f"No working days found in {month}/{year} up to today.")

    # Designate which seeded days are late or absent
    absent_days_set: set[date] = set(seed_days[-absent_day_count:]) if absent_day_count else set()
    late_days_list = [d for d in seed_days if d not in absent_days_set][-late_day_count:] if late_day_count else []
    late_days_set: set[date] = set(late_days_list)

    created_att = 0
    created_logs = 0
    skipped = 0

    for emp in employees:
        # Get shift info for realistic punch times
        assignment = _get_active_assignment(emp, seed_days[0])
        if assignment:
            shift_start, shift_end, _, _ = _effective_shift_times(assignment)
        else:
            shift_start = time(9, 0)
            shift_end = time(20, 0) if emp.employment_type == "production" else time(19, 0)

        for d in seed_days:
            date_str = d.isoformat()

            # Skip if already exists
            if Attendance.objects.filter(employee=emp, date=date_str).exists():
                skipped += 1
                continue

            is_absent = d in absent_days_set
            is_late = d in late_days_set

            if is_absent:
                Attendance.objects.create(employee=emp, date=date_str, present=False)
                created_att += 1
                continue

            # Present day -create Attendance record
            Attendance.objects.create(employee=emp, date=date_str, present=True, hours_worked=Decimal("8.00"))
            created_att += 1

            # Create AttendanceLog punch-in
            if is_late:
                # Late by 25 min (beyond typical 15-min grace)
                in_h = shift_start.hour
                in_m = shift_start.minute + 25
                if in_m >= 60:
                    in_h += 1
                    in_m -= 60
                punch_in = time(in_h, in_m)
            else:
                # On time -arrive 5 min before shift
                in_h = shift_start.hour
                in_m = max(0, shift_start.minute - 5)
                punch_in = time(in_h, in_m)

            punch_out = shift_end

            AttendanceLog.objects.create(
                employee=emp, date=d, punch_time=punch_in, punch_type="IN", source="seed"
            )
            AttendanceLog.objects.create(
                employee=emp, date=d, punch_time=punch_out, punch_type="OUT", source="seed"
            )
            created_logs += 2

    return Response({
        "message": (
            f"Seeded attendance for {len(employees)} employees × {len(seed_days)} days "
            f"({absent_day_count} absent, {late_day_count} late)."
        ),
        "attendanceRecordsCreated": created_att,
        "punchLogsCreated": created_logs,
        "skipped": skipped,
        "days": [d.isoformat() for d in seed_days],
        "absentDays": [d.isoformat() for d in absent_days_set],
        "lateDays": [d.isoformat() for d in late_days_set],
    }, status=201)


# ─────────────────────────────────────────────────────────────────────────────
#  Payroll Settings (singleton -pay day, production pay type, bonus, ...; PF/ESI rules live in pf_esi_views.py)
# ─────────────────────────────────────────────────────────────────────────────

def _ps_response(ps) -> dict:
    return {
        # Company profile (drives branding across the whole portal)
        "companyName": ps.company_name,
        "companyTagline": ps.company_tagline,
        "companyPhone": ps.company_phone,
        "companyEmail": ps.company_email,
        "companyWebsite": ps.company_website,
        "companyGstin": ps.company_gstin,
        "companyPan": ps.company_pan,
        "companyAddress": ps.company_address,
        "companyRegistration": ps.company_registration,
        # (PF / ESI have their own endpoint and Settings tab since 2026-10-24: pf_esi_views.py, /pf-esi-settings)
        # Compensation (Compensation page's CTC breakdown -does not affect payroll generation)
        "basicPercent": float(ps.basic_percent),
        "hraPercent": float(ps.hra_percent),
        # The company financial year (payroll reports, the MD portal). The statutory bonus has its own settings per
        # category since 2026-12-04 (Settings -> Bonus, /api/bonus-settings/<category>, api/bonus/rules.py).
        "bonusFyStartMonth": ps.bonus_fy_start_month,
        # OT / Compensation (Compensation page's OT detection + announce)
        "otDetectionEnabled": ps.ot_detection_enabled,
        "otThresholdMinutes": ps.ot_threshold_minutes,
        "otCompensationType": ps.ot_compensation_type,
        # General
        "payDay": ps.pay_day,
        "productionPayType": ps.production_pay_type,
        "defaultSalaryPerShift": float(ps.default_salary_per_shift),
        # Production payroll period (Settings → Payroll → Production)
        "prodPeriodFrequency": ps.prod_period_frequency,
        "prodPeriodStyle": ps.prod_period_style,
        "prodPeriodWeekdayAnchor": ps.prod_period_weekday_anchor,
        "prodPeriodAnchorDate": ps.prod_period_anchor_date.isoformat() if ps.prod_period_anchor_date else None,
        "prodPeriodCustomDays": ps.prod_period_custom_days,
        # Production pay cycles (Settings → Production Payroll → Weekly / BiWeekly / Monthly): the period rule and the
        # late rules of each, with the shared late values filled in where a cycle has none of its own.
        "prodCycles": prod_cycles_response(ps),
        # Production attendance mode + Late Detection (Settings → Payroll → Production)
        "prodAttendanceMode": ps.prod_attendance_mode,
        "prodLateDetectionEnabled": ps.prod_late_detection_enabled,
        "prodLateFreeAllowance": ps.prod_late_free_allowance,
        "prodLateDeductionSlabs": ps.prod_late_deduction_slabs or [],
        # Salary slip header & signature
        "slipCompanyName": ps.slip_company_name,
        "slipCompanyAddress": ps.slip_company_address,
        "minWageRate": float(ps.min_wage_rate),
        "signatureImage": ps.signature_image,
        "companyLogo": ps.company_logo,
        "authorizedSignature": ps.authorized_signature,
        # Attendance calculation mode
        "attendanceMode": ps.attendance_mode,
        "simpleHalfShiftCutoff": str(ps.simple_half_shift_cutoff)[:5],
        "lastPunchPostShiftGraceHours": float(ps.last_punch_post_shift_grace_hours),
        "firstPunchPreShiftBufferHours": float(ps.first_punch_pre_shift_buffer_hours),
        # Staff next-morning cut-off (compensation claims 2026-11-19, company-wide): a punch on the next date BEFORE the
        # cut-off belongs to the day before when that day's punches leave a session open (shift_engine). From the
        # from-date on only (forward-only: earlier days keep the grace rule above).
        **_staff_next_morning_json(ps),
        # Late Detection: Morning Late-In / Evening Early-Out
        "morningLateInEnabled": ps.morning_late_in_enabled,
        "eveningEarlyOutEnabled": ps.evening_early_out_enabled,
        # Penalty Early Out (staff, company-wide): leaving more than N minutes before the shift end takes a part of a
        # shift off the day, separately from the late pool (attendance_final.penalty_early_out_check).
        "earlyOutPenaltyEnabled": bool(ps.early_out_penalty_enabled),
        "earlyOutPenaltyMinutes": ps.early_out_penalty_minutes,
        "earlyOutPenaltyDeduction": float(ps.early_out_penalty_deduction),
        "earlyOutPenaltyFrom": ps.early_out_penalty_from or "shift_end",
        "earlyOutPenaltyInLatePool": bool(ps.early_out_penalty_in_late_pool),
        # Early exit = Half Day (staff, company-wide, 2026-11-30): a last punch before this time (and before the shift end)
        # makes the day a Half Day instead of a Penalty Early Out (attendance_final.early_out_half_day_check). "" = off.
        "earlyOutHalfDayBefore": (
            ps.early_out_half_day_before.strftime("%H:%M") if ps.early_out_half_day_before else ""
        ),
        # Half-Day Detection
        # The first-half limit is per shift now (shift start + grace + the windows below); this fixed time is
        # retired but still returned for older clients and for employees with no shift.
        "halfDayFirstHalfEndTime": str(ps.half_day_first_half_end_time)[:5],
        "halfDaySecondHalfStartTime": str(ps.half_day_second_half_start_time)[:5],
        # Arrival timeline (arrival_rules.py)
        "arrivalLateWindowMinutes": ps.arrival_late_window_minutes,
        "arrivalPermissionWindowMinutes": ps.arrival_permission_window_minutes,
        "arrivalExtraMinutes": ps.arrival_extra_minutes,
        "arrivalQuarterDeduction": float(ps.arrival_quarter_deduction),
        # Afternoon (lunch-return) zone -untouched axis, see shift_engine.py
        "afternoonLateWindowMinutes": ps.afternoon_late_window_minutes,
        "afternoonPermissionWindowMinutes": ps.afternoon_permission_window_minutes,
        # Defaults pre-filled into a newly created shift (Manage Shift still
        # owns the real per-shift times)
        "defaultShiftGraceMinutes": ps.default_shift_grace_minutes,
        "defaultShiftFirstHalfEnd": str(ps.default_shift_first_half_end)[:5],
        "defaultShiftLunchDurationMinutes": ps.default_shift_lunch_duration_minutes,
        "defaultShiftLunchGraceMinutes": ps.default_shift_lunch_grace_minutes,
        # Late Detection deduction policy (combined Morning Late-In/Evening
        # Early-Out/excess-Permission pool -see payroll_views.py)
        "lateFreeAllowance": ps.late_free_allowance,
        "lateDeductionSlabs": ps.late_deduction_slabs or [],
        # Permission policy
        "permissionMonthlyCap": ps.permission_monthly_cap,
        # Permission Deduction Slabs (staff, company-wide): OFF = excess permissions are marks in the late pool; ON =
        # they are priced on their own by this free allowance and these slabs ({fromPermissions, deductionShifts}).
        "permissionPricingEnabled": bool(ps.permission_pricing_enabled),
        "permissionFreeAllowance": ps.permission_free_allowance,
        "permissionDeductionSlabs": ps.permission_deduction_slabs or [],
        # False for a branch login: the Late Detection switches, Half-Day times and the Permission
        # cap are company-wide rules (the attendance engine only ever reads the company row), so a
        # branch login can see them but not change them -see COMPANY_WIDE_RULE_KEYS.
        "companyWideRulesEditable": not isinstance(ps, _SettingsOverlay),
        # Production attendance windows (1.5-shift day)
        "prodFirstHalfStart": str(ps.prod_first_half_start)[:5],
        "prodFirstHalfEnd": str(ps.prod_first_half_end)[:5],
        "prodSecondHalfStart": str(ps.prod_second_half_start)[:5],
        "prodSecondHalfEnd": str(ps.prod_second_half_end)[:5],
        "prodExtraStart": str(ps.prod_extra_start)[:5],
        "prodExtraEnd": str(ps.prod_extra_end)[:5],
        # Feature toggles
        "compensationFeatureEnabled": ps.compensation_feature_enabled,
        # Backup
        "backupDirectory": ps.backup_directory,
        # SMTP / Email
        "smtpHost": ps.smtp_host,
        "smtpPort": ps.smtp_port,
        "smtpUsername": ps.smtp_username,
        # The App Password is write-only: every HR login can read this endpoint (it feeds every page's
        # sidebar), so only whether one is saved is ever sent back, never the password itself.
        "smtpPasswordSet": bool(ps.smtp_password),
        "smtpFromEmail": ps.smtp_from_email,
        "smtpFromName": ps.smtp_from_name,
        # HR / software-support contacts (Settings -> HR Contact)
        **{key: getattr(ps, column) for key, (column, _limit, _kind) in SUPPORT_CONTACT_FIELDS.items()},
        "updatedAt": ps.updated_at.isoformat() if ps.updated_at else None,
    }


# Company/Attendance/Payroll/Salary Slip/SMTP (Settings page tabs) all read
# and write through this one PayrollSettings record via this one endpoint, so
# URL_MODULE_MAP can't give them separate permissions (see the comment there).
# This maps each writable field to the settings.* group(s) that may write it —
# a tuple because "companyLogo" has upload widgets on both the Company and
# Salary Slip tabs, so edit access on either is sufficient for that one field.
# Settings keys that only a company-wide (admin / branch-less) editor may change -see the guard in
# payroll_settings_view. Keys, not model attributes, because they are what the request carries.
COMPANY_WIDE_RULE_KEYS: tuple[str, ...] = (
    # the staff next-morning cut-off: one company-wide rule (user_settings.COMPANY_WIDE_FIELDS)
    "staffNextMorningEnabled",
    "staffNextMorningCutoff",
    "staffNextMorningFrom",
    "morningLateInEnabled",
    "eveningEarlyOutEnabled",
    # Penalty Early Out: the engine reads the company row only
    "earlyOutPenaltyEnabled",
    "earlyOutPenaltyMinutes",
    "earlyOutPenaltyDeduction",
    "earlyOutPenaltyFrom",
    "earlyOutPenaltyInLatePool",
    "earlyOutHalfDayBefore",
    "halfDayFirstHalfEndTime",
    "halfDaySecondHalfStartTime",
    "permissionMonthlyCap",
    # Permission Deduction Slabs: what an excess permission costs is decided for everybody, and only the company row is
    # ever read by the attendance engines and by staff payroll.
    "permissionPricingEnabled",
    "permissionFreeAllowance",
    "permissionDeductionSlabs",
    "arrivalLateWindowMinutes",
    "arrivalPermissionWindowMinutes",
    "arrivalExtraMinutes",
    "arrivalQuarterDeduction",
    # The OT / Compensation master switch and the old OT fields it mirrors are one company-wide value
    # (user_settings.COMPANY_WIDE_FIELDS): a branch override would be dropped, so refuse it plainly.
    "compensationFeatureEnabled",
    "otDetectionEnabled",
    "otThresholdMinutes",
    "otCompensationType",
)

# The statutory bonus keys this endpoint took until 2026-12-04: the rules are per category now (api/bonus/rules.py,
# /api/bonus-settings/<category>), so payroll_settings_view refuses them with where they went.
MOVED_BONUS_KEYS = (
    "bonusPercent",
    "bonusWageCeiling",
    "bonusEligibilityCeiling",
    "prodBonusPercent",
    "prodBonusWageCeiling",
    "prodBonusEligibilityCeiling",
)

# Since 2026-11-11 most groups name the Settings SUB-TAB a field is on (settings.payroll.bonus ...). A sub-tab key follows
# its tab until a role sets it on its own (permission_registry.resolve_permission), so every role keeps the access it had,
# and a role can now be given one sub-tab of a tab without the others.
FIELD_GROUPS: dict[str, tuple[str, ...]] = {
    "companyName": ("settings.company",),
    "companyTagline": ("settings.company",),
    "companyPhone": ("settings.company",),
    "companyEmail": ("settings.company",),
    "companyWebsite": ("settings.company",),
    "companyGstin": ("settings.company",),
    "companyPan": ("settings.company",),
    "companyAddress": ("settings.company",),
    "companyRegistration": ("settings.company",),
    "companyLogo": ("settings.company", "settings.salary_slip"),
    "attendanceMode": ("settings.attendance.staff",),
    "simpleHalfShiftCutoff": ("settings.attendance.staff",),
    "morningLateInEnabled": ("settings.attendance.staff",),
    "eveningEarlyOutEnabled": ("settings.attendance.staff",),
    "earlyOutPenaltyEnabled": ("settings.attendance.staff",),
    "earlyOutPenaltyMinutes": ("settings.attendance.staff",),
    "earlyOutPenaltyDeduction": ("settings.attendance.staff",),
    "earlyOutPenaltyFrom": ("settings.attendance.staff",),
    "earlyOutPenaltyInLatePool": ("settings.attendance.staff",),
    "earlyOutHalfDayBefore": ("settings.attendance.staff",),
    "halfDayFirstHalfEndTime": ("settings.attendance.staff",),
    "halfDaySecondHalfStartTime": ("settings.attendance.staff",),
    "arrivalLateWindowMinutes": ("settings.attendance.staff",),
    "arrivalPermissionWindowMinutes": ("settings.attendance.staff",),
    "arrivalExtraMinutes": ("settings.attendance.staff",),
    "arrivalQuarterDeduction": ("settings.attendance.staff",),
    "lastPunchPostShiftGraceHours": ("settings.attendance.staff",),
    "firstPunchPreShiftBufferHours": ("settings.attendance.staff",),
    "staffNextMorningEnabled": ("settings.attendance.staff",),
    "staffNextMorningCutoff": ("settings.attendance.staff",),
    "staffNextMorningFrom": ("settings.attendance.staff",),
    "prodFirstHalfStart": ("settings.attendance",),
    "prodFirstHalfEnd": ("settings.attendance",),
    "prodSecondHalfStart": ("settings.attendance",),
    "prodSecondHalfEnd": ("settings.attendance",),
    "prodExtraStart": ("settings.attendance",),
    "prodExtraEnd": ("settings.attendance",),
    "nightShiftEnabled": ("settings.attendance.staff",),
    "defaultShiftGraceMinutes": ("settings.attendance.staff",),
    "defaultShiftFirstHalfEnd": ("settings.attendance.staff",),
    "defaultShiftLunchDurationMinutes": ("settings.attendance.staff",),
    "defaultShiftLunchGraceMinutes": ("settings.attendance.staff",),
    "afternoonLateWindowMinutes": ("settings.attendance.staff",),
    "afternoonPermissionWindowMinutes": ("settings.attendance.staff",),
    # Late Detection is its own Settings tab, so it gets its own permission
    # group -HR can be given the attendance timings without the power to
    # change what a late actually costs an employee.
    "lateFreeAllowance": ("settings.late_detection.staff",),
    "lateDeductionSlabs": ("settings.late_detection.staff",),
    "permissionMonthlyCap": ("settings.late_detection.staff",),
    "permissionPricingEnabled": ("settings.late_detection.staff",),
    "permissionFreeAllowance": ("settings.late_detection.staff",),
    "permissionDeductionSlabs": ("settings.late_detection.staff",),
    "basicPercent": ("settings.payroll.rates",),
    "hraPercent": ("settings.payroll.rates",),
    "bonusFyStartMonth": ("settings.payroll.bonus",),
    "compensationFeatureEnabled": ("settings.payroll.ot_compensation",),
    "otDetectionEnabled": ("settings.payroll.ot_compensation",),
    "otThresholdMinutes": ("settings.payroll.ot_compensation",),
    "otCompensationType": ("settings.payroll.ot_compensation",),
    "payDay": ("settings.payroll.rates",),
    "productionPayType": ("settings.payroll.rates",),
    # The suggested salary per shift is a PRODUCTION value that now sits on Production Payroll -> Pay & Bonus; the old
    # Payroll group stays valid so a role granted only that one keeps the access it always had.
    "defaultSalaryPerShift": ("settings.production_payroll.pay_bonus", "settings.payroll.rates"),
    # Production payroll period is its own Settings tab -see the note on
    # settings.late_detection above for why this gets a separate group:
    # HR can be given the flat Payroll rates without the power to change
    # when/how Production payroll periods are cut.
    "prodPeriodFrequency": ("settings.production_payroll",),
    "prodPeriodStyle": ("settings.production_payroll",),
    "prodPeriodWeekdayAnchor": ("settings.production_payroll",),
    "prodPeriodAnchorDate": ("settings.production_payroll",),
    "prodPeriodCustomDays": ("settings.production_payroll",),
    "prodCycles": ("settings.production_payroll",),
    # The production late rules were moved to Late Detection -> Production: the role that owns that tab can save them, and
    # the Production Payroll role keeps the access it had (either group is enough). prodCycles mixes period keys with late
    # keys in ONE json value, so it is judged key by key: see _denied_settings_fields.
    "prodAttendanceMode": ("settings.late_detection.production", "settings.production_payroll"),
    "prodLateDetectionEnabled": ("settings.late_detection.production", "settings.production_payroll"),
    "prodLateFreeAllowance": ("settings.late_detection.production", "settings.production_payroll"),
    "prodLateDeductionSlabs": ("settings.late_detection.production", "settings.production_payroll"),
    "slipCompanyName": ("settings.salary_slip",),
    "slipCompanyAddress": ("settings.salary_slip",),
    "minWageRate": ("settings.salary_slip",),
    "signatureImage": ("settings.salary_slip",),
    "authorizedSignature": ("settings.salary_slip",),
    "smtpHost": ("settings.smtp",),
    "smtpPort": ("settings.smtp",),
    "smtpUsername": ("settings.smtp",),
    "smtpPassword": ("settings.smtp",),
    "smtpFromEmail": ("settings.smtp",),
    "smtpFromName": ("settings.smtp",),
    "backupDirectory": ("settings.backup",),
    # HR Contact is its own Settings tab: who to call for sign-in problems and when the server is down.
    **{key: ("settings.hr_contact",) for key in SUPPORT_CONTACT_FIELDS},
}


# prodCycles carries two kinds of keys in one value ({cycle: {key: value}}): the period rules (week start, first period
# start) belong to Production Payroll, the late rules (free late days, late slabs) also to Late Detection -> Production.
_PROD_CYCLE_LATE_KEYS = ("lateFreeAllowance", "lateSlabs")
_PROD_CYCLE_PERIOD_GROUPS = ("settings.production_payroll",)
_PROD_CYCLE_LATE_GROUPS = ("settings.late_detection.production", "settings.production_payroll")
# Settings -> Production Payroll -> Weekly / BiWeekly / Monthly: one sub-tab per cycle (each follows the tab until set)
_PROD_CYCLE_SUBTABS = ("weekly", "biweekly", "monthly")


def _groups_needed(key: str, value) -> list[tuple[str, ...]]:
    """What saving `key` needs: a list of alternatives, and the caller must have edit access on at least one group of EVERY
    entry. Plain keys need their FIELD_GROUPS entry. prodCycles needs one entry per inner key: the late keys accept either
    group, the period keys (and any key not known) only Production Payroll, so a save carrying both kinds needs both parts
    to be allowed and an empty / malformed value needs what it always needed (the later validation refuses it)."""
    if key != "prodCycles":
        return [FIELD_GROUPS[key]]
    needed: list[tuple[str, ...]] = []
    for cycle, changes in value.items() if isinstance(value, dict) else ():
        period = (f"settings.production_payroll.{cycle}",) if cycle in _PROD_CYCLE_SUBTABS else _PROD_CYCLE_PERIOD_GROUPS
        if not isinstance(changes, dict):
            needed.append(period)
            continue
        for inner in changes:
            if inner in _PROD_CYCLE_LATE_KEYS:
                needed.append(("settings.late_detection.production", period[0]))
            else:
                needed.append(period)
    return list(dict.fromkeys(needed)) or [FIELD_GROUPS["prodCycles"]]


def _denied_settings_fields(data, permissions: dict) -> list[str]:
    """The keys of a settings save the role may not edit (empty = all allowed)."""
    return [
        key
        for key in data
        if key in FIELD_GROUPS
        and not all(
            any(resolve_permission(permissions, group) == "edit" for group in alternatives)
            for alternatives in _groups_needed(key, data[key] if hasattr(data, "keys") else None)
        )
    ]


def _hr_role_permissions(request) -> tuple[dict, bool]:
    """Returns (role.permissions dict, is_super_admin) for the requesting HR
    user, resolved fresh from the DB -mirrors the lookup permission_middleware
    already does, needed here because this one endpoint enforces multiple
    settings.* permissions itself rather than a single URL-level module_key."""
    from .models import HRUser

    hr_user_id = request.jwt_user.get("hrUserId") if hasattr(request, "jwt_user") else None
    hr_user = (
        HRUser.objects.select_related("role").filter(id=hr_user_id, is_active=True).first()
        if hr_user_id else None
    )
    if hr_user is None:
        return {}, False
    from .permission_registry import effective_permissions

    # the role, with an HR Manager / HR Assistant account's own changes on top
    return effective_permissions(hr_user), hr_user.is_super_admin


_SMTP_HOST_FORBIDDEN = re.compile(r"[\s/\\@:]")


def _smtp_problem(data, ps) -> str | None:
    """Why the mail-server fields of this save cannot be stored, or None. Only fields that were sent are judged.
    A blank host/username or a port outside 1-65535 used to be accepted and then silently switch every email off
    (a cleared port was stored as 0, which smtplib reads as port 25). Host and username are stored trimmed."""
    if "smtpHost" in data:
        host = str(data["smtpHost"] or "").strip()
        if not host:
            return "SMTP host cannot be blank (for Gmail use smtp.gmail.com)."
        if _SMTP_HOST_FORBIDDEN.search(host):
            return "SMTP host must be just the server name, such as smtp.gmail.com (no spaces, port or https://)."
        ps.smtp_host = host
    if "smtpPort" in data and not 1 <= int(ps.smtp_port) <= 65535:
        return "SMTP port must be a number from 1 to 65535 (587 for Gmail)."
    if "smtpUsername" in data:
        username = str(data["smtpUsername"] or "").strip()
        if not username:
            return "SMTP username cannot be blank (for Gmail this is the full Gmail address)."
        ps.smtp_username = username
    return None


LATE_SLAB_MAX_FROM = 999


def _late_slab_numbers(row) -> tuple[int, float]:
    """(fromLates, deductionShifts) of one late-slab row exactly as they are stored. Raises KeyError / TypeError / ValueError
    / OverflowError for a row that is not made of plain finite numbers: "nan", "inf" and 1e999 would otherwise be stored as
    Infinity / NaN, which the JSON column refuses (a 500 on every save); "1_0", "1e1", Unicode digits, true / false and
    2.5 lates are not what anybody typed."""
    start, shifts = row["fromLates"], row["deductionShifts"]
    if isinstance(start, bool) or isinstance(shifts, bool):
        raise ValueError("a late slab is made of numbers")
    if isinstance(start, str) and not PLAIN_WHOLE.fullmatch(start):
        raise ValueError("fromLates must be a whole number")
    if isinstance(shifts, str) and not PLAIN_DECIMAL.fullmatch(shifts):
        raise ValueError("deductionShifts must be a plain number")
    if isinstance(start, float) and not start.is_integer():
        raise ValueError("fromLates must be a whole number")
    from_lates = int(start)  # int(1e999) is an OverflowError, int("9" * 5000) a ValueError
    shifts = float(shifts)
    if not math.isfinite(shifts):
        raise ValueError("deductionShifts must be a finite number")
    return from_lates, shifts


def _clean_late_slab_rows(rows: list, label: str) -> tuple[list | None, str | None]:
    """The rows of a late-slab save as the list that is stored (ascending by fromLates, one row per threshold, the later
    row wins), or (None, why not). These rows drive real salary deductions, so a malformed row is rejected at the door rather
    than silently skipped on every payroll run afterwards; only rows that are not objects are ignored, as they always were.
    `label` names the table in the messages ("late" or "Production Late")."""
    cleaned: dict[int, float] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        try:
            from_lates, shifts = _late_slab_numbers(row)
        except (KeyError, TypeError, ValueError, OverflowError):
            return None, f"Each {label} slab needs a numeric fromLates and deductionShifts"
        if from_lates < 0 or shifts < 0:
            return None, f"{label[0].upper()}{label[1:]} slab values cannot be negative"
        if from_lates > LATE_SLAB_MAX_FROM or shifts > LATE_SLAB_MAX_SHIFTS:
            return None, (
                f"A {label} slab starts at 0 to {LATE_SLAB_MAX_FROM} lates and cuts 0 to {LATE_SLAB_MAX_SHIFTS} shifts"
            )
        cleaned[from_lates] = shifts
    return [{"fromLates": k, "deductionShifts": cleaned[k]} for k in sorted(cleaned)], None


PERMISSION_SLAB_MAX_ROWS = 50
PERMISSION_SLAB_MAX_FROM = 999
PERMISSION_SLAB_MAX_SHIFTS = Decimal("31")
PERMISSION_SLABS_NEEDED = "Add at least one permission slab before turning this on."


def clean_permission_slabs(raw) -> tuple[list[dict] | None, str | None]:
    """The Permission Deduction Slabs of a save as the list that is stored, or (None, why it cannot be).

    Each row is {"fromPermissions": a whole number 1..999, "deductionShifts": a number 0..31 with at most 2 decimals}; the
    rows drive real salary deductions, so anything else is refused (a 400, never a 500 and never silently skipped): a
    non-list, a row that is not an object, a missing / non-numeric / fractional / boolean / out-of-range value, more than
    50 rows. Stored ascending by fromPermissions with duplicate thresholds removed (the later row wins, as in the late
    slabs); an empty list is valid (the switch itself refuses to be ON with an empty table)."""
    if not isinstance(raw, list):
        return None, "Permission slabs must be a list of rows."
    if len(raw) > PERMISSION_SLAB_MAX_ROWS:
        return None, f"A permission slab table can have at most {PERMISSION_SLAB_MAX_ROWS} rows."
    cleaned: dict[int, Decimal] = {}
    for row in raw:
        if not isinstance(row, dict):
            return None, "Each permission slab needs a fromPermissions and a deductionShifts."
        start, shifts = row.get("fromPermissions"), row.get("deductionShifts")
        # Plain digits only, at most 6 of them: int() of a longer string raises (Python's limit on huge digit strings), and
        # "١٢" / "1_0" / "1e1" are not numbers anybody typed. A string that does not fit is refused below as not whole.
        if isinstance(start, str) and re.fullmatch(r"\s*[0-9]{1,6}\s*", start):
            start = int(start)
        elif isinstance(start, float) and start.is_integer():
            start = int(start)
        if isinstance(start, bool) or not isinstance(start, int):
            return None, "Each permission slab needs a whole-number fromPermissions."
        if not 1 <= start <= PERMISSION_SLAB_MAX_FROM:
            return None, f"A permission slab must start from a number between 1 and {PERMISSION_SLAB_MAX_FROM}."
        if isinstance(shifts, str) and not re.fullmatch(r"\s*-?[0-9]{1,12}(\.[0-9]{1,12})?\s*", shifts):
            shifts = None  # not a plain decimal number ("1e1", "1_0", "NaN", "Infinity", Unicode digits, a huge string)
        amount = _settings_decimal(shifts) if shifts not in (None, "") else None
        if amount is None or not amount.is_finite():
            return None, "Each permission slab needs a numeric deductionShifts."
        if not (Decimal("0") <= amount <= PERMISSION_SLAB_MAX_SHIFTS) or amount != amount.quantize(Decimal("0.01")):
            return None, "Shifts cut by a permission slab must be between 0 and 31, with at most 2 decimals."
        cleaned[start] = amount if amount else Decimal("0")  # "-0" is stored as 0, never as -0.0
    return [{"fromPermissions": k, "deductionShifts": float(cleaned[k])} for k in sorted(cleaned)], None


@api_view(["GET", "PUT"])
@require_hr
def payroll_settings_view(request: Request) -> Response:
    # Admins get the universal row itself, so their edits are company-wide.
    # Every other login gets a private overlay: they see the universal values
    # until they change something, and keep tracking Admin for the rest.
    ps = settings_for(request)

    if request.method == "GET":
        return Response(_ps_response(ps))

    data = request.data

    # The staff and production bonus rules moved to their own settings on 2026-12-04 (Settings -> Bonus, PUT
    # /api/bonus-settings/staff or /production, api/bonus/rules.py): the old keys are refused with where to go, never
    # stored where nothing reads them any more.
    moved = [k for k in MOVED_BONUS_KEYS if hasattr(data, "keys") and k in data]
    if moved:
        return Response(
            {
                "error": "bonus_settings_moved",
                "message": (
                    "The bonus rules moved to Settings -> Bonus (Staff bonus settings and Production bonus settings). "
                    "Reload the page and save them there."
                ),
                "fields": moved,
            },
            status=400,
        )

    permissions, is_super_admin = _hr_role_permissions(request)
    if not is_super_admin:
        denied_fields = _denied_settings_fields(data, permissions)
        if denied_fields:
            return Response(
                {
                    "error": "permission_denied",
                    "message": "You do not have edit access to this settings section.",
                    "fields": denied_fields,
                },
                status=403,
            )

    # These decide what counts as late, half-day or an allowed permission FOR EVERYONE. The
    # attendance engine reads only the company-wide row, so a value saved into one branch's private
    # overlay would be displayed on this page yet never applied -a rule nobody could justify to an
    # employee. Refuse it up front instead of storing it.
    if isinstance(ps, _SettingsOverlay) and any(k in data for k in COMPANY_WIDE_RULE_KEYS):
        return Response(
            {
                "error": "company_wide_rule",
                "message": (
                    "Late Detection switches, Half-Day times, the Permission monthly cap, the Permission deduction "
                    "slabs and the OT / Compensation switch are company-wide rules. Ask an administrator to change them."
                ),
                "fields": [k for k in COMPANY_WIDE_RULE_KEYS if k in data],
            },
            status=403,
        )

    # One company-wide answer to "who do I call?": the employee apps and the public sign-in screens show a
    # single contact, so a branch's private overlay would be displayed here and never reach anyone.
    if isinstance(ps, _SettingsOverlay) and any(k in data for k in SUPPORT_CONTACT_FIELDS):
        return Response(
            {
                "error": "company_wide_contact",
                "message": "HR and support contacts are company-wide. Ask an administrator to change them.",
                "fields": [k for k in SUPPORT_CONTACT_FIELDS if k in data],
            },
            status=403,
        )
    contact_updates, contact_problem = clean_updates(data)
    if contact_problem:
        return _error(contact_problem)

    field_map = {
        "companyName": ("company_name", str),
        "companyTagline": ("company_tagline", str),
        "companyPhone": ("company_phone", str),
        "companyEmail": ("company_email", str),
        "companyWebsite": ("company_website", str),
        "companyGstin": ("company_gstin", str),
        "companyPan": ("company_pan", str),
        "companyAddress": ("company_address", str),
        "companyRegistration": ("company_registration", str),
        "basicPercent": ("basic_percent", Decimal),
        "hraPercent": ("hra_percent", Decimal),
        "bonusFyStartMonth": ("bonus_fy_start_month", int),
        "otThresholdMinutes": ("ot_threshold_minutes", int),
        "otCompensationType": ("ot_compensation_type", str),
        "payDay": ("pay_day", int),
        "productionPayType": ("production_pay_type", str),
        "defaultSalaryPerShift": ("default_salary_per_shift", Decimal),
        "prodPeriodFrequency": ("prod_period_frequency", str),
        "prodPeriodStyle": ("prod_period_style", str),
        "prodPeriodWeekdayAnchor": ("prod_period_weekday_anchor", str),
        "prodPeriodAnchorDate": ("prod_period_anchor_date", date.fromisoformat),
        "prodPeriodCustomDays": ("prod_period_custom_days", int),
        "prodAttendanceMode": ("prod_attendance_mode", str),
        "prodLateFreeAllowance": ("prod_late_free_allowance", int),
        "slipCompanyName": ("slip_company_name", str),
        "slipCompanyAddress": ("slip_company_address", str),
        "minWageRate": ("min_wage_rate", Decimal),
        "signatureImage": ("signature_image", str),
        "companyLogo": ("company_logo", str),
        "authorizedSignature": ("authorized_signature", str),
        "smtpHost": ("smtp_host", str),
        "smtpPort": ("smtp_port", int),
        "smtpUsername": ("smtp_username", str),
        "smtpPassword": ("smtp_password", str),
        "smtpFromEmail": ("smtp_from_email", str),
        "smtpFromName": ("smtp_from_name", str),
        "attendanceMode": ("attendance_mode", str),
        "simpleHalfShiftCutoff": ("simple_half_shift_cutoff", str),
        "lastPunchPostShiftGraceHours": ("last_punch_post_shift_grace_hours", Decimal),
        "firstPunchPreShiftBufferHours": ("first_punch_pre_shift_buffer_hours", Decimal),
        "prodFirstHalfStart": ("prod_first_half_start", str),
        "prodFirstHalfEnd": ("prod_first_half_end", str),
        "prodSecondHalfStart": ("prod_second_half_start", str),
        "prodSecondHalfEnd": ("prod_second_half_end", str),
        "prodExtraStart": ("prod_extra_start", str),
        "prodExtraEnd": ("prod_extra_end", str),
        "halfDayFirstHalfEndTime": ("half_day_first_half_end_time", str),
        "halfDaySecondHalfStartTime": ("half_day_second_half_start_time", str),
        "arrivalLateWindowMinutes": ("arrival_late_window_minutes", int),
        "arrivalPermissionWindowMinutes": ("arrival_permission_window_minutes", int),
        "arrivalExtraMinutes": ("arrival_extra_minutes", int),
        "arrivalQuarterDeduction": ("arrival_quarter_deduction", Decimal),
        "earlyOutPenaltyMinutes": ("early_out_penalty_minutes", int),
        "earlyOutPenaltyDeduction": ("early_out_penalty_deduction", Decimal),
        "afternoonLateWindowMinutes": ("afternoon_late_window_minutes", int),
        "afternoonPermissionWindowMinutes": ("afternoon_permission_window_minutes", int),
        "defaultShiftGraceMinutes": ("default_shift_grace_minutes", int),
        "defaultShiftFirstHalfEnd": ("default_shift_first_half_end", str),
        "defaultShiftLunchDurationMinutes": ("default_shift_lunch_duration_minutes", int),
        "defaultShiftLunchGraceMinutes": ("default_shift_lunch_grace_minutes", int),
        "lateFreeAllowance": ("late_free_allowance", int),
        "permissionMonthlyCap": ("permission_monthly_cap", int),
        "permissionFreeAllowance": ("permission_free_allowance", int),
    }
    # Image fields may legitimately be set to null (user removed the logo /
    # signature) -str(None) would store the literal string "None".
    _nullable_text = {
        "signature_image", "company_logo", "authorized_signature",
        "prod_period_weekday_anchor", "prod_period_anchor_date", "prod_period_custom_days",
    }
    for key, (attr, cast) in field_map.items():
        if key in data:
            val = data[key]
            if key == "smtpPassword" and not str(val or "").strip():
                continue  # empty or absent = keep the saved App Password (GET never sends it back)
            if val is None and attr in _nullable_text:
                setattr(ps, attr, None)
            elif attr in ("signature_image", "company_logo", "authorized_signature"):
                # an uploaded logo / signature is stored compressed (image_compress.py; PNG kept when transparent)
                from .image_compress import LOGO, compress_data_url

                setattr(ps, attr, compress_data_url(str(val), LOGO))
            else:
                try:
                    setattr(ps, attr, Decimal(str(val)) if cast is Decimal else cast(val))
                except (TypeError, ValueError, ArithmeticError):
                    # "abc" for an integer setting used to surface as a 500 -it is a bad request.
                    return _error(f"Invalid value for {key}")
    smtp_problem = _smtp_problem(data, ps)
    if smtp_problem:
        return _error(smtp_problem)
    # Half-Day Detection / Permission policy: these decide Full vs Half vs Absent and who is charged
    # for what, so a contradictory or nonsensical value is rejected at the door -nothing has been
    # saved yet (the assignments above are in-memory only until ps.save() below).
    if "halfDayFirstHalfEndTime" in data or "halfDaySecondHalfStartTime" in data:
        def _minutes_of_day(value):
            # Strictly HH:MM (or HH:MM:SS) -anything else ("13:30pm", "13:30:99") would sail through a
            # lenient slice and only blow up as a 500 when the row is saved.
            match = re.fullmatch(r"(\d{1,2}):(\d{2})(?::(\d{2}))?", str(value).strip())
            if not match:
                return None
            hh, mm, ss = int(match.group(1)), int(match.group(2)), int(match.group(3) or 0)
            return hh * 60 + mm if 0 <= hh <= 23 and 0 <= mm <= 59 and 0 <= ss <= 59 else None

        first_end = _minutes_of_day(ps.half_day_first_half_end_time)
        second_start = _minutes_of_day(ps.half_day_second_half_start_time)
        if first_end is None or second_start is None:
            return _error("Half-Day times must be valid HH:MM clock times")
        # The fixed first-half end time is retired (each shift's own limit replaces it), so it only has to make
        # sense when a client actually sends it - the Settings page no longer does.
        if "halfDayFirstHalfEndTime" in data and first_end > second_start:
            return _error(
                "First Half End Time must not be later than Second Half Start Time "
                "(the lunch gap between the two halves cannot be negative)"
            )
    # Arrival timeline: these decide what an arrival costs, so a nonsensical value is rejected at the door.
    for key, attr, label in (
        ("arrivalLateWindowMinutes", "arrival_late_window_minutes", "Late window"),
        ("arrivalPermissionWindowMinutes", "arrival_permission_window_minutes", "Permission window"),
        ("arrivalExtraMinutes", "arrival_extra_minutes", "Extra minutes"),
    ):
        if key in data and not (0 <= int(getattr(ps, attr)) <= 240):
            return _error(f"{label} must be between 0 and 240 minutes")
    if "arrivalQuarterDeduction" in data:
        deduction = ps.arrival_quarter_deduction
        if not (Decimal("0") <= deduction <= Decimal("1")) or deduction != deduction.quantize(Decimal("0.01")):
            return _error("Quarter-shift deduction must be between 0 and 1 shift, with at most 2 decimals")
    # Penalty Early Out: what leaving early costs, so a nonsensical value is refused before anything is saved.
    if "earlyOutPenaltyMinutes" in data and not (1 <= int(ps.early_out_penalty_minutes) <= 720):
        return _error("Penalty Early Out minutes must be between 1 and 720")
    if "earlyOutPenaltyDeduction" in data:
        deduction = ps.early_out_penalty_deduction
        if not (Decimal("0.01") <= deduction <= Decimal("1")) or deduction != deduction.quantize(Decimal("0.01")):
            return _error("Penalty Early Out deduction must be between 0.01 and 1 shift, with at most 2 decimals")
    if "earlyOutPenaltyFrom" in data:
        if data["earlyOutPenaltyFrom"] not in ("shift_end", "deadline"):
            return _error("Penalty Early Out must be measured from 'shift_end' or 'deadline'")
        ps.early_out_penalty_from = data["earlyOutPenaltyFrom"]
    if "earlyOutHalfDayBefore" in data:
        # Early exit = Half Day: an HH:MM clock time, or empty / null to switch the rule off.
        raw = data["earlyOutHalfDayBefore"]
        if raw is None or str(raw).strip() == "":
            ps.early_out_half_day_before = None
        else:
            match = re.fullmatch(r"(\d{1,2}):(\d{2})(?::00)?", str(raw).strip())
            if not match or not (0 <= int(match.group(1)) <= 23 and 0 <= int(match.group(2)) <= 59):
                return _error("Half Day for leaving early: the time must be a valid HH:MM clock time, or empty for off")
            ps.early_out_half_day_before = time(int(match.group(1)), int(match.group(2)))
    for key, attr, label in (
        ("earlyOutPenaltyEnabled", "early_out_penalty_enabled", "Penalty Early Out"),
        ("earlyOutPenaltyInLatePool", "early_out_penalty_in_late_pool", "Counting a Penalty Early Out in the late pool"),
    ):
        if key in data:
            if not isinstance(data[key], bool):
                return _error(f"{label} must be true (on) or false (off).")
            setattr(ps, attr, data[key])
    next_morning_change, next_morning_problem = _apply_staff_next_morning(data, ps)
    if next_morning_problem:
        return _error(next_morning_problem)
    if "permissionMonthlyCap" in data and not (0 <= int(ps.permission_monthly_cap) <= 31):
        return _error("Permission monthly cap must be between 0 and 31")
    if "lateFreeAllowance" in data and int(ps.late_free_allowance) < 0:
        return _error("Free late allowance cannot be negative")
    # Payroll / Production Payroll tabs: a value outside its range (or too big for its column, which used to be a
    # 500) is refused with a message. A value equal to the stored one always passes -see _payroll_range_problem.
    range_problem = _payroll_range_problem(data, ps, settings_for(request))
    if range_problem:
        return _error(range_problem)
    prod_cycle_changes = []
    first_week_audit = []
    if "prodCycles" in data:
        # The pay period SCHEDULE (week start, first period start) is one company-wide answer (2026-12-03,
        # production_schedule.py): a branch login keeps only its own late rules, per cycle and key.
        if isinstance(ps, _SettingsOverlay) and _touches_prod_schedule(data["prodCycles"]):
            return Response(
                {
                    "error": "company_wide_rule",
                    "message": (
                        "The production pay periods (week start and first period start) are one schedule for the whole "
                        "company. Ask an administrator to change them."
                    ),
                    "fields": ["prodCycles"],
                },
                status=403,
            )
        # Only the cycles and keys that were sent change: saving Weekly never touches BiWeekly or Monthly.
        before_cycles = ps.prod_cycles
        merged_cycles, cycles_problem = merge_prod_cycles(before_cycles, data["prodCycles"])
        if cycles_problem:
            return _error(cycles_problem)
        if not isinstance(ps, _SettingsOverlay):
            # a changed period rule applies from the day after the cycle's last finalized / paid day (a dated history,
            # the changeover period first); a first period start inside a finalized period is refused
            from .production_schedule_actions import apply_settings_change

            merged_cycles, prod_cycle_changes, cycles_problem = apply_settings_change(
                before_cycles, merged_cycles, data["prodCycles"], ps=ps
            )
            if cycles_problem:
                return _error(cycles_problem)
            # (2026-12-04) BiWeekly / Monthly first week: a weekly period start after the last finalized window
            from .production_consolidation import first_week_changes

            first_week_audit, cycles_problem = first_week_changes(ps, before_cycles, merged_cycles, data["prodCycles"])
            if cycles_problem:
                return _error(cycles_problem)
        ps.prod_cycles = merged_cycles or None
    if "lateDeductionSlabs" in data and isinstance(data["lateDeductionSlabs"], list):
        # Sanitize before storing -these rows drive real salary deductions,
        # so a malformed row must be rejected at the door rather than silently
        # skipped every payroll run afterwards. Non-negative values only,
        # de-duplicated by threshold, stored in ascending order.
        slabs, slab_problem = _clean_late_slab_rows(data["lateDeductionSlabs"], "late")
        if slab_problem:
            return _error(slab_problem)
        ps.late_deduction_slabs = slabs
    # Permission Deduction Slabs (staff, company-wide): the table, the free allowance (range-checked above) and the switch,
    # judged together, before anything is saved.
    if "permissionDeductionSlabs" in data:
        slabs, slab_problem = clean_permission_slabs(data["permissionDeductionSlabs"])
        if slab_problem:
            return _error(slab_problem)
        ps.permission_deduction_slabs = slabs
    if "permissionPricingEnabled" in data:
        if not isinstance(data["permissionPricingEnabled"], bool):
            return _error("Permission pricing must be true (on) or false (off).")
        ps.permission_pricing_enabled = data["permissionPricingEnabled"]
    if (
        ("permissionPricingEnabled" in data or "permissionDeductionSlabs" in data)
        and ps.permission_pricing_enabled
        and not (ps.permission_deduction_slabs or [])
    ):
        return _error(PERMISSION_SLABS_NEEDED)
    if "morningLateInEnabled" in data:
        ps.morning_late_in_enabled = bool(data["morningLateInEnabled"])
    if "eveningEarlyOutEnabled" in data:
        ps.evening_early_out_enabled = bool(data["eveningEarlyOutEnabled"])
    if "prodLateDetectionEnabled" in data:
        ps.prod_late_detection_enabled = bool(data["prodLateDetectionEnabled"])
    if "prodLateDeductionSlabs" in data and isinstance(data["prodLateDeductionSlabs"], list):
        # Same sanitize/sort/dedupe rules as lateDeductionSlabs above -this
        # pool's rows drive real production payroll deductions too.
        slabs, slab_problem = _clean_late_slab_rows(data["prodLateDeductionSlabs"], "Production Late")
        if slab_problem:
            return _error(slab_problem)
        ps.prod_late_deduction_slabs = slabs
    if "otDetectionEnabled" in data:
        ps.ot_detection_enabled = bool(data["otDetectionEnabled"])
    if "compensationFeatureEnabled" in data:
        ps.compensation_feature_enabled = bool(data["compensationFeatureEnabled"])
    if "backupDirectory" in data:
        ps.backup_directory = str(data["backupDirectory"] or "")
    for column, value in contact_updates.items():
        setattr(ps, column, value)

    # Same assignments above ran against either a real row or an overlay;
    # only the write differs. The overlay refuses .save() on purpose, so a
    # non-admin's edit can never fall through to the shared row.
    if isinstance(ps, _SettingsOverlay):
        kept = persist_overlay(ps)
        log_action(
            request, "update", "settings",
            description=f"Personal settings updated ({len(kept)} field(s) overridden)",
        )
    else:
        ps.save()
        log_action(request, "update", "settings", description="Universal settings updated")
    if next_morning_change:
        old, new = next_morning_change
        log_action(
            request, "update", "settings",
            description="Staff next-morning cut-off changed (Settings > Attendance > Staff)",
            old_values=old, new_values=new,
        )
    if first_week_audit:
        # one line per BiWeekly / Monthly first week changed (2026-12-04, production_consolidation.py)
        from .production_consolidation import first_week_change_text

        for change in first_week_audit:
            log_action(
                request, "update", "settings",
                description=first_week_change_text(change),
                old_values={"cycle": change["cycle"], **change["old"]},
                new_values={"cycle": change["cycle"], **change["new"], "frontier": change.get("frontier")},
            )
    if prod_cycle_changes:
        # one line per cycle whose pay period rule changed: the old and the new rule, and from which day (2026-12-03)
        from .production_schedule_actions import change_text

        for change in prod_cycle_changes:
            log_action(
                request, "update", "settings",
                description=change_text(change),
                old_values={"cycle": change["cycle"], **change["old"]},
                new_values={
                    "cycle": change["cycle"], **change["new"],
                    "effectiveFrom": change["effectiveFrom"], "frontier": change["frontier"],
                    "firstPeriod": change["firstPeriod"],
                },
            )

    return Response(_ps_response(ps))


def _touches_prod_schedule(patch) -> bool:
    """Does a prodCycles save carry a period-rule key (week start / first period start)?"""
    from .production_cycles import SCHEDULE_KEYS

    return isinstance(patch, dict) and any(
        isinstance(values, dict) and any(k in SCHEDULE_KEYS for k in values) for values in patch.values()
    )


# ─────────────────────────────────────────────────────────────────────────────
#  Staff next-morning cut-off (Settings > Attendance > Staff; shift_engine.staff_next_morning_applies)
# ─────────────────────────────────────────────────────────────────────────────

STAFF_NEXT_MORNING_CUTOFF_MIN = 1  # 00:01
STAFF_NEXT_MORNING_CUTOFF_MAX = 12 * 60  # 12:00


def _cutoff_text(cutoff) -> str:
    return cutoff.strftime("%H:%M") if hasattr(cutoff, "strftime") else str(cutoff or "06:00")[:5]


def _staff_next_morning_json(ps) -> dict:
    from .settings_history import as_json

    cutoff = ps.staff_next_morning_cutoff
    from_date = ps.staff_next_morning_from
    return {
        "staffNextMorningEnabled": bool(ps.staff_next_morning_enabled),
        "staffNextMorningCutoff": _cutoff_text(cutoff),
        "staffNextMorningFrom": from_date.isoformat() if hasattr(from_date, "isoformat") else (from_date or None),
        # read-only: when the rule was switched on / off and which cut-off was in force (a day follows the entry in
        # force on it, so a change never re-judges an earlier day; review 2026-11-19). Empty = never changed.
        "staffNextMorningHistory": [
            {"from": e.get("from"), "enabled": bool(e.get("enabled")), "cutoff": _cutoff_text(e.get("cutoff"))}
            for e in as_json(getattr(ps, "staff_next_morning_history", None) or [])
        ],
    }


def _apply_staff_next_morning(data, ps):
    """Validate and set the three staff next-morning keys of a PUT. Returns ((old, new) audit values | None, problem
    sentence | None); nothing is saved here. Rules: the switch is true / false; the cut-off is "HH:MM" between 00:01 and
    12:00; the from-date only moves FORWARD (never earlier than the saved one, never cleared once set, and a changed one
    never before today, IST), so no day already judged by either rule changes.

    Dated history (staff_next_morning_history, review 2026-11-19): switching the rule on / off or changing the cut-off
    appends an entry dated TODAY (IST) - or the from-date when that is still ahead - replacing any entry dated on or after
    it, so every earlier day keeps the rule and the cut-off it was judged by, however often
    it is recomputed (the switch and the cut-off used to re-judge every day already decided). Moving the from-date forward
    moves the history's start there. A history never recorded before is first seeded with the rule as it was."""
    from datetime import time as time_type

    from .clock import ist_today

    keys = ("staffNextMorningEnabled", "staffNextMorningCutoff", "staffNextMorningFrom")
    if not any(k in data for k in keys):
        return None, None
    from .settings_history import appended, moved_start

    before = _staff_next_morning_json(ps)
    saved_from = ps.staff_next_morning_from
    if isinstance(saved_from, str):
        saved_from = date.fromisoformat(saved_from[:10])
    history = list(getattr(ps, "staff_next_morning_history", None) or [])
    if not history:  # the rule as it was until now, from its own start
        history = [
            {
                "from": saved_from.isoformat() if saved_from else None,
                "enabled": bool(ps.staff_next_morning_enabled),
                "cutoff": before["staffNextMorningCutoff"],
            }
        ]
    if "staffNextMorningEnabled" in data:
        if not isinstance(data["staffNextMorningEnabled"], bool):
            return None, "The next-morning cut-off switch must be true (on) or false (off)."
        ps.staff_next_morning_enabled = data["staffNextMorningEnabled"]
    if "staffNextMorningCutoff" in data:
        match = re.fullmatch(r"(\d{1,2}):(\d{2})", str(data["staffNextMorningCutoff"] or "").strip())
        minutes = int(match.group(1)) * 60 + int(match.group(2)) if match and int(match.group(2)) < 60 else None
        if minutes is None or not STAFF_NEXT_MORNING_CUTOFF_MIN <= minutes <= STAFF_NEXT_MORNING_CUTOFF_MAX:
            return None, "The next-morning cut-off must be a time between 00:01 and 12:00 (HH:MM)."
        ps.staff_next_morning_cutoff = time_type(minutes // 60, minutes % 60)
    if "staffNextMorningFrom" in data:
        raw = data["staffNextMorningFrom"]
        if raw in (None, ""):
            if saved_from is not None:
                return None, (
                    "The next-morning cut-off start date cannot be cleared: that would change days already judged by the "
                    "old rule. Choose a later date instead."
                )
            new_from = None
        else:
            try:
                new_from = date.fromisoformat(str(raw)[:10])
            except ValueError:
                return None, "The next-morning cut-off start date must be a date (YYYY-MM-DD)."
            if saved_from is not None and new_from < saved_from:
                return None, (
                    f"The next-morning cut-off start date can only move forward: it is {saved_from.isoformat()}, so "
                    "choose that day or a later one (earlier days keep the rule they were judged by)."
                )
            today = ist_today()
            if new_from != saved_from and new_from < today:
                # a past start would re-judge days the rule (or the old one) has already judged
                return None, (
                    f"The next-morning cut-off start date cannot be in the past: choose today ({today.isoformat()}) "
                    "or a later day (days already judged keep the rule they were judged by)."
                )
        ps.staff_next_morning_from = new_from
    after = _staff_next_morning_json(ps)
    changed = [k for k in keys if before[k] != after[k]]
    if not changed:
        return None, None
    if "staffNextMorningEnabled" in changed or "staffNextMorningCutoff" in changed:
        # from today on (IST), or from the rule's own start when that is still ahead (an entry dated today would start
        # the rule before its from-date); the days already judged keep the entry in force on them, and appended() drops
        # any entry dated on or after it (a future start's entry would otherwise bring the old values back from its date)
        start = ist_today()
        rule_from = ps.staff_next_morning_from
        if isinstance(rule_from, str):
            rule_from = date.fromisoformat(rule_from[:10])
        if rule_from is not None and rule_from > start:
            start = rule_from
        history = appended(
            history,
            {"enabled": bool(ps.staff_next_morning_enabled), "cutoff": after["staffNextMorningCutoff"]},
            start,
        )
    if "staffNextMorningFrom" in changed and ps.staff_next_morning_from is not None:
        history = moved_start(history, ps.staff_next_morning_from)
    ps.staff_next_morning_history = history
    return ({k: before[k] for k in changed}, {k: after[k] for k in changed}), None


# ─────────────────────────────────────────────────────────────────────────────
#  Payroll / Production Payroll settings: range checks (payroll_settings_view)
# ─────────────────────────────────────────────────────────────────────────────

_PERCENT = (Decimal("0"), Decimal("100"), 2)  # DECIMAL(5,2) columns: 1000 or more used to be a database error
_AMOUNT = (Decimal("0"), Decimal("99999999.99"), 2)  # DECIMAL(10,2) columns

# Request key -> (model attribute, (lowest, highest, decimal places), what the message calls it)
_PAYROLL_NUMBER_RANGES: dict[str, tuple[str, tuple[Decimal, Decimal, int], str]] = {
    "basicPercent": ("basic_percent", _PERCENT, "Basic %"),
    "hraPercent": ("hra_percent", _PERCENT, "HRA %"),
    "permissionFreeAllowance": (
        "permission_free_allowance", (Decimal("0"), Decimal("999"), 0), "Permission free allowance",
    ),
    "defaultSalaryPerShift": (
        "default_salary_per_shift", (Decimal("0"), Decimal("999999.99"), 2), "Default salary per shift",
    ),
    "bonusFyStartMonth": ("bonus_fy_start_month", (Decimal("1"), Decimal("12"), 0), "Financial year start month"),
    "payDay": ("pay_day", (Decimal("1"), Decimal("28"), 0), "Salary pay day"),
    "otThresholdMinutes": ("ot_threshold_minutes", (Decimal("0"), Decimal("1440"), 0), "OT threshold (minutes)"),
    "prodPeriodCustomDays": ("prod_period_custom_days", (Decimal("1"), Decimal("366"), 0), "Custom Days"),
    "prodLateFreeAllowance": (
        "prod_late_free_allowance", (Decimal("0"), Decimal("366"), 0), "Production free late allowance",
    ),
}

# Request key -> (model attribute, accepted values, what the message calls it). Payroll and the period maths only
# know these values: anything else used to be stored and then fail (a 500 or a 400) where it was used.
_PAYROLL_CHOICES: dict[str, tuple[str, tuple, str]] = {
    "otCompensationType": ("ot_compensation_type", ("pay", "relaxation"), "OT compensation type"),
    "prodPeriodFrequency": (
        "prod_period_frequency", ("weekly", "2weeks", "3weeks", "monthly"), "Production pay period frequency",
    ),
    "prodPeriodStyle": (
        "prod_period_style", ("calendar_month", "weekday_anchored", "custom_recurring"), "Production period style",
    ),
    "prodPeriodWeekdayAnchor": ("prod_period_weekday_anchor", (None, "", "mon_sat", "sun_sat"), "Weekday anchor"),
    "prodAttendanceMode": ("prod_attendance_mode", ("strict", "simple"), "Production attendance mode"),
}


def _settings_decimal(value) -> Decimal | None:
    """A JSON value as a Decimal the way payroll reads it (blank -> 0), or None when it is not a plain number."""
    if value is None or value == "":
        return Decimal("0")
    if isinstance(value, bool) or not isinstance(value, (int, float, str, Decimal)):
        return None
    try:
        return Decimal(str(value).strip())
    except ArithmeticError:
        return None


def _range_message(label: str, low: Decimal, high: Decimal, places: int) -> str:
    if places == 0:
        return f"{label} must be a whole number from {low} to {high}."
    return f"{label} must be between {low} and {high}, with at most {places} decimals."


def _in_range(number: Decimal, low: Decimal, high: Decimal, places: int) -> bool:
    return (
        number.is_finite()
        and low <= number <= high
        and number == number.quantize(Decimal(1).scaleb(-places))
    )


def _payroll_range_problem(data, ps, stored) -> str | None:
    """Why a Payroll / Production Payroll value of this save cannot be stored, or None.

    Only keys that were sent are judged, after the casts in payroll_settings_view (`ps` holds the new values, `stored`
    the ones saved before this request). A value equal to the stored one always passes, so a section saved again
    unchanged is never refused because an older page once stored something outside today's ranges.
    """
    for key, (attr, (low, high, places), label) in _PAYROLL_NUMBER_RANGES.items():
        value = getattr(ps, attr)
        if key not in data or value is None:
            continue
        raw = data[key]
        # int() quietly turns 5.5 into 5 and True into 1: those were never what was typed.
        if isinstance(raw, bool) or (places == 0 and isinstance(raw, float) and not raw.is_integer()):
            return _range_message(label, low, high, places)
        number = Decimal(value)
        # Finite first: comparing a NaN Decimal raises, which would be a 500 again.
        if number.is_finite() and value == getattr(stored, attr, None):
            continue
        if not _in_range(number, low, high, places):
            return _range_message(label, low, high, places)

    for key, (attr, choices, label) in _PAYROLL_CHOICES.items():
        if key not in data:
            continue
        value = getattr(ps, attr)
        if value != getattr(stored, attr, None) and value not in choices:
            names = ", ".join(c for c in choices if c)
            return f"{label} must be one of: {names}."

    style, frequency = ps.prod_period_style, ps.prod_period_frequency
    if (
        ("prodPeriodStyle" in data or "prodPeriodFrequency" in data)
        and (style, frequency) == ("weekday_anchored", "monthly")
        and (style, frequency) != (stored.prod_period_style, stored.prod_period_frequency)
    ):
        return "Monthly frequency cannot be used with Weekday Anchored periods: choose Weekly, 2 Weeks or 3 Weeks."

    slabs = data.get("prodLateDeductionSlabs")
    if isinstance(slabs, list):
        for row in slabs:
            shifts = _settings_decimal(row.get("deductionShifts")) if isinstance(row, dict) else None
            if shifts is not None and not shifts.is_finite():
                return "Production Late slab values must be finite numbers"
    return None


# ─────────────────────────────────────────────────────────────────────────────
#  Legacy: process_punch_sessions kept for backward compatibility
# ─────────────────────────────────────────────────────────────────────────────

@api_view(["POST"])
@require_hr
def process_punch_sessions(request: Request) -> Response:
    """Legacy endpoint. The new engine handles this automatically during payroll generation."""
    return Response({
        "message": "Session processing is now handled automatically by the payroll engine. "
                   "Use POST /api/payroll/generate with runType='biweekly' to generate production payroll.",
    })
