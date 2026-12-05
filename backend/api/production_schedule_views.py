"""Production pay-cycle schedule endpoints (owner 2026-12-03; the rules are in production_schedule.py and
production_schedule_actions.py). Settings -> Production Payroll -> Weekly / BiWeekly / Monthly uses them; Remove is offered
on the cycle's payroll page too.

    GET  /api/payroll/production/schedule?cycle=weekly
            the cycle's schedule as the server works it out: the rule history (effectiveFrom per rule) and its one-line
            summary, the frontier (last finalized / paid day), whether the schedule starts right after it (`aligned`), the
            next period and the ones after it, the periods with DRAFT payroll (what Remove can pick), what Reset would do,
            and what the caller may do
    GET  /api/payroll/production/schedule/preview?cycle=&weekStart=&anchorDate=
            the server's answer for values not saved yet: the first period after the change, the next periods, the draft
            payslips the new periods replace, any unpaid gap days, or why the values cannot be saved
    POST /api/payroll/production/schedule/reset   {cycle, confirm: true, reason?}
            realign after the last finalized period: the cycle's current rule from the day after it, and its DRAFT payroll
            after it removed (never a finalized / paid / Missed Payroll row; other cycles untouched)
    GET  /api/payroll/production/schedule/remove-preview?cycle=&periodStart=&periodEnd=
            what "Remove generated payroll" of one period deletes (drafts, inactive workers' too) and keeps
    POST /api/payroll/production/schedule/remove  {cycle, periodStart, periodEnd, reason, confirm: true}

Weekly source of truth (owner 2026-12-04, production_consolidation.py): only the WEEKLY schedule generates. For BiWeekly /
Monthly the old per-cycle schedule only describes their history rows: Reset answers 409 (their windows are counted from the
first week, GET payroll/production/consolidated/schedule); Remove still deletes an old per-cycle draft period.

Every route is under /api/payroll/production, so the permission middleware asks for production_payroll (view for a GET,
edit for a POST). Reset also needs edit on the cycle's Settings sub-tab (settings.production_payroll.<cycle>) and Remove the
Generate right (production_payroll.generate); both need a whole-company login (a period is one schedule for every unit) and
take the payroll run slot. Both write an Activity Logs line with what went.
"""

from __future__ import annotations

from datetime import date

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import production_period_workflow as workflow
from . import production_schedule as sched
from . import production_schedule_actions as actions
from .audit_utils import log_action
from .auth import require_hr
from .production_cycles import CYCLE_LABELS
from .user_settings import settings_for
from .view_common import error_response as _error

REASON_MIN, REASON_MAX = 3, 500


def _today() -> date:
    # read through production_period, like the rest of the schedule (a test freezes production_period.ist_today)
    from . import production_period

    return production_period.ist_today()


def _refused(exc: sched.ScheduleRefused) -> Response:
    return Response({"error": str(exc), **exc.details}, status=exc.status)


def _may_reset(request, cycle: str) -> tuple[bool, str | None]:
    if not workflow.is_whole_company(request):
        return False, workflow.WHOLE_COMPANY_ONLY
    if workflow.level(request, f"settings.production_payroll.{cycle}") != "edit":
        return False, f"Your role may not change Settings -> Production Payroll -> {CYCLE_LABELS[cycle]}."
    if not workflow.can(request, workflow.KEY_GENERATE):
        return False, "Your role may not generate production payroll, so it may not remove draft payroll either."
    return True, None


def _may_remove(request) -> tuple[bool, str | None]:
    if not workflow.is_whole_company(request):
        return False, workflow.WHOLE_COMPANY_ONLY
    if not workflow.can(request, workflow.KEY_GENERATE):
        return False, "Your role may not generate production payroll, so it may not remove draft payroll either."
    return True, None


def _reason(raw) -> str:
    text = " ".join(str(raw or "").split())
    if len(text) < REASON_MIN:
        raise sched.ScheduleRefused("Give a short reason (a few words): it is kept in the Activity Logs.", 400)
    return text[:REASON_MAX]


def _period(source) -> tuple[date, date]:
    try:
        start = date.fromisoformat(str(source.get("periodStart") or ""))
        end = date.fromisoformat(str(source.get("periodEnd") or ""))
    except ValueError:
        raise sched.ScheduleRefused("periodStart and periodEnd must be dates (YYYY-MM-DD).", 400) from None
    if end < start:
        raise sched.ScheduleRefused("periodEnd cannot be before periodStart.", 400)
    return start, end


def _confirmed(source) -> bool:
    value = source.get("confirm")
    return value is True or str(value).strip().lower() in ("1", "true", "yes")


@api_view(["GET"])
@require_hr
def production_schedule(request: Request) -> Response:
    try:
        cycle = actions.parse_cycle(request.query_params.get("cycle"))
    except sched.ScheduleRefused as exc:
        return _refused(exc)
    ps = settings_for(request)
    today = _today()
    edge = sched.frontier(cycle)
    out = {
        "cycle": cycle,
        "label": CYCLE_LABELS[cycle],
        "frontier": edge.isoformat() if edge else None,
        "history": sched.history_json(ps, cycle),
        "historyText": sched.history_line(ps, cycle),
        "configError": None,
        "aligned": True,
        "current": None,
        "next": None,
        "then": [],
    }
    try:
        view = actions.schedule_view(ps, cycle, today, edge)
        out.update({k: view[k] for k in ("current", "next", "then", "aligned")})
    except sched.InvalidPeriodConfig as exc:
        out["configError"] = str(exc)
    from .production_cycles import CONSOLIDATED

    may_reset, reset_why = _may_reset(request, cycle)
    if cycle in CONSOLIDATED:
        # (2026-12-04) the old per-cycle schedule of BiWeekly / Monthly describes their history only
        may_reset, reset_why = False, "BiWeekly and Monthly consolidate the weekly payroll: nothing to reset."
        out["consolidated"] = True
    may_remove, remove_why = _may_remove(request)
    out.update(
        {
            "generatedPeriods": actions.generated_periods(cycle, ps),
            "reset": actions.reset_plan(ps, cycle, today),
            "wholeCompany": workflow.is_whole_company(request),
            "can": {"reset": may_reset, "remove": may_remove},
            "why": {"reset": reset_why, "remove": remove_why},
        }
    )
    return Response(out)


@api_view(["GET"])
@require_hr
def production_schedule_preview(request: Request) -> Response:
    q = request.query_params
    try:
        cycle = actions.parse_cycle(q.get("cycle"))
    except sched.ScheduleRefused as exc:
        return _refused(exc)
    values = {}
    if "weekStart" in q:
        values["weekStart"] = q.get("weekStart")
    if "anchorDate" in q:
        values["anchorDate"] = q.get("anchorDate") or None
    return Response(actions.preview_change(settings_for(request), cycle, values, _today()))


@api_view(["POST"])
@require_hr
def production_schedule_reset(request: Request) -> Response:
    data = request.data if isinstance(request.data, dict) else {}
    try:
        cycle = actions.parse_cycle(data.get("cycle"))
    except sched.ScheduleRefused as exc:
        return _refused(exc)
    from .production_cycles import CONSOLIDATED

    if cycle in CONSOLIDATED:
        return Response(
            {
                "error": (
                    f"{CYCLE_LABELS[cycle]} is not generated per period any more (4 Dec 2026): its windows consolidate the "
                    f"weekly payroll and are counted from the {CYCLE_LABELS[cycle]} first week (Settings). Nothing to reset."
                ),
                "code": "consolidated",
            },
            status=409,
        )
    allowed, why = _may_reset(request, cycle)
    if not allowed:
        return _error(why, 403)
    if not _confirmed(data):
        return _error("Confirm the reset (confirm: true) after checking the draft payroll it removes.")
    reason = " ".join(str(data.get("reason") or "").split())[:REASON_MAX]
    from . import payroll_progress

    if not payroll_progress.try_begin_run():
        return _error("A payroll run is in progress. Wait for it to finish, then press Reset again.", 409)
    try:
        result = actions.reset_cycle(cycle, today=_today())
    except sched.ScheduleRefused as exc:
        return _refused(exc)
    finally:
        payroll_progress.end_run()
    label = CYCLE_LABELS[cycle]
    first = (result["after"] or {}).get("next") or {}
    log_action(
        request,
        "update",
        "payroll",
        description=(
            f"{label} pay periods reset (Settings > Production Payroll > {label}): the current period rule applies "
            + (
                f"from {result['effectiveFrom']}, after the last finalized day {result['frontier']}"
                if result["effectiveFrom"]
                else "to every period (nothing finalized or paid yet)"
            )
            + (f"; next period {first.get('periodStart')} to {first.get('periodEnd')}" if first else "")
            + f"; {result['people']} draft payslip(s) of {len(result['removed'])} period(s) removed"
            + (f". Reason: {reason}" if reason else "")
        ),
        old_values={
            "removedDrafts": [
                {k: r[k] for k in ("payrollId", "employeeCode", "periodStart", "periodEnd", "net")}
                for r in result["removedRows"]
            ],
            "excessMoved": result["excessMoved"],
        },
        new_values={"cycle": cycle, "effectiveFrom": result["effectiveFrom"], "history": result["after"]["history"]},
    )
    return Response(result)


@api_view(["GET"])
@require_hr
def production_schedule_remove_preview(request: Request) -> Response:
    q = request.query_params
    try:
        cycle = actions.parse_cycle(q.get("cycle"))
        start, end = _period(q)
    except sched.ScheduleRefused as exc:
        return _refused(exc)
    plan = actions.removal_plan(cycle, start, end)
    allowed, why = _may_remove(request)
    plan["can"] = allowed and plan["refusal"] is None
    plan["why"] = why
    return Response(plan)


@api_view(["POST"])
@require_hr
def production_schedule_remove(request: Request) -> Response:
    data = request.data if isinstance(request.data, dict) else {}
    try:
        cycle = actions.parse_cycle(data.get("cycle"))
        start, end = _period(data)
        reason = _reason(data.get("reason"))
    except sched.ScheduleRefused as exc:
        return _refused(exc)
    allowed, why = _may_remove(request)
    if not allowed:
        return _error(why, 403)
    if not _confirmed(data):
        return _error("Confirm the removal (confirm: true) after checking the payslips it removes.")
    from . import payroll_progress

    if not payroll_progress.try_begin_run():
        return _error("A payroll run is in progress. Wait for it to finish, then remove again.", 409)
    try:
        result = actions.remove_period(cycle, start, end)
    except sched.ScheduleRefused as exc:
        return _refused(exc)
    finally:
        payroll_progress.end_run()
    label = workflow.period_label(cycle, start, end)
    log_action(
        request,
        "delete",
        "payroll",
        description=(
            f"Removed the generated (draft) production payroll of {label}: {result['people']} payslip(s), net "
            f"Rs {result['net']:.2f}"
            + (f"; kept {len(result['kept'])} paid / Missed Payroll row(s)" if result["kept"] else "")
            + f". Reason: {reason}"
        ),
        old_values={
            "removedDrafts": [
                {k: r[k] for k in ("payrollId", "employeeCode", "name", "employeeStatus", "net")}
                for r in result["rows"]
            ],
            "excessKept": result["excess"],
        },
        new_values={"cycle": cycle, "periodStart": start.isoformat(), "periodEnd": end.isoformat(), "reason": reason},
    )
    return Response({**result, "reason": reason})
