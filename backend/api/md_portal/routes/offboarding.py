"""MD portal -> resignations waiting for management (Staff Offboarding, 2026-11-28; Settings -> Offboarding's
require_md_approval). Every view carries @require_md (tests_md_identity walks the URL table). The rules are
api/offboarding/services.md_decision (the same step HR may record on the MD's behalf).

    GET  /api/md/offboarding/waiting            {requireMdApproval, items: [...]} the resignations in management review
    POST /api/md/offboarding/<id>/decide        {decision: approve | reject, comment (required to reject),
                                                 lastWorkingDate?} -> {item, decision}
"""

from django.urls import path
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from ...audit_utils import log_action
from ...auth import require_md
from ..common import md_get


def _md_name(request: Request) -> str:
    md = getattr(request, "md_user", None)
    return (getattr(md, "full_name", "") or getattr(md, "username", "") or "MD") if md else "MD"


def item(r) -> dict:
    from ... import approval_workflow as approval
    from ...offboarding import constants as C
    from ...offboarding import records

    emp = r.employee
    return {
        "id": r.pk,
        "refNo": r.ref_no,
        "employee": {
            "id": emp.pk,
            "code": emp.employee_code,
            "name": records.person_name(emp),
            "department": emp.department.name if emp.department_id else None,
            "designation": emp.designation.title if emp.designation_id else None,
        },
        "reason": r.reason,
        "submittedOn": records.iso(r.submitted_on or records.ist_date(r.created_at)),
        "noticeDays": r.notice_days,
        "requestedLwd": records.iso(r.requested_lwd),
        "computedLwd": records.iso(r.computed_lwd),
        "lastWorkingDate": records.iso(records.effective_lwd(r)),
        "stage": r.offboarding_stage,
        "stageLabel": C.STAGE_LABEL.get(r.offboarding_stage, r.offboarding_stage),
        "mdStatus": r.md_status or None,
        "mdBy": r.md_by or None,
        "mdAt": records.iso(r.md_at),
        "mdComment": r.md_comment or None,
        "approvalTrail": approval.trail_of(C.WORKFLOW, r),
    }


@md_get
def waiting(request):
    from ...models import OffboardingSettings, ResignationRequest

    row = OffboardingSettings.objects.filter(pk=1).first()  # read-only: never created here
    qs = (
        ResignationRequest.objects.select_related("employee__department", "employee__designation")
        .filter(md_status="pending", withdrawn_at__isnull=True)
        .order_by("stage_changed_at", "id")
    )
    return {"requireMdApproval": bool(row and row.require_md_approval), "items": [item(r) for r in qs]}


@api_view(["POST"])
@require_md
def decide(request: Request, pk: int) -> Response:
    from ...hr_automation.errors import HrAutomationError
    from ...models import ResignationRequest
    from ...offboarding import services

    r = (
        ResignationRequest.objects.select_related("employee__department", "employee__designation", "employee__branch")
        .filter(pk=pk)
        .first()
    )
    if r is None:
        return Response({"error": "Resignation not found.", "code": "not_found"}, status=404)
    data = request.data if isinstance(request.data, dict) else {}
    try:
        services.md_decision(r, data, request, actor_name=f"{_md_name(request)} (MD)", via="md")
    except HrAutomationError as exc:
        return Response({"error": exc.message, "code": exc.code, **exc.extra}, status=exc.status)
    r = ResignationRequest.objects.select_related("employee__department", "employee__designation").get(pk=pk)
    log_action(
        request,
        "approve" if r.md_status == "approved" else "reject",
        "md_approvals",
        record_id=r.pk,
        description=f"{_md_name(request)} (MD) {r.md_status} the resignation {r.ref_no} of {r.employee.employee_code}",
        new_values={"resignationId": r.pk, "decision": r.md_status, "comment": r.md_comment},
    )
    return Response({"item": item(r), "decision": r.md_status})


urlpatterns = [
    path("waiting", waiting),
    path("<int:pk>/decide", decide),
]
