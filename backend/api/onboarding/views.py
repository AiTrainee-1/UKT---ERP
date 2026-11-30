"""/api/onboarding/... (HR). require_hr; permission keys under Recruitment -> Staff Onboarding (recruitment.onboarding and
its tabs, permission_tree.py); GET = View, the rest = Edit. "Insert into HRMS" also needs the approval right
onboarding_insert. A branch login sees and acts on its own unit's candidates only (404 otherwise); the settings are
company-wide (recruitment.settings; 403 branch_scope for a branch login). Refusals: {error, code, ...} with the status.
"""

from __future__ import annotations

from django.db.models import Count, Q
from django.http import FileResponse
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from .. import hr_access
from ..auth import require_hr
from ..branch_scope import get_branch_scope
from ..hr_automation import activity, queue
from ..hr_automation.errors import HrAutomationError
from ..image_compress import matching_filename
from . import constants as C
from . import insert as insert_service
from . import records, serializers, services

DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE = 25, 100


def _refusal(exc: HrAutomationError) -> Response:
    return Response({"error": exc.message, "code": exc.code, **exc.extra}, status=exc.status)


def _data(request: Request):
    return request.data if hasattr(request.data, "get") else {}


def _page(request: Request) -> tuple[int, int]:
    try:
        page = max(1, int(request.query_params.get("page") or 1))
        size = max(1, min(MAX_PAGE_SIZE, int(request.query_params.get("pageSize") or DEFAULT_PAGE_SIZE)))
    except ValueError:
        raise HrAutomationError("page and pageSize must be numbers.", "invalid")
    return page, size


def _scoped(request: Request):
    from ..models import OnboardingCandidate

    qs = OnboardingCandidate.objects.select_related("branch", "department", "designation")
    branch = get_branch_scope(request)
    return qs.filter(branch_id=branch) if branch is not None else qs


def _candidate(request: Request, pk: int):
    c = _scoped(request).filter(pk=pk).first()
    if c is None:
        raise HrAutomationError("Candidate not found.", "not_found", 404)
    return c


def _counts(qs) -> dict:
    counts = {s: 0 for s in C.STATUS_KEYS}
    for row in qs.order_by().values("status").annotate(n=Count("id")):
        counts[row["status"]] = counts.get(row["status"], 0) + row["n"]
    counts["overdue"] = qs.filter(overdue=True).exclude(status__in=C.CLOSED).count()
    counts["total"] = sum(counts[s] for s in C.STATUS_KEYS)
    counts["open"] = sum(counts[s] for s in C.OPEN)
    return counts


def _detail(c, request, status=200, **extra) -> Response:
    c.refresh_from_db()
    return Response({**serializers.detail(c, request), **extra}, status=status)


def _run(request, pk, fn, *args):
    """Load the candidate (branch scope), run the step, answer the detail."""
    try:
        c = _candidate(request, pk)
        c = fn(c, *args)
    except HrAutomationError as exc:
        return _refusal(exc)
    return _detail(c, request)


# ─────────────────────────── overview, list, history ───────────────────────────


@api_view(["GET"])
@require_hr
def overview_view(request: Request) -> Response:
    from ..models import ActivityEntry
    from ..models import AutomationJob as J

    qs = _scoped(request)
    counts = _counts(qs)
    tiles = {"total": counts["total"], "overdue": counts["overdue"]}
    for key, statuses in C.TILES.items():
        tiles[key] = sum(counts[s] for s in statuses)
    hr_statuses = ("submitted", "under_verification", "resubmitted", "verified", "letters_issued", "ready_to_join",
                   "joined", "ready_for_approval")  # fmt: skip
    pending = (
        qs.filter(Q(status__in=hr_statuses) | Q(overdue=True))
        .exclude(status__in=C.CLOSED)
        .order_by("status_changed_at", "id")[:20]
    )
    names = {
        pk: (ref_no, f"{first or ''} {last or ''}".strip())
        for pk, ref_no, first, last in qs.values_list("id", "ref_no", "first_name", "last_name")
    }
    ids = list(names)
    recent = ActivityEntry.objects.filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id__in=ids).order_by(
        "-created_at", "-id"
    )[:15]
    upcoming = J.objects.filter(
        module=C.MODULE, ref_type=C.REF_TYPE, ref_id__in=ids, status=J.STATUS_SCHEDULED
    ).order_by("due_at", "id")[:10]

    def with_candidate(row, ref_id):
        ref_no, name = names.get(ref_id, ("", ""))
        return {**row, "candidateRefNo": ref_no, "candidateName": name}

    return Response(
        {
            "counts": counts,
            "tiles": tiles,
            "pendingActions": [
                {
                    "candidateId": c.pk,
                    "refNo": c.ref_no,
                    "name": records.full_name(c),
                    "status": c.status,
                    "statusLabel": C.STATUS_LABEL.get(c.status, c.status),
                    "action": "Follow up: overdue" if c.overdue else serializers.PENDING_ACTION.get(c.status, ""),
                    "since": records.iso(c.status_changed_at),
                    "daysInStage": records.days_in_stage(c),
                    "overdue": c.overdue,
                }
                for c in pending
            ],
            "recentActivity": [with_candidate(activity.entry_json(e), e.ref_id) for e in recent],
            "upcomingEmails": [with_candidate(queue.job_json(j), j.ref_id) for j in upcoming],
        }
    )


def _filtered(request: Request, qs):
    p = request.query_params
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(first_name__icontains=q)
            | Q(last_name__icontains=q)
            | Q(email__icontains=q)
            | Q(phone__icontains=q)
            | Q(ref_no__icontains=q)
            | Q(proposed_employee_code__icontains=q)
        )
    for key, field in (("department", "department_id"), ("branch", "branch_id")):
        if p.get(key):
            try:
                qs = qs.filter(**{field: int(p[key])})
            except ValueError:
                raise HrAutomationError(f"{key} must be a number.", key)
    if p.get("source"):
        qs = qs.filter(recruitment_source=p["source"])
    if (p.get("overdue") or "").lower() in ("1", "true", "yes"):
        qs = qs.filter(overdue=True).exclude(status__in=C.CLOSED)
    return qs


@api_view(["GET", "POST"])
@parser_classes([JSONParser, MultiPartParser, FormParser])
@require_hr
def candidates_view(request: Request) -> Response:
    if request.method == "POST":
        try:
            c = services.register(_data(request), request)
        except HrAutomationError as exc:
            return _refusal(exc)
        return _detail(c, request, status=201)
    try:
        qs = _filtered(request, _scoped(request))
        counts = _counts(qs)
        status = (request.query_params.get("status") or "").strip()
        if status:
            wanted = [s for s in status.split(",") if s]
            if "overdue" in wanted:
                qs = qs.filter(Q(status__in=[s for s in wanted if s != "overdue"]) | Q(overdue=True)).exclude(
                    status__in=[s for s in C.CLOSED if s not in wanted]
                )
            else:
                qs = qs.filter(status__in=wanted)
        page, size = _page(request)
    except HrAutomationError as exc:
        return _refusal(exc)
    qs = qs.order_by("-created_at", "-id")
    total = qs.count()
    items = [serializers.candidate_row(c) for c in qs[(page - 1) * size : page * size]]
    return Response({"items": items, "total": total, "page": page, "pageSize": size, "counts": counts})


@api_view(["GET"])
@require_hr
def check_code_view(request: Request) -> Response:
    exclude = request.query_params.get("candidateId")
    try:
        exclude = int(exclude) if exclude else None
    except ValueError:
        exclude = None
    return Response(services.check_code(request.query_params.get("code") or "", exclude_id=exclude))


@api_view(["GET"])
@require_hr
def department_heads_view(request: Request) -> Response:
    """GET onboarding/department-heads: every active Department Head the employment form may choose as the reporting
    manager (lead, 2026-11-28: the form needs the list without User Management access), with the departments they
    cover, active and non-production employees only, by name. Branch logins see the heads of their branch."""
    from ..models import DepartmentManager, ManagerDepartmentAssignment

    managers = (
        DepartmentManager.objects.filter(is_active=True, employee__status="active")
        .select_related("employee", "employee__department", "employee__branch")
        .order_by("employee__first_name", "employee__last_name")
    )
    scope = get_branch_scope(request)
    if scope is not None:
        managers = managers.filter(employee__branch_id=scope)
    covered: dict[int, list[dict]] = {}
    for row in ManagerDepartmentAssignment.objects.filter(manager__in=managers).select_related("department"):
        covered.setdefault(row.manager_id, []).append({"id": row.department_id, "name": row.department.name})
    return Response(
        [
            {
                "employeeId": m.employee_id,
                "name": f"{m.employee.first_name} {m.employee.last_name}".strip(),
                "employeeCode": m.employee.employee_code,
                "department": m.employee.department.name if m.employee.department_id else None,
                "departments": covered.get(m.pk, []),
            }
            for m in managers
        ]
    )


@api_view(["GET"])
@require_hr
def history_view(request: Request) -> Response:
    try:
        qs = _filtered(request, _scoped(request).filter(status__in=C.CLOSED))
        counts = {s: 0 for s in C.CLOSED}
        for row in qs.order_by().values("status").annotate(n=Count("id")):
            counts[row["status"]] = row["n"]
        status = (request.query_params.get("status") or "").strip()
        if status:
            qs = qs.filter(status__in=[s for s in status.split(",") if s in C.CLOSED])
        page, size = _page(request)
    except HrAutomationError as exc:
        return _refusal(exc)
    qs = qs.select_related("employee").order_by("-status_changed_at", "-id")
    total = qs.count()
    items = []
    for c in qs[(page - 1) * size : page * size]:
        row = serializers.candidate_row(c, light=True)
        row["employeeCode"] = c.employee.employee_code if c.employee_id and c.employee else None
        row["closedAt"] = records.iso(c.inserted_at or c.cancelled_at or c.status_changed_at)
        items.append(row)
    return Response({"items": items, "total": total, "page": page, "pageSize": size, "counts": counts})


# ─────────────────────────── one candidate ───────────────────────────


@api_view(["GET", "PATCH"])
@require_hr
def candidate_view(request: Request, pk: int) -> Response:
    if request.method == "PATCH":
        return _run(request, pk, lambda c: services.update(c, _data(request), request))
    try:
        c = _candidate(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(serializers.detail(c, request))


@api_view(["POST"])
@require_hr
def resend_invitation_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.resend_invitation(c, request))


@api_view(["POST"])
@require_hr
def cancel_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.cancel(c, _data(request), request))


@api_view(["POST"])
@require_hr
def reopen_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.reopen(c, request))


@api_view(["GET"])
@require_hr
def document_file_view(request: Request, pk: int, doc_id: int):
    try:
        c = _candidate(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    doc = c.documents.filter(pk=doc_id).first()
    if doc is None or not doc.file:
        return Response({"error": "Document not found.", "code": "not_found"}, status=404)
    response = FileResponse(
        doc.file.open("rb"),
        as_attachment=request.query_params.get("download") in ("1", "true"),
        filename=matching_filename(doc.original_filename, doc.file.name) or doc.label,
        content_type=doc.content_type or "application/octet-stream",
    )
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["POST"])
@require_hr
def review_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.review(c, _data(request).get("items"), request))


@api_view(["POST"])
@require_hr
def request_corrections_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.request_corrections(c, _data(request), request))


@api_view(["POST"])
@require_hr
def request_document_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.request_document(c, _data(request), request))


@api_view(["POST"])
@require_hr
def reveal_view(request: Request, pk: int) -> Response:
    try:
        c = _candidate(request, pk)
        body = services.reveal(c, str(_data(request).get("field") or ""), request)
    except HrAutomationError as exc:
        return _refusal(exc)
    response = Response(body)
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["GET", "PUT"])
@require_hr
def employment_view(request: Request, pk: int) -> Response:
    try:
        c = _candidate(request, pk)
        if request.method == "PUT":
            c = services.update_employment(c, _data(request), request)
            c.refresh_from_db()
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(
        {
            **serializers.employment_json(c, show_salary=services.salary_allowed(request)),
            "candidateStatus": c.status,
            "validation": records.validation(c),
        }
    )


@api_view(["POST"])
@require_hr
def confirm_salary_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.confirm_salary(c, request))


@api_view(["GET", "POST"])
@require_hr
def letters_view(request: Request, pk: int) -> Response:
    if request.method == "POST":
        return _run(request, pk, lambda c: services.issue_letters(c, _data(request), request))
    from ..hr_automation import letters
    from ..models import IssuedLetter

    try:
        c = _candidate(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    rows = IssuedLetter.objects.select_related("template").filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk)
    return Response([letters.letter_json(x) for x in rows.order_by("-issued_at", "-id")])


@api_view(["POST"])
@require_hr
def letter_revoke_view(request: Request, pk: int, letter_id: int) -> Response:
    return _run(request, pk, lambda c: services.revoke_letter(c, letter_id, _data(request), request))


@api_view(["POST"])
@require_hr
def confirm_joining_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda c: services.confirm_joining(c, _data(request), request))


@api_view(["GET"])
@require_hr
def validation_view(request: Request, pk: int) -> Response:
    try:
        c = _candidate(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(records.validation(c))


@api_view(["POST"])
@require_hr
def insert_view(request: Request, pk: int) -> Response:
    try:
        c = _candidate(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    refused = hr_access.approval_refusal(request, "onboarding_insert")
    if refused is not None:
        return refused
    try:
        c, emp, created = insert_service.insert(c, request)
    except HrAutomationError as exc:
        return _refusal(exc)
    employee = {"id": emp.pk, "employeeCode": emp.employee_code, "name": f"{emp.first_name} {emp.last_name}".strip()}
    return _detail(c, request, status=201 if created else 200, employee=employee, alreadyInserted=not created)


@api_view(["POST"])
@require_hr
def task_view(request: Request, pk: int, task_id: int) -> Response:
    try:
        c = _candidate(request, pk)
        task = services.update_task(c, task_id, _data(request), request)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(serializers.task_json(task))


# ─────────────────────────── settings ───────────────────────────


@api_view(["GET", "PUT"])
@require_hr
def settings_view(request: Request) -> Response:
    if request.method == "PUT":
        try:
            services.update_settings(_data(request), request)
        except HrAutomationError as exc:
            return _refusal(exc)
    return Response(serializers.settings_json(request))
