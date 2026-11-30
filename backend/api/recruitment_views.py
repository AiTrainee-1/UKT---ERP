from datetime import date, timedelta

from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import approval_workflow as approval, email_service, hr_access, whatsapp_approvals
from .view_common import error_response as _error
from .auth import get_token_employee_id, require_auth, require_hr
from .user_settings import settings_for
from .branch_scope import scope_to_branch
from .company_documents_views import build_resignation_letter_pdf
from .clock import ist_today
from .employee_photo import photo_link, photo_stand_ins
from .models import (
    Department,
    DepartmentHeadcount,
    DepartmentManager,
    Employee,
    Job,
    LeaveRequest,
    Notification,
    ResignationRequest,
)


# ── Serializers ───────────────────────────────────────────────────────────────

WORKFLOW = "resignation"


def _resignation_json(r: ResignationRequest, cfg: approval.Config | None = None) -> dict:
    emp = r.employee
    dept_name = None
    if emp and emp.department_id:
        try:
            dept_name = emp.department.name
        except Exception:
            pass
    dept_head_name = None
    if r.dept_head_id:
        try:
            dh = r.dept_head
            dept_head_name = f"{dh.first_name} {dh.last_name}".strip()
        except Exception:
            pass
    return {
        "id": r.id,
        "employeeId": r.employee_id,
        "employeeName": f"{emp.first_name} {emp.last_name}".strip() if emp else None,
        "employeeCode": emp.employee_code if emp else None,
        # added 2026-11-28 (HR's "Write an email" on Resignations pre-fills it; older readers ignore it)
        "employeeEmail": (emp.email or None) if emp else None,
        "departmentId": emp.department_id if emp else None,
        "departmentName": dept_name,
        "reason": r.reason,
        "lastWorkingDate": r.last_working_date.isoformat() if r.last_working_date else None,
        "surveyQ1Answer": r.survey_q1_answer,
        "surveyQ2Answer": r.survey_q2_answer,
        "surveyQ3Answer": r.survey_q3_answer,
        "status": r.status,
        # Dept head stage
        "deptHeadId": r.dept_head_id,
        "deptHeadName": dept_head_name,
        "deptHeadStatus": r.dept_head_status,
        "deptHeadComment": r.dept_head_comment,
        "deptHeadApprovedAt": r.dept_head_approved_at.isoformat() if r.dept_head_approved_at else None,
        # HR stage
        "hrComment": r.hr_comment,
        "approvedBy": r.approved_by,
        "approvedAt": r.approved_at.isoformat() if r.approved_at else None,
        "rejectedBy": r.rejected_by,
        "createdAt": r.created_at.isoformat() if r.created_at else None,
        # Who the request waits for under the approval pipeline (approval_workflow.py) and how far it has got.
        "approval": approval.progress(WORKFLOW, r, cfg),
        # added 2026-11-28 (Staff Offboarding, api/offboarding/; older readers ignore them): the reference, the exit
        # stage, the notice period and its last working days. `status` keeps its meaning (approved = accepted).
        "refNo": r.ref_no,
        "source": r.source,
        "offboardingStage": r.offboarding_stage,
        "noticeDays": r.notice_days,
        "requestedLastWorkingDate": r.requested_lwd.isoformat() if r.requested_lwd else None,
        "computedLastWorkingDate": r.computed_lwd.isoformat() if r.computed_lwd else None,
        "confirmedLastWorkingDate": r.confirmed_lwd.isoformat() if r.confirmed_lwd else None,
        "separatedAt": r.separated_at.isoformat() if r.separated_at else None,
    }


def _dept_headcount_json(dept: Department, hc, current_count: int) -> dict:
    required = hc.required_count if hc else 0
    return {
        "id": hc.id if hc else None,
        "departmentId": dept.id,
        "departmentName": dept.name,
        "currentCount": current_count,
        "requiredCount": required,
        "vacancy": max(0, required - current_count),
        "notes": hc.notes if hc else None,
    }


# ── Resignation notification helpers ─────────────────────────────────────────

def _notify_dept_heads(resignation: ResignationRequest) -> None:
    """Create notification for all active dept-head managers overseeing the employee."""
    emp = resignation.employee
    if not emp:
        return
    # Only the employee's ONE HOD (hod_scope.py), and only if allowed to act on resignations.
    from .hod_scope import managers_to_notify

    from . import push_recipients, whatsapp_hod

    for mgr in managers_to_notify(emp, "can_approve_resignations"):
        whatsapp_hod.request_waiting(mgr.employee, "resignation", emp, "resignation request", resignation)  # WhatsApp
        if not push_recipients.allows(mgr.employee_id):
            continue  # not a phone notification recipient (Phone Notify Control -> Settings)
        from . import push_templates

        title, message = push_templates.apply(
            "approval_waiting",
            {
                "employee_name": f"{emp.first_name} {emp.last_name}",
                "employee_code": emp.employee_code,
                "request": "resignation request",
            },
            "",
            f"{emp.first_name} {emp.last_name} has submitted a resignation request. Please review it.",
        )
        Notification.objects.create(
            employee_id=mgr.employee_id,
            type="resignation",
            title=title,
            message=message,
            source="approval_waiting",
            related_module="resignation",
        )


def resolve_resignation(
    r: ResignationRequest, role: str, decision: str, actor_name: str, comment: str | None, hod_employee=None,
    request=None,
) -> approval.Outcome:
    """One decision by `role` ('hod' or 'hr') on a resignation, under the "resignation" pipeline (approval_workflow.py).
    Raises approval.ApprovalError when that role may not decide it now.

    An intermediate approval only passes the request on. The FINAL approval accepts the resignation (or, when Settings ->
    Offboarding asks for it, sends it to management first): the notice period starts and the employee stays ACTIVE until
    HR confirms the separation (owner decision 2026-11-28: it no longer deactivates anyone here; Staff Offboarding,
    api/offboarding/). Any rejection is final; HR may reject at any stage, even before the Department Head has decided,
    but may only approve when it is HR's turn."""
    outcome = approval.decide(WORKFLOW, r, role, decision, actor=actor_name, comment=comment)
    now = timezone.now()
    if role == approval.HOD:
        r.dept_head_status = decision
        r.dept_head = hod_employee
        r.dept_head_comment = comment
        r.dept_head_approved_at = now
    else:
        r.hr_comment = comment
    if outcome.final:
        r.status = "approved"
        r.approved_at = now
        r.approved_by = actor_name
    elif outcome.rejected:
        r.status = "rejected"
        r.rejected_by = approval.LEGACY_ROLE[role]
    else:
        r.status = outcome.status
    r.save()
    who = approval.ROLE_PHRASE[role]
    from .offboarding import services as offboarding

    md_pending = False
    if outcome.final:
        # no deactivation here any more (owner 2026-11-28): only Confirm Employee Separation makes the employee inactive
        # (`request`, additive 2026-11-28: the caller's request, so the links e-mailed now point at the right site)
        md_pending = bool(offboarding.safe(offboarding.on_workflow_approved, r, actor_name, request))
        if md_pending:
            message = f"Your resignation has been approved by {who}. It now waits for management's confirmation."
        else:
            last = r.last_working_date.strftime("%d %B %Y") if r.last_working_date else "as agreed"
            message = (
                f"Your resignation has been accepted by {who}. Your last working day is {last}; your attendance, salary "
                "and app continue as usual until then."
            )
    elif outcome.rejected:
        offboarding.safe(offboarding.on_rejected, r, actor_name)
        message = (
            "Your resignation request has been reviewed by HR and was not approved. Please contact HR for more information."
            if role == approval.HR
            else "Your resignation request has been rejected by your Department Head. Please contact them for more information."
        )
    else:
        message = (
            f"Your resignation request has been reviewed and approved by {who}. "
            f"It is now with {approval.phrase(outcome.waiting)} for final approval."
        )
    approval.stage_notice(r.employee_id, "resignation", message, outcome)
    if outcome.kind == "advanced":
        offboarding.safe(offboarding.on_advanced, r)  # the next approver's review request (Staff Offboarding)
    if outcome.kind == "advanced" and approval.HOD in outcome.waiting and role != approval.HOD:
        _notify_dept_heads(r)  # it has just reached the Department Head's step
    if (outcome.final and not md_pending) or outcome.rejected:
        # An approval that only passes the request on stays quiet until the final decision (with management's step on,
        # the employee hears when management decides: offboarding.services.md_decision).
        whatsapp_approvals.notify_decision(
            WORKFLOW, r, decision, approver=actor_name, role=approval.LEGACY_ROLE[role], comment=comment
        )
    return outcome


# ── Recruitment Dashboard ─────────────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def recruitment_dashboard(request: Request) -> Response:
    today = ist_today()
    thirty_days_ago = today - timedelta(days=30)
    thirty_days_ago_str = thirty_days_ago.isoformat()

    emp_qs = scope_to_branch(Employee.objects, request)
    dept_qs = scope_to_branch(Department.objects, request)
    total_staff = emp_qs.filter(employment_type="staff", status="active").count()
    total_depts = dept_qs.count()

    recent_leaves = scope_to_branch(
        LeaveRequest.objects, request, field="employee__branch_id"
    ).filter(
        created_at__date__gte=thirty_days_ago,
        employee__employment_type="staff",
    ).count()

    new_joinees = emp_qs.filter(
        employment_type="staff",
        status="active",
        join_date__gte=thirty_days_ago_str,
    ).count()

    open_roles = scope_to_branch(
        Job.objects, request, field="department__branch_id"
    ).filter(status="open").count()
    resig_qs = scope_to_branch(ResignationRequest.objects, request, field="employee__branch_id")
    pending_resignations = resig_qs.filter(status="pending").count()
    dept_approved_resignations = resig_qs.filter(status="dept_approved").count()

    departments = list(dept_qs.prefetch_related("headcount").all())
    dept_analysis = []
    total_vacancies = 0

    for dept in departments:
        current = emp_qs.filter(
            department=dept, employment_type="staff", status="active"
        ).count()
        try:
            hc = dept.headcount
            required = hc.required_count
        except DepartmentHeadcount.DoesNotExist:
            required = 0
        vacancy = max(0, required - current)
        total_vacancies += vacancy
        dept_analysis.append({
            "departmentId": dept.id,
            "departmentName": dept.name,
            "currentCount": current,
            "requiredCount": required,
            "vacancy": vacancy,
        })

    recent_joinee_qs = (
        emp_qs.filter(
            employment_type="staff", status="active", join_date__gte=thirty_days_ago_str,
        )
        .select_related("department", "designation")
        # the photo is sent as a link (employee_photo.py): the database gives what the link needs, not the picture
        .annotate(**photo_stand_ins())
        .defer("photo_url")
        .order_by("-join_date")[:10]
    )

    recent_leaves_detail = (
        LeaveRequest.objects.filter(
            created_at__date__gte=thirty_days_ago, employee__employment_type="staff",
        )
        .select_related("employee", "employee__department")
        .order_by("-created_at")[:10]
    )

    # Recruitment & Workforce (2026-11-30, additive keys): workforce, requirements, openings, pipeline, sources,
    # time-to-hire, interviews, upcoming joiners, suggestions. Never breaks the figures above.
    try:
        from .recruitment_plus import integration as recruitment_plus

        extra = recruitment_plus.dashboard(request)
    except Exception:
        import logging

        logging.getLogger(__name__).exception("Recruitment dashboard additions failed")
        extra = {}

    return Response({
        **extra,
        "totalStaffEmployees": total_staff,
        "totalDepartments": total_depts,
        "recentLeaves": recent_leaves,
        "newJoinees": new_joinees,
        "openRoles": open_roles,
        "pendingResignations": pending_resignations,
        "deptApprovedResignations": dept_approved_resignations,
        "positionsNeedingStaff": total_vacancies,
        "departmentAnalysis": dept_analysis,
        "recentJoineeList": [
            {
                "id": e.id,
                "name": f"{e.first_name} {e.last_name}".strip(),
                "employeeCode": e.employee_code,
                "department": e.department.name if e.department_id and e.department else None,
                "designation": e.designation.title if e.designation_id and e.designation else None,
                "joinDate": e.join_date,
                "photoUrl": photo_link(e.id, e.photo_ref, e.photo_digest),
            }
            for e in recent_joinee_qs
        ],
        "recentLeavesList": [
            {
                "id": lr.id,
                "employeeName": f"{lr.employee.first_name} {lr.employee.last_name}".strip(),
                "employeeCode": lr.employee.employee_code,
                "department": lr.employee.department.name if lr.employee.department_id and lr.employee.department else None,
                "type": lr.type,
                "startDate": lr.start_date,
                "endDate": lr.end_date,
                "status": lr.status,
            }
            for lr in recent_leaves_detail
        ],
    })


# ── New Joinees ─────────────────────────────────────────────────────────────

@api_view(["GET"])
@require_hr
def new_joinees(request: Request) -> Response:
    days = int(request.query_params.get("days") or 30)
    since = (ist_today() - timedelta(days=days)).isoformat()

    qs = (
        scope_to_branch(Employee.objects, request)
        .filter(status="active", join_date__gte=since)
        .select_related("department", "designation", "branch")
        # the photo is sent as a link (employee_photo.py): the database gives what the link needs, not the picture
        .annotate(**photo_stand_ins())
        .defer("photo_url")
        .order_by("-join_date")
    )
    rows = list(qs)
    # Recruitment & Workforce (2026-11-30, additive): where the joiner came from (onboarding / applicant / opening /
    # hiring requirement) when known
    try:
        from .recruitment_plus import integration as recruitment_plus

        sources = recruitment_plus.joinee_sources([e.id for e in rows])
    except Exception:
        sources = {}

    return Response([
        {
            "source": sources.get(e.id),
            "id": e.id,
            "employeeCode": e.employee_code,
            "name": f"{e.first_name} {e.last_name}".strip(),
            "email": e.email,
            "phone": e.phone,
            "department": e.department.name if e.department_id and e.department else None,
            "designation": e.designation.title if e.designation_id and e.designation else None,
            "branchName": e.branch.name if e.branch_id and e.branch else None,
            "employmentType": e.employment_type,
            "joinDate": e.join_date,
            "photoUrl": photo_link(e.id, e.photo_ref, e.photo_digest),
        }
        for e in rows
    ])


# ── Resignations (HR) ─────────────────────────────────────────────────────────

@api_view(["GET", "POST"])
def resignations(request: Request) -> Response:
    if request.method == "GET":
        return require_hr(_resignations_list)(request)
    return require_auth(_resignation_submit)(request)


def _resignations_list(request: Request) -> Response:
    status_filter = request.query_params.get("status")
    qs = scope_to_branch(
        ResignationRequest.objects, request, field="employee__branch_id"
    ).select_related(
        "employee", "employee__department", "dept_head",
    ).order_by("-created_at")
    if status_filter:
        # one status, or several comma-separated (the sidebar badge asks for "pending,dept_approved" only)
        qs = qs.filter(status__in=[s.strip() for s in status_filter.split(",") if s.strip()])
    cfg = approval.get_config(WORKFLOW)
    return Response([_resignation_json(r, cfg) for r in qs])


def _resignation_submit(request: Request) -> Response:
    employee_id = get_token_employee_id(request)
    if not employee_id:
        return _error("Employee access required", 403)

    emp = Employee.objects.filter(
        id=employee_id, employment_type="staff", status="active"
    ).first()
    if not emp:
        return _error("Employee not found or not eligible", 404)

    if ResignationRequest.objects.filter(employee_id=employee_id, status__in=["pending", "dept_approved"]).exists():
        return _error("You already have an active resignation request", 400)

    try:
        approval.require_enabled(WORKFLOW)
    except approval.ApprovalError as exc:
        return approval.refusal(exc)

    data = request.data
    last_date_raw = data.get("lastWorkingDate")
    last_date = None
    if last_date_raw:
        try:
            last_date = date.fromisoformat(str(last_date_raw))
        except ValueError:
            pass

    first = approval.get_config(WORKFLOW).steps[0].roles  # the request starts with whoever the first step names
    r = ResignationRequest.objects.create(
        employee_id=employee_id,
        reason=data.get("reason"),
        last_working_date=last_date,
        survey_q1_answer=data.get("surveyQ1Answer"),
        survey_q2_answer=data.get("surveyQ2Answer"),
        survey_q3_answer=data.get("surveyQ3Answer"),
        status=approval.project_status(WORKFLOW, first),
        approval_trail=[],
    )
    _start_offboarding(r, request)
    r = ResignationRequest.objects.select_related(
        "employee", "employee__department", "dept_head",
    ).get(pk=r.pk)
    if approval.HOD in first:
        _notify_dept_heads(r)
    return Response(_resignation_json(r), status=201)


def _start_offboarding(r: ResignationRequest, request) -> None:
    """Staff Offboarding (2026-11-28): the reference, the notice period and its last working day, the acknowledgement
    and the review request. Never breaks the app's submission (offboarding.services.safe)."""
    from .offboarding import services as offboarding

    r = ResignationRequest.objects.select_related(
        "employee__department", "employee__designation", "employee__branch"
    ).get(pk=r.pk)
    offboarding.safe(offboarding.on_submitted, r, request)


# ── HR Final Action (approve/reject) ─────────────────────────────────────────

@api_view(["PATCH"])
@require_hr
def resignation_action(request: Request, pk: int) -> Response:
    r = (
        ResignationRequest.objects.select_related("employee", "employee__department", "dept_head")
        .filter(pk=pk)
        .first()
    )
    if not r:
        return _error("Not found", 404)

    action = request.data.get("action")
    hr_comment = request.data.get("hrComment")

    if action not in ("approve", "reject"):
        return _error("action must be 'approve' or 'reject'", 400)
    # the approval right, not the edit right (hr_access.py), and only for the HR user's own branch
    if refused := hr_access.approval_refusal(request, WORKFLOW):
        return refused
    if r.employee_id and hr_access.out_of_branch(request, r.employee.branch_id):
        return _error("Not found", 404)

    decision = "approved" if action == "approve" else "rejected"
    try:
        resolve_resignation(r, approval.HR, decision, request.jwt_user.get("name", "HR"), hr_comment, request=request)
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    hr_access.log_decision(request, WORKFLOW, r, decision)
    return Response(_resignation_json(r))


@api_view(["DELETE"])
@require_hr
def resignation_delete(request: Request, pk: int) -> Response:
    r = scope_to_branch(
        ResignationRequest.objects, request, field="employee__branch_id"
    ).filter(pk=pk).first()
    if not r:
        return _error("Not found", 404)
    r.delete()
    return Response(status=204)


# ── My Resignation (employee mobile) ─────────────────────────────────────────

@api_view(["GET", "POST"])
@require_auth
def my_resignation(request: Request) -> Response:
    employee_id = get_token_employee_id(request)
    if not employee_id:
        return _error("Employee access required", 403)

    if request.method == "GET":
        r = (
            ResignationRequest.objects.select_related("employee", "employee__department", "dept_head")
            .filter(employee_id=employee_id)
            .order_by("-created_at")
            .first()
        )
        if not r:
            return Response(None)
        return Response(_resignation_json(r))

    # POST -employee submits a new resignation
    # Block if there is already a pending or dept_approved resignation
    existing = ResignationRequest.objects.filter(
        employee_id=employee_id,
        status__in=["pending", "dept_approved"],
    ).first()
    if existing:
        return _error("You already have a resignation request in progress.", 400)

    try:
        approval.require_enabled(WORKFLOW)
    except approval.ApprovalError as exc:
        return approval.refusal(exc)

    data = request.data
    reason = data.get("reason") or data.get("reason")
    if not reason:
        return _error("reason is required", 400)

    last_working_date_raw = data.get("last_working_date") or data.get("lastWorkingDate")
    last_working_date = None
    if last_working_date_raw:
        try:
            from django.utils.dateparse import parse_date
            last_working_date = parse_date(str(last_working_date_raw))
        except Exception:
            pass

    first = approval.get_config(WORKFLOW).steps[0].roles  # the request starts with whoever the first step names
    r = ResignationRequest.objects.create(
        employee_id=employee_id,
        reason=reason,
        last_working_date=last_working_date,
        survey_q1_answer=data.get("survey_q1_answer") or data.get("surveyQ1Answer"),
        survey_q2_answer=data.get("survey_q2_answer") or data.get("surveyQ2Answer"),
        survey_q3_answer=data.get("survey_q3_answer") or data.get("surveyQ3Answer"),
        status=approval.project_status(WORKFLOW, first),
        approval_trail=[],
    )
    _start_offboarding(r, request)
    r = ResignationRequest.objects.select_related(
        "employee", "employee__department", "dept_head"
    ).get(pk=r.pk)
    if approval.HOD in first:
        _notify_dept_heads(r)
    return Response(_resignation_json(r), status=201)


# ── Department Head Mobile Action ─────────────────────────────────────────────

@api_view(["PATCH"])
@require_auth
def manager_resignation_action(request: Request, pk: int) -> Response:
    """Dept head approves or rejects a resignation from the mobile app: see hod_decide_resignation."""
    from .manager_views import hod_display_name, manager_from_token

    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_resignation(m, pk, request.data, hod_display_name(m).strip(), request=request)


def hod_decide_resignation(m: DepartmentManager, pk: int, data, actor: str, request=None) -> Response:
    """One Department Head decision on a resignation ({"action": "approve"|"reject", "comment"}), recorded under
    `actor`. The request stays filed under this Department Head (dept_head = m.employee)."""
    from django.db.models import Q

    if not m.can_approve_resignations:
        return _error(
            "Approve-resignation permission is disabled for your account. Ask HR to enable it.",
            403,
        )

    # The employees this HOD REALLY oversees: one HOD per employee (hod_scope.py).
    from .hod_scope import managed_employee_ids

    emp_filter = Q(employee_id__in=managed_employee_ids(m))
    # A head never decides their own request.
    emp_filter &= ~Q(employee_id=m.employee_id)

    r = (
        ResignationRequest.objects.select_related("employee", "employee__department", "dept_head")
        .filter(emp_filter)
        .filter(pk=pk)
        .first()
    )
    if not r:
        return _error("Resignation request not found or not in your scope", 404)

    action = data.get("action")
    comment = data.get("comment")

    if action not in ("approve", "reject"):
        return _error("action must be 'approve' or 'reject'", 400)

    dept_head_emp = m.employee
    try:
        resolve_resignation(
            r,
            approval.HOD,
            "approved" if action == "approve" else "rejected",
            actor,
            comment,
            hod_employee=dept_head_emp,
            request=request,
        )
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return Response(_resignation_json(r))


# ── Dept head pending resignations (mobile) ───────────────────────────────────

@api_view(["GET"])
@require_auth
def manager_pending_resignations(request: Request) -> Response:
    from django.db.models import Q

    token_emp_id = get_token_employee_id(request)
    if not token_emp_id:
        return _error("Employee authentication required", 403)

    try:
        m = DepartmentManager.objects.prefetch_related(
            "department_assignments", "employee_assignments"
        ).get(employee_id=token_emp_id, is_active=True)
    except DepartmentManager.DoesNotExist:
        return _error("Not a department manager", 403)

    # The employees this HOD REALLY oversees: one HOD per employee (hod_scope.py).
    from .hod_scope import managed_employee_ids

    emp_filter = Q(employee_id__in=managed_employee_ids(m))
    # A head never decides their own request (the action endpoint refuses it), so it is not listed for them either.
    emp_filter &= ~Q(employee_id=token_emp_id)

    status_filter = request.query_params.get("status", "pending")
    qs = ResignationRequest.objects.select_related(
        "employee", "employee__department", "dept_head"
    ).filter(emp_filter)
    cfg = approval.get_config(WORKFLOW)
    if status_filter == "pending":
        # what this Department Head can decide right now under the pipeline (not just the "pending" status label)
        rows = approval.filter_actionable(
            WORKFLOW, qs.filter(status__in=["pending", "dept_approved"]).order_by("-created_at"), approval.HOD, cfg
        )
        return Response([_resignation_json(r, cfg) for r in rows])
    if status_filter != "all":
        qs = qs.filter(status=status_filter)
    qs = qs.order_by("-created_at")

    return Response([_resignation_json(r, cfg) for r in qs])


# ── PDF Generation ────────────────────────────────────────────────────────────
# Resignation Letter PDF is built by company_documents_views.build_resignation_letter_pdf()
# (shared premium reportlab engine, themeable from Settings → Company Documents).


@api_view(["GET"])
@require_hr
def resignation_pdf(request: Request, pk: int) -> Response:
    from django.http import HttpResponse

    r = (
        ResignationRequest.objects.select_related(
            "employee", "employee__department", "employee__designation", "dept_head"
        )
        .filter(pk=pk)
        .first()
    )
    if not r:
        return _error("Not found", 404)

    if r.status != "approved":
        return _error("PDF is only available for approved resignations", 400)

    pdf_bytes = build_resignation_letter_pdf(r)
    emp_code = r.employee.employee_code if r.employee else "emp"
    filename = f"resignation_acceptance_{emp_code}_{r.id}.pdf"

    response = HttpResponse(pdf_bytes, content_type="application/pdf")
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


@api_view(["POST"])
@require_hr
def resignation_email(request: Request, pk: int) -> Response:
    r = (
        ResignationRequest.objects.select_related(
            "employee", "employee__department", "employee__designation", "dept_head"
        )
        .filter(pk=pk)
        .first()
    )
    if not r:
        return _error("Not found", 404)

    if r.status != "approved":
        return _error("Email is only available for approved resignations", 400)

    ps = settings_for(request)
    if not ps.smtp_host or not ps.smtp_username or not ps.smtp_password:
        return _error("SMTP settings not configured. Please save SMTP settings in Settings first.", 400)

    emp = r.employee
    to_email = request.data.get("toEmail") or emp.email
    if not to_email:
        return _error("Employee has no email address. Provide toEmail in request body.", 400)

    emp_name = f"{emp.first_name} {emp.last_name}".strip()
    today = timezone.now().strftime("%d %B %Y")
    last_working = r.last_working_date.strftime("%d %B %Y") if r.last_working_date else "as mutually agreed"

    # Generate PDF attachment
    try:
        pdf_bytes = build_resignation_letter_pdf(r)
    except Exception:
        pdf_bytes = None
    attachments = (
        [(f"resignation_acceptance_{emp.employee_code}_{r.id}.pdf", pdf_bytes, "application/pdf")] if pdf_bytes else []
    )

    log = email_service.send_email(
        "resignation_letter",
        to_email=to_email,
        params={
            "employee_name": emp_name,
            "employee_code": emp.employee_code,
            "department": emp.department.name if emp.department_id and emp.department else "—",
            "last_working_day": last_working,
            "approved_by": r.approved_by or "HR Management",
            "approval_date": today,
        },
        ps=ps,
        recipient_name=emp_name,
        employee=emp,
        attachments=attachments,
        ref_id=r.id,
        sent_by_id=request.jwt_user.get("hrUserId"),
    )
    if log.status != email_service.EMAIL_SENT:
        return _error(log.error_message, log.http_status)
    return Response({"ok": True, "sentTo": to_email, "pdfAttached": pdf_bytes is not None})


@api_view(["POST"])
@require_hr
def resignation_whatsapp(request: Request, pk: int) -> Response:
    from . import whatsapp_service

    if not whatsapp_service.is_configured():
        return _error("WhatsApp is not configured on this server (missing credentials in .env).", 400)

    r = (
        ResignationRequest.objects.select_related(
            "employee", "employee__department", "employee__designation", "dept_head"
        )
        .filter(pk=pk)
        .first()
    )
    if not r:
        return _error("Not found", 404)
    if r.status != "approved":
        return _error("WhatsApp send is only available for approved resignations", 400)

    emp = r.employee
    pdf_bytes = build_resignation_letter_pdf(r)
    emp_name = f"{emp.first_name} {emp.last_name}".strip()
    last_working = r.last_working_date.strftime("%d %B %Y") if r.last_working_date else "as mutually agreed"

    log = whatsapp_service.send_document(
        request, emp, "resignation_letter", pdf_bytes, f"resignation_acceptance_{emp.employee_code}_{r.id}.pdf",
        body_params={"employee_name": emp_name, "last_working_day": last_working},
        document_ref_id=r.id, sent_by_id=request.jwt_user.get("hrUserId"),
    )
    if not whatsapp_service.accepted(log):
        return _error(log.error_message, 400)
    return Response({"ok": True, "sentTo": log.phone_number, "status": log.status, "queued": log.status == "queued"})


# ── Department Headcount / Required Roles ─────────────────────────────────────

@api_view(["GET", "POST"])
@require_hr
def department_headcount(request: Request) -> Response:
    if request.method == "GET":
        departments = list(
            scope_to_branch(Department.objects, request).prefetch_related("headcount").all()
        )
        emp_qs = scope_to_branch(Employee.objects, request)
        result = []
        for dept in departments:
            current = emp_qs.filter(
                department=dept, employment_type="staff", status="active"
            ).count()
            try:
                hc = dept.headcount
            except DepartmentHeadcount.DoesNotExist:
                hc = None
            result.append(_dept_headcount_json(dept, hc, current))
        return Response(result)

    dept_id = request.data.get("departmentId")
    if not dept_id:
        return _error("departmentId is required")
    dept = Department.objects.filter(id=dept_id).first()
    if not dept:
        return _error("Department not found", 404)

    hc, created = DepartmentHeadcount.objects.get_or_create(department=dept)
    hc.required_count = int(request.data.get("requiredCount", 0))
    hc.notes = request.data.get("notes")
    hc.save()
    _headcount_written(dept, hc, request)

    current = Employee.objects.filter(
        department=dept, employment_type="staff", status="active"
    ).count()
    return Response(_dept_headcount_json(dept, hc, current), status=201 if created else 200)


@api_view(["PATCH"])
@require_hr
def department_headcount_detail(request: Request, pk: int) -> Response:
    hc = scope_to_branch(
        DepartmentHeadcount.objects, request, field="department__branch_id"
    ).select_related("department").filter(pk=pk).first()
    if not hc:
        return _error("Not found", 404)

    if "requiredCount" in request.data:
        hc.required_count = int(request.data["requiredCount"])
    if "notes" in request.data:
        hc.notes = request.data["notes"]
    hc.save()
    _headcount_written(hc.department, hc, request)

    current = scope_to_branch(Employee.objects, request).filter(
        department=hc.department, employment_type="staff", status="active"
    ).count()
    return Response(_dept_headcount_json(hc.department, hc, current))


def _headcount_written(dept, hc, request) -> None:
    """Recruitment & Workforce (2026-11-30): a department that has headcount positions keeps one figure - its
    department-level position follows what was written here (with a history line)."""
    from .auth import get_hr_display_name
    from .recruitment_plus import headcount

    try:
        headcount.legacy_written(dept, hc.required_count, hc.notes, get_hr_display_name(request))
    except Exception:
        import logging

        logging.getLogger(__name__).exception("Headcount position sync failed for department %s", dept.pk)
