"""BiWeekly / Monthly consolidated windows (owner 2026-12-04; the rules are in production_consolidation.py). Every route
takes `cycle` = biweekly | monthly and a window as periodStart + periodEnd (windowStart / windowEnd accepted too; omitted on
a GET: the window due next).

    GET  /api/payroll/production/consolidated/windows?cycle[&back=6][&from=&to=][&around=YYYY-MM-DD]
            the window picker: windows around the next one due (or every window touching from..to), newest first, each with
            its weeks and their Weekly-page states, its state (open / ready / finalized / paid) and its row count
    GET  /api/payroll/production/consolidated/window?cycle&periodStart&periodEnd
            where a window stands: weeks, state, counts and sums, why Finalize is blocked, its batches, what the caller may do
    GET  /api/payroll/production/consolidated/rows?cycle&periodStart&periodEnd
            the window's workers: each week's figures and state, the sums, held / waiting / missing weeks
    GET  /api/payroll/production/consolidated/history?cycle
            the category's OLD per-cycle periods (before 2026-12-04), newest first, each with its state, rows, net and
            batches; open one with the old period endpoints (period-workflow answers it with `history: true`)
    GET  /api/payroll/production/consolidated/schedule?cycle[&firstWeek=YYYY-MM-DD]
            the first week (saved or derived), the last finalized window and the windows around today; with firstWeek a
            preview of that first week (or why it cannot be saved)
    POST /api/payroll/production/consolidated/finalize  {cycle, periodStart, periodEnd}
    POST /api/payroll/production/consolidated/unlock    {cycle, periodStart, periodEnd, reason}
    POST /api/payroll/production/consolidated/paid      {cycle, periodStart, periodEnd, paidOn}   ONE new payment batch
    POST /api/payroll/production/consolidated/hold      {cycle, periodStart, periodEnd, employeeIds, hold, reason}
    GET  /api/payroll/production/consolidated/statement?cycle&periodStart&periodEnd          (JSON, one line per worker)
    GET  /api/payroll/production/consolidated/download/statement?cycle&periodStart&periodEnd&fmt=pdf|xlsx

A window's batches, their statements and bank files are the production batch routes (payroll/production/batches?cycle&
periodStart&periodEnd, batch?id=, batch/download/...). Every route is under /api/payroll/production (permission_tree.py:
Finalize / Unlock = production_payroll.finalize, Mark as Paid = .mark_paid, Hold = .hold, the statement = .exports). Finalize,
Unlock and Mark as Paid need a whole-company login (403 otherwise) and take the payroll run slot.
"""

from __future__ import annotations

from datetime import date

from django.http import HttpResponse
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import production_consolidation as consolidation
from . import production_payment_batches as batches
from . import production_period_workflow as wf
from .audit_utils import log_action
from .auth import require_hr
from .production_schedule import InvalidPeriodConfig
from .user_settings import settings_for
from .view_common import error_response as _error

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _refused(exc: consolidation.ConsolidationRefused) -> Response:
    return Response({"error": str(exc), **exc.details}, status=exc.status)


def _window(source, request):
    """(category, window, ps) or the error response."""
    ps = settings_for(request)
    try:
        category = consolidation.parse_category(source.get("cycle"))
        window = consolidation.parse_window(source, ps, category)
    except consolidation.ConsolidationRefused as exc:
        return _refused(exc)
    return category, window, ps


def _file(content: bytes, filename: str, content_type: str) -> HttpResponse:
    response = HttpResponse(content, content_type=content_type)
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    response["Access-Control-Expose-Headers"] = "Content-Disposition"
    return response


# ─────────────────────────────────────────────────────────────────────────────
#  Reading
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def consolidated_windows(request: Request) -> Response:
    q = request.query_params
    ps = settings_for(request)
    try:
        category = consolidation.parse_category(q.get("cycle"))
        wins = consolidation.windows_for(ps, category)
        nxt = consolidation.next_window(ps, category, wins=wins)
        if q.get("from") or q.get("to"):
            first = date.fromisoformat(str(q.get("from") or q.get("to"))[:10])
            last = date.fromisoformat(str(q.get("to") or q.get("from"))[:10])
            if last < first or (last - first).days > 400:
                return _error("from and to must be in order and at most 400 days apart")
            periods = sorted(wins.between(first, last), reverse=True)
        else:
            back = max(1, min(26, int(q.get("back") or 6)))
            periods = consolidation.recent_windows(ps, category, back=back)
        if q.get("around"):
            held = wins.window_of(date.fromisoformat(str(q.get("around"))[:10]))
            if held not in periods:
                periods = sorted([*periods, held], reverse=True)
    except consolidation.ConsolidationRefused as exc:
        return _refused(exc)
    except (ValueError, InvalidPeriodConfig) as exc:
        return _error(str(exc))
    return Response(
        {
            "cycle": category,
            "label": consolidation.label_of(category),
            "windowWeeks": consolidation.WINDOW_WEEKS[category],
            "next": {"periodStart": nxt[0].isoformat(), "periodEnd": nxt[1].isoformat()},
            "windows": consolidation.windows_json(request, category, periods, wins, nxt),
        }
    )


@api_view(["GET"])
@require_hr
def consolidated_window(request: Request) -> Response:
    picked = _window(request.query_params, request)
    if isinstance(picked, Response):
        return picked
    category, window, ps = picked
    return Response(consolidation.status(request, category, window, ps))


@api_view(["GET"])
@require_hr
def consolidated_rows(request: Request) -> Response:
    picked = _window(request.query_params, request)
    if isinstance(picked, Response):
        return picked
    category, window, ps = picked
    return Response(consolidation.rows_json(request, category, window, ps))


@api_view(["GET"])
@require_hr
def consolidated_history(request: Request) -> Response:
    """The category's old per-cycle periods (before 2026-12-04), newest first: read-only history on its page."""
    try:
        category = consolidation.parse_category(request.query_params.get("cycle"))
    except consolidation.ConsolidationRefused as exc:
        return _refused(exc)
    return Response(consolidation.history_json(request, category))


@api_view(["GET"])
@require_hr
def consolidated_schedule(request: Request) -> Response:
    q = request.query_params
    try:
        category = consolidation.parse_category(q.get("cycle"))
    except consolidation.ConsolidationRefused as exc:
        return _refused(exc)
    proposed = None
    if q.get("firstWeek"):
        try:
            proposed = date.fromisoformat(str(q.get("firstWeek"))[:10])
        except ValueError:
            return _error("firstWeek must be a date (YYYY-MM-DD)")
    try:
        return Response(consolidation.schedule_json(request, category, settings_for(request), proposed))
    except InvalidPeriodConfig as exc:
        return _error(str(exc))


# ─────────────────────────────────────────────────────────────────────────────
#  Finalize, Unlock, Mark as Paid, Hold
# ─────────────────────────────────────────────────────────────────────────────


def _run_slot_busy(what: str) -> Response:
    return _error(f"A payroll run is in progress. Wait for it to finish, then {what} again.", 409)


@api_view(["POST"])
@require_hr
def consolidated_finalize(request: Request) -> Response:
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    picked = _window(request.data, request)
    if isinstance(picked, Response):
        return picked
    category, window, ps = picked
    from . import payroll_progress

    if not payroll_progress.try_begin_run():
        return _run_slot_busy("finalize")
    try:
        close = consolidation.finalize(category, window, wf.actor_name(request), ps)
    except consolidation.ConsolidationRefused as exc:
        return _refused(exc)
    except InvalidPeriodConfig as exc:
        return _error(str(exc))
    finally:
        payroll_progress.end_run()
    snap = close.snapshot or {}
    log_action(
        request,
        "update",
        "payroll",
        record_id=close.pk,
        description=(
            f"Finalized the {consolidation.window_label(category, window)} production payroll window "
            f"({snap.get('inPayroll', 0)} worker(s), {snap.get('rows', 0)} weekly row(s), net Rs {snap.get('mainNet', 0):,.2f}; "
            f"{snap.get('onHold', 0)} on hold)"
        ),
        new_values={"finalizedAt": close.finalized_at.isoformat(), **snap},
    )
    return Response(consolidation.status(request, category, window, ps), status=201)


@api_view(["POST"])
@require_hr
def consolidated_unlock(request: Request) -> Response:
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    picked = _window(request.data, request)
    if isinstance(picked, Response):
        return picked
    category, window, ps = picked
    try:
        reason = wf.clean_reason(request.data.get("reason"))
    except wf.WorkflowRefused as exc:
        return _error(str(exc))
    from . import payroll_progress

    if not payroll_progress.try_begin_run():
        return _run_slot_busy("unlock")
    try:
        was = consolidation.unlock(category, window, wf.actor_name(request), reason)
    except consolidation.ConsolidationRefused as exc:
        return _refused(exc)
    finally:
        payroll_progress.end_run()
    log_action(
        request,
        "update",
        "payroll",
        description=(
            f"Unlocked the finalized {consolidation.window_label(category, window)} production payroll window (open "
            f"again). Reason: {reason}"
        ),
        old_values=was,
        new_values={"state": "open", "reason": reason},
    )
    return Response(consolidation.status(request, category, window, ps))


@api_view(["POST"])
@require_hr
def consolidated_paid(request: Request) -> Response:
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    picked = _window(request.data, request)
    if isinstance(picked, Response):
        return picked
    category, window, ps = picked
    try:
        paid_on = wf.check_paid_on(request.data.get("paidOn"), window[0], window[1])
    except wf.WorkflowRefused as exc:
        return _error(str(exc))
    try:
        close, count, batch = consolidation.mark_paid(category, window, paid_on, wf.actor_name(request))
    except batches.BatchBusy as exc:
        return _error(str(exc), 409)
    except consolidation.ConsolidationRefused as exc:
        return _refused(exc)
    log_action(
        request,
        "update",
        "payroll",
        record_id=close.pk,
        description=(
            f"Marked the {consolidation.window_label(category, window)} production payroll window as Paid on "
            f"{paid_on.isoformat()}: {count} weekly row(s) paid"
            + (
                f" in payment batch {batch.code} ({batch.employee_count} row(s), Rs {batch.total_net:,.2f})"
                if batch
                else ""
            )
        ),
        new_values={
            "paidAt": close.paid_at.isoformat(),
            "paidOn": paid_on.isoformat(),
            "rowsPaid": count,
            "batch": batch.code if batch else None,
        },
    )
    out = consolidation.status(request, category, window, ps)
    out["rowsPaid"] = count
    out["batch"] = batches.batch_json(batch, {"count": 0}) if batch else None
    return Response(out)


@api_view(["POST"])
@require_hr
def consolidated_hold(request: Request) -> Response:
    """Hold (until Unhold) / Unhold workers from the window on, while it is not finalized."""
    picked = _window(request.data, request)
    if isinstance(picked, Response):
        return picked
    category, window, _ps = picked
    hold = request.data.get("hold")
    if not isinstance(hold, bool):
        return _error("hold must be true (Hold) or false (Unhold)")
    raw = request.data.get("employeeIds")
    try:
        ids = list(dict.fromkeys(int(v) for v in raw)) if isinstance(raw, (list, tuple)) and raw else None
    except (TypeError, ValueError):
        ids = None
    if not ids:
        return _error("Select at least one worker.")
    from .production_period_lists import production_employees

    found = {e.id: e for e in production_employees(request).filter(id__in=ids)}
    emps = [found[i] for i in ids if i in found]
    if not emps:
        return _error("None of these workers is in your list.", 404)
    reason = " ".join(str(request.data.get("reason") or "").split())[:500]
    try:
        out = consolidation.hold_workers(emps, category, window, hold, wf.actor_name(request), reason)
    except wf.PeriodLocked as exc:
        return _error(str(exc), 409)
    refused = {r["employeeId"] for r in out["refused"]}
    done = [e for e in emps if e.id not in refused]
    if done:
        names = ", ".join(f"{e.first_name or ''} {e.last_name or ''}".strip() or e.employee_code for e in done[:10])
        log_action(
            request,
            "update",
            "payroll",
            description=(
                f"{'Held' if hold else 'Unheld'} the production salary of {names}"
                + (f" and {len(done) - 10} more" if len(done) > 10 else "")
                + f" from the {consolidation.window_label(category, window)} window on"
                + (f". Reason: {reason}" if reason else "")
            ),
            new_values={
                "employeeIds": [e.id for e in done],
                "hold": hold,
                "cycle": category,
                "periodStart": window[0].isoformat(),
                "periodEnd": window[1].isoformat(),
                **{k: v for k, v in out.items() if k != "refused"},
            },
        )
    return Response(
        {
            **out,
            "hold": hold,
            "cycle": category,
            "periodStart": window[0].isoformat(),
            "periodEnd": window[1].isoformat(),
        }
    )


# ─────────────────────────────────────────────────────────────────────────────
#  The window's Salary Statement
# ─────────────────────────────────────────────────────────────────────────────


def _statement(request: Request):
    picked = _window(request.query_params, request)
    if isinstance(picked, Response):
        return picked
    category, window, _ps = picked
    payrolls = consolidation.statement_payrolls(request, category, window)
    return category, window, consolidation.statement(request, category, window, payrolls)


@api_view(["GET"])
@require_hr
def consolidated_statement(request: Request) -> Response:
    made = _statement(request)
    if isinstance(made, Response):
        return made
    return Response(made[2])


@api_view(["GET"])
@require_hr
def consolidated_download_statement(request: Request):
    made = _statement(request)
    if isinstance(made, Response):
        return made
    category, window, data = made
    stem = f"Production-Payroll-{consolidation.label_of(category)}-{window[0].isoformat()}-{window[1].isoformat()}-Salary-Statement"
    log_action(
        request,
        "export",
        "payroll",
        description=f"Production Payroll {consolidation.window_label(category, window)}: downloaded the Salary Statement",
    )
    if (request.query_params.get("fmt") or "pdf").lower() == "xlsx":
        return _file(batches.build_statement_xlsx(data), f"{stem}.xlsx", XLSX)
    return _file(batches.build_statement_pdf(data), f"{stem}.pdf", "application/pdf")
