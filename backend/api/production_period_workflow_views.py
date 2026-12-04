"""Production Payroll period workflow endpoints (owner 2026-11-16; pages 2026-12-03). The rules are in
production_period_workflow.py, the pages' lists in production_period_lists.py, the batches in production_payment_batches.py.
Every period is given as {cycle, periodStart, periodEnd} (query or body; `start` / `end` are accepted too).

    GET  /api/payroll/production/period-workflow?cycle&periodStart&periodEnd
                                        the period's state (Not generated / Generated / Confirmed / Payroll Done / Paid),
                                        timeline, counts, why Confirm / Payroll Done are blocked, its batches, what the
                                        caller may do
    POST /api/payroll/production/period-confirm    {cycle, periodStart, periodEnd}          Confirm (every row Cleared)
    POST /api/payroll/production/period-unconfirm  {cycle, periodStart, periodEnd, reason}  Undo confirm
    POST /api/payroll/production/period-finalize   {cycle, periodStart, periodEnd}          Payroll Done (needs Confirm)
    POST /api/payroll/production/period-paid       {cycle, periodStart, periodEnd, paidOn}  Mark as Paid: ONE new batch
    POST /api/payroll/production/period-unlock     {cycle, periodStart, periodEnd, reason}  back to Confirmed
    GET  /api/payroll/production/period-pages/counts|hold|new-joiners|skipped|not-included?cycle&periodStart&periodEnd
    POST /api/payroll/production/hold-workers  {cycle, periodStart, periodEnd, employeeIds, hold, reason}
    POST /api/payroll/production/add-workers   {cycle, periodStart, periodEnd, employeeIds}
    GET  /api/payroll/production/batches?cycle&(periodStart&periodEnd | month&year)    payment batches, newest first
    GET  /api/payroll/production/batch?id=                       one batch: its rows and its bank-file history
    GET  /api/payroll/production/batch/statement?id=             its Salary Statement (JSON, the statement's shape)
    GET  /api/payroll/production/batch/bank-check?id=            who its bank file pays and who it leaves out
    GET  /api/payroll/production/batch/download/statement?id=&fmt=pdf|xlsx     its Salary Statement file
    GET  /api/payroll/production/batch/download/report?id=       its payroll statement (.xlsx)
    GET  /api/payroll/production/batch/download/bank-file?id=    its bank file (.xlsx; a row in its export history)
    GET  /api/payroll/production/new-joiners?cycle&periodStart&periodEnd       (2026-11-16) waiting + added
    POST /api/payroll/production/new-joiners/add   {payrollIds} or {cycle, periodStart, periodEnd, all: true}
    GET  /api/payroll/production/moved-out?cycle=[&older=1]

Every route is under /api/payroll/production, so the permission middleware maps it to production_payroll (Confirm =
production_payroll.confirm, Payroll Done = .finalize, Mark as Paid = .mark_paid, Hold = .hold, New Joiners = .new_joiners,
batches = .batches, Moved out = .payroll.moved_out, the pages = their own views; a view-only role can read but every POST
is refused). Confirm, Payroll Done, Mark as Paid and Unlock also need a whole-company login (403 for a unit login). A write
to a frozen (confirmed / finalized) period answers 409 with a plain message. Nothing here changes a payroll figure.
"""

from __future__ import annotations

from datetime import date

from django.db.models import Q
from django.http import HttpResponse
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import production_payment_batches as batches
from . import production_period_lists as lists
from . import production_period_workflow as wf
from .audit_utils import log_action
from .auth import require_hr
from .branch_scope import scope_to_branch
from .models import Payroll, SalarySlip
from .production_cycles import normalize_cycle
from .production_payroll_views import _flag, list_row
from .production_period import is_cycle_period
from .user_settings import settings_for
from .view_common import error_response as _error

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


class _BadRequest(ValueError):
    pass


def _period(source, request) -> tuple[str, date, date]:
    """(cycle, start, end) from a query or body: a cycle and exactly one of its periods. Raises _BadRequest."""
    cycle = normalize_cycle(source.get("cycle"))
    if cycle is None:
        raise _BadRequest("Choose a pay cycle: weekly, biweekly or monthly.")
    try:
        start = date.fromisoformat(str(source.get("periodStart") or source.get("start") or ""))
        end = date.fromisoformat(str(source.get("periodEnd") or source.get("end") or ""))
    except ValueError:
        raise _BadRequest("periodStart and periodEnd must be dates (YYYY-MM-DD).") from None
    if end < start:
        raise _BadRequest("periodEnd cannot be before periodStart.")
    # a period that exists (generated, confirmed or finalized) is accepted as it is, also after the week start was changed
    known = (
        wf.all_period_rows(cycle, start, end).exists()
        or wf.period_close(cycle, start, end) is not None
        or wf.period_confirm(cycle, start, end) is not None
    )
    if not known:
        try:
            ok = is_cycle_period(start, end, settings_for(request), cycle)
        except Exception:
            ok = False
        if not ok:
            raise _BadRequest(f"{start.isoformat()} to {end.isoformat()} is not a {wf.cycle_label(cycle)} pay period.")
    return cycle, start, end


def _file(content: bytes, filename: str, content_type: str) -> HttpResponse:
    response = HttpResponse(content, content_type=content_type)
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    response["Access-Control-Expose-Headers"] = "Content-Disposition"
    return response


def _names(emps, limit: int = 10) -> str:
    names = [f"{e.first_name or ''} {e.last_name or ''}".strip() or e.employee_code for e in emps]
    return ", ".join(names[:limit]) + (f" and {len(names) - limit} more" if len(names) > limit else "")


# ─────────────────────────────────────────────────────────────────────────────
#  Where the period stands
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def production_period_workflow(request: Request) -> Response:
    try:
        cycle, start, end = _period(request.query_params, request)
    except _BadRequest as exc:
        return _error(str(exc))
    return Response(wf.period_status(request, cycle, start, end))


# ─────────────────────────────────────────────────────────────────────────────
#  Confirm, Undo confirm
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["POST"])
@require_hr
def production_period_confirm(request: Request) -> Response:
    """POST period-confirm {cycle, periodStart, periodEnd}: HR checked the period (every This Period row Cleared, the
    period frozen until Undo confirm)."""
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    if not wf.may_clear(request):
        return _error(
            "Your login may not mark a salary as cleared (Account Management -> Approvals -> Mark a salary as cleared), "
            "so it cannot confirm a period.",
            403,
        )
    try:
        cycle, start, end = _period(request.data, request)
    except _BadRequest as exc:
        return _error(str(exc))
    try:
        row = wf.confirm(cycle, start, end, wf.actor_name(request))
    except (wf.PeriodLocked, wf.WorkflowRefused) as exc:
        return _error(str(exc), 409)
    snap = row.snapshot or {}
    log_action(
        request,
        "update",
        "payroll",
        record_id=row.pk,
        description=(
            f"Confirmed the {wf.period_label(cycle, start, end)} production payroll ({snap.get('inPayroll', 0)} in This "
            f"Period, {snap.get('clearedNow', 0)} marked Cleared now)"
        ),
        new_values={"confirmedAt": row.confirmed_at.isoformat(), **snap},
    )
    return Response(wf.period_status(request, cycle, start, end), status=201)


@api_view(["POST"])
@require_hr
def production_period_unconfirm(request: Request) -> Response:
    """POST period-unconfirm {cycle, periodStart, periodEnd, reason}: Undo confirm (not once finalized)."""
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    if not wf.may_clear(request):
        return _error("Your login may not mark a salary as cleared, so it cannot undo a Confirm.", 403)
    try:
        cycle, start, end = _period(request.data, request)
    except _BadRequest as exc:
        return _error(str(exc))
    try:
        reason = wf.clean_reason(request.data.get("reason"))
    except wf.WorkflowRefused as exc:
        return _error(str(exc))
    try:
        was = wf.unconfirm(cycle, start, end, wf.actor_name(request), reason)
    except wf.WorkflowRefused as exc:
        return _error(str(exc), 409)
    log_action(
        request,
        "update",
        "payroll",
        description=(
            f"Undid Confirm of the {wf.period_label(cycle, start, end)} production payroll (open again). Reason: {reason}"
        ),
        old_values=was,
        new_values={"state": "generated", "reason": reason},
    )
    return Response(wf.period_status(request, cycle, start, end))


# ─────────────────────────────────────────────────────────────────────────────
#  Payroll Done, Mark as Paid, Unlock
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["POST"])
@require_hr
def production_period_finalize(request: Request) -> Response:
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    try:
        cycle, start, end = _period(request.data, request)
    except _BadRequest as exc:
        return _error(str(exc))
    from . import payroll_progress

    # never while a payroll run is writing: the period would be locked half way through it
    if not payroll_progress.try_begin_run():
        return _error("A payroll run is in progress. Wait for it to finish, then press Payroll Done again.", 409)
    try:
        close = wf.finalize(cycle, start, end, wf.actor_name(request))
    except (wf.PeriodLocked, wf.WorkflowRefused) as exc:
        return _error(str(exc), 409)
    finally:
        payroll_progress.end_run()
    snap = close.snapshot or {}
    log_action(
        request,
        "update",
        "payroll",
        record_id=close.pk,
        description=(
            f"Payroll Done: finalized and locked the {wf.period_label(cycle, start, end)} production payroll "
            f"({snap.get('inPayroll', 0)} in the payroll, {snap.get('onHold', 0)} on hold, "
            f"{snap.get('newJoiners', 0)} new joiners not added, {snap.get('notCleared', 0)} not cleared)"
        ),
        new_values={"finalizedAt": close.finalized_at.isoformat(), **snap},
    )
    return Response(wf.period_status(request, cycle, start, end), status=201)


@api_view(["POST"])
@require_hr
def production_period_paid(request: Request) -> Response:
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    try:
        cycle, start, end = _period(request.data, request)
    except _BadRequest as exc:
        return _error(str(exc))
    try:
        paid_on = wf.check_paid_on(request.data.get("paidOn"), start, end)
    except wf.WorkflowRefused as exc:
        return _error(str(exc))
    try:
        close, count, batch = wf.mark_paid(cycle, start, end, paid_on, wf.actor_name(request))
    except batches.BatchBusy as exc:
        return _error(str(exc), 409)
    except wf.WorkflowRefused as exc:
        return _error(str(exc), 409)
    log_action(
        request,
        "update",
        "payroll",
        record_id=close.pk,
        description=(
            f"Marked the {wf.period_label(cycle, start, end)} production payroll as Paid on {paid_on.isoformat()}: "
            f"{count} worker(s) paid ({wf.days_between(close.finalized_at, close.paid_at)} day(s) after Payroll Done)"
            + (f" - payment batch {batch.code}" if batch else "")
        ),
        new_values={
            "paidAt": close.paid_at.isoformat(),
            "paidOn": paid_on.isoformat(),
            "workersPaid": count,
            "batch": batch.code if batch else None,
        },
    )
    status = wf.period_status(request, cycle, start, end)
    status["workersPaid"] = count
    status["batch"] = batches.batch_json(batch, {"count": 0}) if batch else None
    return Response(status)


@api_view(["POST"])
@require_hr
def production_period_unlock(request: Request) -> Response:
    if not wf.is_whole_company(request):
        return _error(wf.WHOLE_COMPANY_ONLY, 403)
    try:
        cycle, start, end = _period(request.data, request)
    except _BadRequest as exc:
        return _error(str(exc))
    try:
        reason = wf.clean_reason(request.data.get("reason"))
    except wf.WorkflowRefused as exc:
        return _error(str(exc))
    from . import payroll_progress

    if not payroll_progress.try_begin_run():
        return _error("A payroll run is in progress. Wait for it to finish, then unlock again.", 409)
    try:
        was = wf.unlock(cycle, start, end, wf.actor_name(request), reason)
    except wf.WorkflowRefused as exc:
        return _error(str(exc), 409)
    finally:
        payroll_progress.end_run()
    log_action(
        request,
        "update",
        "payroll",
        description=(
            f"Unlocked the finalized {wf.period_label(cycle, start, end)} production payroll (back to Confirmed). "
            f"Reason: {reason}"
        ),
        old_values=was,
        new_values={"state": "confirmed", "reason": reason},
    )
    return Response(wf.period_status(request, cycle, start, end))


# ─────────────────────────────────────────────────────────────────────────────
#  The period pages: This Period | Hold | New Joiners | Skipped | Not Included
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def production_pages_counts(request: Request) -> Response:
    """GET period-pages/counts: the sub-pages' counts (no dry run: cheap)."""
    try:
        cycle, start, end = _period(request.query_params, request)
    except _BadRequest as exc:
        return _error(str(exc))
    return Response(lists.counts(request, cycle, start, end))


def _page_view(page: str):
    @api_view(["GET"])
    @require_hr
    def view(request: Request) -> Response:
        try:
            cycle, start, end = _period(request.query_params, request)
        except _BadRequest as exc:
            return _error(str(exc))
        return Response(lists.LIST_BUILDERS[page](request, cycle, start, end))

    view.__name__ = f"production_pages_{page.replace('-', '_')}"
    return view


production_pages_hold = _page_view("hold")
production_pages_new_joiners = _page_view("new-joiners")
production_pages_skipped = _page_view("skipped")
production_pages_not_included = _page_view("not-included")


def _ids(raw) -> list[int] | None:
    if not isinstance(raw, (list, tuple)) or not raw:
        return None
    try:
        return list(dict.fromkeys(int(v) for v in raw))
    except (TypeError, ValueError):
        return None


def _picked(request: Request, data):
    """(workers in the caller's scope, (cycle, start, end)) of a bulk action's body, or the error response."""
    try:
        period = _period(data, request)
    except _BadRequest as exc:
        return _error(str(exc))
    ids = _ids(data.get("employeeIds"))
    if ids is None:
        return _error("Select at least one worker.")
    found = {e.id: e for e in lists.production_employees(request).filter(id__in=ids)}
    emps = [found[i] for i in ids if i in found]
    if not emps:
        return _error("None of these workers is in your list.", 404)
    return emps, period


@api_view(["POST"])
@require_hr
def production_hold_workers(request: Request) -> Response:
    """POST hold-workers {cycle, periodStart, periodEnd, employeeIds, hold, reason}: Hold (until Unhold) / Unhold from
    this period on. Only while the period is open."""
    picked = _picked(request, request.data)
    if isinstance(picked, Response):
        return picked
    emps, (cycle, start, end) = picked
    hold = request.data.get("hold")
    if not isinstance(hold, bool):
        return _error("hold must be true (Hold) or false (Unhold)")
    reason = " ".join(str(request.data.get("reason") or "").split())[:500]
    try:
        out = wf.hold_workers(emps, cycle, start, end, hold, wf.actor_name(request), reason)
    except wf.PeriodLocked as exc:
        return _error(str(exc), 409)
    refused = {r["employeeId"] for r in out["refused"]}
    done = [e for e in emps if e.id not in refused]
    if done:
        log_action(
            request,
            "update",
            "payroll",
            description=(
                f"{'Held' if hold else 'Unheld'} the production salary of {_names(done)} from "
                f"{wf.period_label(cycle, start, end)} on" + (f". Reason: {reason}" if reason else "")
            ),
            new_values={
                "employeeIds": [e.id for e in done],
                "hold": hold,
                "cycle": cycle,
                "periodStart": start.isoformat(),
                "periodEnd": end.isoformat(),
                **{k: v for k, v in out.items() if k != "refused"},
            },
        )
    return Response(
        {**out, "hold": hold, "cycle": cycle, "periodStart": start.isoformat(), "periodEnd": end.isoformat()}
    )


@api_view(["POST"])
@require_hr
def production_add_workers(request: Request) -> Response:
    """POST add-workers {cycle, periodStart, periodEnd, employeeIds}: Add to Payroll from New Joiners (open period only)."""
    picked = _picked(request, request.data)
    if isinstance(picked, Response):
        return picked
    emps, (cycle, start, end) = picked
    try:
        out = wf.add_workers(emps, cycle, start, end, wf.actor_name(request))
    except wf.PeriodLocked as exc:
        return _error(str(exc), 409)
    if out["added"]:
        log_action(
            request,
            "update",
            "payroll",
            description=(
                f"Added {len(out['added'])} worker(s) from New Joiners to the {wf.period_label(cycle, start, end)} "
                "production payroll: " + ", ".join(a["name"] for a in out["added"][:10])
            ),
            new_values={"payrollIds": out["payrollIds"]},
        )
    return Response({**out, "cycle": cycle, "periodStart": start.isoformat(), "periodEnd": end.isoformat()})


# ─────────────────────────────────────────────────────────────────────────────
#  Payment batches (one per Mark as Paid)
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def production_batches(request: Request) -> Response:
    """GET batches?cycle&periodStart&periodEnd (the period's) or ?cycle&month&year (the cycle's batches of a month)."""
    params = request.query_params
    if params.get("periodStart") or params.get("start"):
        try:
            cycle, start, end = _period(params, request)
        except _BadRequest as exc:
            return _error(str(exc))
        return Response(
            {
                "cycle": cycle,
                "periodStart": start.isoformat(),
                "periodEnd": end.isoformat(),
                "batches": batches.period_batches(cycle, start, end, request),
            }
        )
    cycle = normalize_cycle(params.get("cycle"))
    if cycle is None:
        return _error("Choose a pay cycle: weekly, biweekly or monthly.")
    try:
        month, year = int(params.get("month")), int(params.get("year"))
    except (TypeError, ValueError):
        return _error("Give the period (periodStart, periodEnd) or a month and a year.")
    if not 1 <= month <= 12 or not 2000 <= year <= 2100:
        return _error("month must be 1 to 12 and year a four-digit year")
    return Response(
        {"cycle": cycle, "month": month, "year": year, "batches": batches.month_batches(cycle, month, year, request)}
    )


def _batch(request: Request):
    """The batch of ?id= (or ?batch=) in the caller's scope, or the error response."""
    raw = request.query_params.get("id") or request.query_params.get("batch")
    if not raw:
        return _error("Pick a payment batch.")
    batch = batches.batch_for(request, raw)
    if batch is None:
        return _error("That payment batch is not in your list.", 404)
    return batch


def _batch_and_rows(request: Request):
    batch = _batch(request)
    if isinstance(batch, Response):
        return batch
    rows = batches.batch_payrolls(batch, request)
    if not rows:
        return _error("Nobody of this batch is in your list.", 404)
    return batch, rows


@api_view(["GET"])
@require_hr
def production_batch(request: Request) -> Response:
    """GET batch?id=: one batch, its rows and its bank-file export history."""
    batch = _batch(request)
    if isinstance(batch, Response):
        return batch
    return Response(batches.batch_detail(batch, request))


@api_view(["GET"])
@require_hr
def production_batch_statement(request: Request) -> Response:
    """GET batch/statement?id=: the batch's Salary Statement as JSON (the Salary Statement's own shape)."""
    picked = _batch_and_rows(request)
    if isinstance(picked, Response):
        return picked
    batch, rows = picked
    return Response(batches.statement(batch, rows))


@api_view(["GET"])
@require_hr
def production_batch_bank_check(request: Request) -> Response:
    """GET batch/bank-check?id=: who the batch's bank file pays and who it leaves out."""
    picked = _batch_and_rows(request)
    if isinstance(picked, Response):
        return picked
    batch, rows = picked
    return Response({**batches.bank_check(rows, batch), "batch": batches.batch_json(batch)})


@api_view(["GET"])
@require_hr
def production_batch_download_statement(request: Request):
    picked = _batch_and_rows(request)
    if isinstance(picked, Response):
        return picked
    batch, rows = picked
    data = batches.statement(batch, rows)
    stem = f"{batches.file_stem(batch)}-Salary-Statement"
    if (request.query_params.get("fmt") or "pdf").lower() == "xlsx":
        return _file(batches.build_statement_xlsx(data), f"{stem}.xlsx", XLSX)
    return _file(batches.build_statement_pdf(data), f"{stem}.pdf", "application/pdf")


@api_view(["GET"])
@require_hr
def production_batch_download_report(request: Request):
    picked = _batch_and_rows(request)
    if isinstance(picked, Response):
        return picked
    batch, rows = picked
    return _file(batches.build_report_xlsx(batch, rows), f"{batches.file_stem(batch)}-Payroll-Statement.xlsx", XLSX)


@api_view(["GET"])
@require_hr
def production_batch_download_bank_file(request: Request):
    """GET batch/download/bank-file?id=: the batch's bank file. Only per batch: the same salary is never in two bank files.
    Every download is written to the batch's export history; downloading again changes nothing else."""
    picked = _batch_and_rows(request)
    if isinstance(picked, Response):
        return picked
    batch, rows = picked
    check = batches.bank_check(rows, batch)
    if not check["included"]:
        return _error("Nobody to pay in this bank file: nobody of the batch has bank details.", 409)
    name = f"{batches.file_stem(batch)}-Bank-File.xlsx"
    content = batches.build_bank_xlsx(rows, f"{batch.period_end:%b %Y} {batch.code}", batch)
    batches.record_export(batch, wf.actor_name(request), name, len(check["included"]), check["total"])
    log_action(
        request,
        "export",
        "payroll",
        description=(
            f"Production Payroll {wf.period_label(batch.cycle, batch.period_start, batch.period_end)}: downloaded the bank "
            f"file of batch {batch.code} ({len(check['included'])} worker(s), Rs {check['total']:,.2f})"
        ),
        new_values={"batch": batch.code, "rows": len(check["included"]), "total": check["total"]},
    )
    return _file(content, name, XLSX)


# ─────────────────────────────────────────────────────────────────────────────
#  New Joiners (2026-11-16 endpoints, kept)
# ─────────────────────────────────────────────────────────────────────────────


def _new_joiner_row(payroll: Payroll, slip, moves: dict) -> dict:
    row = list_row(payroll)
    emp = payroll.employee
    joined = wf.joined_in(emp, payroll.period_start, payroll.period_end)
    found = moves.get(payroll.employee_id)
    move = None
    if found is not None and payroll.created_at and payroll.created_at >= found[0].changed_at:
        move = wf.move_json(found[0], found[1])
    parked = bool(payroll.new_joiner_parked)
    reason = payroll.parked_reason or ("transfer" if parked and move else "new_joiner" if parked else None)
    row.update(
        {
            "parked": parked,
            "parkedReason": reason,
            "joinedOn": joined.isoformat() if joined else None,
            "move": move,
            "days": lists.days_of(slip, payroll),
            "addedToPayrollAt": payroll.added_to_payroll_at.isoformat() if payroll.added_to_payroll_at else None,
            "addedToPayrollBy": payroll.added_to_payroll_by or None,
        }
    )
    return row


@api_view(["GET"])
@require_hr
def production_new_joiners(request: Request) -> Response:
    """The period's New Joiners in the caller's scope: `waiting` (parked: out of the records, totals, bank file and
    statement until added) and `added` (were parked or are new / moved, already added by HR)."""
    try:
        cycle, start, end = _period(request.query_params, request)
    except _BadRequest as exc:
        return _error(str(exc))
    rows = scope_to_branch(
        wf.period_rows(cycle, start, end).select_related("employee", "employee__department"),
        request,
        field="employee__branch_id",
    ).order_by("employee__first_name", "employee__last_name", "id")
    rows = list(rows.filter(wf.PARKED_Q | Q(added_to_payroll_at__isnull=False)))
    slips = {
        s.employee_id: s
        for s in SalarySlip.objects.filter(
            employee_id__in=[p.employee_id for p in rows], period_start=start, period_end=end
        )
    }
    moves = wf.moves_in([p.employee_id for p in rows], cycle)
    out = [_new_joiner_row(p, slips.get(p.employee_id), moves) for p in rows]
    waiting = [r for r in out if r["parked"]]
    added = [r for r in out if not r["parked"]]
    frozen = wf.is_frozen(cycle, start, end)
    return Response(
        {
            "cycle": cycle,
            "periodStart": start.isoformat(),
            "periodEnd": end.isoformat(),
            "locked": wf.is_locked(cycle, start, end),
            "frozen": frozen,
            "canAdd": not frozen and wf.can(request, wf.KEY_NEW_JOINERS),
            "waiting": waiting,
            "added": added,
            "waitingNet": round(sum(r["finalSalary"] for r in waiting), 2),
        }
    )


@api_view(["POST"])
@require_hr
def production_new_joiners_add(request: Request) -> Response:
    """Add parked workers to their period's payroll: `payrollIds` (one or several), or every one of a period ({cycle,
    periodStart, periodEnd, all: true}) in the caller's scope."""
    data = request.data
    base = scope_to_branch(
        Payroll.objects.select_related("employee").filter(
            salary_mode=Payroll.SALARY_MODE_SHIFT, period_start__isnull=False
        ),
        request,
        field="employee__branch_id",
    )
    if _flag(data.get("all")):
        try:
            cycle, start, end = _period(data, request)
        except _BadRequest as exc:
            return _error(str(exc))
        if wf.is_frozen(cycle, start, end):
            return _error(wf.frozen_message(cycle, start, end), 409)
        payrolls = list(base.filter(id__in=wf.period_rows(cycle, start, end).values("id")).filter(wf.PARKED_Q))
    else:
        raw = data.get("payrollIds")
        if not isinstance(raw, list) or not raw:
            return _error("payrollIds must be a non-empty list (or send all: true with the period)")
        try:
            ids = [int(i) for i in raw]
        except (TypeError, ValueError):
            return _error("payrollIds must be whole numbers")
        payrolls = list(base.filter(id__in=ids))
        if len({p.pk for p in payrolls}) != len(set(ids)):
            return _error("Not found", 404)
    try:
        added = wf.add_to_payroll(payrolls, wf.actor_name(request))
    except wf.PeriodLocked as exc:
        return _error(str(exc), 409)
    if added:
        names = [f"{p.employee.first_name} {p.employee.last_name}".strip() for p in payrolls if p.pk in added]
        sample = ", ".join(names[:5]) + (f" and {len(names) - 5} more" if len(names) > 5 else "")
        first = payrolls[0]
        log_action(
            request,
            "update",
            "payroll",
            record_id=added[0] if len(added) == 1 else None,
            description=(
                f"Added {len(added)} worker(s) from New Joiners to the "
                f"{wf.period_label(wf.row_cycle(first) or '', first.period_start, first.period_end)} production "
                f"payroll ({sample})"
            ),
            new_values={"payrollIds": added},
        )
    return Response({"added": len(added), "payrollIds": added})


# ─────────────────────────────────────────────────────────────────────────────
#  Moved out
# ─────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def production_moved_out(request: Request) -> Response:
    cycle = normalize_cycle(request.query_params.get("cycle"))
    if cycle is None:
        return _error("Choose a pay cycle: weekly, biweekly or monthly.")
    return Response(wf.moved_out(request, cycle, include_older=_flag(request.query_params.get("older"))))
