"""/api/missed-payroll/... - the Missed Payroll page (permission key missed_payroll; HR -> Payroll -> Missed Payroll).

    GET  employees?kind=staff|production&month=&year=     staff: the month's entries only (the people moved here, any
                                                           status); production: who the regular payroll missed, by
                                                           category, with their entry
    GET  entry?id=                                         one entry's figures (earnings, deductions, statement row, days)
    POST move     {month, year, employeeIds, from}        staff: Move to Missed Payroll once the month is finalized
                                                           (from hold | new_joiners | skipped | not_included)
    POST generate {kind, month, year, employeeIds}        work out and save (at most 20 a call); staff: moved /
                                                           generated entries only
    POST clear    {kind, month, year, employeeIds}        Generated -> Cleared (staff page: Confirm; approval
                                                           payroll_mark_cleared)
    POST unclear  {kind, month, year, employeeIds}        Cleared -> Generated
    POST discard  {kind, month, year, employeeIds}        drop Generated entries; staff: Remove from Missed Payroll
                                                           (moved or generated: back to their Staff Payroll page)
    POST done     {kind, month, year, employeeIds}        Cleared -> Done (staff page: Finalize): the month's Payroll +
                                                           SalarySlip row, paid separately (whole company; approval
                                                           payroll_finalize)
    POST paid     {kind, month, year, employeeIds, paidOn} Done -> Paid (whole company; approval payroll_mark_paid),
                                                           all of them in ONE new payment batch (answered as `batch`);
                                                           staff get the "salary paid" notification once
    GET  batches?kind&month&year                          the month's payment batches, newest first
    GET  batch?id=                                        one batch: its entries and its bank-file export history
    GET  bank-check?batch=                                who a batch's bank file pays and who it leaves out
    GET  download/report?batch= | kind&month&year&ids[&stage=]          the Missed Payroll statement .xlsx
    GET  download/statement?batch= | kind&month&year&ids[&stage=]&fmt=pdf|xlsx
    GET  download/bank-file?batch=                        a batch's bank template .xlsx (a row in its export history)
    (`stage`: only the entries in that stage's status; the bank file and its check are made per batch only)

View rights read and download; edit rights everything else (HrPermissionMiddleware: GET = view, POST = edit). Every
endpoint only sees the employees of the caller's branch scope.
"""

from __future__ import annotations

from datetime import date

from django.http import HttpResponse
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .. import hr_access
from .. import payroll_month_workflow as month_workflow
from ..audit_utils import log_action
from ..auth import get_hr_display_name, require_hr
from ..branch_scope import scope_to_branch
from ..clock import ist_today
from ..models import Employee, MissedPayroll
from ..models.missed_payroll import MissedPayrollBatch
from . import batches, engine, exports, lists, service

MODULE = "missed_payroll"
AUDIT_MODULE = "payroll"
WHOLE_COMPANY_ONLY = (
    "Done and Paid change the month's payroll for the whole company: only a login for all units can do it."
)


class BadRequest(Exception):
    pass


def _error(message: str, status: int = 400, **extra) -> Response:
    return Response({"error": message, **extra}, status=status)


def _handle(fn):
    def wrapper(request, *args, **kwargs):
        try:
            return fn(request, *args, **kwargs)
        except BadRequest as exc:
            return _error(str(exc))
        except service.Busy as exc:
            return _error(str(exc), 409)

    wrapper.__name__ = fn.__name__
    wrapper.__doc__ = fn.__doc__
    return wrapper


def _kind(data) -> str:
    kind = str(data.get("kind") or engine.KIND_STAFF).strip().lower()
    if kind not in (engine.KIND_STAFF, engine.KIND_PRODUCTION):
        raise BadRequest("kind must be staff or production.")
    return kind


def _month_year(data) -> tuple[int, int]:
    today = ist_today()
    try:
        month = int(data.get("month") or today.month)
        year = int(data.get("year") or today.year)
    except (TypeError, ValueError):
        raise BadRequest("Pick a month and a year.") from None
    if not (1 <= month <= 12) or not (2000 <= year <= 2100):
        raise BadRequest("Pick a month and a year.")
    return month, year


def _ids(raw) -> list[int]:
    if isinstance(raw, str):
        raw = [part for part in raw.split(",") if part.strip()]
    if not isinstance(raw, (list, tuple)) or not raw:
        raise BadRequest("Select at least one employee.")
    try:
        return list(dict.fromkeys(int(v) for v in raw))
    except (TypeError, ValueError):
        raise BadRequest("Select at least one employee.") from None


def _scope(request: Request, kind: str):
    return lists.employees_qs(scope_to_branch(Employee.objects, request).filter(lists.kind_filter(kind)))


def _employees(request: Request, kind: str, ids: list[int]) -> list[Employee]:
    found = {e.id: e for e in _scope(request, kind).filter(id__in=ids)}
    return [found[i] for i in ids if i in found]


def _entries(request: Request, kind: str, month: int, year: int, ids: list[int]) -> list[MissedPayroll]:
    emps = _employees(request, kind, ids)
    if not emps:
        raise BadRequest("None of these employees is in your list.")
    return list(
        MissedPayroll.objects.select_related("employee__department", "employee__designation", "employee__branch")
        .filter(kind=kind, month=month, year=year, employee_id__in=[e.id for e in emps])
        .order_by("employee__employee_code")
    )


def can_edit(request: Request) -> bool:
    from ..permission_registry import effective_permissions, resolve_permission

    hr = getattr(request, "hr_actor", None) or month_workflow._hr_user(request)
    if hr is None:
        return False
    if hr.is_super_admin:
        return True
    return resolve_permission(effective_permissions(hr), MODULE) == "edit"


def _file(content: bytes, filename: str, content_type: str) -> HttpResponse:
    response = HttpResponse(content, content_type=content_type)
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    response["Access-Control-Expose-Headers"] = "Content-Disposition"
    return response


def _kind_label(kind: str) -> str:
    return "Staff" if kind == engine.KIND_STAFF else "Production"


@api_view(["GET"])
@require_hr
@_handle
def employees(request: Request) -> Response:
    kind = _kind(request.query_params)
    month, year = _month_year(request.query_params)
    scope = _scope(request, kind)
    if kind == engine.KIND_STAFF:
        # staff (2026-12-03): only the people moved here, so only they are read
        scope = scope.filter(
            missed_payrolls__kind=engine.KIND_STAFF, missed_payrolls__month=month, missed_payrolls__year=year
        )
    emps = list(scope.order_by("employee_code"))
    rows = sorted(lists.classify(kind, emps, month, year).values(), key=lambda r: r["code"] or "")
    first, last = engine.month_bounds(month, year)
    departments = sorted({(r["departmentId"], r["department"]) for r in rows if r["departmentId"]}, key=lambda d: d[1])
    units = sorted({(r["branchId"], r["unit"]) for r in rows if r["branchId"]}, key=lambda u: u[1])
    close = month_workflow.month_close(month, year) if kind == engine.KIND_STAFF else None
    out = {
        "kind": kind,
        "month": month,
        "year": year,
        "periodLabel": engine.label(month, year),
        "monthStart": first.isoformat(),
        "monthEnd": last.isoformat(),
        "monthStarted": engine.month_started(month, year),
        "monthEnded": engine.month_ended(month, year),
        "mainGenerated": lists.main_generated(kind, month, year),
        # the Staff Payroll's own state of the month (Payroll Done / Paid). Staff: Move to Missed Payroll opens once it
        # is finalized; what is finalized here is paid separately and never added to the month's lists.
        "mainFinalized": bool(close),
        "mainPaid": bool(close and close.paid_at),
        "canEdit": can_edit(request),
        "wholeCompany": month_workflow.is_whole_company(request),
        "summary": lists.summary(rows),
        "categories": [{"value": c, "label": lists.CATEGORY_LABELS[c]} for c in lists.CATEGORIES],
        "departments": [{"id": i, "name": n} for i, n in departments],
        "units": [{"id": i, "name": n} for i, n in units],
        "employees": rows,
    }
    if kind == engine.KIND_STAFF:
        confirmed = close is None and month_workflow.is_confirmed(month, year)
        # open | confirmed | finalized | paid (the Staff Payroll's month)
        out["mainState"] = (
            ("paid" if close.paid_at else "finalized") if close else ("confirmed" if confirmed else "open")
        )
        out["movedFrom"] = [{"value": o, "label": lists.MOVED_FROM_LABELS[o]} for o in lists.MOVED_FROM]
    return Response(out)


@api_view(["GET"])
@require_hr
@_handle
def entry(request: Request) -> Response:
    try:
        pk = int(request.query_params.get("id"))
    except (TypeError, ValueError):
        raise BadRequest("Pick an entry.") from None
    found = (
        MissedPayroll.objects.select_related("employee__department", "employee__designation", "employee__branch")
        .filter(pk=pk, employee__in=scope_to_branch(Employee.objects.all(), request))
        .first()
    )
    if found is None:
        return _error("Not found", 404)
    if found.status == MissedPayroll.STATUS_MOVED:
        return _error("Nothing is worked out for this employee yet: press Generate first.", 409)
    return Response(exports.detail_json(found))


def _body(request: Request):
    data = request.data if isinstance(request.data, dict) else {}
    kind = _kind(data)
    month, year = _month_year(data)
    return data, kind, month, year


@api_view(["POST"])
@require_hr
@_handle
def generate(request: Request) -> Response:
    data, kind, month, year = _body(request)
    ids = _ids(data.get("employeeIds"))
    if len(ids) > service.MAX_PER_CALL:
        return _error(f"Generate at most {service.MAX_PER_CALL} employees at a time.")
    emps = _employees(request, kind, ids)
    if not emps:
        return _error("None of these employees is in your list.")
    out = service.generate(kind, emps, month, year, get_hr_display_name(request))
    if out["generated"]:
        log_action(
            request,
            "generate",
            AUDIT_MODULE,
            description=(
                f"Missed Payroll ({_kind_label(kind)}) {engine.label(month, year)}: worked out "
                f"{len(out['generated'])} employee(s)"
                + (f", {len(out['skipped'])} could not be worked out" if out["skipped"] else "")
            ),
            new_values={
                "kind": kind,
                "month": month,
                "year": year,
                "employeeIds": [g["employeeId"] for g in out["generated"]],
            },
        )
    return Response(out)


def _logged(request, kind, month, year, verb: str, done: list, refused: list) -> Response:
    if done:
        log_action(
            request,
            "update",
            AUDIT_MODULE,
            description=f"Missed Payroll ({_kind_label(kind)}) {engine.label(month, year)}: {verb} {len(done)} employee(s)",
            new_values={"kind": kind, "month": month, "year": year, "done": done},
        )
    return Response({"done": done, "refused": refused})


@api_view(["POST"])
@require_hr
@_handle
def clear(request: Request) -> Response:
    data, kind, month, year = _body(request)
    if refused := hr_access.approval_refusal(request, "payroll_mark_cleared"):
        return refused
    entries = _entries(request, kind, month, year, _ids(data.get("employeeIds")))
    done, refused_rows = service.clear(entries, get_hr_display_name(request))
    return _logged(request, kind, month, year, "cleared", done, refused_rows)


@api_view(["POST"])
@require_hr
@_handle
def unclear(request: Request) -> Response:
    data, kind, month, year = _body(request)
    entries = _entries(request, kind, month, year, _ids(data.get("employeeIds")))
    done, refused_rows = service.unclear(entries, get_hr_display_name(request))
    return _logged(request, kind, month, year, "put back to generated", done, refused_rows)


@api_view(["POST"])
@require_hr
@_handle
def discard(request: Request) -> Response:
    data, kind, month, year = _body(request)
    entries = _entries(request, kind, month, year, _ids(data.get("employeeIds")))
    done, refused_rows = service.discard(entries)
    verb = (
        "removed from Missed Payroll (back to their Staff Payroll page)"
        if kind == engine.KIND_STAFF
        else "removed the generated figures of"
    )
    return _logged(request, kind, month, year, verb, done, refused_rows)


@api_view(["POST"])
@require_hr
@_handle
def done(request: Request) -> Response:
    data, kind, month, year = _body(request)
    if not month_workflow.is_whole_company(request):
        return _error(WHOLE_COMPANY_ONLY, 403)
    if refused := hr_access.approval_refusal(request, "payroll_finalize"):
        return refused
    entries = _entries(request, kind, month, year, _ids(data.get("employeeIds")))
    rows, refused_rows = service.mark_done(entries, get_hr_display_name(request))
    if rows:
        log_action(
            request,
            "update",
            AUDIT_MODULE,
            description=(
                f"Missed Payroll ({_kind_label(kind)}) {engine.label(month, year)}: "
                + (
                    f"Finalize - {len(rows)} salary(ies) finalized, paid separately from the month's payroll ("
                    if kind == engine.KIND_STAFF
                    else f"Done - added {len(rows)} employee(s) to the month's payroll ("
                )
                + ", ".join(r["employeeCode"] for r in rows[:10])
                + (" ..." if len(rows) > 10 else "")
                + ")"
            ),
            new_values={"kind": kind, "month": month, "year": year, "done": rows},
        )
    return Response({"done": rows, "refused": refused_rows})


@api_view(["POST"])
@require_hr
@_handle
def paid(request: Request) -> Response:
    """POST paid: the finalized entries are marked paid and put in ONE new payment batch (2026-12-03); the answer names it."""
    data, kind, month, year = _body(request)
    if not month_workflow.is_whole_company(request):
        return _error(WHOLE_COMPANY_ONLY, 403)
    if refused := hr_access.approval_refusal(request, "payroll_mark_paid"):
        return refused
    raw = data.get("paidOn")
    try:
        paid_on = date.fromisoformat(str(raw)[:10]) if raw else ist_today()
    except ValueError:
        return _error("paidOn must be a date like 2026-11-23.")
    if paid_on > ist_today():
        return _error("The day it was paid cannot be in the future.")
    entries = _entries(request, kind, month, year, _ids(data.get("employeeIds")))
    try:
        rows, refused_rows, notify, batch = service.mark_paid(
            kind, month, year, entries, paid_on, get_hr_display_name(request)
        )
    except batches.BatchBusy as exc:
        return _error(str(exc), 409)
    if notify:
        service.notify_paid(notify)
    if rows:
        log_action(
            request,
            "update",
            AUDIT_MODULE,
            description=(
                f"Missed Payroll ({_kind_label(kind)}) {engine.label(month, year)}: marked {len(rows)} salary(ies) "
                f"paid on {paid_on:%d %b %Y} - payment batch {batch.code}"
            ),
            new_values={
                "kind": kind,
                "month": month,
                "year": year,
                "paidOn": paid_on.isoformat(),
                "batch": batch.code,
                "paid": rows,
            },
        )
    return Response(
        {
            "done": rows,
            "refused": refused_rows,
            "notified": len(notify),
            "batch": batches.batch_json(batch, {"count": 0}) if batch else None,
        }
    )


# ─────────────────────────────────────────────────────────────────────────────
#  Payment batches (2026-12-03)
# ─────────────────────────────────────────────────────────────────────────────


def _scope_all(request: Request):
    """Every employee of the caller's branch scope (a batch is of one kind; its entries are checked against this)."""
    return scope_to_branch(Employee.objects.all(), request)


def _batch(request: Request, raw) -> MissedPayrollBatch:
    try:
        pk = int(raw)
    except (TypeError, ValueError):
        raise BadRequest("Pick a payment batch.") from None
    found = MissedPayrollBatch.objects.filter(pk=pk, entries__employee__in=_scope_all(request)).distinct().first()
    if found is None:
        raise BadRequest("That payment batch is not in your list.")
    return found


@api_view(["GET"])
@require_hr
@_handle
def batch_list(request: Request) -> Response:
    """GET batches?kind&month&year: the month's payment batches, newest first, with their bank-file download counts."""
    params = request.query_params
    kind = _kind(params)
    month, year = _month_year(params)
    return Response(
        {
            "kind": kind,
            "month": month,
            "year": year,
            "batches": batches.month_batches(kind, month, year, _scope_all(request)),
        }
    )


@api_view(["GET"])
@require_hr
@_handle
def batch_view(request: Request) -> Response:
    """GET batch?id=: one batch, its entries and its bank-file export history."""
    batch = _batch(request, request.query_params.get("id"))
    return Response(batches.batch_detail(batch, _scope_all(request)))


# ─────────────────────────────────────────────────────────────────────────────
#  Downloads
# ─────────────────────────────────────────────────────────────────────────────

# a stage tab's rows (the page's `stage`): only the entries in that status go into its files
STAGE_STATUS = {
    "pending": MissedPayroll.STATUS_MOVED,
    "generated": MissedPayroll.STATUS_GENERATED,
    "confirmed": MissedPayroll.STATUS_CLEARED,
    "finalized": MissedPayroll.STATUS_DONE,
    "paid": MissedPayroll.STATUS_PAID,
}


def _download_entries(request: Request, with_moved: bool = False):
    """The entries a file is made of: a payment batch's (`batch=<id>`: exactly its entries), or the employees asked for
    (`ids`), narrowed to one stage's status when `stage` is given. A staff entry only moved here has no figures yet: it
    is left out (the bank check of a batch never has one). Returns (kind, month, year, entries, batch or None)."""
    params = request.query_params
    if params.get("batch"):
        batch = _batch(request, params.get("batch"))
        entries = batches.batch_entries(batch, _scope_all(request))
        if not entries:
            raise BadRequest("Nobody of this batch is in your list.")
        return batch.kind, batch.month, batch.year, entries, batch
    kind = _kind(params)
    month, year = _month_year(params)
    entries = _entries(request, kind, month, year, _ids(params.get("ids")))
    stage = (params.get("stage") or "").strip().lower()
    if stage:
        if stage not in STAGE_STATUS:
            raise BadRequest("stage must be pending, generated, confirmed, finalized or paid.")
        entries = [e for e in entries if e.status == STAGE_STATUS[stage]]
    if not with_moved:
        entries = [e for e in entries if e.status != MissedPayroll.STATUS_MOVED]
    if not entries:
        raise BadRequest("Nothing is generated for the selected employees yet.")
    return kind, month, year, entries, None


NEEDS_BATCH = "The bank file is made per payment batch: pick a batch on the Paid tab."


@api_view(["GET"])
@require_hr
@_handle
def bank_check(request: Request) -> Response:
    """GET bank-check?batch=: who the batch's bank file pays and who it leaves out (a batch only)."""
    if not request.query_params.get("batch"):
        return _error(NEEDS_BATCH)
    _kind_, _m, _y, entries, batch = _download_entries(request)
    return Response({**exports.bank_check(entries, batch), "batch": batches.batch_json(batch)})


def _stem(kind: str, month: int, year: int, batch=None) -> str:
    stem = f"Missed-Payroll-{_kind_label(kind)}-{engine.MONTHS[month]}-{year}"
    return f"{stem}-{batch.code}" if batch is not None else stem


@api_view(["GET"])
@require_hr
@_handle
def download_report(request: Request):
    """The Missed Payroll statement (Excel), of a batch or of one stage's rows."""
    kind, month, year, entries, batch = _download_entries(request)
    content = exports.build_report_xlsx(entries, kind, month, year, batch)
    return _file(
        content,
        f"{_stem(kind, month, year, batch)}.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@api_view(["GET"])
@require_hr
@_handle
def download_statement(request: Request):
    kind, month, year, entries, batch = _download_entries(request)
    fmt = (request.query_params.get("fmt") or "pdf").lower()
    stem = f"{_stem(kind, month, year, batch)}-Salary-Statement"
    if fmt == "xlsx":
        content = exports.build_statement_xlsx(entries, kind, month, year, batch)
        return _file(content, f"{stem}.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    return _file(exports.build_statement_pdf(entries, kind, month, year, batch), f"{stem}.pdf", "application/pdf")


@api_view(["GET"])
@require_hr
@_handle
def download_bank_file(request: Request):
    """GET download/bank-file?batch=: the batch's bank file (its paid entries with bank details). Only per batch: the same
    salary is never in two bank files. Every download is written to the batch's export history; downloading again
    changes nothing else."""
    if not request.query_params.get("batch"):
        return _error(NEEDS_BATCH)
    kind, month, year, entries, batch = _download_entries(request)
    check = exports.bank_check(entries, batch)
    if not check["included"]:
        return _error("Nobody to pay in this bank file: nobody of the batch has bank details.", 409)
    name = f"{_stem(kind, month, year, batch)}-Bank-File.xlsx"
    content = exports.build_bank_xlsx(entries, f"{engine.MONTHS[month][:3]} {year} {batch.code}", batch)
    batches.record_export(batch, get_hr_display_name(request), name, len(check["included"]), check["total"])
    log_action(
        request,
        "export",
        AUDIT_MODULE,
        description=(
            f"Missed Payroll ({_kind_label(kind)}) {engine.label(month, year)}: downloaded the bank file of batch "
            f"{batch.code} ({len(check['included'])} employee(s), Rs {check['total']:,.2f})"
        ),
        new_values={"batch": batch.code, "rows": len(check["included"]), "total": check["total"]},
    )
    return _file(content, name, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@api_view(["POST"])
@require_hr
@_handle
def move(request: Request) -> Response:
    """POST move {month, year, employeeIds, from}: Move to Missed Payroll (staff, owner 2026-12-03), from the Staff
    Payroll's Hold / New Joiners / Skipped / Not Included pages once the month is finalized. Production:
    {kind: "production", cycle, periodStart, periodEnd, employeeIds, from} from a finalized pay period's pages; the entry
    is the worker's production entry of the period's month (the month of its last day)."""
    if str((request.data if isinstance(request.data, dict) else {}).get("kind") or "").strip().lower() == "production":
        return _move_production(request)
    data, _kind_given, month, year = _body(request)
    origin = str(data.get("from") or "").strip().lower()
    emps = _employees(request, engine.KIND_STAFF, _ids(data.get("employeeIds")))
    if not emps:
        raise BadRequest("None of these employees is in your list.")
    try:
        out = service.move(emps, month, year, origin, get_hr_display_name(request))
    except ValueError as exc:
        return _error(str(exc), 409)
    if out["moved"]:
        log_action(
            request,
            "create",
            AUDIT_MODULE,
            description=(
                f"Moved {len(out['moved'])} staff employee(s) to Missed Payroll for {engine.label(month, year)} "
                f"(from {origin.replace('_', ' ')}): " + ", ".join(m["name"] for m in out["moved"][:10])
            ),
            new_values={"month": month, "year": year, "from": origin, **out},
        )
    return Response({**out, "month": month, "year": year})


def _move_production(request: Request) -> Response:
    """Move to Missed Payroll from a finalized production period (2026-12-03, service.move_production)."""
    from ..production_period_workflow import period_label
    from ..production_period_workflow_views import _BadRequest, _period

    data = request.data
    try:
        cycle, start, end = _period(data, request)
    except _BadRequest as exc:
        raise BadRequest(str(exc)) from None
    origin = str(data.get("from") or "").strip().lower()
    emps = _employees(request, engine.KIND_PRODUCTION, _ids(data.get("employeeIds")))
    if not emps:
        raise BadRequest("None of these workers is in your list.")
    try:
        out = service.move_production(emps, cycle, start, end, origin, get_hr_display_name(request))
    except ValueError as exc:
        return _error(str(exc), 409)
    if out["moved"]:
        log_action(
            request,
            "create",
            AUDIT_MODULE,
            description=(
                f"Moved {len(out['moved'])} production worker(s) to Missed Payroll for "
                f"{engine.label(out['month'], out['year'])} from {period_label(cycle, start, end)} "
                f"({origin.replace('_', ' ')}): " + ", ".join(m["name"] for m in out["moved"][:10])
            ),
            new_values={
                "cycle": cycle,
                "periodStart": start.isoformat(),
                "periodEnd": end.isoformat(),
                "from": origin,
                **out,
            },
        )
    return Response({**out, "cycle": cycle, "periodStart": start.isoformat(), "periodEnd": end.isoformat()})
