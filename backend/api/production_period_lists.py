"""The Production Payroll pages' lists of one pay period of one cycle (owner 2026-12-03). Rules:
production_period_workflow.py.

    This Period    GET /api/payroll/production?cycle&periodStart&periodEnd (MAIN_Q): the regular payroll, nothing else
    Hold           hold_list: the period's held rows, and every active worker of the cycle whose hold (until Unhold) covers
                   the period but has no row of it yet
    New Joiners    new_joiner_list: the period's parked rows (joined during it, or moved here from another cycle), with the
                   days they are paid for, waiting for Add to payroll
    Skipped        skipped_list: active workers of the cycle, joined by the period's end, not held, with no payroll of the
                   period at all, and why (the coverage plan, then the engine's dry run for at most DRY_RUN_LIMIT of them);
                   only once the period was generated (before that nobody is skipped yet)
    Not Included   not_included_list: every inactive production worker of the cycle (or with a row of the period);
                   `relevant` = a payroll of the period, or worked in it (only those may be moved to Missed Payroll)
Weekly source of truth (2026-12-04): the WEEKLY page generates every production worker whatever their pay category, so its
lists cover every production worker (held / skipped / inactive of any category or none); each row says the worker's
category and the category their row is stamped with.

Every row carries the worker's payroll of the period (if any), their production Missed Payroll entry of the period's month
(and whether they were moved here from this period) and whether they may be moved now: Move to Missed Payroll is offered
only once the period is finalized (missed_payroll/service.move_production). Branch-scoped. Read only: nothing here writes.
"""

from __future__ import annotations

from datetime import date

from django.db.models import Q

from . import production_pay_split as pay_split
from . import production_period_workflow as wf
from .branch_scope import scope_to_branch
from .compensation_shared import parse_join_date
from .models import Employee, MissedPayroll, Payroll, ProductionMissedMove, SalarySlip
from .production_coverage import day_count, fmt_range, parse_ranges
from .production_cycles import CATEGORY_LABELS, WEEKLY, category_of
from .salary_revision import production_split
from .unit_labels import unit_label

DRY_RUN_LIMIT = 40
PAGES = ("hold", "new_joiners", "skipped", "not_included")


def _money(value) -> float | None:
    return float(value) if value is not None else None


def _iso(value):
    return value.isoformat() if value else None


def _name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip()


def _bank_issue(emp) -> str | None:
    if not (emp.bank_account or "").strip():
        return "No bank account number"
    if not (emp.bank_ifsc or "").strip():
        return "No IFSC code"
    return None


def production_employees(request):
    """The caller's production workers (branch scope), with what the rows below read."""
    return (
        scope_to_branch(Employee.objects, request)
        .filter(employment_type=Employee.EMPLOYMENT_TYPE_PRODUCTION)
        .select_related("department", "designation", "branch")
        .defer("photo_url", "password_hash", "address")
    )


def on_cycle(qs, cycle: str):
    """Workers of a cycle's page: every production worker on the WEEKLY page (2026-12-04), else the cycle's own."""
    return qs if cycle == WEEKLY else qs.filter(production_pay_cycle=cycle)


def payroll_json(p: Payroll | None) -> dict | None:
    if p is None:
        return None
    ranges = parse_ranges(p.paid_ranges) or [(p.period_start, p.period_end)]
    return {
        "id": p.id,
        "cycle": p.pay_cycle,
        # (2026-12-04) the pay category the row is stamped with: the page that pays it
        "payCategory": wf.row_category(p),
        "periodStart": _iso(p.period_start),
        "periodEnd": _iso(p.period_end),
        "gross": _money(p.gross_salary),
        "bonus": _money(p.bonus),
        "deductions": _money(p.deductions),
        "net": _money(p.final_salary),
        "shifts": _money(p.present_days),
        "days": day_count(ranges),
        "cleared": p.status == Payroll.STATUS_PAID,
        "onHold": bool(p.on_hold),
        "newJoinerParked": bool(p.new_joiner_parked),
        "parkedReason": p.parked_reason or None,
        "paymentStatus": p.payment_status or Payroll.PAYMENT_NOT_PAID,
        # "missed_payroll": replaced by a Done on the Missed Payroll page (paid there)
        "source": p.source or None,
        "computedAt": _iso(p.updated_at),
    }


def missed_json(entry: MissedPayroll | None, moved_here: bool) -> dict | None:
    if entry is None:
        return None
    return {
        "id": entry.id,
        "status": entry.status,
        "statusLabel": wf.MISSED_STATUS_WORDS.get(entry.status, entry.status).capitalize(),
        "month": entry.month,
        "year": entry.year,
        "net": _money(entry.net) if entry.status != MissedPayroll.STATUS_MOVED else None,
        "movedAt": _iso(entry.moved_at),
        "movedBy": entry.moved_by or None,
        # moved to Missed Payroll from THIS period (else the month's entry came from another period or the page itself)
        "fromThisPeriod": moved_here,
    }


class _Ctx:
    """What every row of one page needs about the period."""

    def __init__(self, cycle: str, start: date, end: date):
        self.cycle, self.start, self.end = cycle, start, end
        self.label = wf.period_label(cycle, start, end)
        self.close = wf.period_close(cycle, start, end)
        self.finalized = self.close is not None
        # no Confirm step since 2026-12-04: a period is frozen once finalized
        self.frozen = self.finalized
        self.month, self.year = wf.month_of(end)
        self.state = wf.state_of(self.close, 1)

    def entries(self, ids) -> dict[int, MissedPayroll]:
        return wf.missed_entries(ids, self.month, self.year)

    def moved_here(self, ids) -> set[int]:
        return set(
            ProductionMissedMove.objects.filter(
                cycle=self.cycle,
                period_start=self.start,
                period_end=self.end,
                entry__employee_id__in=list(ids),
            ).values_list("entry__employee_id", flat=True)
        )

    def rows(self, ids, active_only: bool = True) -> dict[int, Payroll]:
        rows = wf.period_rows if active_only else wf.all_period_rows
        return {p.employee_id: p for p in rows(self.cycle, self.start, self.end).filter(employee_id__in=list(ids))}


def move_problem(ctx: _Ctx, emp, payroll: Payroll | None, entry: MissedPayroll | None, moved_here: bool) -> str | None:
    """Why the worker cannot be moved to Missed Payroll from this period now (None: they can)."""
    month = ctx.end.strftime("%B %Y")
    if not ctx.finalized:
        return f"Finalize {ctx.label} first: Move to Missed Payroll is for after the period is finalized."
    if moved_here:
        return "Already moved to Missed Payroll from this period."
    if payroll is not None and payroll.payment_status == Payroll.PAYMENT_PAID:
        return "Already paid for this period."
    if payroll is not None and payroll.source == Payroll.SOURCE_MISSED_PAYROLL:
        return "Already paid on the Missed Payroll page."
    if payroll is not None and (emp.status or "active").lower() == "active":
        if not payroll.on_hold and not payroll.new_joiner_parked and not payroll.released_from:
            return "In This Period: the regular payroll pays this worker."
    if entry is not None and entry.status in wf.MISSED_BUSY:
        word = wf.MISSED_STATUS_WORDS[entry.status]
        return f"Their {month} entry on Missed Payroll is already {word}: it cannot take this period any more."
    return None


def _row(
    ctx: _Ctx,
    emp,
    payroll: Payroll | None,
    entry: MissedPayroll | None,
    moved_here: bool,
    rate_split: dict | None = None,
    **extra,
) -> dict:
    joined = parse_join_date(emp.join_date)
    problem = move_problem(ctx, emp, payroll, entry, moved_here)
    pay = payroll_json(payroll)
    if pay is not None:
        # (2026-12-05) what the payslip's Per-Day Shift Salary and Others parts paid (its slip's rateSplit)
        pay["rateSplit"] = rate_split
    return {
        "employeeId": emp.id,
        "code": emp.employee_code,
        "name": _name(emp),
        "status": (emp.status or "active").lower(),
        "payCycle": emp.production_pay_cycle,
        "category": category_of(emp),
        "categoryLabel": CATEGORY_LABELS[category_of(emp)],
        "departmentId": emp.department_id,
        "department": emp.department.name if emp.department_id and emp.department else "",
        "designation": emp.designation.title if emp.designation_id and emp.designation else "",
        "branchId": emp.branch_id,
        "unit": (unit_label(emp.branch) or emp.branch.name) if emp.branch_id and emp.branch else "",
        "joinDate": joined.isoformat() if joined else None,
        "salaryPerShift": _money(emp.salary_per_shift) if emp.salary_per_shift else None,
        # (2026-12-05) the profile's Overall Shift Salary as Per-Day Shift Salary + Others (null without a rate)
        "productionSplit": production_split.api_json(emp),
        "bankIssue": _bank_issue(emp),
        "payroll": pay,
        "missed": missed_json(entry, moved_here),
        "canMove": problem is None,
        "moveProblem": problem,
        **extra,
    }


def _sorted(rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda r: (r["department"] or "~", r["name"].lower(), r["code"] or ""))


def _envelope(ctx: _Ctx, page: str, rows: list[dict], **extra) -> dict:
    return {
        "page": page,
        "cycle": ctx.cycle,
        "periodStart": ctx.start.isoformat(),
        "periodEnd": ctx.end.isoformat(),
        "periodLabel": fmt_range(ctx.start, ctx.end),
        "label": ctx.label,
        "missedMonth": ctx.month,
        "missedYear": ctx.year,
        "state": wf.state_of(ctx.close, 1 if wf.period_rows(ctx.cycle, ctx.start, ctx.end).exists() else 0),
        "finalized": ctx.finalized,
        "frozen": ctx.frozen,
        "count": len(rows),
        "rows": _sorted(rows),
        **extra,
    }


def _build(ctx: _Ctx, emps, rows: dict[int, Payroll], per_emp: dict[int, dict]) -> list[dict]:
    ids = [e.id for e in emps]
    entries = ctx.entries(ids)
    moved = ctx.moved_here(ids)
    splits = pay_split.for_payrolls(rows.values())
    return [
        _row(
            ctx,
            emp,
            rows.get(emp.id),
            entries.get(emp.id),
            emp.id in moved,
            splits.get(rows[emp.id].id) if emp.id in rows else None,
            **per_emp.get(emp.id, {}),
        )
        for emp in emps
    ]


# ─────────────────────────────────────────────────────────────────────────────
#  Hold
# ─────────────────────────────────────────────────────────────────────────────


def _hold_people(request, ctx: _Ctx):
    """(employees, held rows) on the Hold page: the period's held rows + active workers of the cycle held by their
    standing from a day on or before the period's end."""
    emps = production_employees(request)
    held_rows = {
        p.employee_id: p
        for p in wf.period_rows(ctx.cycle, ctx.start, ctx.end).filter(wf.HOLD_Q).filter(employee__in=emps)
    }
    standing_held = set(
        on_cycle(emps.filter(status="active"), ctx.cycle)
        .filter(payroll_standing__hold=True)
        .filter(Q(payroll_standing__hold_from__isnull=True) | Q(payroll_standing__hold_from__lte=ctx.end))
        .values_list("id", flat=True)
    )
    return emps.filter(id__in=set(held_rows) | standing_held), held_rows


def hold_list(request, cycle: str, start: date, end: date) -> dict:
    ctx = _Ctx(cycle, start, end)
    emps, held_rows = _hold_people(request, ctx)
    emps = list(emps)
    ids = [e.id for e in emps]
    standings = wf.standing_map(ids)
    # someone held by their standing whose row of the period is not held (the period was frozen when the hold was placed,
    # or the row was paid on Missed Payroll): show that row instead of "not worked out yet"
    other_rows = ctx.rows([i for i in ids if i not in held_rows])
    rows = {**other_rows, **held_rows}
    extra = {}
    for emp in emps:
        st = standings.get(emp.id)
        p = rows.get(emp.id)
        current = bool(st and st.hold)
        extra[emp.id] = {
            "holdSince": _iso(st.hold_since) if current else _iso(p.hold_changed_at if p else None),
            "holdBy": (st.hold_by if current else (p.hold_changed_by if p else "")) or None,
            "holdReason": (st.hold_reason if current else "") or None,
            "holdFrom": _iso(st.hold_from) if current else None,
            # True: held until Unhold; False: only this period's row is held (the worker was unheld after it was frozen)
            "untilUnhold": wf.held_in_period(st, start, end),
            "notWorkedOut": p is None,
        }
    out = _build(ctx, emps, rows, extra)
    held_net = sum((r["payroll"] or {}).get("net") or 0 for r in out if (r["payroll"] or {}).get("onHold"))
    return _envelope(ctx, "hold", out, netTotal=round(held_net, 2))


# ─────────────────────────────────────────────────────────────────────────────
#  New Joiners
# ─────────────────────────────────────────────────────────────────────────────


def days_of(slip: SalarySlip | None, payroll: Payroll) -> dict:
    """What a New Joiner row is paid for: the eligible days, the days of the period left out because another payroll
    already paid them, and the catch-up days added before the period."""
    bd = (slip.breakdown_details if slip is not None else None) or {}
    period_days = (payroll.period_end - payroll.period_start).days + 1
    paid = parse_ranges(payroll.paid_ranges)
    paid_days = day_count(paid) if paid else period_days
    excluded = sum(
        (date.fromisoformat(p["to"]) - date.fromisoformat(p["from"])).days + 1
        for p in bd.get("alreadyPaid") or []
        if p.get("from") and p.get("to")
    )
    catch_up = sum(int(c.get("days") or 0) for c in bd.get("catchUp") or [])
    return {
        "periodDays": period_days,
        "eligibleDays": paid_days,
        "excludedDays": excluded,
        "catchUpDays": catch_up,
        "alreadyPaid": bd.get("alreadyPaid") or [],
        "catchUp": bd.get("catchUp") or [],
        "shifts": float(payroll.present_days),
    }


def new_joiner_list(request, cycle: str, start: date, end: date) -> dict:
    ctx = _Ctx(cycle, start, end)
    scope = production_employees(request)
    rows = {
        p.employee_id: p for p in wf.period_rows(cycle, start, end).filter(wf.NEW_JOINER_Q).filter(employee__in=scope)
    }
    emps = list(scope.filter(id__in=list(rows)))
    slips = {
        s.employee_id: s
        for s in SalarySlip.objects.filter(employee_id__in=list(rows), period_start=start, period_end=end)
    }
    moves = wf.moves_in(list(rows), cycle)
    extra = {}
    for emp in emps:
        p = rows[emp.id]
        joined = wf.joined_in(emp, start, end)
        found = moves.get(emp.id)
        move = None
        if found is not None and p.created_at and p.created_at >= found[0].changed_at:
            move = wf.move_json(found[0], found[1])
        add_problem = wf.frozen_message(cycle, start, end) if ctx.frozen else None
        extra[emp.id] = {
            "parkedReason": p.parked_reason or ("transfer" if move else "new_joiner"),
            "joinedOn": joined.isoformat() if joined else None,
            "move": move,
            "days": days_of(slips.get(emp.id), p),
            "canAdd": add_problem is None,
            "addProblem": add_problem,
        }
    out = _build(ctx, emps, rows, extra)
    added = (
        wf.period_rows(cycle, start, end)
        .filter(employee__in=scope, added_to_payroll_at__isnull=False)
        .exclude(new_joiner_parked=True)
        .count()
    )
    waiting_net = sum((r["payroll"] or {}).get("net") or 0 for r in out)
    return _envelope(ctx, "new_joiners", out, addedCount=added, netTotal=round(waiting_net, 2))


# ─────────────────────────────────────────────────────────────────────────────
#  Skipped
# ─────────────────────────────────────────────────────────────────────────────


def skipped_people(request, ctx: _Ctx) -> list:
    """Active workers of the cycle, joined by the period's end, not held for it, with no payroll of the period at all (on
    any cycle). Only meaningful once the period was generated."""
    emps = on_cycle(production_employees(request).filter(status="active"), ctx.cycle)
    have_row = set(
        Payroll.objects.filter(
            employee__in=emps, period_start=ctx.start, period_end=ctx.end, salary_mode=Payroll.SALARY_MODE_SHIFT
        ).values_list("employee_id", flat=True)
    )
    candidates = [e for e in emps if e.id not in have_row]
    standings = wf.standing_map([e.id for e in candidates])
    out = []
    for emp in candidates:
        if wf.held_in_period(standings.get(emp.id), ctx.start, ctx.end):
            continue  # Hold
        joined = parse_join_date(emp.join_date)
        if joined is not None and joined > ctx.end:
            continue
        out.append(emp)
    return out


def _engine_reason(emp, ctx: _Ctx, plan) -> str | None:
    """What the production engine would say about this worker (a rolled-back dry run; None = it would be paid)."""
    from .payroll_views import _dry_run_skip_reason, _generate_production_payroll

    return _dry_run_skip_reason(
        lambda e: _generate_production_payroll(
            e, ctx.start, ctx.end, pay_cycle=ctx.cycle, pay_ranges=plan, allow_locked=True
        ),
        emp,
    )


def skipped_list(request, cycle: str, start: date, end: date) -> dict:
    from .production_coverage import plans_for_employees

    ctx = _Ctx(cycle, start, end)
    generated = wf.period_rows(cycle, start, end).exists()
    if not generated:
        return _envelope(ctx, "skipped", [], generated=False)
    emps = skipped_people(request, ctx)
    plans = plans_for_employees([e.id for e in emps], start, end, cycle)
    extra, dry_runs = {}, 0
    for emp in emps:
        plan = plans[emp.id]
        if not emp.salary_per_shift or emp.salary_per_shift <= 0:
            code, reason = "no_salary", "No salary per shift on the profile."
            fix = "Add the salary per shift on the worker's profile, then generate the period again."
        elif plan.refused:
            code, reason, fix = "already_paid", plan.refusal_reason(), None
        elif plan.drafts:
            code, reason = "drafts", plan.drafts_reason()
            fix = 'Generate the period again with "Replace the overlapping draft payslips".'
        elif ctx.frozen:
            code, reason = "not_generated", f"Not in the payroll of {ctx.label}."
            fix = None
        elif dry_runs < DRY_RUN_LIMIT:
            dry_runs += 1
            engine_says = _engine_reason(emp, ctx, plan)
            if engine_says:
                code, reason, fix = "engine", f"Skipped by the payroll: {engine_says}", None
            else:
                code, reason = "not_generated", "Not worked out yet for this period."
                fix = "Generate the period again: this worker would be included."
        else:
            code, reason, fix = "not_generated", "Not in the payroll for this period.", "Generate the period again."
        extra[emp.id] = {
            "reasonCode": code,
            "reason": reason,
            "fix": fix,
            "coverage": {"payDays": plan.pay_days, "partial": not plan.is_plain, "note": plan.note()},
        }
    out = _build(ctx, emps, {}, extra)
    return _envelope(ctx, "skipped", out, generated=True)


# ─────────────────────────────────────────────────────────────────────────────
#  Not Included (inactive workers)
# ─────────────────────────────────────────────────────────────────────────────


def not_included_people(request, ctx: _Ctx):
    """Every inactive production worker of the cycle or with a row of the period, their row of it (if any) and the days
    they worked in it (a punch, or a day that earned shifts)."""
    from .missed_payroll.lists import _punched

    emps = production_employees(request).exclude(status="active")
    with_row = wf.all_period_rows(ctx.cycle, ctx.start, ctx.end).filter(employee__in=emps).values("employee_id")
    if ctx.cycle == WEEKLY:
        inactive = list(emps)  # every inactive production worker: the Weekly page generates every category (2026-12-04)
    else:
        inactive = list(emps.filter(Q(production_pay_cycle=ctx.cycle) | Q(id__in=with_row)))
    ids = [e.id for e in inactive]
    rows = ctx.rows(ids, active_only=False)
    worked = _punched(ids, ctx.start, ctx.end)
    return inactive, rows, worked


def not_included_list(request, cycle: str, start: date, end: date) -> dict:
    ctx = _Ctx(cycle, start, end)
    emps, rows, worked = not_included_people(request, ctx)
    extra = {}
    for emp in emps:
        relevant = emp.id in rows or emp.id in worked
        extra[emp.id] = {
            "daysWorked": len(worked.get(emp.id, ())),
            "relevant": relevant,
            "reason": (
                f"Inactive: a payroll of {ctx.label} was worked out before they were made inactive."
                if emp.id in rows
                else f"Inactive, but worked in {ctx.label}: inactive workers are left out of the payroll."
                if relevant
                else f"Inactive: no work and no payroll in {ctx.label}."
            ),
        }
    out = _build(ctx, emps, rows, extra)
    for row in out:
        if not row["relevant"] and row["canMove"]:
            row["canMove"] = False
            row["moveProblem"] = f"Nothing to pay: no work and no payroll in {ctx.label}."
    return _envelope(ctx, "not_included", out, relevantCount=sum(1 for r in out if r["relevant"]))


# ─────────────────────────────────────────────────────────────────────────────
#  The sub-pages' counts (cheap: no dry run)
# ─────────────────────────────────────────────────────────────────────────────


def counts(request, cycle: str, start: date, end: date) -> dict:
    ctx = _Ctx(cycle, start, end)
    emps = production_employees(request)
    period = wf.period_rows(cycle, start, end)
    generated = period.exists()
    this_period = period.filter(wf.MAIN_Q).filter(employee__in=emps)
    hold_emps, _held = _hold_people(request, ctx)
    not_included, _rows, worked = not_included_people(request, ctx)
    return {
        "cycle": cycle,
        "periodStart": start.isoformat(),
        "periodEnd": end.isoformat(),
        "state": wf.state_of(ctx.close, 1 if generated else 0),
        "generated": generated,
        "finalized": ctx.finalized,
        "frozen": ctx.frozen,
        "thisPeriod": this_period.count(),
        "thisPeriodNet": float(sum((p.final_salary for p in this_period.only("final_salary")), 0)),
        "hold": hold_emps.count(),
        "newJoiners": period.filter(wf.NEW_JOINER_Q).filter(employee__in=emps).count(),
        "skipped": len(skipped_people(request, ctx)) if generated else 0,
        "notIncluded": len(not_included),
        "notIncludedRelevant": sum(1 for e in not_included if e.id in _rows or e.id in worked),
    }


LIST_BUILDERS = {
    "hold": hold_list,
    "new-joiners": new_joiner_list,
    "skipped": skipped_list,
    "not-included": not_included_list,
}
