"""
What changes the production pay-cycle schedule (production_schedule.py, owner 2026-12-03):

    a Settings save    Settings -> Production Payroll -> Weekly / BiWeekly / Monthly (PUT /api/payroll-settings, prodCycles):
                       apply_settings_change(). A changed week start or first period start applies from F = frontier + 1
                       (a dated history entry, the changeover period first); with nothing finalized or paid yet it simply
                       replaces the rule. A first period start inside a finalized period is refused; a BiWeekly / Monthly
                       first period start is moved FORWARD to the start weekday (never earlier than chosen). Saving the
                       same rule again realigns a schedule that does not start right after the frontier (a rule changed
                       before 2026-12-03). The view writes one audit line per cycle with the old and the new values.
    a preview          preview_change(): the server's own answer for values not saved yet (first period after the change,
                       the next periods, the draft payslips that the new periods replace, any unpaid gap days).
    Reset              reset_cycle(): realign after the last finalized period. Re-applies the cycle's current rule from F
                       and removes the cycle's DRAFT payrolls after the frontier (inactive workers' too); finalized / paid
                       rows and Missed Payroll rows are never touched. Their Excess / Detection entries move to the new
                       period holding their first day. Other cycles are untouched.
    Remove             remove_period(): delete the DRAFT payrolls of one period of one cycle (with a reason). Refused for
                       a finalized / paid (or confirmed) period; paid rows and Missed Payroll rows are kept and listed.

Every write holds the payroll run slot (payroll_progress), so it never runs under a Generate, Payroll Done or the
automatic run.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.db import transaction

from . import production_schedule as sched
from . import settings_history
from .production_cycles import CYCLE_LABELS, CYCLES, cycle_config, normalize_cycle

ONE_DAY = sched.ONE_DAY


class _Cycles:
    """A stand-in PayrollSettings holding only prod_cycles (and the shared late values the cycle config reads)."""

    def __init__(self, prod_cycles, ps=None):
        self.prod_cycles = prod_cycles
        self.prod_late_free_allowance = getattr(ps, "prod_late_free_allowance", 0) if ps is not None else 0
        self.prod_late_deduction_slabs = getattr(ps, "prod_late_deduction_slabs", None) if ps is not None else None


def _period_json(period, today: date | None = None) -> dict | None:
    if period is None:
        return None
    out = {
        "periodStart": period[0].isoformat(),
        "periodEnd": period[1].isoformat(),
        "days": (period[1] - period[0]).days + 1,
        "label": sched.fmt_range(*period),
    }
    if today is not None:
        out["periodEnded"] = period[1] < today
    return out


def _closed_holding(cycle: str, day: date):
    """A finalized period of the cycle (or a period of a paid payroll) that holds `day`, as (start, end); else None."""
    from .models import Payroll, ProductionPeriodClose

    close = (
        ProductionPeriodClose.objects.filter(cycle=cycle, period_start__lte=day, period_end__gte=day)
        .values_list("period_start", "period_end")
        .first()
    )
    if close:
        return close
    return (
        sched.cycle_rows(cycle)
        .filter(payment_status=Payroll.PAYMENT_PAID, period_start__lte=day, period_end__gte=day)
        .values_list("period_start", "period_end")
        .first()
    )


def _seed(before, cycle: str) -> list[dict]:
    """The cycle's rules before the save as history entries (the stored history, or the one live rule from the start)."""
    return [rule.entry() for rule in sched.rules_of(_Cycles(before), cycle)]


# ─────────────────────────────────────────────────────────────────────────────
#  A Settings save
# ─────────────────────────────────────────────────────────────────────────────


def apply_settings_change(before, after, patch, *, ps=None) -> tuple[dict | None, list[dict], str | None]:
    """`before`: prod_cycles as stored; `after`: merge_prod_cycles(before, patch). Returns (prod_cycles to store, one
    change per cycle whose period rule changed or was realigned -for the audit log-, a problem sentence or None)."""
    after = {k: (dict(v) if isinstance(v, dict) else v) for k, v in (after or {}).items()}
    changes: list[dict] = []
    for name, values in (patch or {}).items():
        cycle = normalize_cycle(name)
        if cycle is None or not isinstance(values, dict):
            continue
        if "weekStart" not in values and "anchorDate" not in values:
            continue
        old_rules = sched.rules_of(_Cycles(before, ps), cycle)
        old_live = old_rules[-1]
        new_cfg = cycle_config(_Cycles(after, ps), cycle)
        entry = after.setdefault(cycle, {})
        typed = new_cfg.anchor_date if "anchorDate" in values and new_cfg.anchor_date != old_live.first_start else None
        week_changed = new_cfg.week_start != old_live.week_start
        label = CYCLE_LABELS[cycle]

        if typed is not None:
            held = _closed_holding(cycle, typed)
            if held is not None:
                edge = sched.frontier(cycle)
                return (
                    None,
                    [],
                    f"{label} first period start {sched.fmt_day(typed)} is inside {sched.fmt_range(*held)}, which is "
                    f"finalized or paid: choose a date after {sched.fmt_day(edge or held[1])}. Periods already finalized "
                    "or paid never move.",
                )

        # never earlier than chosen: a first period start moves FORWARD to the start weekday (owner 2026-12-03)
        new_anchor = new_cfg.anchor_date
        if new_anchor is not None and (typed is not None or week_changed):
            base = typed
            if base is None:
                try:
                    base = old_live.anchor if old_live.first_start is not None else new_anchor
                except sched.InvalidPeriodConfig:
                    base = new_anchor
            new_anchor = sched.forward_to(base, new_cfg.week_start)
            entry["anchorDate"] = new_anchor.isoformat()

        new_rule = sched.Rule(cycle, None, new_cfg.week_start, new_anchor)
        grid_changed = not old_live.same_grid(new_rule)
        edge = sched.frontier(cycle)
        effective = None
        realigned = False
        if edge is None:
            if grid_changed:
                entry.pop("history", None)  # nothing finalized or paid yet: the new rule is the rule for every day
        else:
            effective = edge + ONE_DAY
            try:
                misaligned = sched.Schedule(cycle, old_rules).period_of(effective)[0] != effective
            except sched.InvalidPeriodConfig:
                misaligned = False
            if grid_changed or misaligned:
                realigned = not grid_changed
                entry["history"] = settings_history.appended(
                    _seed(before, cycle),
                    {k: v for k, v in new_rule.entry().items() if k != "from"},
                    effective,
                )
            else:
                effective = None
        if not grid_changed and effective is None and new_anchor == new_cfg.anchor_date:
            if new_cfg.week_start == old_live.week_start and new_cfg.anchor_date == old_live.first_start:
                continue  # nothing about the periods changed
        first = None
        try:
            new_schedule = sched.schedule_of(_Cycles(after, ps), cycle)
            if effective is not None:
                first = new_schedule.period_of(effective)
        except sched.InvalidPeriodConfig:
            pass
        changes.append(
            {
                "cycle": cycle,
                "label": label,
                "old": {
                    "weekStart": old_live.week_start,
                    "anchorDate": old_live.first_start.isoformat() if old_live.first_start else None,
                },
                "new": {
                    "weekStart": new_cfg.week_start,
                    "anchorDate": new_anchor.isoformat() if new_anchor else None,
                },
                "frontier": edge.isoformat() if edge else None,
                "effectiveFrom": effective.isoformat() if effective else None,
                "firstPeriod": _period_json(first),
                "gridChanged": grid_changed,
                "realigned": realigned,
                "anchorMoved": bool(
                    new_cfg.anchor_date and new_anchor and new_anchor != (typed or new_cfg.anchor_date)
                ),
            }
        )
    return after, changes, None


def change_text(change: dict) -> str:
    """One audit sentence for a cycle's change."""
    label = change["label"]
    parts = []
    if change["old"]["weekStart"] != change["new"]["weekStart"]:
        parts.append(f"week start {change['old']['weekStart']} -> {change['new']['weekStart']}")
    if change["old"]["anchorDate"] != change["new"]["anchorDate"]:
        parts.append(f"first period start {change['old']['anchorDate'] or '(none)'} -> {change['new']['anchorDate']}")
    what = "; ".join(parts) or "same rule, realigned"
    if change["effectiveFrom"]:
        first = change["firstPeriod"]
        when = (
            f" from {change['effectiveFrom']} (after the last finalized day {change['frontier']}"
            + (f"; first period {first['periodStart']} to {first['periodEnd']}" if first else "")
            + ")"
        )
    else:
        when = " (nothing finalized or paid yet: applies to every period)"
    return f"{label} pay period changed (Settings > Production Payroll > {label}): {what}{when}"


# ─────────────────────────────────────────────────────────────────────────────
#  Drafts of a cycle
# ─────────────────────────────────────────────────────────────────────────────


def _draft_rows(cycle: str, *, after: date | None = None, period=None):
    """DRAFT production payrolls of the cycle (any worker, active or not): not marked Paid, not in a finalized period, never a
    Missed Payroll row. `after`: only periods ending after that day; `period`: one period."""
    from .models import Payroll
    from .production_coverage import FinalRule

    rows = sched.cycle_rows(cycle).exclude(payment_status=Payroll.PAYMENT_PAID).select_related("employee")
    if after is not None:
        rows = rows.filter(period_end__gt=after)
    if period is not None:
        rows = rows.filter(period_start=period[0], period_end=period[1])
    is_final = FinalRule()
    return [
        p
        for p in rows.order_by("period_start", "employee_id", "id")
        if not is_final(p.pay_cycle, p.period_start, p.period_end, p.payment_status)
    ]


def group_by_period(rows, schedule: sched.Schedule | None = None) -> list[dict]:
    """[{periodStart, periodEnd, label, people, inactive, net, onSchedule}] oldest first."""
    groups: dict[tuple, dict] = {}
    for p in rows:
        key = (p.period_start, p.period_end)
        g = groups.setdefault(
            key,
            {
                **_period_json(key),
                "people": 0,
                "inactive": 0,
                "net": Decimal("0"),
                "onSchedule": None,
            },
        )
        g["people"] += 1
        g["inactive"] += 0 if (p.employee.status or "") == "active" else 1
        g["net"] += Decimal(str(p.final_salary or 0))
    out = []
    for key in sorted(groups):
        g = groups[key]
        g["net"] = float(g["net"])
        if schedule is not None:
            try:
                g["onSchedule"] = schedule.is_period(*key)
            except sched.InvalidPeriodConfig:
                g["onSchedule"] = None
        out.append(g)
    return out


def generated_periods(cycle: str, ps, limit: int = 26) -> list[dict]:
    """The periods of the cycle that have DRAFT payrolls (what "Remove generated payroll" can pick), newest first."""
    try:
        schedule = sched.schedule_of(ps, cycle)
    except sched.InvalidPeriodConfig:
        schedule = None
    groups = group_by_period(_draft_rows(cycle), schedule)
    return list(reversed(groups))[:limit]


# ─────────────────────────────────────────────────────────────────────────────
#  The server's preview of a change (Settings, before saving)
# ─────────────────────────────────────────────────────────────────────────────


def schedule_view(ps_like, cycle: str, today: date, edge) -> dict:
    schedule = sched.schedule_of(ps_like, cycle)
    nxt = sched.next_period(ps_like, cycle, today, None, schedule, edge)
    return {
        # the period holding today, the next one to generate and the three after it (the Settings card's strip)
        "current": _period_json(schedule.period_of(today), today),
        "next": _period_json(nxt, today),
        "then": [_period_json(p, today) for p in schedule.ahead(nxt, 3)],
        "history": sched.history_json(ps_like, cycle),
        "historyText": sched.history_line(ps_like, cycle),
        "aligned": edge is None or schedule.period_of(edge + ONE_DAY)[0] == edge + ONE_DAY,
    }


def preview_change(ps, cycle: str, values: dict, today: date) -> dict:
    """What saving `values` ({weekStart?, anchorDate?}) for the cycle would do, worked out by the server, nothing saved."""
    from .production_cycles import merge_prod_cycles

    label = CYCLE_LABELS[cycle]
    edge = sched.frontier(cycle)
    out: dict = {
        "cycle": cycle,
        "label": label,
        "frontier": edge.isoformat() if edge else None,
        "problem": None,
        "current": None,
        "proposed": None,
        "change": None,
        "draftsReplaced": [],
        "gapDays": [],
    }
    before = ps.prod_cycles
    try:
        out["current"] = schedule_view(_Cycles(before, ps), cycle, today, edge)
    except sched.InvalidPeriodConfig as exc:
        out["current"] = {"error": str(exc)}
    patch = {cycle: {k: v for k, v in values.items() if k in ("weekStart", "anchorDate")}}
    merged, problem = merge_prod_cycles(before, patch)
    if problem:
        out["problem"] = problem
        return out
    stored, changes, problem = apply_settings_change(before, merged, patch, ps=ps)
    if problem:
        out["problem"] = problem
        return out
    proposed_ps = _Cycles(stored, ps)
    try:
        view = schedule_view(proposed_ps, cycle, today, edge)
    except sched.InvalidPeriodConfig as exc:
        out["problem"] = str(exc)
        return out
    change = changes[0] if changes else None
    cfg = cycle_config(proposed_ps, cycle)
    out["proposed"] = {
        **view,
        "weekStart": cfg.week_start,
        "anchorDate": cfg.anchor_date.isoformat() if cfg.anchor_date else None,
        "firstPeriod": change["firstPeriod"] if change else None,
        "effectiveFrom": change["effectiveFrom"] if change else None,
    }
    out["change"] = change
    schedule = sched.schedule_of(proposed_ps, cycle)
    # the cycle's drafts after the frontier that are not periods of the new schedule: generating the new periods
    # replaces them (their days are paid once, by the new periods; nothing finalized or paid is ever touched)
    off = [p for p in _draft_rows(cycle, after=edge) if not schedule.is_period(p.period_start, p.period_end)]
    out["draftsReplaced"] = group_by_period(off, schedule)
    nxt = view["next"]
    if edge is not None and nxt and date.fromisoformat(nxt["periodStart"]) > edge + ONE_DAY:
        from .production_coverage import ranges_json

        out["gapDays"] = ranges_json([(edge + ONE_DAY, date.fromisoformat(nxt["periodStart"]) - ONE_DAY)])
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  Reset: realign after the last finalized period
# ─────────────────────────────────────────────────────────────────────────────


def _reset_prod_cycles(ps, cycle: str, edge) -> dict:
    """prod_cycles after a Reset of `cycle`: its live rule from F (history), or the live rule for every day (no frontier)."""
    stored = {k: (dict(v) if isinstance(v, dict) else v) for k, v in (ps.prod_cycles or {}).items()}
    entry = stored.setdefault(cycle, {})
    if edge is None:
        entry.pop("history", None)
    else:
        live = sched.live_rule(ps, cycle)
        entry["history"] = settings_history.appended(
            _seed(ps.prod_cycles, cycle),
            {k: v for k, v in live.entry().items() if k != "from"},
            edge + ONE_DAY,
        )
    return stored


def reset_plan(ps, cycle: str, today: date) -> dict:
    """What Reset would do (nothing saved): the frontier, the first period after it, and the drafts it removes."""
    edge = sched.frontier(cycle)
    stored = _reset_prod_cycles(ps, cycle, edge)
    after = _Cycles(stored, ps)
    try:
        view = schedule_view(after, cycle, today, edge)
        problem = None
    except sched.InvalidPeriodConfig as exc:
        view, problem = None, str(exc)
    schedule = None if problem else sched.schedule_of(after, cycle)
    drafts = group_by_period(_draft_rows(cycle, after=edge), schedule)
    return {
        "cycle": cycle,
        "label": CYCLE_LABELS[cycle],
        "frontier": edge.isoformat() if edge else None,
        "effectiveFrom": (edge + ONE_DAY).isoformat() if edge else None,
        "after": view,
        "drafts": drafts,
        "people": sum(g["people"] for g in drafts),
        "net": round(sum(g["net"] for g in drafts), 2),
        "problem": problem,
    }


def reset_cycle(cycle: str, *, today: date) -> dict:
    """Reset (the CALLER holds the payroll run slot): store the realigned history and delete the cycle's drafts after the
    frontier, all or nothing. Raises ScheduleRefused when the rule is not complete."""
    from .models import PayrollSettings
    from .production_drafts import DraftReplaceRefused, delete_drafts

    with transaction.atomic():
        ps = PayrollSettings.objects.select_for_update().get(pk=PayrollSettings.get().pk)
        edge = sched.frontier(cycle)
        stored = _reset_prod_cycles(ps, cycle, edge)
        after = _Cycles(stored, ps)
        try:
            schedule = sched.schedule_of(after, cycle)
            schedule.period_of(today)
        except sched.InvalidPeriodConfig as exc:
            raise sched.ScheduleRefused(str(exc), 400) from None
        rows = _draft_rows(cycle, after=edge)
        groups = group_by_period(rows, schedule)
        effective = edge + ONE_DAY if edge else None

        def target(p):
            # the entries of a removed draft go to the new period holding its first day after the frontier
            day = max(p.period_start, effective) if effective else p.period_start
            new = schedule.period_of(day)
            return None if new == (p.period_start, p.period_end) else new

        try:
            removed = delete_drafts(rows, cycle, target)
        except DraftReplaceRefused as exc:
            raise sched.ScheduleRefused(str(exc)) from None
        ps.prod_cycles = stored
        ps.save(update_fields=["prod_cycles"])
    view = schedule_view(after, cycle, today, edge)
    return {
        "cycle": cycle,
        "label": CYCLE_LABELS[cycle],
        "frontier": edge.isoformat() if edge else None,
        "effectiveFrom": effective.isoformat() if effective else None,
        "after": view,
        "removed": groups,
        "removedRows": removed["rows"],
        "people": sum(g["people"] for g in groups),
        "net": round(sum(g["net"] for g in groups), 2),
        "excessMoved": removed["excessMoved"],
    }


# ─────────────────────────────────────────────────────────────────────────────
#  Remove generated payroll (drafts of one period)
# ─────────────────────────────────────────────────────────────────────────────


def _confirmed(cycle: str, start: date, end: date) -> bool:
    """Whether the period workflow says the period is CONFIRMED (a state the period workflow may add): read through its
    own helper when it has one, so this module never needs to know how it is stored."""
    from . import production_period_workflow as workflow

    check = getattr(workflow, "is_confirmed", None)
    if not callable(check):
        return False
    try:
        return bool(check(cycle, start, end))
    except Exception:  # noqa: BLE001 - a helper with another signature: treat as not confirmed, the lock below still holds
        return False


def removal_refusal(cycle: str, start: date, end: date) -> str | None:
    from . import production_period_workflow as workflow

    close = workflow.period_close(cycle, start, end)
    label = workflow.period_label(cycle, start, end)
    if close is not None:
        state = "paid" if close.paid_at else "finalized (Payroll Done)"
        return f"{label} is {state}: its payroll is never removed."
    if _confirmed(cycle, start, end):
        return f"{label} is confirmed: undo the confirmation first. Its payroll is not removed."
    return None


def removal_plan(cycle: str, start: date, end: date) -> dict:
    """What "Remove generated payroll" of one period would delete (drafts only) and keep, nothing deleted."""
    from .models import Payroll
    from .payroll_excess import production_entries_of
    from .production_period_workflow import cycle_q

    rows = list(
        Payroll.objects.filter(salary_mode=Payroll.SALARY_MODE_SHIFT, period_start=start, period_end=end)
        .filter(cycle_q(cycle))
        .select_related("employee")
        .order_by("employee__first_name", "employee__last_name", "id")
    )
    drafts, kept = [], []
    for p in rows:
        emp = p.employee
        row = {
            "payrollId": p.pk,
            "employeeId": emp.id,
            "employeeCode": emp.employee_code,
            "name": f"{emp.first_name} {emp.last_name}".strip(),
            "employeeStatus": emp.status,
            "net": float(p.final_salary or 0),
            "cleared": p.status == Payroll.STATUS_PAID,
            "parked": bool(p.new_joiner_parked),
        }
        if p.source == Payroll.SOURCE_MISSED_PAYROLL:
            kept.append({**row, "why": "Added on the Missed Payroll page: never removed here."})
        elif p.payment_status == Payroll.PAYMENT_PAID:
            kept.append({**row, "why": "Marked Paid: a paid salary is never removed."})
        else:
            drafts.append(row)
    excess = []
    for row in drafts:
        excess.extend(production_entries_of(row["employeeId"], (start, end)))
    refusal = removal_refusal(cycle, start, end)
    if refusal is None and not drafts:
        refusal = f"There is no draft payroll to remove for {CYCLE_LABELS[cycle]} {sched.fmt_range(start, end)}."
    return {
        "cycle": cycle,
        "label": CYCLE_LABELS[cycle],
        **_period_json((start, end)),
        "rows": drafts,
        "people": len(drafts),
        "inactive": sum(1 for r in drafts if r["employeeStatus"] != "active"),
        "net": round(sum(r["net"] for r in drafts), 2),
        "kept": kept,
        "excess": excess,
        "refusal": refusal,
    }


def remove_period(cycle: str, start: date, end: date) -> dict:
    """Delete the DRAFT payrolls of one period (the CALLER holds the payroll run slot and checked the reason). Raises
    ScheduleRefused for a finalized / paid / confirmed period or when there is nothing to remove."""
    from .models import Payroll
    from .production_drafts import DraftReplaceRefused, delete_drafts
    from .production_period_workflow import cycle_q

    with transaction.atomic():
        plan = removal_plan(cycle, start, end)
        if plan["refusal"]:
            raise sched.ScheduleRefused(plan["refusal"])
        ids = [r["payrollId"] for r in plan["rows"]]
        rows = list(
            Payroll.objects.select_related("employee")
            .filter(id__in=ids, period_start=start, period_end=end)
            .filter(cycle_q(cycle))
            .exclude(payment_status=Payroll.PAYMENT_PAID)
            .exclude(source=Payroll.SOURCE_MISSED_PAYROLL)
        )
        try:
            removed = delete_drafts(rows, cycle, None)
        except DraftReplaceRefused as exc:
            raise sched.ScheduleRefused(str(exc)) from None
    return {**plan, "removedRows": removed["rows"], "refusal": None}


def parse_cycle(raw) -> str:
    cycle = normalize_cycle(raw)
    if cycle is None:
        raise sched.ScheduleRefused("Choose a pay cycle: weekly, biweekly or monthly.", 400)
    return cycle


__all__ = [
    "CYCLES",
    "apply_settings_change",
    "change_text",
    "generated_periods",
    "preview_change",
    "removal_plan",
    "remove_period",
    "reset_cycle",
    "reset_plan",
]
