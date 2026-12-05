"""Missed Payroll figures: what the REGULAR payroll engine would write for one employee, without writing it.

Staff: payroll_views._generate_staff_payroll for the month. Production: payroll_views._generate_production_payroll for the
days of the month that no payroll pays yet (production_coverage.py), or - for a parked new joiner - for the parked row's
own period. Each runs inside a transaction that is always rolled back (as the Staff Payroll's skip check does), so the
figures are exactly the regular payroll's - attendance, OT, Excess, PF / ESI / TDS, late pricing, advance instalments -
and nothing is saved: not the payroll, not the slip, not the advance repayments, not the day records it works out.

`figures` keeps the Payroll and SalarySlip values the engine produced; Done (write()) writes exactly those values into the
month's rows, marks the advance repayments they deducted as processed (once) and stamps the row source "missed_payroll".
Staff Emergency Term Loan EMIs (2026-12-05): the engine already deducts them (SalarySlip.emergency_loan_deduction, the
breakdown's emergencyTermLoan / emergencyLoanDetails; rolled back with everything else), so they ride in the figures like
the advance; Done counts them repaid (emergency_loan.service.mark_processed, once: an EMI the regular payroll already
counted is skipped).
"""

from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta
from decimal import Decimal

from django.db import models, transaction
from django.utils import timezone

from .. import production_coverage as coverage
from .. import production_pay_split as pay_split
from ..clock import ist_today
from ..models import Employee, MissedPayroll, Payroll, SalarySlip

KIND_STAFF = MissedPayroll.KIND_STAFF
KIND_PRODUCTION = MissedPayroll.KIND_PRODUCTION
MONTHS = (
    "",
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

PAYROLL_FIELDS = (
    "salary_mode",
    "month",
    "year",
    "week_number",
    "total_working_days",
    "present_days",
    "absent_days",
    "completed_sessions",
    "ot_hours",
    "ot_amount",
    "base_salary",
    "gross_salary",
    "deductions",
    "tds_deduction",
    "tds_percent",
    "bonus",
    "tiffin_allowance",
    "final_salary",
    "notes",
    "period_start",
    "period_end",
    "pay_cycle",
    "paid_ranges",
)
SLIP_FIELDS = (
    "month",
    "year",
    "week_number",
    "slip_number",
    "basic",
    "hra",
    "allowances",
    "incentives",
    "bonuses",
    "ot_amount",
    "gross_salary",
    "pf_deduction",
    "esi_deduction",
    "tds_deduction",
    "tds_percent",
    "advance_deduction",
    "emergency_loan_deduction",
    "other_deductions",
    "total_deductions",
    "net_salary",
    "working_days",
    "present_days",
    "absent_days",
    "paid_leave_days",
    "unpaid_leave_days",
    "late_days",
    "completed_sessions",
    "breakdown_details",
    "period_start",
    "period_end",
    "pay_cycle",
)


class Refused(Exception):
    """The employee's missed payroll cannot be worked out / written: the message says why, in plain words."""


class _Rollback(Exception):
    pass


def label(month: int, year: int) -> str:
    return f"{MONTHS[month]} {year}"


def month_bounds(month: int, year: int) -> tuple[date, date]:
    return date(year, month, 1), date(year, month, calendar.monthrange(year, month)[1])


def month_ended(month: int, year: int, today: date | None = None) -> bool:
    """A production month can be paid from the day after its last day (a night shift of the last day ends then)."""
    return month_bounds(month, year)[1] < (today or ist_today())


def month_started(month: int, year: int, today: date | None = None) -> bool:
    return month_bounds(month, year)[0] <= (today or ist_today())


def production_cycle(emp: Employee) -> str:
    """The cycle a missed production row is stamped with: the worker's own, Monthly when they have none (its late rules
    and its PF / ESI month equivalent)."""
    return emp.production_pay_cycle or "monthly"


# ─────────────────────────────────────────────────────────────────────────────
#  Values in and out of JSON
# ─────────────────────────────────────────────────────────────────────────────


def _dump(obj, fields) -> dict:
    out = {}
    for name in fields:
        value = getattr(obj, name)
        if isinstance(value, Decimal):
            value = str(value)
        elif isinstance(value, (date, datetime)):
            value = value.isoformat()
        out[name] = value
    return out


def restore(model, values: dict) -> dict:
    """Saved values back to what the model's fields hold (dates, Decimals)."""
    out = {}
    for name, value in (values or {}).items():
        f = model._meta.get_field(name)
        if value is not None and not isinstance(f, models.JSONField):
            value = f.to_python(value)
        out[name] = value
    return out


def advance_details(slip_values: dict) -> list[dict]:
    bd = (slip_values or {}).get("breakdown_details") or {}
    return list(((bd.get("deductions") or {}).get("advanceDetails")) or [])


def _capture(payroll: Payroll, slip: SalarySlip, kind: str) -> dict:
    p = _dump(payroll, PAYROLL_FIELDS)
    s = _dump(slip, SLIP_FIELDS)
    extra = Decimal(str(payroll.ot_amount or 0)) if kind == KIND_STAFF else Decimal("0")
    # a production row's Tiffin Allowance (production_tiffin.py) is earned pay too: E salary = NET + deductions holds
    extra += Decimal(str(getattr(payroll, "tiffin_allowance", 0) or 0)) if kind != KIND_STAFF else Decimal("0")
    return {
        "kind": kind,
        "payroll": p,
        "slip": s,
        "advanceDetails": advance_details(s),
        # E salary as the Salary Statement prints it: gross + OT (staff) + Excess / bonus
        "gross": str(Decimal(str(payroll.gross_salary)) + extra + Decimal(str(payroll.bonus or 0))),
        "deductions": str(payroll.deductions),
        "net": str(payroll.final_salary),
    }


def amounts(figures: dict) -> tuple[Decimal, Decimal, Decimal]:
    return (
        Decimal(str(figures.get("gross") or 0)),
        Decimal(str(figures.get("deductions") or 0)),
        Decimal(str(figures.get("net") or 0)),
    )


# ─────────────────────────────────────────────────────────────────────────────
#  The rows the regular payroll already has
# ─────────────────────────────────────────────────────────────────────────────


def staff_row(employee_id: int, month: int, year: int) -> Payroll | None:
    """The employee's staff payroll of the month, if the regular payroll made one (held, parked or in the payroll)."""
    return (
        Payroll.objects.filter(
            employee_id=employee_id,
            salary_mode=Payroll.SALARY_MODE_MONTHLY,
            month=month,
            year=year,
            week_number=None,
            period_start__isnull=True,
        )
        .order_by("id")
        .first()
    )


def _held_or_parked(employee_ids, month: int, year: int) -> dict[int, tuple[list[Payroll], list[Payroll]]]:
    """employee id -> (rows of FINALIZED periods, rows of periods not finalized yet): their held or parked production rows
    (not paid, not released, not this page's own) whose period ends in the month (the month a production row belongs
    to), oldest first."""
    from ..production_period_workflow import is_locked, row_cycle

    out: dict[int, tuple[list[Payroll], list[Payroll]]] = {}
    closed: dict[tuple, bool] = {}
    rows = (
        Payroll.objects.select_related("employee")
        .filter(
            employee_id__in=list(employee_ids),
            salary_mode=Payroll.SALARY_MODE_SHIFT,
            period_start__isnull=False,
            month=month,
            year=year,
            released_from__isnull=True,
        )
        .filter(models.Q(on_hold=True) | models.Q(new_joiner_parked=True))
        .exclude(payment_status=Payroll.PAYMENT_PAID)
        .exclude(source=Payroll.SOURCE_MISSED_PAYROLL)
        .order_by("period_start", "id")
    )
    for p in rows:
        key = (row_cycle(p), p.period_start, p.period_end)
        if key not in closed:
            closed[key] = is_locked(*key)
        final, waiting = out.setdefault(p.employee_id, ([], []))
        (final if closed[key] else waiting).append(p)
    return out


def rows_to_replace(employee_ids, month: int, year: int) -> dict[int, list[Payroll]]:
    """employee id -> the held / parked production rows of FINALIZED periods ending in the month (owner 2026-12-03): the
    rows a production entry of the month works out again (each for its own period) and replaces on Done."""
    return {k: v[0] for k, v in _held_or_parked(employee_ids, month, year).items() if v[0]}


def rows_waiting(employee_ids, month: int, year: int) -> dict[int, list[Payroll]]:
    """employee id -> their held / parked rows of the month in periods NOT finalized yet (they belong to that period's own
    Hold / New Joiners page; the month is paid here only once they are finalized too)."""
    return {k: v[1] for k, v in _held_or_parked(employee_ids, month, year).items() if v[1]}


def parked_rows(employee_ids, month: int, year: int) -> dict[int, Payroll]:
    """employee id -> their first row to replace (rows_to_replace; the name of 2026-11-23)."""
    return {k: v[0] for k, v in rows_to_replace(employee_ids, month, year).items()}


def hold_problem(rows: list[Payroll], entry: MissedPayroll | None) -> str | None:
    """A held salary is paid here only once HR MOVED the worker here (from a finalized period's Hold page): never on its
    own (owner 2026-12-03: "held until Unhold"; a finalized period's held people can only be moved to Missed Payroll)."""
    from ..production_period_workflow import period_label, row_cycle

    held = [r for r in rows if r.on_hold]
    if not held or (entry is not None and entry.moved_at is not None):
        return None
    r = held[0]
    return (
        f"On Hold in {period_label(row_cycle(r) or '', r.period_start, r.period_end)} (finalized): move them here from "
        "that period's Hold page first."
    )


def month_problem(emp: Employee, month: int, year: int, waiting: list[Payroll] | None = None) -> str | None:
    """Why a worker's production month cannot be generated or finalized here yet (None: it can). One entry pays the whole
    month (one per worker and calendar month), so it must not be finalized while a salary of the month that only this page
    can pay could still appear: a held / parked row of the month in a period that is not finalized yet, or - for a worker
    on hold (until Unhold) - a period of their cycle ending in the month that is not finalized yet."""
    from ..models import StaffPayrollStanding
    from ..production_period import resolve_cycle_period
    from ..production_period_workflow import cycle_label, held_in_period, is_locked, period_label, row_cycle
    from ..user_settings import settings_for_employee

    rows = waiting if waiting is not None else rows_waiting([emp.id], month, year).get(emp.id, [])
    name = label(month, year)
    if rows:
        r = rows[0]
        where = "on Hold" if r.on_hold else "in New Joiners"
        return (
            f"{period_label(row_cycle(r) or '', r.period_start, r.period_end)} still has this worker {where} and is not "
            f"finalized: finalize it (or Unhold / Add them there) first, so {name} is paid here in one go."
        )
    # every production worker is generated week by week since 2026-12-04 (production_consolidation.py): a held worker's
    # month waits for the WEEKS ending in it, whatever their category (a worker with none is not held anywhere)
    cycle = "weekly" if emp.production_pay_cycle else None
    first, last = month_bounds(month, year)
    standing = StaffPayrollStanding.objects.filter(employee_id=emp.id).first()
    if not cycle or not held_in_period(standing, first, last):
        return None
    try:
        ps = settings_for_employee(emp)
        day = first
        for _ in range(40):
            if day > last:
                break
            start, end = resolve_cycle_period(day, ps, cycle)
            if first <= end <= last and held_in_period(standing, start, end) and not is_locked(cycle, start, end):
                return (
                    f"{period_label(cycle, start, end)} is not finalized yet: a held worker's {name} is paid here once "
                    f"every {cycle_label(cycle)} period ending in {name} is finalized."
                )
            day = end + timedelta(days=1)
    except Exception:  # the schedule could not be read: nothing to add to what the rows say
        return None
    return None


def unpaid_ranges(spans, month: int, year: int, today: date | None = None) -> list[tuple[date, date]]:
    """The days of the month (up to yesterday) no payroll row pays: a final row, a draft or a staff month all count, so
    Missed Payroll never pays a day the Production Payroll has worked out."""
    first, last = month_bounds(month, year)
    last = min(last, (today or ist_today()) - timedelta(days=1))
    if last < first:
        return []
    return coverage.subtract((first, last), [(s.start, s.end) for s in spans])


def ranges_json(ranges) -> list[list[str]]:
    return [[a.isoformat(), b.isoformat()] for a, b in ranges]


def ranges_from_json(raw) -> list[tuple[date, date]]:
    return [(date.fromisoformat(a), date.fromisoformat(b)) for a, b in raw or []]


# ─────────────────────────────────────────────────────────────────────────────
#  Working it out (always rolled back)
# ─────────────────────────────────────────────────────────────────────────────


def _dry_run(fn) -> dict:
    from ..payroll_views import PayrollSkip

    captured: dict = {}
    try:
        with transaction.atomic():
            captured = fn()
            raise _Rollback()
    except _Rollback:
        return captured
    except PayrollSkip as exc:
        raise Refused(str(exc)) from None
    except Refused:
        raise
    except Exception as exc:  # the engine's own failure, said as it is
        raise Refused(f"The payroll could not be worked out: {exc}") from None


def _check_row(row: Payroll | None) -> None:
    if row is None:
        return
    if row.source == Payroll.SOURCE_MISSED_PAYROLL:
        raise Refused("Already added to the month's payroll from this page (Done).")
    if row.payment_status == Payroll.PAYMENT_PAID:
        raise Refused("This salary is already marked Paid: a paid salary is never worked out again.")
    if row.released_from:
        raise Refused("Already released and paid separately on the Staff Payroll page.")


def regular_pays(row: Payroll | None, emp: Employee) -> bool:
    """Is this staff row in the month's regular payroll (This Month: an active employee's row, not held, not a parked new
    joiner, not released, not this page's own)? Then the Missed Payroll page must not pay the month again."""
    return (
        row is not None
        and row.source != Payroll.SOURCE_MISSED_PAYROLL
        and not row.on_hold
        and not row.new_joiner_parked
        and not row.released_from
        and (emp.status or "active").lower() == "active"
    )


def staff_row_problem(row: Payroll | None, emp: Employee) -> str | None:
    """Why a staff employee's month may not be generated or finalized on the Missed Payroll page (2026-12-03: duplicate
    salaries are never possible): someone already pays it - this page (Done), the regular payroll (This Month, Mark as
    Paid) or Release & pay. None = nobody does."""
    if row is None:
        return None
    if row.source == Payroll.SOURCE_MISSED_PAYROLL:
        return "Already finalized on the Missed Payroll page."
    if row.payment_status == Payroll.PAYMENT_PAID:
        return "Already paid for this month by the regular payroll: a paid salary is never paid again."
    if row.released_from:
        return "Already released and paid separately on the Staff Payroll page."
    if regular_pays(row, emp):
        return "In This Month now: the regular payroll pays this employee. Remove them from Missed Payroll."
    return None


def compute_staff(emp: Employee, month: int, year: int) -> dict:
    """The staff month as the Staff Payroll would work it out now. `replaces`: the held / parked (or, for someone made
    inactive, the earlier) row of the month this one will replace on Done."""
    from ..payroll_views import _generate_staff_payroll

    if not month_started(month, year):
        raise Refused(f"{label(month, year)} has not started yet.")
    existing = staff_row(emp.id, month, year)
    _check_row(existing)

    def run():
        result = _generate_staff_payroll(emp, month, year, allow_locked=True)
        return _capture(result["payroll"], result["slip"], KIND_STAFF)

    figures = _dry_run(run)
    figures["replaces"] = existing.id if existing is not None else None
    first, last = month_bounds(month, year)
    figures["payRanges"] = ranges_json([(first, last)])
    return figures


def compute_production(
    emp: Employee, month: int, year: int, parked: Payroll | None = None, spans=None, replace=None
) -> dict:
    """Production (owner 2026-12-03): every held / parked row of a FINALIZED period ending in the month (`replace`, or the
    one `parked` row of the older callers) worked out again for its own period, as the Production Payroll would now; plus
    the days of the month no payroll pays yet, as one row for the whole month. One entry per worker and month pays all of
    them: several parts are worked out in ONE rolled-back run (an advance instalment is taken once) and kept in
    figures["parts"]; the top-level payroll / slip are then their sums (what the statement and the page show). A single
    part keeps exactly the shape of 2026-11-23. Refused while the month is not complete for this page (month_problem)."""
    from ..payroll_views import _generate_production_payroll

    if not month_ended(month, year):
        raise Refused(f"{label(month, year)} has not ended yet: production pay is worked out once the month is over.")
    problem = month_problem(emp, month, year)
    if problem:
        raise Refused(problem)
    spans = spans if spans is not None else coverage.spans_for_employee(emp.id)
    rows = list(replace) if replace is not None else ([parked] if parked is not None else [])
    plans = []  # (replaced row or None, start, end, cycle, pay_ranges, pay_json)
    for row in rows:
        _check_row(row)
        cycle = row.pay_cycle or production_cycle(emp)
        plan = coverage.plan_period(spans, row.period_start, row.period_end, cycle)
        if plan.refused:
            raise Refused(plan.refusal_reason())
        plans.append((row, row.period_start, row.period_end, cycle, plan, ranges_json(plan.paid_ranges)))
    first, last = month_bounds(month, year)
    ranges = unpaid_ranges(spans, month, year)
    if ranges:
        if Payroll.objects.filter(employee=emp, period_start=first, period_end=last).exists():
            if not rows:
                raise Refused(f"A payroll for exactly {label(month, year)} already exists for this worker.")
        else:
            plans.append((None, first, last, production_cycle(emp), ranges, ranges_json(ranges)))
    if not plans:
        raise Refused(f"Every day of {label(month, year)} is already in a payroll.")

    def run():
        parts = []
        for row, start, end, cycle, pay_ranges, pay_json in plans:
            result = _generate_production_payroll(
                emp, start, end, pay_cycle=cycle, pay_ranges=pay_ranges, allow_locked=True
            )
            part = _capture(result["payroll"], result["slip"], KIND_PRODUCTION)
            part["replaces"] = row.id if row is not None else None
            part["payRanges"] = pay_json
            parts.append(part)
        return parts

    parts = _dry_run(run)
    return parts[0] if len(parts) == 1 else combine_parts(parts)


_PAYROLL_SUMS = (
    "total_working_days",
    "present_days",
    "absent_days",
    "completed_sessions",
    "ot_hours",
    "ot_amount",
    "base_salary",
    "gross_salary",
    "deductions",
    "tds_deduction",
    "bonus",
    "tiffin_allowance",
    "final_salary",
)
_SLIP_SUMS = (
    "basic",
    "hra",
    "allowances",
    "incentives",
    "bonuses",
    "ot_amount",
    "gross_salary",
    "pf_deduction",
    "esi_deduction",
    "tds_deduction",
    "advance_deduction",
    "emergency_loan_deduction",
    "other_deductions",
    "total_deductions",
    "net_salary",
    "working_days",
    "present_days",
    "absent_days",
    "paid_leave_days",
    "unpaid_leave_days",
    "late_days",
    "completed_sessions",
)


def _add(values):
    """The sum of dumped values (ints stay ints; Decimal strings stay Decimal strings; None counts as nothing)."""
    present = [v for v in values if v is not None]
    if not present:
        return None
    if all(isinstance(v, int) and not isinstance(v, bool) for v in present):
        return sum(present)
    return str(sum((Decimal(str(v)) for v in present), Decimal("0")))


def _merge_breakdowns(bds: list[dict]) -> dict:
    """One breakdown for the statement row of several parts: the days of all of them, their totals added up."""
    first = dict(bds[0] or {})
    out = dict(first)
    out["days"] = sorted((d for bd in bds for d in (bd or {}).get("days") or []), key=lambda d: d.get("date") or "")
    for key in ("periodStart", "dateFrom"):
        found = [bd.get(key) for bd in bds if bd and bd.get(key)]
        if found:
            out[key] = min(found)
    for key in ("periodEnd", "dateTo"):
        found = [bd.get(key) for bd in bds if bd and bd.get(key)]
        if found:
            out[key] = max(found)
    for key in ("payRanges", "alreadyPaid", "catchUp", "replacedDrafts"):
        out[key] = [x for bd in bds for x in (bd or {}).get(key) or []]
    summary = {}
    for k in ("totalDays", "periodDays", "daysWorked", "daysAbsent", "totalShifts"):
        vals = [((bd or {}).get("summary") or {}).get(k) for bd in bds]
        vals = [v for v in vals if v is not None]
        if vals:
            summary[k] = sum(vals)
    out["summary"] = summary
    earnings = dict(first.get("earnings") or {})
    for k in ("totalShifts", "grossSalary"):
        vals = [((bd or {}).get("earnings") or {}).get(k) or 0 for bd in bds]
        earnings[k] = sum(vals)
    # the salary structure (2026-12-05): what the Per-Day Shift Salary and Others parts paid, added up over the parts (a
    # part from before it paid its whole gross as Per-Day Shift Salary); a rate is kept only when every part had it
    split = pay_split.merge(pay_split.split_of(bd) for bd in bds if bd)
    if split is not None:
        out["rateSplit"] = split
        earnings.update(
            shiftSalaryRate=split["shiftSalary"],
            othersRate=split["others"],
            shiftSalaryAmount=split["shiftSalaryAmount"],
            othersAmount=split["othersAmount"],
        )
    out["earnings"] = earnings
    deductions = dict(first.get("deductions") or {})
    for k in ("pf", "esi", "tds", "advances", "total"):
        deductions[k] = sum(((bd or {}).get("deductions") or {}).get(k) or 0 for bd in bds)
    deductions["advanceDetails"] = [
        x for bd in bds for x in (((bd or {}).get("deductions") or {}).get("advanceDetails") or [])
    ]
    out["deductions"] = deductions
    out["netSalary"] = sum((bd or {}).get("netSalary") or 0 for bd in bds)
    out["parts"] = [
        {
            "periodStart": (bd or {}).get("periodStart"),
            "periodEnd": (bd or {}).get("periodEnd"),
            "payCycle": (bd or {}).get("payCycle"),
            "netSalary": (bd or {}).get("netSalary"),
        }
        for bd in bds
    ]
    return out


def combine_parts(parts: list[dict]) -> dict:
    """Several parts of one production entry as one set of figures: the payroll and slip values added up (the period from
    the first part's start to the last part's end, every paid day), the parts kept for Done."""
    payroll = dict(parts[0]["payroll"])
    slip = dict(parts[0]["slip"])
    for f in _PAYROLL_SUMS:
        payroll[f] = _add([p["payroll"].get(f) for p in parts])
    for f in _SLIP_SUMS:
        slip[f] = _add([p["slip"].get(f) for p in parts])
    payroll["period_start"] = min(p["payroll"]["period_start"] for p in parts)
    payroll["period_end"] = max(p["payroll"]["period_end"] for p in parts)
    slip["period_start"], slip["period_end"] = payroll["period_start"], payroll["period_end"]
    days = coverage.merge(r for p in parts for r in ranges_from_json(p.get("payRanges")))
    payroll["paid_ranges"] = coverage.ranges_json(days)
    payroll["notes"] = " | ".join(p["payroll"].get("notes") or "" for p in parts)
    slip["breakdown_details"] = _merge_breakdowns([p["slip"].get("breakdown_details") or {} for p in parts])
    gross = sum((Decimal(str(p.get("gross") or 0)) for p in parts), Decimal("0"))
    deductions = sum((Decimal(str(p.get("deductions") or 0)) for p in parts), Decimal("0"))
    net = sum((Decimal(str(p.get("net") or 0)) for p in parts), Decimal("0"))
    replaced = [p["replaces"] for p in parts if p.get("replaces")]
    return {
        "kind": KIND_PRODUCTION,
        "payroll": payroll,
        "slip": slip,
        "advanceDetails": [x for p in parts for x in p.get("advanceDetails") or []],
        "gross": str(gross),
        "deductions": str(deductions),
        "net": str(net),
        "replaces": replaced[0] if replaced else None,
        "replacesAll": replaced,
        "payRanges": ranges_json(days),
        "parts": parts,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  Done: into the month's payroll
# ─────────────────────────────────────────────────────────────────────────────


def _slip_for(emp: Employee, kind: str, values: dict) -> SalarySlip:
    if kind == KIND_STAFF:
        found = SalarySlip.objects.filter(
            employee=emp, month=values["month"], year=values["year"], week_number=None, period_start__isnull=True
        ).first()
    else:
        found = SalarySlip.objects.filter(
            employee=emp, period_start=values["period_start"], period_end=values["period_end"]
        ).first()
    if found is None:
        found = SalarySlip.objects.filter(slip_number=values["slip_number"]).first()
    return found if found is not None else SalarySlip(employee=emp)


def write(entry: MissedPayroll, actor: str) -> Payroll:
    """Done: the saved figures become the month's Payroll + SalarySlip (a held / parked row is replaced; otherwise a new
    row: never a second row of the month). The row is Cleared, source "missed_payroll": the month's regular lists leave it
    out (staff since 2026-12-03: This Month, its totals, statement, bank file and Mark as Paid - "separate only"; this page
    lists, states and pays it), while the employee apps see the slip. The advance instalments it deducted are marked
    processed. Raises Refused when the month's rows changed since the figures were worked out, or (staff) when anyone else
    pays the month now: the regular payroll (This Month, Mark as Paid) or Release & pay."""
    figures = entry.figures or {}
    if entry.kind == KIND_PRODUCTION:
        return _write_production(entry, figures, actor)
    return _write_part(entry, figures, actor, entry.replaces_id)


def _write_production(entry: MissedPayroll, figures: dict, actor: str) -> Payroll:
    """Done of a production entry (owner 2026-12-03): every part in turn (the caller's transaction makes it all or
    nothing). Refused while the month is not complete for this page, and when the worker's held / parked rows of finalized
    periods of the month are not exactly the ones the figures replace (a period finalized, unlocked or moved since):
    generate it again. Several rows written: their ids go on the entry's figures (payrollIds) for Paid."""
    emp = entry.employee
    parts = figures.get("parts") or [figures]
    problem = month_problem(emp, entry.month, entry.year)
    if problem:
        raise Refused(problem)
    current = rows_to_replace([emp.id], entry.month, entry.year).get(emp.id, [])
    problem = hold_problem(current, entry)
    if problem:
        raise Refused(problem)
    now_rows = {r.id for r in current}
    wanted = {p.get("replaces") for p in parts if p.get("replaces")}
    if now_rows != wanted:
        raise Refused(
            f"This worker's held / New Joiners payrolls of {label(entry.month, entry.year)} changed since the figures were "
            "worked out: generate it again."
        )
    written = [_write_part(entry, part, actor, part.get("replaces")) for part in parts]
    if len(written) > 1:
        entry.figures = {**figures, "payrollIds": [row.id for row in written]}
    return written[0]


def written_payroll_ids(entry: MissedPayroll) -> list[int]:
    """Every payroll row Done wrote for the entry (several for a production entry of several parts)."""
    ids = [int(i) for i in (entry.figures or {}).get("payrollIds") or []]
    if not ids and entry.payroll_id:
        ids = [entry.payroll_id]
    return ids


def _write_part(entry: MissedPayroll, figures: dict, actor: str, replaces_id: int | None) -> Payroll:
    """One part of an entry into the month's Payroll + SalarySlip (see write())."""
    from ..payroll_views import _mark_repayments_processed

    p_values = restore(Payroll, figures.get("payroll"))
    s_values = restore(SalarySlip, figures.get("slip"))
    if not p_values or not s_values:
        raise Refused("Nothing was worked out for this employee: generate it again.")
    emp = entry.employee
    if entry.kind == KIND_STAFF:
        existing = staff_row(emp.id, entry.month, entry.year)
        problem = staff_row_problem(existing, emp)
        if problem:
            raise Refused(problem)
    else:
        existing = (
            Payroll.objects.filter(
                employee=emp, period_start=p_values["period_start"], period_end=p_values["period_end"]
            )
            .order_by("id")
            .first()
        )
    if replaces_id:
        if existing is None or existing.id != replaces_id:
            raise Refused("The payroll row this one replaces has changed since it was worked out: generate it again.")
        _check_row(existing)
        row = existing
    else:
        if existing is not None:
            raise Refused(
                f"{label(entry.month, entry.year)} now has a payroll for this employee (made on the "
                f"{'Staff' if entry.kind == KIND_STAFF else 'Production'} Payroll page): nothing to add."
            )
        if entry.kind == KIND_PRODUCTION:
            now_unpaid = unpaid_ranges(coverage.spans_for_employee(emp.id), entry.month, entry.year)
            if ranges_json(now_unpaid) != figures.get("payRanges"):
                raise Refused("Other payrolls paid some of these days since they were worked out: generate it again.")
        row = Payroll(employee=emp)

    now = timezone.now()
    was_held, was_parked = bool(row.on_hold), bool(row.new_joiner_parked)
    for name, value in p_values.items():
        setattr(row, name, value)
    row.status = Payroll.STATUS_PAID  # Cleared: it was checked on this page before Done
    row.on_hold = False
    row.new_joiner_parked = False
    row.parked_reason = ""
    row.released_from = None
    row.source = Payroll.SOURCE_MISSED_PAYROLL
    if was_held:
        row.hold_changed_at, row.hold_changed_by = now, actor
    if was_parked or entry.category == "new_joiner":
        row.added_to_payroll_at, row.added_to_payroll_by = now, actor
    row.save()

    slip = _slip_for(emp, entry.kind, s_values)
    for name, value in s_values.items():
        setattr(slip, name, value)
    emergency_total, emergency_details = Decimal("0"), []
    if entry.kind == KIND_STAFF:
        from ..emergency_loan import service as emergency_loans

        # the Emergency Term Loan EMIs the figures deducted (staff only): figures worked out before the slip carried
        # the column still have them in the breakdown, so the column is taken from there
        emergency_total, emergency_details = emergency_loans.breakdown_lines(s_values.get("breakdown_details"))
        if "emergency_loan_deduction" not in s_values:
            slip.emergency_loan_deduction = emergency_total
    slip.payroll_run = None
    slip.save()

    details = figures.get("advanceDetails") or []
    if details:
        _mark_repayments_processed(details)
    if emergency_details:
        emergency_loans.mark_processed(emergency_details, actor or "payroll")
    return row
