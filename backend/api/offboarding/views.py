"""/api/offboarding/... (HR). require_hr; permission keys under Recruitment -> Resignations (recruitment.resignations and
its tabs, permission_tree.py); GET = View, the rest = Edit. The HR decision needs the approval right resignation, Confirm
Employee Separation separation_confirm, a settlement chain step settlement_approve, reading exit interview answers
exit_feedback_view. Salary figures (settlement amounts, salary letters, the bank file) only for accounts that pass
variables.salary_visible (403 salary_hidden). A branch login sees and acts on its own unit's employees only (404
otherwise); the settings are company-wide (recruitment.settings; 403 branch_scope for a branch login). Refusals:
{error, code, ...} with the status.
"""

from __future__ import annotations

from collections import Counter
from datetime import timedelta

from django.db.models import Count, Q
from django.http import FileResponse, HttpResponse
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from .. import approval_workflow as approval
from .. import hr_access
from ..auth import require_hr
from ..branch_scope import get_branch_scope
from ..clock import ist_today
from ..hr_automation import activity, queue
from ..hr_automation.errors import HrAutomationError
from ..hr_automation.mail import letter_filename
from . import constants as C
from . import records, serializers, services
from . import settlement as settle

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
    from ..models import ResignationRequest

    qs = ResignationRequest.objects.select_related(
        "employee__department",
        "employee__designation",
        "employee__branch",
        "employee__reporting_manager",
        "handover",
        "exit_interview",
        "final_settlement",
    ).prefetch_related("clearance_tasks")
    branch = get_branch_scope(request)
    return qs.filter(employee__branch_id=branch) if branch is not None else qs


def _resignation(request: Request, pk: int):
    r = _scoped(request).filter(pk=pk).first()
    if r is None:
        raise HrAutomationError("Resignation not found.", "not_found", 404)
    return r


def _salary(request: Request) -> None:
    if not services.salary_visible(request):
        raise HrAutomationError(
            "This shows salary figures, and your account has no salary access.", "salary_hidden", 403
        )


def _detail(r, request, status=200, **extra) -> Response:
    r = _resignation(request, r.pk)
    return Response({**serializers.detail(r, request), **extra}, status=status)


def _run(request, pk, fn, *args, salary: bool = False):
    """Load the resignation (branch scope), run the step, answer the detail."""
    try:
        if salary:
            _salary(request)
        r = _resignation(request, pk)
        r = fn(r, *args) or r
    except HrAutomationError as exc:
        return _refusal(exc)
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return _detail(r, request)


def sync_stages(qs) -> None:
    """Accepted resignations whose last working day has come since the last step: their stage moves on (the queue's
    handler does it too when an email of theirs goes)."""
    today = ist_today()
    for r in (
        qs.filter(accepted_at__isnull=False, separated_at__isnull=True, withdrawn_at__isnull=True)
        .exclude(offboarding_stage__in=("ready_for_separation", "withdrawal_requested", *C.CLOSED))
        .filter(Q(confirmed_lwd__lte=today) | Q(confirmed_lwd__isnull=True, last_working_date__lte=today))[:200]
    ):
        records.refresh_stage(r)


def _counts(qs) -> dict:
    counts = {s: 0 for s in C.STAGE_KEYS}
    for row in qs.order_by().values("offboarding_stage").annotate(n=Count("id")):
        counts[row["offboarding_stage"]] = counts.get(row["offboarding_stage"], 0) + row["n"]
    counts["total"] = sum(counts[s] for s in C.STAGE_KEYS)
    counts["open"] = sum(counts[s] for s in C.OPEN)
    return counts


def _settlement_pending(qs) -> int:
    return (
        qs.filter(offboarding_stage__in=("settlement", "ready_for_separation", "separated"))
        .exclude(final_settlement__status__in=("paid", "closed"))
        .count()
    )


# ─────────────────────────── overview, list, history, analytics ───────────────────────────


@api_view(["GET"])
@require_hr
def overview_view(request: Request) -> Response:
    from ..models import ActivityEntry
    from ..models import AutomationJob as J

    qs = _scoped(request)
    sync_stages(qs)
    counts = _counts(qs)
    tiles = {"total": counts["total"], "settlementPending": _settlement_pending(qs)}
    for key, stages in C.TILES.items():
        tiles[key] = sum(counts[s] for s in stages)
    show = services.salary_visible(request)
    hr_stages = ("under_review", "md_review", "withdrawal_requested", "ready_for_separation", "settlement")
    pending = list(qs.filter(offboarding_stage__in=hr_stages).order_by("stage_changed_at", "id")[:20])
    ids = list(qs.values_list("id", flat=True))
    names = {
        pk: (ref, f"{first or ''} {last or ''}".strip(), code)
        for pk, ref, first, last, code in qs.values_list(
            "id", "ref_no", "employee__first_name", "employee__last_name", "employee__employee_code"
        )
    }
    recent = ActivityEntry.objects.filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id__in=ids).order_by(
        "-created_at", "-id"
    )[:15]
    upcoming = J.objects.filter(
        module=C.MODULE, ref_type=C.REF_TYPE, ref_id__in=ids, status=J.STATUS_SCHEDULED
    ).order_by("due_at", "id")[:10]
    today = ist_today()
    leaving = [
        r
        for r in qs.filter(accepted_at__isnull=False, separated_at__isnull=True, withdrawn_at__isnull=True)
        if records.effective_lwd(r) and today <= records.effective_lwd(r) <= today + timedelta(days=14)
    ]
    overdue = [
        r for r in qs.filter(final_settlement__isnull=False) if settle.summary_json(r, show=show).get("wagesOverdue")
    ]

    def with_ref(row, ref_id):
        ref, name, code = names.get(ref_id, ("", "", ""))
        return {**row, "refNo": ref, "employeeName": name, "employeeCode": code}

    return Response(
        {
            "counts": counts,
            "tiles": tiles,
            "pendingActions": [
                {
                    "resignationId": r.pk,
                    "refNo": r.ref_no,
                    "employeeName": records.person_name(r.employee),
                    "employeeCode": r.employee.employee_code,
                    "stage": r.offboarding_stage,
                    "stageLabel": C.STAGE_LABEL.get(r.offboarding_stage, r.offboarding_stage),
                    "action": C.PENDING_ACTION.get(r.offboarding_stage, ""),
                    "since": records.iso(r.stage_changed_at),
                    "daysInStage": records.days_in_stage(r),
                }
                for r in pending
            ],
            "leavingSoon": [
                {
                    "resignationId": r.pk,
                    "refNo": r.ref_no,
                    "employeeName": records.person_name(r.employee),
                    "employeeCode": r.employee.employee_code,
                    "lastWorkingDate": records.iso(records.effective_lwd(r)),
                    "stage": r.offboarding_stage,
                }
                for r in sorted(leaving, key=lambda x: records.effective_lwd(x))
            ],
            "wagesOverdue": [
                {
                    "resignationId": r.pk,
                    "refNo": r.ref_no,
                    "employeeName": records.person_name(r.employee),
                    "wagesDueDate": records.iso(r.final_settlement.wages_due_date),
                }
                for r in overdue
            ],
            "recentActivity": [with_ref(activity.entry_json(e), e.ref_id) for e in recent],
            "upcomingEmails": [with_ref(queue.job_json(j), j.ref_id) for j in upcoming],
        }
    )


def _filtered(request: Request, qs):
    p = request.query_params
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(employee__first_name__icontains=q)
            | Q(employee__last_name__icontains=q)
            | Q(employee__employee_code__icontains=q)
            | Q(ref_no__icontains=q)
            | Q(reason__icontains=q)
        )
    for key, field in (("department", "employee__department_id"), ("branch", "employee__branch_id")):
        if p.get(key):
            try:
                qs = qs.filter(**{field: int(p[key])})
            except ValueError:
                raise HrAutomationError(f"{key} must be a number.", key)
    if p.get("source"):
        qs = qs.filter(source=p["source"])
    for key, lookup in (("from", "submitted_on__gte"), ("to", "submitted_on__lte")):
        if p.get(key):
            try:
                qs = qs.filter(**{lookup: records.parse_date(p[key])})
            except ValueError:
                raise HrAutomationError(f"{key} must be a date like 2026-12-01.", key)
    interview = (p.get("interview") or "").strip()
    if interview == "submitted":
        qs = qs.filter(exit_interview__submitted_at__isnull=False)
    elif interview == "pending":
        qs = qs.filter(accepted_at__isnull=False).exclude(exit_interview__submitted_at__isnull=False)
    if (p.get("clearance") or "").strip() == "pending":
        qs = qs.filter(clearance_tasks__status="pending").distinct()
    settlement = (p.get("settlement") or "").strip()
    if settlement == "pending":
        qs = qs.filter(accepted_at__isnull=False).exclude(final_settlement__status__in=("paid", "closed"))
    elif settlement == "prepared":
        qs = qs.filter(final_settlement__isnull=False)
    if (p.get("lwdReached") or "").lower() in ("1", "true", "yes"):
        today = ist_today()
        qs = qs.filter(Q(confirmed_lwd__lte=today) | Q(confirmed_lwd__isnull=True, last_working_date__lte=today))
    return qs


@api_view(["GET", "POST"])
@parser_classes([JSONParser, MultiPartParser, FormParser])
@require_hr
def requests_view(request: Request) -> Response:
    if request.method == "POST":
        try:
            r = services.register_offline(
                _data(request), request.FILES.get("evidence") or request.FILES.get("file"), request
            )
        except HrAutomationError as exc:
            return _refusal(exc)
        except approval.ApprovalError as exc:
            return approval.refusal(exc)
        return _detail(r, request, status=201)
    try:
        qs = _scoped(request)
        sync_stages(qs)
        qs = _filtered(request, qs)
        counts = _counts(qs)
        stage = (request.query_params.get("stage") or request.query_params.get("status") or "").strip()
        if stage:
            wanted = [s for s in stage.split(",") if s]
            groups = {"open": C.OPEN, "notice": C.NOTICE, "review": C.REVIEW, "exited": C.EXITED}
            expanded = []
            for s in wanted:
                expanded.extend(groups.get(s, (s,)))
            qs = qs.filter(offboarding_stage__in=expanded)
        page, size = _page(request)
    except HrAutomationError as exc:
        return _refusal(exc)
    qs = qs.order_by("-created_at", "-id")
    total = qs.count()
    show = services.salary_visible(request)
    rows = list(qs[(page - 1) * size : page * size])
    from ..models import IssuedLetter

    issued = dict(
        IssuedLetter.objects.filter(
            module=C.MODULE,
            ref_type=C.REF_TYPE,
            ref_id__in=[r.pk for r in rows],
            revoked_at__isnull=True,
            superseded_by__isnull=True,
        )
        .values("ref_id")
        .annotate(n=Count("id"))
        .values_list("ref_id", "n")
    )
    items = [serializers.request_row(r, show_salary=show, letters_count=issued.get(r.pk, 0)) for r in rows]
    return Response(
        {
            "items": items,
            "total": total,
            "page": page,
            "pageSize": size,
            "counts": counts,
            "tiles": {"settlementPending": _settlement_pending(qs)},
        }
    )


@api_view(["GET"])
@require_hr
def history_view(request: Request) -> Response:
    try:
        qs = _filtered(request, _scoped(request).filter(offboarding_stage__in=(*C.EXITED, "rejected", "withdrawn")))
        counts = {s: 0 for s in (*C.EXITED, "rejected", "withdrawn")}
        for row in qs.order_by().values("offboarding_stage").annotate(n=Count("id")):
            counts[row["offboarding_stage"]] = row["n"]
        stage = (request.query_params.get("stage") or request.query_params.get("status") or "").strip()
        if stage:
            qs = qs.filter(offboarding_stage__in=[s for s in stage.split(",") if s in counts])
        page, size = _page(request)
    except HrAutomationError as exc:
        return _refusal(exc)
    qs = qs.order_by("-stage_changed_at", "-id")
    total = qs.count()
    show = services.salary_visible(request)
    items = []
    for r in qs[(page - 1) * size : page * size]:
        row = serializers.request_row(r, show_salary=show)
        row["closedAt"] = records.iso(r.completed_at or r.separated_at or r.withdrawn_at or r.stage_changed_at)
        items.append(row)
    return Response({"items": items, "total": total, "page": page, "pageSize": size, "counts": counts})


@api_view(["GET"])
@require_hr
def analytics_view(request: Request) -> Response:
    """Aggregate only: exits by reason, department and month, average ratings. Answers are never listed; without the
    approval right exit_feedback_view the interview figures need at least 3 responses (no one can be singled out)."""
    try:
        qs = _filtered(request, _scoped(request))
    except HrAutomationError as exc:
        return _refusal(exc)
    rows = list(qs)
    by_stage = Counter(r.offboarding_stage for r in rows)
    by_month = Counter(records.submitted_on(r).strftime("%Y-%m") for r in rows)
    by_department = Counter(
        (r.employee.department_id, r.employee.department.name if r.employee.department_id else "No department")
        for r in rows
    )
    exits_by_department = Counter(
        (r.employee.department_id, r.employee.department.name if r.employee.department_id else "No department")
        for r in rows
        if r.offboarding_stage in C.EXITED
    )
    interviews = [i for i in (records.one(r, "exit_interview") for r in rows) if i is not None and i.submitted_at]
    allowed = serializers.interview_allowed(request)
    enough = allowed or len(interviews) >= 3
    ratings = {}
    if enough and interviews:
        for key, label in C.RATINGS:
            values = [int((i.ratings or {}).get(key)) for i in interviews if (i.ratings or {}).get(key)]
            ratings[key] = {
                "label": label,
                "average": round(sum(values) / len(values), 2) if values else None,
                "responses": len(values),
            }
    reasons = Counter(i.primary_reason for i in interviews) if enough else Counter()

    def yes_no(attr):
        values = [getattr(i, attr) for i in interviews]
        return {"yes": values.count(True), "no": values.count(False), "unanswered": values.count(None)}

    days = [
        (records.ist_date(r.separated_at) - records.submitted_on(r)).days
        for r in rows
        if r.separated_at and records.ist_date(r.separated_at)
    ]
    return Response(
        {
            "total": len(rows),
            "byStage": {s: by_stage.get(s, 0) for s in C.STAGE_KEYS},
            "exited": sum(by_stage.get(s, 0) for s in C.EXITED),
            "byMonth": [{"month": m, "count": n} for m, n in sorted(by_month.items())],
            "byDepartment": [
                {"departmentId": k[0], "name": k[1], "resignations": n, "exits": exits_by_department.get(k, 0)}
                for k, n in by_department.most_common()
            ],
            "interviews": {
                "responses": len(interviews),
                "shown": enough,
                "minimumResponses": 0 if allowed else 3,
                "ratings": ratings,
                "primaryReasons": [
                    {"reason": k, "label": C.EXIT_REASON_LABEL.get(k, k), "count": n} for k, n in reasons.most_common()
                ],
                "wouldRejoin": yes_no("would_rejoin") if enough else None,
                "wouldRecommend": yes_no("would_recommend") if enough else None,
            },
            "averageDaysToSeparation": round(sum(days) / len(days), 1) if days else None,
        }
    )


# ─────────────────────────── one resignation ───────────────────────────


@api_view(["GET"])
@require_hr
def request_view(request: Request, pk: int) -> Response:
    try:
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    services.safe(services.ensure_fields, r)
    if r.status == "approved" and not r.accepted_at and not r.separated_at and r.md_status in ("", "approved"):
        # the workflow approved it but the acceptance step failed at the time (logged): finish it now
        if r.md_status == "approved":
            services.safe(services.accept, r, by=services.hr_name(request), request=request)
        else:
            services.safe(services.on_workflow_approved, r, services.hr_name(request), request)
    if r.accepted_at and not r.separated_at:
        records.refresh_stage(r)
    return _detail(r, request)


@api_view(["GET"])
@require_hr
def evidence_view(request: Request, pk: int):
    try:
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    if not r.evidence:
        return Response({"error": "No evidence was attached.", "code": "not_found"}, status=404)
    response = FileResponse(
        r.evidence.open("rb"),
        as_attachment=request.query_params.get("download") in ("1", "true"),
        filename=r.evidence_name or "evidence",
    )
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["POST"])
@require_hr
def decision_view(request: Request, pk: int) -> Response:
    """HR's step of the existing "resignation" pipeline (recruitment_views.resolve_resignation), with an optional
    confirmed last working day."""
    from ..recruitment_views import resolve_resignation

    try:
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    if refused := hr_access.approval_refusal(request, C.WORKFLOW):
        return refused
    data = _data(request)
    action = str(data.get("decision") or data.get("action") or "").strip().lower()
    decision = {"approve": "approved", "approved": "approved", "reject": "rejected", "rejected": "rejected"}.get(action)
    if decision is None:
        return Response({"error": "decision must be approve or reject.", "code": "decision"}, status=400)
    comment = str(data.get("comment") or data.get("hrComment") or "").strip()[:1000] or None
    try:
        lwd = records.parse_date(data.get("lastWorkingDate"))
    except ValueError:
        return Response(
            {"error": "lastWorkingDate must be a date like 2026-12-28.", "code": "lastWorkingDate"}, status=400
        )
    if decision == "approved" and lwd:
        if lwd < records.submitted_on(r):
            return Response(
                {"error": "The last working day can't be before the resignation date.", "code": "lastWorkingDate"},
                status=400,
            )
        r.confirmed_lwd = lwd
    try:
        resolve_resignation(r, approval.HR, decision, services.hr_name(request), comment, request=request)
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    hr_access.log_decision(request, C.WORKFLOW, r, decision)
    return _detail(r, request)


@api_view(["POST"])
@require_hr
def md_decision_view(request: Request, pk: int) -> Response:
    """Management's decision recorded by HR (the MD decides on /api/md/offboarding/... himself)."""
    if refused := hr_access.approval_refusal(request, C.WORKFLOW):
        return refused
    return _run(
        request,
        pk,
        lambda r: services.md_decision(r, _data(request), request, actor_name=services.hr_name(request), via="hr"),
    )


@api_view(["POST"])
@require_hr
def lwd_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda r: services.change_lwd(r, _data(request), request))


@api_view(["POST"])
@require_hr
def early_release_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda r: services.early_release(r, _data(request), request))


@api_view(["POST"])
@require_hr
def notice_waiver_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda r: services.notice_waiver(r, _data(request), request))


@api_view(["POST"])
@require_hr
def withdrawal_view(request: Request, pk: int) -> Response:
    data = _data(request)
    if str(data.get("action") or "").strip().lower() == "approve":
        if refused := hr_access.approval_refusal(request, C.WORKFLOW):
            return refused
    return _run(request, pk, lambda r: services.withdrawal(r, data, request))


@api_view(["GET", "PUT", "POST"])
@require_hr
def handover_view(request: Request, pk: int) -> Response:
    try:
        r = _resignation(request, pk)
        if request.method != "GET":
            services.save_handover(r, _data(request), by=services.hr_name(request), via="hr", request=request)
            r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(
        {
            "handover": serializers.handover_json(records.one(r, "handover")),
            "validation": records.validation(r) if r.accepted_at else [],
        }
    )


@api_view(["GET", "POST"])
@require_hr
def clearance_view(request: Request, pk: int) -> Response:
    try:
        r = _resignation(request, pk)
        if request.method == "POST":
            services.clearance_action(r, _data(request), request)
            r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    tasks = records.clearance_tasks(r)
    return Response(
        {
            "tasks": [serializers.clearance_task_json(t) for t in tasks],
            "summary": records.clearance_summary(tasks),
            "stage": r.offboarding_stage,
        }
    )


@api_view(["POST", "PUT", "PATCH"])
@parser_classes([JSONParser, MultiPartParser, FormParser])
@require_hr
def clearance_task_view(request: Request, pk: int, task_id: int) -> Response:
    try:
        r = _resignation(request, pk)
        task = services.decide_task(
            r,
            task_id,
            _data(request),
            request.FILES.get("file"),
            by=services.hr_name(request),
            via="hr",
            request=request,
        )
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(serializers.clearance_task_json(task))


@api_view(["POST"])
@require_hr
def clearance_resend_view(request: Request, pk: int, task_id: int) -> Response:
    try:
        r = _resignation(request, pk)
        task = services.resend_task(r, task_id, request)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(serializers.clearance_task_json(task))


@api_view(["GET"])
@require_hr
def clearance_file_view(request: Request, pk: int, task_id: int):
    try:
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    task = r.clearance_tasks.filter(pk=task_id).first()
    if task is None or not task.file:
        return Response({"error": "File not found.", "code": "not_found"}, status=404)
    response = FileResponse(
        task.file.open("rb"),
        as_attachment=request.query_params.get("download") in ("1", "true"),
        filename=task.file_name or "clearance",
    )
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["GET"])
@require_hr
def interview_view(request: Request, pk: int) -> Response:
    try:
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    allowed = serializers.interview_allowed(request)
    i = records.one(r, "exit_interview")
    if not allowed and i is not None and i.submitted_at and request.query_params.get("answers") in ("1", "true"):
        return Response(
            {
                "error": "Exit interview answers are confidential: your account needs the approval right "
                "'Read exit interview answers'.",
                "code": "interview_hidden",
            },
            status=403,
        )
    return Response(
        serializers.interview_json(i, allowed=allowed, enabled=records.settings_row().exit_interview_enabled)
    )


@api_view(["GET", "POST", "PUT"])
@require_hr
def settlement_view(request: Request, pk: int) -> Response:
    """GET the settlement; POST prepare (as /settlement/prepare); PUT the items (as /settlement/items)."""
    if request.method == "POST":
        return settlement_prepare(request, pk)
    if request.method == "PUT":
        return settlement_items(request, pk)
    try:
        _salary(request)
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(_settlement_reply(r, request))


def _settlement_reply(r, request) -> dict:
    return {
        **settle.settlement_json(r, show=True),
        "allowedActions": serializers.allowed_actions(r, request),
        "notice": records.notice_block(r),
    }


def _settlement_step(request, pk, fn):
    try:
        _salary(request)
        r = _resignation(request, pk)
        fn(r)
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(_settlement_reply(r, request))


def settlement_prepare(request: Request, pk: int) -> Response:
    def run(r):
        settle.prepare(r, by=services.hr_name(request))
        records.refresh_stage(r)

    return _settlement_step(request, pk, run)


def settlement_items(request: Request, pk: int) -> Response:
    return _settlement_step(request, pk, lambda r: settle.update_items(r, _data(request), by=services.hr_name(request)))


@api_view(["POST"])
@require_hr
def settlement_prepare_view(request: Request, pk: int) -> Response:
    return settlement_prepare(request, pk)


@api_view(["PUT", "POST"])
@require_hr
def settlement_items_view(request: Request, pk: int) -> Response:
    return settlement_items(request, pk)


@api_view(["POST"])
@require_hr
def settlement_advance_view(request: Request, pk: int) -> Response:
    def run(r):
        by = services.hr_name(request)
        s = settle.advance(r, _data(request), by=by, may_approve=services.may(request, "settlement_approve"))
        services.after_settlement_step(r, s, request=request, by=by)

    return _settlement_step(request, pk, run)


@api_view(["POST"])
@require_hr
def settlement_paid_view(request: Request, pk: int) -> Response:
    from . import automation

    def run(r):
        by = services.hr_name(request)
        settle.mark_paid(r, _data(request), by=by)
        automation.on_paid(r, by=by)

    return _settlement_step(request, pk, run)


@api_view(["GET"])
@require_hr
def settlement_bank_file_view(request: Request, pk: int):
    try:
        _salary(request)
        r = _resignation(request, pk)
        content = settle.bank_file(r)
    except HrAutomationError as exc:
        return _refusal(exc)
    response = HttpResponse(content, content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    response["Content-Disposition"] = f'attachment; filename="FnF_bank_file_{r.employee.employee_code}.xlsx"'
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["GET", "POST"])
@require_hr
def letters_view(request: Request, pk: int) -> Response:
    from ..hr_automation import letters
    from ..models import IssuedLetter

    try:
        r = _resignation(request, pk)
        if request.method == "POST":
            services.issue_letters(r, _data(request), request)
    except HrAutomationError as exc:
        return _refusal(exc)
    rows = IssuedLetter.objects.select_related("template").filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=r.pk)
    body = [letters.letter_json(x) for x in rows.order_by("-issued_at", "-id")]
    return Response(body, status=201 if request.method == "POST" else 200)


@api_view(["GET", "POST"])
@require_hr
def separation_validation_view(request: Request, pk: int) -> Response:
    try:
        r = _resignation(request, pk)
        if request.method == "POST":
            services.record_check(r, _data(request), request)
            r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    p = request.query_params
    checks = records.validation(
        r,
        clearance_note=p.get("clearanceNote") or "",
        reassign_later=(p.get("reassignLater") or "").lower() in ("1", "true"),
    )
    return Response(
        {
            "checks": checks,
            "ok": records.validation_ok(checks),
            "stage": r.offboarding_stage,
            "employee": {"status": r.employee.status, "newStatus": "inactive"},
            "effectiveDate": records.iso(records.effective_lwd(r)),
            "attendanceLink": f"/hr/attendance?employeeId={r.employee_id}",
            "separated": bool(r.separated_at),
            "canConfirm": services.may(request, "separation_confirm"),
        }
    )


@api_view(["POST"])
@require_hr
def separation_view(request: Request, pk: int) -> Response:
    try:
        r = _resignation(request, pk)
    except HrAutomationError as exc:
        return _refusal(exc)
    if refused := hr_access.approval_refusal(request, "separation_confirm"):
        return refused
    try:
        r, created = services.separate(r, _data(request), request)
    except HrAutomationError as exc:
        return _refusal(exc)
    return _detail(r, request, status=201 if created else 200, alreadySeparated=not created)


@api_view(["POST"])
@require_hr
def complete_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda r: services.complete(r, _data(request), request))


@api_view(["POST", "PATCH"])
@require_hr
def task_view(request: Request, pk: int, task_id: int) -> Response:
    try:
        r = _resignation(request, pk)
        task = services.update_task(r, task_id, _data(request), request)
    except HrAutomationError as exc:
        return _refusal(exc)
    return Response(serializers.task_json(task))


@api_view(["POST"])
@require_hr
def portal_link_view(request: Request, pk: int) -> Response:
    return _run(request, pk, lambda r: services.send_portal_link(r, _data(request), request))


@api_view(["GET"])
@require_hr
def letter_pdf_view(request: Request, pk: int, letter_id: int):
    """An issued letter's PDF (salary letters: 403 salary_hidden without salary access)."""
    from ..hr_automation.views import _uses_salary
    from ..models import IssuedLetter

    try:
        r = _resignation(request, pk)
        letter = (
            IssuedLetter.objects.select_related("template")
            .filter(pk=letter_id, module=C.MODULE, ref_type=C.REF_TYPE, ref_id=r.pk)
            .first()
        )
        if letter is None or not letter.pdf:
            raise HrAutomationError("Letter not found.", "not_found", 404)
        if _uses_salary(letter.template):
            _salary(request)
    except HrAutomationError as exc:
        return _refusal(exc)
    return FileResponse(
        letter.pdf.open("rb"),
        as_attachment=request.query_params.get("download") in ("1", "true"),
        filename=letter_filename(letter),
        content_type="application/pdf",
    )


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
