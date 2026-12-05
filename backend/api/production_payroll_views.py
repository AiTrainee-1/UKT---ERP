"""
Production Payroll -one page per pay cycle: Weekly, BiWeekly and Monthly (four weeks).

Each production employee is assigned to ONE cycle (Employee.production_pay_cycle, set on Employees -> Production
Employees; see production_cycles.py). Every endpoint here works on one cycle and only ever touches the active
production employees assigned to it, so the payroll generated on a cycle's page can only land on that cycle's people.

The periods come from Settings -> Production Payroll (PayrollSettings.prod_cycles, one rule per cycle, see
production_period.py): a caller never sends a month, year or week number, only a cycle and -optionally- one of that
cycle's own periods. Without a period the next due one is used.

Generating never silently overwrites what is already there:
  * an employee who already has payroll for the period is left alone and counted as "already generated";
  * only an explicit request with regenerate=true ("Generate again") recomputes an existing payslip; one marked Cleared
    is recomputed too and STAYS Cleared (owner 2026-11-06, as on Staff Payroll);
  * no working day is paid twice (production_coverage.py, 2026-11-06): when the employee moved between cycles, the
    days of the period another payroll already paid are left out and only the rest is paid; days that no cycle paid
    because of the move are added to the first payroll on the new cycle as catch-up days. An employee with nothing
    left to pay in the period is refused, naming the payroll(s) that already paid it.

The period workflow (owner 2026-11-16, production_period_workflow.py): a period can be generated only once it has ENDED
(from the day after its last day: a night shift of the last day is not complete before that); a worker who joined during
the period, or moved here from another cycle, is parked in its New Joiners until HR adds them; Payroll Done locks the
period for good (no generate, regenerate, adjust or Cleared on it); Mark as Paid records the day it was paid.

Weekly source of truth (owner 2026-12-04, production_consolidation.py): payroll is GENERATED on the Weekly page only, every
week, for EVERY active production worker whatever their category (the Weekly roster is all production workers; a worker with
no category is generated too, stamped "unassigned": not paid or exported until assigned). Each row is stamped with the
worker's category (Payroll.pay_category). Generate / skip-check for biweekly or monthly answer 409 (code "consolidated"):
their pages consolidate the weekly payroll per window (production_consolidation_views.py).

The schedule (owner 2026-12-03, production_schedule.py): the periods follow each cycle's dated rule history, so a rule
changed after a period was finalized starts the day after the last finalized day. Generate with no period, a period picked
by hand and the automatic run (payroll_auto_generation.py) share production_schedule.pick_period(): a pick that would leave
unpaid days after the frontier is refused with those days unless `allowGap`. The cycle's DRAFT payslips after the frontier
that share days with the period (an earlier rule's periods) are replaced without the replaceDrafts tick; a draft of another
cycle still needs it. Periods generated or finalized under an earlier rule stay listed (flagged `offSchedule`) and every
read endpoint accepts them.
"""

from datetime import date

from django.db import transaction
from django.db.models import Count, Q, Sum
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import production_pay_split as pay_split
from . import production_period_workflow as workflow
from .auth import require_hr
from .branch_scope import get_branch_scope, scope_to_branch
from .clock import ist_today
from .models import Employee, Payroll, ProductionShiftConfig
from .payroll_views import (
    PayrollSkip,
    _DryRunAbort,
    _error,
    _generate_production_payroll,
    _payroll_json,
    breakdown_response,
    patch_production_payroll,
)
from .production_coverage import (
    PeriodPlan,
    draft_json,
    fmt_day,
    fmt_ranges,
    plan_period,
    plans_for_employees,
    spans_for_employees,
)
from . import production_schedule as schedule
from .production_cycles import (
    CATEGORY_LABELS,
    CONSOLIDATED,
    CYCLE_DAYS,
    CYCLE_LABELS,
    CYCLES,
    UNASSIGNED,
    WEEKLY,
    category_of,
    cycle_config,
    normalize_cycle,
)
from .production_period import (
    InvalidPeriodConfig,
    next_cycle_period,
    period_ended,
    recent_cycle_periods,
    resolve_cycle_period,
)
from .salary_revision import production_split
from .user_settings import settings_for

NO_RATE = "No Salary Per Shift set on this employee's profile"
GENERATED_ON_WEEKLY = (
    "Payroll is generated on the Weekly page (4 Dec 2026): every production worker is worked out week by week there, "
    "whatever their category. The {label} page consolidates their weekly payroll per {label} window: finalize and pay it "
    "there."
)


def _consolidated_refusal(cycle: str) -> Response:
    """409 for a generate / dry run / roster call of BiWeekly or Monthly: their payroll is the weekly payroll."""
    label = CYCLE_LABELS[cycle]
    return Response(
        {"error": GENERATED_ON_WEEKLY.format(label=label), "code": "consolidated", "cycle": cycle}, status=409
    )


# ── request parsing ────────────────────────────────────────────────────────────


def _cycle_of(data) -> str:
    cycle = normalize_cycle(data.get("cycle"))
    if cycle is None:
        raise ValueError("Choose a pay cycle: weekly, biweekly or monthly.")
    return cycle


def _requested(data) -> tuple[date, date] | None:
    """The period a request names (periodStart + periodEnd), or None. Raises ValueError for half of one or a bad date."""
    start_raw, end_raw = data.get("periodStart"), data.get("periodEnd")
    if not start_raw and not end_raw:
        return None
    if not start_raw or not end_raw:
        raise ValueError("periodStart and periodEnd must both be provided together")
    return date.fromisoformat(start_raw), date.fromisoformat(end_raw)


def _period_of(
    data, ps, cycle: str, branch_id: int | None = None, *, known_ok: bool = False
) -> tuple[date, date, bool]:
    """(period_start, period_end, was_explicit). An explicit period must be exactly one of the cycle's periods (its
    schedule, production_schedule.py); with `known_ok` (read-only endpoints) a period already generated or finalized on
    the cycle under an earlier rule is accepted too, so it stays reachable after the rule changed. Without one: the next
    due period."""
    requested = _requested(data)
    if requested is None:
        start, end = next_cycle_period(ps, cycle, branch_id=branch_id)
        return start, end, False
    start, end = requested
    if cycle in CONSOLIDATED:
        # (2026-12-04) a BiWeekly / Monthly window, or an old per-cycle period that exists (history)
        from .production_period import is_cycle_period

        if is_cycle_period(start, end, ps, cycle) or (known_ok and schedule.is_known_period(cycle, start, end)):
            return start, end, True
        raise ValueError(f"{start.isoformat()} to {end.isoformat()} is not a {CYCLE_LABELS[cycle]} window.")
    sched = schedule.schedule_of(ps, cycle)
    if sched.is_period(start, end):
        return start, end, True
    if known_ok and schedule.is_known_period(cycle, start, end):
        return start, end, True
    raise ValueError(schedule.not_a_period_message(sched, start, end))


def _ids_of(raw) -> list[int] | None:
    """A list of employee ids from the request (a JSON list or a comma-separated query value); None when absent."""
    if raw in (None, ""):
        return None
    items = raw if isinstance(raw, (list, tuple)) else str(raw).split(",")
    ids = []
    for item in items:
        try:
            ids.append(int(item))
        except (TypeError, ValueError):
            raise ValueError("employeeIds must be whole numbers")
    return ids


def _flag(value) -> bool:
    return value is True or str(value).strip().lower() in ("1", "true", "yes")


# ── querysets ──────────────────────────────────────────────────────────────────


def _production_employees(request: Request):
    return scope_to_branch(Employee.objects, request).filter(employment_type=Employee.EMPLOYMENT_TYPE_PRODUCTION)


def _roster(request: Request, cycle: str):
    """The active production employees a cycle's page works on, in the caller's branch scope: on the WEEKLY page every
    production worker whatever their category, or none (2026-12-04: the weekly payroll is the single source of truth);
    on BiWeekly / Monthly the workers of that category."""
    people = _production_employees(request).filter(status="active")
    if cycle != WEEKLY:
        people = people.filter(production_pay_cycle=cycle)
    return people.select_related("department").order_by("first_name", "last_name", "employee_code")


def _cycle_payrolls(request: Request, cycle: str, include_parked: bool = False):
    """Period-based production payroll rows of one cycle: those generated on it, plus rows generated before the
    cycles existed (no cycle stamped) whose employee is assigned to it now. The period's MAIN payroll only: a worker
    parked in New Joiners (joined during the period, or moved here from another cycle) is left out until HR adds them
    (owner 2026-11-16), unless `include_parked`."""
    qs = Payroll.objects.select_related("employee", "employee__department").filter(
        salary_mode="shift", period_start__isnull=False
    )
    qs = scope_to_branch(qs, request, field="employee__branch_id")
    # active employees only (owner 2026-11-10), as on Staff Payroll: a deactivated employee's payroll stays stored but is
    # not listed, counted or put in the bank file. (Coverage - which days are already paid - still reads every row.)
    qs = qs.filter(employee__status="active")
    if not include_parked:
        qs = qs.filter(workflow.MAIN_Q)
    return qs.filter(Q(pay_cycle=cycle) | Q(pay_cycle__isnull=True, employee__production_pay_cycle=cycle))


def _name(emp: Employee) -> str:
    return f"{emp.first_name} {emp.last_name}".strip()


# ── what would happen to one employee ──────────────────────────────────────────


def _who(emp: Employee) -> dict:
    return {"employeeId": emp.id, "employeeCode": emp.employee_code, "name": _name(emp)}


PAID_NOT_AGAIN = "This salary is already marked Paid: a paid salary is never worked out again."


def _classify(
    plan: PeriodPlan, has_payroll: bool, regenerate: bool, paid: bool = False, replace_drafts: bool = False
) -> tuple[str, str | None]:
    """('run', None) generate the days `plan` pays; ('existing', None) the employee already has payroll for the period
    and nobody asked to generate it again (pending or Cleared, it is left alone); ('blocked', why) refused: every day
    of the period is already paid by a FINAL payroll, the salary is already marked Paid, or draft payslips of other
    periods share its days and the run was not told to replace them (owner 2026-11-16)."""
    if has_payroll and not regenerate:
        return "existing", None
    if has_payroll and paid:
        return "blocked", PAID_NOT_AGAIN
    if plan.refused:
        return "blocked", plan.refusal_reason()
    if plan.drafts and not replace_drafts:
        return "blocked", plan.drafts_reason()
    return "run", None


def _replace_for(plan, replace_drafts: bool, rule: "schedule.ReplaceRule") -> bool:
    """Replace this worker's drafts in the way: when asked to, or when they are all THIS cycle's drafts of an earlier
    period rule after the frontier (drafts are always regenerable, owner 2026-12-03; production_schedule.ReplaceRule)."""
    return replace_drafts or rule.auto(plan)


def _plan(
    employees,
    start: date,
    end: date,
    regenerate: bool,
    cycle: str,
    replace_drafts: bool = False,
    rule: "schedule.ReplaceRule | None" = None,
):
    """Sorts a roster into (to_run, already_generated, blocked) for one period. `to_run` holds (employee, plan) pairs:
    the plan says which days to pay (production_coverage.py) and which draft payslips of other periods it replaces.
    Three queries for the whole roster (and one for the cycle's frontier)."""
    if rule is None:
        rule = schedule.replace_rule(cycle)
    ids = [e.id for e in employees]
    has_payroll, paid = set(), set()
    for emp_id, payment in Payroll.objects.filter(employee_id__in=ids, period_start=start, period_end=end).values_list(
        "employee_id", "payment_status"
    ):
        has_payroll.add(emp_id)
        if payment == Payroll.PAYMENT_PAID:
            paid.add(emp_id)
    spans = spans_for_employees(ids)
    to_run, existing, blocked = [], [], []
    for emp in employees:
        plan = plan_period(spans[emp.id], start, end, cycle)
        verdict, why = _classify(
            plan, emp.id in has_payroll, regenerate, emp.id in paid, _replace_for(plan, replace_drafts, rule)
        )
        if verdict == "run":
            to_run.append((emp, plan))
        elif verdict == "existing":
            existing.append(emp)
        else:
            blocked.append({**_who(emp), "reason": why, "coverage": plan.json()})
    return to_run, existing, blocked


def _partial(to_run) -> list[dict]:
    """The employees of a run who are paid for part of the period only, or get catch-up days, with exactly which days."""
    return [{**_who(emp), "coverage": plan.json()} for emp, plan in to_run if not plan.is_plain]


def _select(request: Request, cycle: str, ids: list[int] | None):
    """The employees a request is about -the cycle's roster, or only `ids` of it- and the ids that are not in it."""
    roster = list(_roster(request, cycle))
    if ids is None:
        return roster, []
    by_id = {emp.id: emp for emp in roster}
    chosen = [by_id[i] for i in dict.fromkeys(ids) if i in by_id]
    outside = []
    if len(chosen) < len(set(ids)):
        known = {e.id: e for e in _production_employees(request).filter(id__in=set(ids) - set(by_id))}
        label = CYCLE_LABELS[cycle]
        for missing in dict.fromkeys(i for i in ids if i not in by_id):
            emp = known.get(missing)
            if emp is None:
                outside.append(
                    {
                        "employeeId": missing,
                        "employeeCode": "",
                        "name": f"Employee {missing}",
                        "reason": "Not a production employee in your scope.",
                    }
                )
            elif emp.status != "active":
                outside.append(
                    {
                        "employeeId": emp.id,
                        "employeeCode": emp.employee_code,
                        "name": _name(emp),
                        "reason": "Not an active employee.",
                    }
                )
            else:
                assigned = CYCLE_LABELS.get(emp.production_pay_cycle or "", "no pay cycle")
                outside.append(
                    {
                        "employeeId": emp.id,
                        "employeeCode": emp.employee_code,
                        "name": _name(emp),
                        "reason": f"Not assigned to the {label} cycle (assigned to {assigned}).",
                    }
                )
    return chosen, outside


# ── cycle overview ─────────────────────────────────────────────────────────────


def _next_info(ps, cycle: str, branch_id: int | None = None) -> tuple[dict | None, str | None]:
    try:
        start, end = next_cycle_period(ps, cycle, branch_id=branch_id)
    except InvalidPeriodConfig as exc:
        return None, str(exc)
    if cycle in CONSOLIDATED:
        from . import production_consolidation as consolidation

        close = consolidation.window_close(cycle, (start, end))
        weeks = consolidation.windows_for(ps, cycle).weeks_in((start, end))
        info = consolidation.week_states(weeks)
        state = consolidation.window_state(close, [info[w] for w in weeks])
    else:
        state = workflow.period_states(cycle, [(start, end)])[(start, end)]["state"]
    return {
        "periodStart": start.isoformat(),
        "periodEnd": end.isoformat(),
        "periodEnded": period_ended(end),
        "state": state,
    }, None


@api_view(["GET"])
@require_hr
def production_cycles_summary(request: Request) -> Response:
    """GET /api/payroll/production/cycles
    One card per cycle: how many active employees are assigned, whether its period is set up, the next period to
    generate and what is still unpaid; plus how many active production employees are not assigned to any cycle."""
    ps = settings_for(request)
    people = _production_employees(request).filter(status="active")
    assigned_counts = dict(
        people.exclude(production_pay_cycle__isnull=True).values_list("production_pay_cycle").annotate(n=Count("id"))
    )
    # every weekly-grid row of the caller's scope (2026-12-04): its stamp says which page pays it
    weekly_rows = _cycle_payrolls(request, WEEKLY, include_parked=True)
    cycles = []
    for cycle in CYCLES:
        nxt, problem = _next_info(ps, cycle, get_branch_scope(request))
        cfg = cycle_config(ps, cycle)
        mine = weekly_rows.filter(workflow.category_q(cycle))
        unpaid = mine.filter(workflow.MAIN_Q).exclude(payment_status=Payroll.PAYMENT_PAID)
        totals = unpaid.aggregate(
            records=Count("id"), people=Count("employee_id", distinct=True), amount=Sum("final_salary")
        )
        parked = mine.filter(workflow.PARKED_Q).count()
        entry = {
            "cycle": cycle,
            "label": CYCLE_LABELS[cycle],
            "days": CYCLE_DAYS[cycle],
            "assigned": assigned_counts.get(cycle, 0),
            # (2026-12-04) only Weekly generates (for everybody); BiWeekly / Monthly consolidate weekly payrolls
            "generates": cycle == WEEKLY,
            "consolidated": cycle in CONSOLIDATED,
            "configured": problem is None,
            "configError": problem,
            "weekStart": cfg.week_start,
            "anchorDate": cfg.anchor_date.isoformat() if cfg.anchor_date else None,
            # the next week to generate (Weekly) or the next window to finalize / pay (BiWeekly / Monthly)
            "next": nxt,
            # this category's weekly rows in the regular payroll not paid yet
            "pending": {
                "records": totals["records"] or 0,
                "employees": totals["people"] or 0,
                "amount": float(totals["amount"] or 0),
            },
            # workers of the category waiting in New Joiners on the Weekly page, not in any payroll until added
            "parked": parked,
        }
        if cycle == WEEKLY:
            entry["roster"] = people.count()
        else:
            from .production_consolidation import first_week_json

            entry.update(first_week_json(ps, cycle))
        cycles.append(entry)
    return Response(
        {
            "cycles": cycles,
            "totalProduction": people.count(),
            "unassigned": people.filter(production_pay_cycle__isnull=True).count(),
        }
    )


@api_view(["GET"])
@require_hr
def production_next_period(request: Request) -> Response:
    """GET /api/payroll/production/next-period?cycle=weekly
    The period that would be generated next on this cycle if Generate were clicked now, computed live from the
    current Settings -does not write anything."""
    ps = settings_for(request)
    try:
        cycle = _cycle_of(request.query_params)
        start, end = next_cycle_period(ps, cycle, branch_id=get_branch_scope(request))
    except (ValueError, InvalidPeriodConfig) as exc:
        return _error(str(exc))
    return Response(
        {
            "cycle": cycle,
            "label": CYCLE_LABELS[cycle],
            "days": CYCLE_DAYS[cycle],
            "periodStart": start.isoformat(),
            "periodEnd": end.isoformat(),
            "periodEnded": period_ended(end),
        }
    )


def _periods_between(ps, cycle: str, span_from, span_to) -> list[tuple[date, date]]:
    """Every period of the cycle that touches [from, to], newest first (the schedule's real periods, so a changeover
    period of another length is one of them). Raises ValueError for unreadable or too wide dates."""
    if not span_from or not span_to:
        raise ValueError("from and to must both be given (YYYY-MM-DD)")
    first, last = date.fromisoformat(str(span_from)[:10]), date.fromisoformat(str(span_to)[:10])
    if last < first:
        raise ValueError("to cannot be before from")
    if (last - first).days > 400:
        raise ValueError("from and to can be at most 400 days apart")
    if cycle in CONSOLIDATED:
        from .production_consolidation import windows_for

        return sorted(windows_for(ps, cycle).between(first, last), reverse=True)
    return sorted(schedule.schedule_of(ps, cycle).between(first, last), reverse=True)


def _with_known(cycle: str, periods: list[tuple[date, date]]) -> tuple[list[tuple[date, date]], set]:
    """The list plus the periods generated or finalized on the cycle under an EARLIER rule inside its dates (so an old
    finalized week stays reachable, e.g. for Mark as Paid), newest first; and which of them are off the schedule."""
    if not periods:
        return periods, set()
    first, last = min(p[0] for p in periods), max(p[1] for p in periods)
    off = schedule.known_periods(cycle, first, last) - set(periods)
    return sorted({*periods, *off}, reverse=True), off


@api_view(["GET"])
@require_hr
def production_periods(request: Request) -> Response:
    """GET /api/payroll/production/periods?cycle=weekly[&back=8][&around=2026-02-04]
    The periods worth choosing from, newest first -the next one to generate and the ones around it- each with how
    many payslips of this cycle exist for it, so a half-done period is easy to spot. `around` is any date: the period
    that holds it is added to the list (this is how an older period is opened, e.g. to fill it in). `from` + `to`
    (dates, at most 400 days apart) instead list every period of the cycle that touches [from, to], newest first (a
    calendar month in one call)."""
    ps = settings_for(request)
    try:
        cycle = _cycle_of(request.query_params)
        back = max(1, min(26, int(request.query_params.get("back", 8))))
        branch = get_branch_scope(request)
        upcoming = next_cycle_period(ps, cycle, branch_id=branch)
        span_from, span_to = request.query_params.get("from"), request.query_params.get("to")
        if span_from or span_to:
            periods = _periods_between(ps, cycle, span_from, span_to)
        else:
            periods = recent_cycle_periods(ps, cycle, back=back, branch_id=branch)
        around = request.query_params.get("around")
        if around:
            held = resolve_cycle_period(date.fromisoformat(around), ps, cycle)
            if held not in periods:
                periods = sorted([*periods, held], reverse=True)
        periods, off_schedule = _with_known(cycle, periods)
    except (ValueError, InvalidPeriodConfig) as exc:
        return _error(str(exc))
    first, last = min(p[0] for p in periods), max(p[1] for p in periods)
    rows = (
        _cycle_payrolls(request, cycle, include_parked=True)
        .filter(period_start__gte=first, period_end__lte=last)
        .values("period_start", "period_end")
        .annotate(total=Count("id"), paid=Count("id", filter=Q(status=Payroll.STATUS_PAID)))
    )
    counted = {(r["period_start"], r["period_end"]): r for r in rows}
    # where each period stands in the workflow (Not generated / Generated / Payroll Done / Paid) and who is parked
    states = workflow.period_states(cycle, periods, request)
    roster = _roster(request, cycle).count()
    today = ist_today()
    out = []
    for start, end in periods:
        row = counted.get((start, end))
        state = states[(start, end)]
        out.append(
            {
                "periodStart": start.isoformat(),
                "periodEnd": end.isoformat(),
                "periodEnded": period_ended(end, today),
                "isNext": (start, end) == upcoming,
                # payslips of the period (New Joiners included) and how many of them are Cleared
                "generated": row["total"] if row else 0,
                "paid": row["paid"] if row else 0,
                "state": state["state"],
                "stateLabel": workflow.STATE_LABELS[state["state"]],
                "parked": state["parked"],
                # the period's own length (a changeover period after a rule change is longer than the cycle)
                "days": (end - start).days + 1,
                # generated or finalized under an earlier period rule: not a period of today's schedule any more, still
                # reachable (Mark as Paid of an old finalized week, its records)
                "offSchedule": (start, end) in off_schedule,
            }
        )
    return Response(
        {"cycle": cycle, "label": CYCLE_LABELS[cycle], "days": CYCLE_DAYS[cycle], "roster": roster, "periods": out}
    )


@api_view(["GET"])
@require_hr
def production_period_status(request: Request) -> Response:
    """GET /api/payroll/production/period-status?cycle=weekly[&periodStart=&periodEnd=]
    The cycle's roster for one period: every assigned employee with the payslip they already have for it (or why one
    cannot be generated). Defaults to the next due period."""
    ps = settings_for(request)
    try:
        cycle = _cycle_of(request.query_params)
        start, end, _explicit = _period_of(request.query_params, ps, cycle, get_branch_scope(request), known_ok=True)
    except (ValueError, InvalidPeriodConfig) as exc:
        return _error(str(exc))
    if cycle in CONSOLIDATED and not schedule.is_known_period(cycle, start, end):
        # a BiWeekly / Monthly window: its rows are the weekly payroll (GET payroll/production/consolidated/rows); an old
        # per-cycle period of history is still answered below
        return _consolidated_refusal(cycle)

    roster = list(_roster(request, cycle))
    ids = [e.id for e in roster]
    existing = {
        p.employee_id: p for p in Payroll.objects.filter(employee_id__in=ids, period_start=start, period_end=end)
    }
    # (2026-12-05) what the Per-Day Shift Salary and Others parts paid on each payslip (its slip's rateSplit)
    splits = pay_split.for_payrolls(existing.values())
    # which days of the period each employee's payroll pays (or would pay): days other payroll already paid are left
    # out, catch-up days after a cycle change are added (production_coverage.py)
    plans = plans_for_employees(ids, start, end, cycle)
    moved = _moved_in(roster, cycle, existing)
    close = workflow.period_close(cycle, start, end)

    employees = []
    counts = {
        "generated": 0,
        "paid": 0,
        "ready": 0,
        "blocked": 0,
        "parked": 0,
        "movedIn": 0,
        "newJoiners": 0,
        # workers with draft payslips of other periods sharing this period's days (replaced when generated with the flag)
        "drafts": 0,
        "draftRows": 0,
        # (2026-12-04, the Weekly page) the roster by pay category now: weekly / biweekly / monthly / unassigned
        "categories": {c: 0 for c in (*CYCLES, UNASSIGNED)},
    }
    for emp in roster:
        payroll = existing.get(emp.id)
        plan = plans[emp.id]
        counts["categories"][category_of(emp)] += 1
        blocked = None
        if payroll is None:
            if close is not None:
                blocked = workflow.locked_message(cycle, start, end)
            elif not emp.salary_per_shift or emp.salary_per_shift <= 0:
                blocked = NO_RATE
            elif plan.refused:
                blocked = plan.refusal_reason()
        if payroll is not None:
            counts["paid" if payroll.status == Payroll.STATUS_PAID else "generated"] += 1
            if payroll.new_joiner_parked:
                counts["parked"] += 1
        elif blocked:
            counts["blocked"] += 1
        else:
            counts["ready"] += 1
        move = moved.get(emp.id)
        # a new joiner of THIS row: joined on a day it pays (not merely inside the period's label, 2026-12-03)
        joined = schedule.joined_within(emp, payroll_days(payroll) if payroll is not None else plan.paid_ranges)
        counts["movedIn"] += 1 if move else 0
        counts["newJoiners"] += 1 if joined else 0
        # draft payslips of other periods in the way: never a block (FINAL coverage only blocks), replaced on request
        drafts = (
            [] if blocked or (payroll is not None and payroll.payment_status == Payroll.PAYMENT_PAID) else plan.drafts
        )
        if drafts:
            counts["drafts"] += 1
            counts["draftRows"] += len(drafts)
        employees.append(
            {
                "employeeId": emp.id,
                "employeeCode": emp.employee_code,
                "name": _name(emp),
                "departmentName": emp.department.name if emp.department_id else None,
                "salaryPerShift": float(emp.salary_per_shift) if emp.salary_per_shift is not None else None,
                # (2026-12-05) the profile's Overall Shift Salary as Per-Day Shift Salary + Others (null without a rate)
                "productionSplit": production_split.api_json(emp),
                # (2026-12-04) the worker's pay category now, and the one their row of the period is stamped with (the page
                # that pays it); "unassigned" = no category: generated, never paid or exported until assigned
                "category": category_of(emp),
                "categoryLabel": CATEGORY_LABELS[category_of(emp)],
                "stampedCategory": (payroll.pay_category or payroll.pay_cycle) if payroll is not None else None,
                "payroll": (
                    {**_payroll_json(payroll, _name(emp)), "rateSplit": splits.get(payroll.id)}
                    if payroll is not None
                    else None
                ),
                "blockedReason": blocked,
                # the days the payslip pays (or would pay), the days of the period another payroll already paid, and any
                # catch-up days after a pay-cycle change; `partial` false = the whole period, as usual
                "coverage": plan.json(),
                # moved here from another cycle and this is (or will be) their first period here: previous and new cycle
                "movedIn": move,
                # joined during the period (their payroll is parked in New Joiners until HR adds them)
                "joinedOn": joined.isoformat() if joined else None,
                # DRAFT payslips of other periods that share this period's days: generating with replaceDrafts deletes
                # them first, so these days are paid once, by this period
                "drafts": [draft_json(d) for d in drafts],
            }
        )
    return Response(
        {
            "cycle": cycle,
            "label": CYCLE_LABELS[cycle],
            "periodStart": start.isoformat(),
            "periodEnd": end.isoformat(),
            "periodEnded": period_ended(end),
            "locked": close is not None,
            # (2026-12-03) Confirm sits between Generated and Payroll Done
            "confirmed": workflow.is_confirmed(cycle, start, end),
            "state": workflow.state_of(close, len(existing), workflow.is_confirmed(cycle, start, end)),
            "counts": counts,
            "employees": employees,
        }
    )


def _moved_in(employees, cycle: str, existing: dict | None = None) -> dict[int, dict]:
    """employee id -> {previous and new cycle, when, by whom, why} for the workers whose latest move into this cycle came
    from ANOTHER cycle and whose first period here this is (no payroll on the cycle since the move, or the payroll of this
    period is the one generated since). None on the WEEKLY page (2026-12-04): every worker is generated weekly whatever
    their category, so a move arrives nowhere (it only changes the stamp)."""
    if cycle == WEEKLY:
        return {}
    moves = workflow.moves_in([e.id for e in employees], cycle)
    out = {}
    for emp in employees:
        found = moves.get(emp.id)
        if found is None:
            continue
        move, previous, none_since = found
        payroll = (existing or {}).get(emp.id)
        first = none_since or (payroll is not None and workflow.is_first_after_move(payroll, cycle, move))
        if first:
            out[emp.id] = workflow.move_json(move, previous)
    return out


# ── skip check (dry run) ───────────────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def production_skip_check(request: Request) -> Response:
    """GET /api/payroll/production/skip-check?cycle=&periodStart=&periodEnd=[&employeeIds=1,2][&regenerate=1]
    Read-only dry run: who Generate would skip for this cycle and period, and why. Each employee runs the exact
    engine inside a savepoint that is always rolled back, so nothing is written."""
    ps = settings_for(request)
    try:
        cycle = _cycle_of(request.query_params)
        if cycle in CONSOLIDATED:
            return _consolidated_refusal(cycle)
        start, end, _explicit = _period_of(request.query_params, ps, cycle, get_branch_scope(request), known_ok=True)
        ids = _ids_of(request.query_params.get("employeeIds"))
    except (ValueError, InvalidPeriodConfig) as exc:
        return _error(str(exc))
    regenerate = _flag(request.query_params.get("regenerate"))
    replace = _flag(request.query_params.get("replaceDrafts"))
    if workflow.is_frozen(cycle, start, end):
        return _error(workflow.frozen_message(cycle, start, end), 409)

    employees, outside = _select(request, cycle, ids)
    rule = schedule.replace_rule(cycle)
    to_run, already, skipped = _plan(employees, start, end, regenerate, cycle, replace, rule)
    skipped = outside + skipped
    prod_config = ProductionShiftConfig.get()  # one config object for the whole loop: the shift rules load once
    for emp, plan in to_run:
        try:
            with transaction.atomic():
                _generate_production_payroll(
                    emp,
                    start,
                    end,
                    pay_cycle=cycle,
                    prod_config=prod_config,
                    pay_ranges=plan,
                    replace_drafts=_replace_for(plan, replace, rule),
                )
                raise _DryRunAbort()
        except _DryRunAbort:
            continue
        except PayrollSkip as exc:
            reason = str(exc)
        except Exception as exc:  # the engine's own failure reads as the reason, as in a real run
            reason = str(exc)
        skipped.append({"employeeId": emp.id, "employeeCode": emp.employee_code, "name": _name(emp), "reason": reason})

    return Response(
        {
            "cycle": cycle,
            "periodStart": start.isoformat(),
            "periodEnd": end.isoformat(),
            "periodEnded": period_ended(end),
            "totalChecked": len(employees) + len(outside),
            "alreadyGenerated": len(already),
            "skippedCount": len(skipped),
            "skipped": skipped,
            # who would be paid for part of the period only (days already paid on another cycle) or get catch-up days
            "partial": _partial(to_run),
            # whose draft payslips of other periods the run would replace (replaceDrafts)
            "drafts": [
                {**_who(emp), "drafts": [draft_json(d) for d in plan.drafts]} for emp, plan in to_run if plan.drafts
            ],
            # who moved here from another cycle / joined during the period: calculated, then parked in New Joiners
            **_arrivals(
                [emp for emp, _plan_ in to_run],
                cycle,
                start,
                end,
                dict(to_run_plans(to_run)),
                {
                    p.employee_id: p
                    for p in Payroll.objects.filter(
                        employee_id__in=[emp.id for emp, _p in to_run], period_start=start, period_end=end
                    )
                },
            ),
        }
    )


def to_run_plans(to_run):
    return ((emp.id, plan) for emp, plan in to_run)


def _arrivals(employees, cycle: str, start: date, end: date, plans: dict, existing: dict | None = None) -> dict:
    """The workers a run is about who arrive in this cycle's payroll through New Joiners: moved here from another cycle
    (previous and new cycle, the days they are paid for, the days left out because another cycle already paid them, any
    catch-up days) and those who joined during the period. `existing`: {employee id: their payroll of the period}."""
    moved = _moved_in(employees, cycle, existing)
    moved_in, joiners = [], []
    for emp in employees:
        plan = plans.get(emp.id)
        if emp.id in moved:
            moved_in.append({**_who(emp), "move": moved[emp.id], "coverage": plan.json() if plan is not None else None})
            continue
        row = (existing or {}).get(emp.id)
        days = payroll_days(row) if row is not None else (plan.paid_ranges if plan is not None else [(start, end)])
        joined = schedule.joined_within(emp, days)
        if joined is not None:
            joiners.append({**_who(emp), "joinedOn": joined.isoformat()})
    return {"movedIn": moved_in, "newJoiners": joiners}


def payroll_days(payroll: Payroll) -> list[tuple[date, date]]:
    """The days a stored production payroll pays (its paid_ranges, or its whole period)."""
    return schedule.paid_days_of(payroll)


# ── generate ───────────────────────────────────────────────────────────────────


def run_cycle_period(
    cycle: str,
    start: date,
    end: date,
    employees,
    *,
    regenerate: bool,
    replace: bool,
    progress: bool = False,
) -> dict:
    """Work one period of a cycle out for `employees` (the CALLER holds the payroll run slot and checked the period):
    the generate endpoint and the automatic run (payroll_auto_generation.py) share it, so both follow the same rules.
    Returns {generated: [payroll json], already: [employee], skipped: [{..., reason}], partial, replaced, to_run}."""
    from . import payroll_progress
    from .production_drafts import left_unpaid

    rule = schedule.replace_rule(cycle)
    to_run, already, blocked = _plan(employees, start, end, regenerate, cycle, replace, rule)
    generated, skipped, partial, replaced_rows = [], list(blocked), [], []
    if progress:
        payroll_progress.start(len(to_run))
    prod_config = ProductionShiftConfig.get()  # one config object for the whole loop: the shift rules load once
    for emp, plan in to_run:
        emp_name = _name(emp)
        before = len(generated)
        try:
            # one worker at a time, all or nothing: a draft is deleted only together with its replacement
            with transaction.atomic():
                result = _generate_production_payroll(
                    emp,
                    start,
                    end,
                    pay_cycle=cycle,
                    prod_config=prod_config,
                    pay_ranges=plan,
                    replace_drafts=_replace_for(plan, replace, rule),
                )
            generated.append(_payroll_json(result["payroll"], emp_name))
            if not plan.is_plain:
                partial.append({**_who(emp), "coverage": plan.json()})
            if result["replaced"]["rows"]:
                waiting = left_unpaid(emp.id, result["replaced"]["days"], (start, end))
                replaced_rows.append(
                    {
                        **_who(emp),
                        "drafts": result["replaced"]["rows"],
                        # days of the replaced drafts outside this period that no payroll pays now: they wait for
                        # their own period to be generated
                        "waiting": [{"from": a.isoformat(), "to": b.isoformat()} for a, b in waiting],
                        "waitingText": fmt_ranges(waiting) if waiting else None,
                        # their Excess / Detection entries, carried to this period (2026-12-03)
                        "excessMoved": result["replaced"].get("excessMoved") or [],
                    }
                )
        except PayrollSkip as exc:
            skipped.append(
                {"employeeId": emp.id, "employeeCode": emp.employee_code, "name": emp_name, "reason": str(exc)}
            )
        except Exception as exc:
            skipped.append(
                {"employeeId": emp.id, "employeeCode": emp.employee_code, "name": emp_name, "reason": str(exc)}
            )
        if progress:
            payroll_progress.step(emp_name, len(generated) > before)
    if progress:
        payroll_progress.finish()
    return {
        "generated": generated,
        "already": already,
        "skipped": skipped,
        "partial": partial,
        "replaced": replaced_rows,
        "to_run": to_run,
    }


def replaced_log_values(replaced_rows) -> dict:
    return {
        "replacedDrafts": [
            {
                "employeeCode": r["employeeCode"],
                "drafts": r["drafts"],
                "waiting": r["waiting"],
                "excessMoved": r.get("excessMoved") or [],
            }
            for r in replaced_rows
        ]
    }


@api_view(["POST"])
@require_hr
def production_generate_payroll(request: Request) -> Response:
    """POST /api/payroll/production/generate
    Body: { cycle, periodStart?, periodEnd?, employeeIds?, regenerate?, replaceDrafts?, allowGap? }

    cycle         weekly | biweekly | monthly -required; only that cycle's assigned employees are ever paid.
    periodStart/End  one of the cycle's own periods (its schedule); omit both for the next due one. It must have ENDED: a
                  period can be generated from the day after its last day (a night shift of the last day is not complete
                  before that). A period finalized with Payroll Done is locked: 409.
    allowGap      a period picked after the next due one that would leave days after the last finalized day unpaid is
                  refused (409, `code` "gap", `gapDays`, `generateFirst`) unless this is true (2026-12-03).
    employeeIds   generate only for these (they must be on the cycle's roster); omit for the whole roster.
    regenerate    recompute the payslip the employee already has for the period ("Generate again"); one marked Cleared
                  stays Cleared, one marked Paid is never recomputed. Without it an employee who already has payroll for
                  the period is left alone.
    replaceDrafts replace draft payslips of ANOTHER cycle that share the period's days (the worker moved). This cycle's
                  own drafts after the last finalized day (an earlier rule's periods) are replaced without it (2026-12-03).

    Each employee is paid only the days no other payroll paid (production_coverage.py); `partialDetails` lists who was
    paid for part of the period or got catch-up days, and someone with nothing left to pay is skipped with the reason.
    `movedInDetails` / `newJoinerDetails`: who arrived through New Joiners (parked until HR adds them)."""
    ps = settings_for(request)
    try:
        cycle = _cycle_of(request.data)
        if cycle in CONSOLIDATED:
            return _consolidated_refusal(cycle)
        requested = _requested(request.data)
        ids = _ids_of(request.data.get("employeeIds"))
        pick = schedule.pick_period(
            ps,
            cycle,
            requested,
            allow_gap=_flag(request.data.get("allowGap")),
            today=ist_today(),
            branch_id=get_branch_scope(request),
        )
    except (ValueError, InvalidPeriodConfig) as exc:
        return _error(str(exc))
    except schedule.ScheduleRefused as exc:
        return Response({"error": str(exc), **exc.details}, status=exc.status)
    start, end = pick.period
    regenerate = _flag(request.data.get("regenerate"))
    replace = _flag(request.data.get("replaceDrafts"))
    label = CYCLE_LABELS[cycle]

    if not period_ended(end):
        return _error(
            f"Period {start.isoformat()} to {end.isoformat()} has not ended yet: it can be generated from "
            f"{fmt_day(workflow.end_plus_one(end))}, once every shift of its last day is complete."
        )
    if workflow.is_frozen(cycle, start, end):
        return _error(workflow.frozen_message(cycle, start, end), 409)

    employees, outside = _select(request, cycle, ids)

    from . import payroll_progress

    if not payroll_progress.try_begin_run():
        return _error("A payroll run is already in progress. Wait for it to finish, then try again.", 409)
    # Payroll Done also takes the run slot, so a period can never be locked half way through a run: checked again here.
    if workflow.is_frozen(cycle, start, end):
        payroll_progress.end_run()
        return _error(workflow.frozen_message(cycle, start, end), 409)
    try:
        outcome = run_cycle_period(cycle, start, end, employees, regenerate=regenerate, replace=replace, progress=True)
    finally:
        payroll_progress.end_run()
    generated, already = outcome["generated"], outcome["already"]
    skipped = list(outside) + outcome["skipped"]
    partial, replaced_rows, to_run = outcome["partial"], outcome["replaced"], outcome["to_run"]

    from .audit_utils import log_action as _log

    if replaced_rows:
        # who replaced which draft payslips, and why (owner 2026-11-16): one log line for the run, every row in its values
        count = sum(len(r["drafts"]) for r in replaced_rows)
        sample = ", ".join(f"{r['employeeCode']} ({len(r['drafts'])})" for r in replaced_rows[:8])
        more = f" and {len(replaced_rows) - 8} more" if len(replaced_rows) > 8 else ""
        _log(
            request,
            "delete",
            "payroll",
            description=(
                f"Replaced {count} draft production payslip(s) of {len(replaced_rows)} worker(s) ({sample}{more}) while "
                f"generating {label} {start.isoformat()}–{end.isoformat()}: they shared days with this period and were "
                "not finalized or paid"
            ),
            old_values=replaced_log_values(replaced_rows),
        )

    made = {row["employeeId"] for row in generated}
    rows_made = {
        p.employee_id: p for p in Payroll.objects.filter(employee_id__in=made, period_start=start, period_end=end)
    }
    arrivals = _arrivals(
        [emp for emp, _p in to_run if emp.id in made], cycle, start, end, dict(to_run_plans(to_run)), rows_made
    )
    parked = sum(1 for row in generated if row.get("newJoinerParked"))
    scope = f"{len(employees)} {label} employee(s)" if ids is None else f"{len(ids)} selected {label} employee(s)"
    gap_note = f"; days left unpaid on purpose: {fmt_ranges(pick.gap)}" if pick.gap else ""
    _log(
        request,
        "create",
        "payroll",
        description=(
            f"Generated {label} production payroll {start.isoformat()}–{end.isoformat()} for {scope} -"
            f"{len(generated)} generated, {len(already)} already had payroll, {len(skipped)} skipped{gap_note}"
        ),
    )
    return Response(
        {
            "message": (
                f"{label} production payroll for {start.isoformat()} to {end.isoformat()}: "
                f"{len(generated)} computed, {len(already)} already generated, {len(skipped)} skipped."
                + (f" {len(partial)} paid only the days no other payroll paid (pay-cycle change)." if partial else "")
                + (f" {parked} waiting in New Joiners: add them to the payroll before Payroll Done." if parked else "")
            ),
            "cycle": cycle,
            "periodStart": start.isoformat(),
            "periodEnd": end.isoformat(),
            "generated": len(generated),
            "alreadyGenerated": len(already),
            "alreadyGeneratedDetails": [
                {"employeeId": e.id, "employeeCode": e.employee_code, "name": _name(e)} for e in already
            ],
            "skipped": len(skipped),
            "skippedDetails": skipped,
            "partialDetails": partial,
            # parked in New Joiners: moved here from another cycle (with the previous and the new cycle and the days paid)
            # or joined during the period
            "movedInDetails": arrivals["movedIn"],
            "newJoinerDetails": arrivals["newJoiners"],
            "parked": parked,
            # draft payslips of other periods replaced by this run, per worker, and the days that now wait for their own
            # period
            "replacedDetails": replaced_rows,
            "replaced": sum(len(r["drafts"]) for r in replaced_rows),
            # days between the last finalized day and this period left unpaid on purpose (allowGap); [] otherwise
            "gapDays": [{"from": a.isoformat(), "to": b.isoformat()} for a, b in pick.gap],
        },
        status=201,
    )


# ── list ───────────────────────────────────────────────────────────────────────


LIST_CAP = 5000


@api_view(["GET"])
@require_hr
def production_payroll_list(request: Request) -> Response:
    """GET /api/payroll/production?cycle=&employeeId=&status=&periodStart=&periodEnd=&limit=&includeParked=
    Period-based production rows (legacy week_number rows still show up on the old Payroll/Salary pages, unaffected
    by this endpoint). With `cycle` only that cycle's rows -those generated on it, plus earlier rows whose employee is
    assigned to it now. No month/year filter -periods aren't month-bound; the frontend filters client-side.

    The MAIN payroll only (owner 2026-11-16): a worker parked in New Joiners is left out of the records, their totals and
    the bank file until HR adds them (includeParked=1, or one employee's own history, lists them too). One period
    (periodStart + periodEnd) answers every row of it (up to 5000; `X-Truncated: true` beyond); otherwise `limit`
    rows (200 unless given, at most 5000)."""
    params = request.query_params
    one_employee = bool(params.get("employeeId"))
    include_parked = _flag(params.get("includeParked")) or one_employee
    try:
        if params.get("cycle"):
            cycle = normalize_cycle(params.get("cycle"))
            if cycle is None:
                return _error("cycle must be weekly, biweekly or monthly")
            qs = _cycle_payrolls(request, cycle, include_parked=include_parked)
            # (2026-12-04) the Weekly page's rows of one pay category: weekly / biweekly / monthly / unassigned
            category = params.get("category")
            if category:
                if category not in CATEGORY_LABELS:
                    return _error("category must be weekly, biweekly, monthly or unassigned")
                qs = qs.filter(workflow.category_q(category))
        else:
            qs = scope_to_branch(
                Payroll.objects.select_related("employee", "employee__department").filter(
                    salary_mode="shift", period_start__isnull=False
                ),
                request,
                field="employee__branch_id",
            )
            if not include_parked:
                qs = qs.filter(workflow.MAIN_Q)
        qs = qs.order_by("-period_start", "employee__first_name", "id")
        if params.get("employeeId"):
            qs = qs.filter(employee_id=int(params["employeeId"]))
        else:
            # a payroll list is active employees only (owner 2026-11-10); one employee's own history lists every row
            qs = qs.filter(employee__status="active")
        if params.get("status"):
            qs = qs.filter(status=params["status"])
        one_period = bool(params.get("periodStart") and params.get("periodEnd"))
        if one_period:
            qs = qs.filter(
                period_start=date.fromisoformat(params["periodStart"]),
                period_end=date.fromisoformat(params["periodEnd"]),
            )
        limit = int(params.get("limit") or (LIST_CAP if one_period else 200))
        limit = max(1, min(LIST_CAP, limit))
    except ValueError:
        return _error("employeeId and limit must be numbers and periodStart / periodEnd must be dates (YYYY-MM-DD)")

    window = list(qs.defer("employee__photo_url")[: limit + 1])
    splits = pay_split.for_payrolls(window[:limit])
    response = Response([list_row(p, splits.get(p.id)) for p in window[:limit]])
    if len(window) > limit:
        response["X-Truncated"] = "true"
    return response


def list_row(p: Payroll, rate_split: dict | None = None) -> dict:
    """One production payroll as the cycle pages list it: the payroll with the worker's code, department and bank
    details (the bank file is built from these rows), and (2026-12-05) what its Per-Day Shift Salary and Others parts
    paid (`rate_split`, production_pay_split.for_payrolls; null when its slip has no breakdown)."""
    emp = p.employee
    row = _payroll_json(p, _name(emp))
    row["rateSplit"] = rate_split
    row["employeeCode"] = emp.employee_code
    row["bankAccount"] = emp.bank_account or ""
    row["bankIfsc"] = emp.bank_ifsc or ""
    row["bankName"] = emp.bank_name or ""
    row["email"] = emp.email or ""
    row["departmentId"] = emp.department_id
    row["departmentName"] = emp.department.name if emp.department else None
    row["employeePayCycle"] = emp.production_pay_cycle
    # (2026-12-04) the pay category the row is stamped with (which page pays it): weekly / biweekly / monthly / unassigned
    row["payCategory"] = workflow.row_category(p)
    row["joinDate"] = emp.join_date or None
    return row


# ── one production payroll: change it, its breakdown, the run's progress ───────


def _production_row(request: Request, pk: int) -> Payroll | None:
    """One production period payroll in the caller's branch scope (a staff row is not on these routes: None)."""
    p = (
        scope_to_branch(Payroll.objects.select_related("employee"), request, field="employee__branch_id")
        .filter(pk=pk)
        .first()
    )
    if p is None or p.period_start is None or p.salary_mode != Payroll.SALARY_MODE_SHIFT:
        return None
    return p


@api_view(["PATCH"])
@require_hr
def production_payroll_detail(request: Request, pk: int) -> Response:
    """PATCH /api/payroll/production/<id>  { status?: "paid" | "pending", bonus?, deductions?, notes? }
    Mark as Cleared / Adjust one production payroll, under the Production Payroll rights (payroll_views.
    patch_production_payroll): never in a finalized period, never a salary marked Paid."""
    p = _production_row(request, pk)
    if p is None:
        return _error("Not found", 404)
    return patch_production_payroll(request, p)


@api_view(["GET"])
@require_hr
def production_payroll_breakdown(request: Request, pk: int) -> Response:
    """GET /api/payroll/production/<id>/breakdown: the day-by-day breakdown stored with one production payroll."""
    p = _production_row(request, pk)
    if p is None:
        return _error("Not found", 404)
    return breakdown_response(p)


@api_view(["GET"])
@require_hr
def production_generate_progress(request: Request) -> Response:
    """GET /api/payroll/production/generate-progress: the live progress of the payroll run (one run at a time, staff or
    production), for the pipeline shown while a cycle is generated."""
    from . import payroll_progress

    return Response(payroll_progress.snapshot())
