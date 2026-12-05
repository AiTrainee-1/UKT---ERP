"""Promotion & Increment API (owner 2026-12-04). HR pages (Staff / Production, permission keys increment.staff /
increment.production through their URL prefixes), the Factory Manager setting (User Management -> Approval Workflow
Control, key user_management.approval_workflow) and the approver's public link page (no login: the token is the key).

    GET    increments/<kind>/overview
    GET    increments/<kind>/requests              ?status=open|all|<status>&q=&employeeId=&limit=
    POST   increments/<kind>/requests              create (submit: true sends it for approval at once)
    GET    increments/<kind>/requests/<id>
    PATCH  increments/<kind>/requests/<id>         edit a draft
    POST   increments/<kind>/requests/<id>/submit | /resend | /cancel {reason}
    GET    increments/<kind>/check?employeeId=     everything the form needs before raising one
    GET    salary-approval-settings                PUT {factoryManagerId, linkDays}
    GET    salary-approval/<token>                 POST salary-approval/<token>/decide {decision, note}
"""

from __future__ import annotations

from django.db.models import Count, Q
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from ..auth import get_hr_display_name, require_hr
from ..branch_scope import get_branch_scope, scope_to_branch
from ..clock import ist_today
from ..models import Employee, SalaryRevisionSettings
from ..models import SalaryRevision as R
from . import links, periods, service
from .serializers import public_json, revision_json

KINDS = (R.KIND_STAFF, R.KIND_PRODUCTION)
LIST_DEFAULT, LIST_MAX = 300, 2000


def _refusal(exc: service.RevisionError) -> Response:
    return Response(exc.json(), status=exc.status)


def _kind(kind: str) -> str | None:
    return kind if kind in KINDS else None


def _not_found(what: str = "Request") -> Response:
    return Response({"error": f"{what} not found.", "code": "not_found"}, status=404)


def _revisions(request: Request, kind: str):
    qs = R.objects.filter(kind=kind).select_related(
        "employee__department",
        "employee__designation",
        "employee__branch",
        "approver",
        "previous_department",
        "previous_designation",
        "new_department",
        "new_designation",
    )
    return scope_to_branch(qs, request, field="employee__branch_id")


def _employee(request: Request, emp_id) -> Employee | None:
    try:
        pk = int(emp_id)
    except (TypeError, ValueError):
        return None
    return (
        scope_to_branch(Employee.objects.select_related("department", "designation", "branch"), request)
        .filter(pk=pk)
        .first()
    )


def _approver_rule(kind: str) -> str:
    if kind == R.KIND_STAFF:
        return "Each staff salary change is approved by the employee's Department Head through a secure link."
    return "Each production rate change is approved by the Factory Manager through a secure link."


def _fm_json(emp: Employee | None) -> dict | None:
    if emp is None:
        return None
    return {
        "id": emp.pk,
        "code": emp.employee_code,
        "name": service.full_name(emp),
        "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        "department": emp.department.name if emp.department_id and emp.department else None,
        "hasEmail": bool((emp.email or "").strip()),
        "hasPhone": bool((emp.phone or "").strip()),
        "active": (emp.status or "").lower() == "active",
    }


# ─────────────────────────────── HR pages ───────────────────────────────


@api_view(["GET"])
@require_hr
def overview_view(request: Request, kind: str) -> Response:
    if not _kind(kind):
        return _not_found("Page")
    service.apply_due()
    counts = {s: 0 for s, _ in R.STATUSES}
    for row in _revisions(request, kind).values("status").annotate(n=Count("id")):
        counts[row["status"]] = row["n"]
    settings_row = SalaryRevisionSettings.get()
    fm = None
    if kind == R.KIND_PRODUCTION and settings_row.factory_manager_id:
        fm = _fm_json(
            Employee.objects.select_related("department", "designation")
            .filter(pk=settings_row.factory_manager_id)
            .first()
        )
    return Response(
        {
            "kind": kind,
            "counts": counts,
            "factoryManager": fm,
            "linkDays": links.link_days(),
            "approverRule": _approver_rule(kind),
        }
    )


@api_view(["GET", "POST"])
@require_hr
def requests_view(request: Request, kind: str) -> Response:
    if not _kind(kind):
        return _not_found("Page")
    if request.method == "POST":
        data = request.data if hasattr(request.data, "get") else {}
        emp = _employee(request, data.get("employeeId"))
        if emp is None:
            return Response({"error": "Employee not found.", "code": "not_found", "field": "employeeId"}, status=404)
        try:
            rev = service.create(kind, emp, data, get_hr_display_name(request), request)
        except service.RevisionError as exc:
            return _refusal(exc)
        return Response(revision_json(_revisions(request, kind).get(pk=rev.pk), detail=True), status=201)

    service.apply_due()
    qs = _revisions(request, kind).prefetch_related("links")
    status = (request.query_params.get("status") or "all").strip().lower()
    if status == "open":
        qs = qs.filter(status__in=R.OPEN_STATUSES)
    elif status in dict(R.STATUSES):
        qs = qs.filter(status=status)
    emp_id = request.query_params.get("employeeId")
    if emp_id:
        try:
            qs = qs.filter(employee_id=int(emp_id))
        except ValueError:
            pass
    q = (request.query_params.get("q") or "").strip()
    if q:
        for word in q.split()[:4]:
            qs = qs.filter(
                Q(employee__first_name__icontains=word)
                | Q(employee__last_name__icontains=word)
                | Q(employee__employee_code__icontains=word)
            )
    try:
        limit = max(1, min(int(request.query_params.get("limit", LIST_DEFAULT)), LIST_MAX))
    except (TypeError, ValueError):
        limit = LIST_DEFAULT
    total = qs.count()
    rows = list(qs.order_by("-created_at", "-id")[:limit])
    return Response({"results": [revision_json(r) for r in rows], "total": total})


@api_view(["GET", "PATCH"])
@require_hr
def request_detail_view(request: Request, kind: str, pk: int) -> Response:
    if not _kind(kind):
        return _not_found("Page")
    rev = _revisions(request, kind).filter(pk=pk).first()
    if rev is None:
        return _not_found()
    if request.method == "PATCH":
        data = request.data if hasattr(request.data, "get") else {}
        try:
            rev = service.update_draft(rev, data, get_hr_display_name(request), request)
        except service.RevisionError as exc:
            return _refusal(exc)
        rev = _revisions(request, kind).get(pk=rev.pk)
    return Response(revision_json(rev, detail=True))


def _step(request: Request, kind: str, pk: int, action) -> Response:
    if not _kind(kind):
        return _not_found("Page")
    rev = _revisions(request, kind).filter(pk=pk).first()
    if rev is None:
        return _not_found()
    try:
        action(rev, get_hr_display_name(request))
    except service.RevisionError as exc:
        return _refusal(exc)
    return Response(revision_json(_revisions(request, kind).get(pk=pk), detail=True))


@api_view(["POST"])
@require_hr
def submit_view(request: Request, kind: str, pk: int) -> Response:
    return _step(request, kind, pk, lambda rev, by: service.submit(rev, by, request))


@api_view(["POST"])
@require_hr
def resend_view(request: Request, kind: str, pk: int) -> Response:
    return _step(request, kind, pk, lambda rev, by: service.resend(rev, by, request))


@api_view(["POST"])
@require_hr
def cancel_view(request: Request, kind: str, pk: int) -> Response:
    data = request.data if hasattr(request.data, "get") else {}
    return _step(request, kind, pk, lambda rev, by: service.cancel(rev, data.get("reason"), by, request))


@api_view(["GET"])
@require_hr
def check_view(request: Request, kind: str) -> Response:
    """Everything the Raise request form needs for one employee: their salary now, who approves, why nothing can be
    raised (if so), the open request, the dates allowed and their earlier requests."""
    if not _kind(kind):
        return _not_found("Page")
    emp = _employee(request, request.query_params.get("employeeId"))
    if emp is None:
        return Response({"error": "Employee not found.", "code": "not_found"}, status=404)
    service.apply_due()
    today = ist_today()
    problem, code = service.employee_problem(kind, emp)
    open_rev = service.open_request(emp)
    if problem is None and open_rev is not None:
        problem, code = service._open_problem(open_rev), "open_request"
    approver = service.approver_for(kind, emp) if service.kind_of(emp) == kind else None
    if problem is None and approver is not None and approver.problem:
        problem, code = approver.problem, "no_approver"
    first_open = periods.first_open_day(kind, emp, today)
    last = service.last_effective_date(emp, kind)
    earliest = max(d for d in (first_open, last) if d is not None)
    history = list(_revisions(request, kind).filter(employee_id=emp.pk).prefetch_related("links")[:50])
    return Response(
        {
            "employee": {
                "id": emp.pk,
                "code": emp.employee_code,
                "name": service.full_name(emp),
                "department": emp.department.name if emp.department_id else None,
                "designation": emp.designation.title if emp.designation_id else None,
                "departmentId": emp.department_id,
                "designationId": emp.designation_id,
                "branchName": emp.branch.name if emp.branch_id else None,
                "employmentType": emp.employment_type,
                "currentAmount": float(a) if (a := service.current_amount(kind, emp)) is not None else None,
                "currentSplit": service.current_split(kind, emp),
                "status": emp.status,
            },
            "approver": approver.json() if approver is not None else None,
            "problem": problem,
            "problemCode": code,
            "openRequest": revision_json(open_rev) if open_rev is not None else None,
            "lastEffectiveDate": last.isoformat() if last else None,
            "earliestEffectiveDate": earliest.isoformat(),
            "history": [revision_json(r) for r in history],
        }
    )


# ─────────────────────────────── the Factory Manager ───────────────────────────────


@api_view(["GET", "PUT"])
@require_hr
def settings_view(request: Request) -> Response:
    row = SalaryRevisionSettings.get()
    if request.method == "PUT":
        if get_branch_scope(request) is not None:
            return Response(
                {
                    "error": "Only a whole-company login can choose the Factory Manager.",
                    "code": "company_only",
                },
                status=403,
            )
        data = request.data if hasattr(request.data, "get") else {}
        before = row.factory_manager_id
        if "factoryManagerId" in data:
            raw = data.get("factoryManagerId")
            if raw in (None, ""):
                row.factory_manager = None
            else:
                try:
                    emp = Employee.objects.filter(pk=int(raw)).first()
                except (TypeError, ValueError):
                    emp = None
                if emp is None:
                    return Response(
                        {"error": "Employee not found.", "code": "not_found", "field": "factoryManagerId"}, status=400
                    )
                if (emp.status or "").lower() != "active":
                    return Response(
                        {
                            "error": f"{service.full_name(emp)} is inactive: choose an active employee.",
                            "code": "inactive",
                            "field": "factoryManagerId",
                        },
                        status=400,
                    )
                row.factory_manager = emp
        if "linkDays" in data:
            try:
                days = int(data.get("linkDays"))
            except (TypeError, ValueError):
                days = 0
            if not links.LINK_DAYS_MIN <= days <= links.LINK_DAYS_MAX:
                return Response(
                    {
                        "error": f"The link must work between {links.LINK_DAYS_MIN} and {links.LINK_DAYS_MAX} days.",
                        "code": "invalid",
                        "field": "linkDays",
                    },
                    status=400,
                )
            row.link_days = days
        row.updated_by = get_hr_display_name(request)
        row.save()
        from ..audit_utils import log_action

        fm = row.factory_manager
        log_action(
            request,
            "update",
            "increment",
            record_id=row.pk,
            description=(
                f"Factory Manager set to {service.full_name(fm)} ({fm.employee_code})"
                if fm
                else "Factory Manager cleared"
            )
            + f"; approval links work {row.link_days} days",
            old_values={"factoryManagerId": before},
            new_values={"factoryManagerId": row.factory_manager_id, "linkDays": row.link_days},
        )
        row = SalaryRevisionSettings.get()
    fm = (
        Employee.objects.select_related("department", "designation").filter(pk=row.factory_manager_id).first()
        if row.factory_manager_id
        else None
    )
    return Response(
        {
            "factoryManager": _fm_json(fm),
            "linkDays": row.link_days,
            "updatedBy": row.updated_by or None,
            "updatedAt": row.updated_at.isoformat() if row.updated_at else None,
        }
    )


# ─────────────────────────────── the approver's public page ───────────────────────────────
# No HRMS login (owner 2026-12-04): the token is a secret sent only to the approver (email + WhatsApp), stored as a
# SHA-256, expiring, revoked by a resend or a cancel, and usable for ONE decision.


def _public(fn):
    def run(*args, **kwargs):
        try:
            response = fn(*args, **kwargs)
        except links.LinkError as exc:
            response = Response({"error": exc.message, "code": exc.code}, status=exc.status)
        except service.RevisionError as exc:
            response = _refusal(exc)
        response["Cache-Control"] = "no-store"
        response["X-Robots-Tag"] = "noindex, nofollow"
        response["Referrer-Policy"] = "no-referrer"
        return response

    run.__name__ = fn.__name__
    run.__doc__ = fn.__doc__
    return run


def _public_answer(link) -> dict:
    rev = (
        R.objects.select_related(
            "employee__department",
            "employee__designation",
            "employee__branch",
            "previous_department",
            "previous_designation",
            "new_department",
            "new_designation",
        )
        .filter(pk=link.revision_id)
        .get()
    )
    link.refresh_from_db()
    return public_json(link, rev)


@api_view(["GET"])
@_public
def public_view(request: Request, token: str) -> Response:
    link = links.link_for(token, touch=True)
    rev = link.revision
    if link.used_at is None and rev.status == R.STATUS_PENDING:
        rev.trail = [*(rev.trail or [])]
        if link.first_opened_at is None:
            service._trail(rev, "opened", rev.approver_name or "Approver")
            rev.save(update_fields=["trail", "updated_at"])
    return Response(_public_answer(link))


@api_view(["POST"])
@_public
def public_decide_view(request: Request, token: str) -> Response:
    link = links.link_for(token)
    data = request.data if hasattr(request.data, "get") else {}
    try:
        service.decide(link, data.get("decision"), data.get("note"), request)
    except service.RevisionError as exc:
        body = exc.json()
        body["page"] = _public_answer(link)
        return Response(body, status=exc.status)
    return Response(_public_answer(link))
