"""MD portal: recruitment routes (mounted at /api/md/recruitment/). Views are thin: every one is an @md_get
function that parses ?period=&branch=&department=&type= with common.resolve_period / resolve_scope, calls a function in
analytics/recruitment.py and returns its envelope.

  GET summary       the scorecard: positions, pipeline, interviews, joiners, leavers, resignations, attrition
  GET attention     "needs your attention": exceptions for the chosen period and scope
  GET funnel        applied -> screened -> shortlisted -> interviewed -> offered -> joined, by pipeline and department
  GET positions     open positions with age and stage mix, and the headcount gap by department (no period)
  GET resignations  waiting for a decision, serving notice, outlook, reasons, by department
  GET joiners       who joined, by department and unit, and early attrition
  GET trend         joiners against leavers for the last 12 months and the gap to the plan (no period)
  GET sources       which pipeline candidates entered through
  GET resignations/<id>  one resignation in full: dates, notice, every approval step with its remark, the reason's
                         group (never its words)

Recruitment & Workforce (2026-11-30, api/recruitment_plus/): hiring requirements waiting for the MD (Settings ->
Recruitment require_md_requisition). The rules are recruitment_plus/requisitions.md_decide.
  GET  requisitions                 {requireMdRequisition, items: [...]} the requirements in the MD's review
  POST requisitions/<id>/decide     {decision: approve | reject, comment (required to reject)} -> {item, decision}
"""

from django.urls import path
from rest_framework.decorators import api_view
from rest_framework.exceptions import NotFound
from rest_framework.request import Request
from rest_framework.response import Response

from ...audit_utils import log_action
from ...auth import require_md
from ..analytics import recruitment as recruitment_analytics
from ..common import MdParamError, md_get, request_params, resolve_period, resolve_scope

# Hiring is slow and lumpy (a month can have two joiners), so the default window is a quarter, not a month.
DEFAULT_PERIOD = "last_90_days"


def _limit(params: dict, default: int, maximum: int) -> int:
    raw = params.get("limit")
    if raw in (None, ""):
        return default
    try:
        value = int(str(raw))
    except ValueError:
        raise MdParamError(f"'limit' must be a whole number, got '{raw}'.") from None
    return max(1, min(maximum, value))


@md_get
def summary(request):
    params = request_params(request)
    return recruitment_analytics.summary(resolve_scope(params), resolve_period(params, default=DEFAULT_PERIOD))


@md_get
def attention(request):
    params = request_params(request)
    return recruitment_analytics.attention(resolve_scope(params), resolve_period(params, default=DEFAULT_PERIOD))


@md_get
def funnel(request):
    params = request_params(request)
    return recruitment_analytics.funnel(resolve_scope(params), resolve_period(params, default=DEFAULT_PERIOD))


@md_get
def positions(request):
    params = request_params(request)
    return recruitment_analytics.positions(resolve_scope(params), limit=_limit(params, 50, 100))


@md_get
def resignations(request):
    params = request_params(request)
    return recruitment_analytics.resignations(
        resolve_scope(params), resolve_period(params, default=DEFAULT_PERIOD), limit=_limit(params, 10, 25)
    )


@md_get
def joiners(request):
    params = request_params(request)
    return recruitment_analytics.joiners(
        resolve_scope(params), resolve_period(params, default=DEFAULT_PERIOD), limit=_limit(params, 10, 25)
    )


@md_get
def trend(request):
    return recruitment_analytics.trend(resolve_scope(request_params(request)))


@md_get
def sources(request):
    params = request_params(request)
    return recruitment_analytics.sources(resolve_scope(params), resolve_period(params, default=DEFAULT_PERIOD))


@md_get
def resignation(request, resignation_id: int):
    found = recruitment_analytics.resignation_detail(resignation_id)
    if found is None:
        raise NotFound({"error": "There is no resignation with that id."})  # {"error": ...} like every other MD error
    return found


def _md_name(request: Request) -> str:
    md = getattr(request, "md_user", None)
    return (getattr(md, "full_name", "") or getattr(md, "username", "") or "MD") if md else "MD"


def requisition_item(r) -> dict:
    """A hiring requirement as the MD's list shows it (the MD sees the salary range)."""
    from ...recruitment_plus import constants as C
    from ...recruitment_plus import headcount
    from ...recruitment_plus import requisitions as req

    base = req.row(r, None, salary=True)
    res = base["replacementFor"]
    figures = headcount.department_figures(r.department_id) if r.department_id else None
    return {
        **base,
        "department": r.department.name if r.department_id else None,
        "designation": r.designation.title if r.designation_id else None,
        "branch": r.branch.name if r.branch_id else None,
        "replacementFor": {"name": res["employeeName"], "code": res["employeeCode"], "id": res["id"]} if res else None,
        "approvalTrail": [
            {
                "role": s.get("role"),
                "decision": s.get("decision"),
                "by": s.get("by"),
                "at": s.get("at"),
                "comment": s.get("comment") or None,
                "step": s.get("step"),
            }
            for s in (r.approval_trail or [])
        ],  # fmt: skip
        "statusLabel": C.REQ_STATUS_LABEL.get(r.status, r.status),
        "headcount": {k: figures[k] for k in ("sanctioned", "active", "gap")} if figures else None,
    }


@md_get
def requisitions(request):
    from ...recruitment_plus import config
    from ...recruitment_plus import requisitions as req

    qs = req.scoped(None).filter(status="md_review", md_status="pending").order_by("submitted_at", "id")
    return {
        "requireMdRequisition": bool(config.peek().require_md_requisition),
        "items": [requisition_item(r) for r in qs],
    }


@api_view(["POST"])
@require_md
def requisition_decide(request: Request, pk: int) -> Response:
    from ...hr_automation.errors import HrAutomationError
    from ...recruitment_plus import requisitions as req

    r = req.scoped(None).filter(pk=pk).first()
    if r is None:
        return Response({"error": "Hiring requirement not found.", "code": "not_found"}, status=404)
    data = request.data if isinstance(request.data, dict) else {}
    try:
        req.md_decide(r, data, actor_name=f"{_md_name(request)} (MD)", request=request)
    except HrAutomationError as exc:
        return Response({"error": exc.message, "code": exc.code, **exc.extra}, status=exc.status)
    r = req.scoped(None).get(pk=pk)
    log_action(
        request,
        "approve" if r.md_status == "approved" else "reject",
        "md_approvals",
        record_id=r.pk,
        description=f"{_md_name(request)} (MD) {r.md_status} the hiring requirement {r.ref_no}",
        new_values={"requisitionId": r.pk, "decision": r.md_status, "comment": r.md_comment},
    )
    return Response({"item": requisition_item(r), "decision": r.md_status})


urlpatterns = [
    path("requisitions", requisitions),
    path("requisitions/<int:pk>/decide", requisition_decide),
    path("summary", summary),
    path("attention", attention),
    path("funnel", funnel),
    path("positions", positions),
    path("resignations", resignations),
    path("joiners", joiners),
    path("trend", trend),
    path("sources", sources),
    path("resignations/<int:resignation_id>", resignation),
]
