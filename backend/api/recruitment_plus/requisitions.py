"""Hiring requirements (HiringRequisition): raise, edit, submit, HR's decision (approval right requisition_approve), the
MD's step (Settings -> Recruitment require_md_requisition), hold / cancel / reopen / mark filled, the suggestions, and the
JSON the pages read.

    draft -> submitted -> [HR approves] -> approved            (no MD step)
                                       -> md_review -> approved | rejected   (MD step on)
                       -> [HR rejects] -> rejected
    approved -> open (a job opening of it was published) -> filled (filled_count reaches count: onboarding inserts /
    hired applicants, recruitment_plus/integration.py; or HR's Mark filled)
    any open status -> on_hold -> (reopen) the status it had; cancelled / rejected -> (reopen) draft; filled -> (reopen)
    open / approved
"""

from __future__ import annotations

from django.db import transaction
from django.db.models import Count, Q

from .. import approval_workflow as approval
from .. import hr_access
from ..audit_utils import log_action
from ..clock import ist_today
from ..hr_automation import activity
from ..hr_automation.errors import HrAutomationError
from ..hr_automation.refs import next_ref
from . import common, config
from . import constants as C

KEY = "recruitment.requisitions"


# ─────────────────────────── reading ───────────────────────────


def scoped(request=None):
    from ..models import HiringRequisition

    qs = HiringRequisition.objects.select_related("department", "designation", "branch", "replacement_for__employee")
    scope = common.scope(request)
    return qs.filter(branch_id=scope) if scope is not None else qs


def get(request, pk):
    r = scoped(request).filter(pk=pk).first()
    if r is None:
        raise HrAutomationError("Hiring requirement not found.", "not_found", 404)
    return r


def _resignation_ref(res) -> dict | None:
    if res is None:
        return None
    from ..offboarding import records as off_records

    emp = res.employee
    return {
        "id": res.pk,
        "refNo": res.ref_no,
        "employeeName": f"{emp.first_name or ''} {emp.last_name or ''}".strip() if emp else "",
        "employeeCode": emp.employee_code if emp else "",
        "lastWorkingDate": common.iso(off_records.effective_lwd(res)),
        "stage": res.offboarding_stage,
    }


def _title(r) -> str:
    if r.title:
        return r.title
    if r.designation_id and r.designation:
        return r.designation.title
    return f"{r.department.name} position" if r.department_id and r.department else "Position"


def row(r, request=None, *, salary=None) -> dict:
    salary = common.salary_visible(request) if salary is None else salary
    return {
        "id": r.pk,
        "ref": r.ref_no,
        "refNo": r.ref_no,
        "title": _title(r),
        "department": {"id": r.department_id, "name": r.department.name} if r.department_id else None,
        "designation": {"id": r.designation_id, "title": r.designation.title} if r.designation_id else None,
        "branch": {"id": r.branch_id, "name": r.branch.name} if r.branch_id else None,
        "employmentType": r.employment_type,
        "count": r.count,
        "filledCount": r.filled_count,
        "remaining": max(0, r.count - r.filled_count),
        "reason": r.reason,
        "reasonLabel": C.REASON_LABEL.get(r.reason, r.reason),
        "replacementFor": _resignation_ref(r.replacement_for if r.replacement_for_id else None),
        "priority": r.priority,
        "requiredBy": common.iso(r.required_by),
        "salaryMin": common.num(r.salary_min) if salary else None,
        "salaryMax": common.num(r.salary_max) if salary else None,
        "salaryHidden": not salary,
        "experienceMin": common.num(r.experience_min),
        "experienceMax": common.num(r.experience_max),
        "qualification": r.qualification,
        "skills": list(r.skills or []),
        "jobDescription": r.job_description,
        "notes": r.notes,
        "status": r.status,
        "statusLabel": C.REQ_STATUS_LABEL.get(r.status, r.status),
        "statusChangedAt": common.iso(r.status_changed_at),
        "mdStatus": r.md_status or None,
        "raisedBy": r.raised_by or None,
        "raisedRole": r.raised_role,
        "submittedAt": common.iso(r.submitted_at),
        "approvedAt": common.iso(r.approved_at),
        "approvedBy": r.approved_by or None,
        "holdReason": r.hold_reason or None,
        "cancelReason": r.cancel_reason or None,
        "rejectReason": r.reject_reason or None,
        "filledAt": common.iso(r.filled_at),
        "autoCreated": r.auto_created,
        "createdBy": r.created_by or None,
        "createdAt": common.iso(r.created_at),
        "updatedAt": common.iso(r.updated_at),
        "openingsCount": getattr(r, "n_openings", None)
        if getattr(r, "n_openings", None) is not None
        else r.openings.count(),
        "applicantsCount": getattr(r, "n_applicants", None)
        if getattr(r, "n_applicants", None) is not None
        else _applicants_of(r).count(),
    }


def _applicants_of(r):
    from ..models import Applicant

    return Applicant.objects.filter(job__requisition=r)


_STEP_LABEL = {
    "raised": "Raised",
    "submitted": "Sent for approval",
    "hr": "HR",
    "md": "Managing Director",
    "hold": "Put on hold",
    "cancel": "Cancelled",
    "reopen": "Reopened",
    "opened": "Job opening published",
    "filled": "Filled",
    "edited": "Edited",
}


def trail(r) -> list[dict]:
    out = []
    for step in r.approval_trail or []:
        key = str(step.get("step") or "")
        out.append(
            {
                "step": key,
                "label": _STEP_LABEL.get(key, key.replace("_", " ").capitalize()),
                "decision": step.get("decision") or None,
                "by": step.get("by") or None,
                "role": step.get("role") or None,
                "comment": step.get("comment") or None,
                "at": step.get("at") or None,
            }
        )
    return out


def may_decide(request) -> bool:
    if request is None:
        return True
    actor = hr_access.request_actor(request)
    return bool(actor is not None and hr_access.may_approve(actor, C.APPROVAL_KIND))


def allowed(r, request=None) -> dict:
    edit = common.can(request, KEY)
    return {
        "edit": edit and r.status in C.REQ_EDITABLE,
        "submit": edit and r.status == "draft",
        "decide": edit and r.status == "submitted" and may_decide(request),
        "hold": edit and r.status in C.REQ_HOLDABLE,
        "cancel": edit and r.status in C.REQ_CANCELLABLE,
        "reopen": edit and r.status in C.REQ_REOPENABLE,
        "markFilled": edit and r.status in ("approved", "open", "on_hold"),
        "createOpening": r.status in C.REQ_CAN_OPEN and common.can(request, "recruitment.openings"),
    }


def detail(r, request=None) -> dict:
    from ..models import Applicant
    from . import openings as openings_service

    salary = common.salary_visible(request)
    opening_rows = [openings_service.row(j, request, salary=salary) for j in openings_service.scoped(None).filter(
        requisition=r).order_by("-created_at", "-id")]  # fmt: skip
    pipeline = {s: 0 for s in C.STAGE_KEYS}
    for item in Applicant.objects.filter(job__requisition=r).values("stage").annotate(n=Count("id")):
        pipeline[item["stage"] or "applied"] = pipeline.get(item["stage"] or "applied", 0) + item["n"]
    return {
        "requisition": row(r, request, salary=salary),
        "trail": trail(r),
        "openings": opening_rows,
        "pipeline": pipeline,
        "activity": [activity.entry_json(e) for e in activity.entries(C.MODULE, C.REF_REQUISITION, r.pk, 100)],
        "allowed": allowed(r, request),
        "salaryVisible": salary,
        "requireMd": bool(config.get().require_md_requisition),
    }


def counts(qs) -> dict:
    out = {s: 0 for s in C.REQ_STATUS_KEYS}
    for item in qs.order_by().values("status").annotate(n=Count("id")):
        out[item["status"]] = out.get(item["status"], 0) + item["n"]
    for tab, statuses in C.REQ_TABS.items():
        out[tab] = sum(out.get(s, 0) for s in statuses)
    out["all"] = sum(out.get(s, 0) for s in C.REQ_STATUS_KEYS)
    return out


def listing(request) -> dict:
    qs = scoped(request)
    p = request.query_params
    department = common.param_id(request, "department")
    branch = common.param_id(request, "branch")
    if department:
        qs = qs.filter(department_id=department)
    if branch:
        qs = qs.filter(branch_id=branch)
    if p.get("priority"):
        qs = qs.filter(priority__in=[x.strip() for x in p["priority"].split(",") if x.strip()])
    if p.get("employmentType"):
        qs = qs.filter(employment_type=p["employmentType"])
    if p.get("reason"):
        qs = qs.filter(reason__in=[x.strip() for x in p["reason"].split(",") if x.strip()])
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(ref_no__icontains=q)
            | Q(title__icontains=q)
            | Q(department__name__icontains=q)
            | Q(designation__title__icontains=q)
            | Q(notes__icontains=q)
        )
    totals = counts(qs)
    statuses = []
    tab = (p.get("tab") or "").strip()
    if tab in C.REQ_TABS:
        statuses = list(C.REQ_TABS[tab])
    if p.get("status"):
        statuses = [s.strip() for s in p["status"].split(",") if s.strip()]
    if statuses:
        qs = qs.filter(status__in=statuses)
    page, size = common.page_of(request)
    total = qs.count()
    rows = list(
        qs.annotate(n_openings=Count("openings", distinct=True), n_applicants=Count("openings__applicants", distinct=True))
        .order_by("-created_at", "-id")[(page - 1) * size : page * size]
    )  # fmt: skip
    salary = common.salary_visible(request)
    return {
        "items": [row(r, request, salary=salary) for r in rows],
        "total": total,
        "page": page,
        "pageSize": size,
        "counts": totals,
        "salaryVisible": salary,
        "requireMd": bool(config.get().require_md_requisition),
    }


# ─────────────────────────── writing ───────────────────────────


def _step(r, step: str, *, by: str, role: str = "hr", decision: str | None = None, comment: str = "") -> None:
    r.approval_trail = [
        *(r.approval_trail or []),
        {"step": step, "role": role, "decision": decision, "by": by, "at": common.now().isoformat(),
         "comment": comment or ""},
    ]  # fmt: skip


def _set_status(r, status: str) -> None:
    r.status = status
    r.status_changed_at = common.now()


def _log(r, event, title, *, by, actor_type="hr", detail="", data=None):
    activity.log(C.MODULE, C.REF_REQUISITION, r.pk, event, title, actor_type=actor_type, actor_name=by, detail=detail,
                 data=data or {})  # fmt: skip


def _fields(data, request, *, current=None) -> dict:
    """The writable fields present in `data` (create: all, with defaults), checked."""
    from ..models import Branch, Department, Designation, ResignationRequest

    out: dict = {}
    creating = current is None
    scope = common.scope(request)
    dept = current.department if current is not None else None
    if creating or "departmentId" in data:
        dept = Department.objects.select_related("branch").filter(pk=common.to_id(data.get("departmentId"))).first()
        if dept is None or (scope is not None and dept.branch_id not in (None, scope)):
            raise HrAutomationError("Choose the department.", "departmentId", field="departmentId")
        out["department"] = dept
    branch = current.branch if current is not None else None
    if creating or "branchId" in data or "departmentId" in data:
        bid = common.to_id(data.get("branchId")) or (dept.branch_id if dept else None)
        if scope is not None:
            if bid not in (None, scope):
                raise HrAutomationError("You can only raise requirements for your own unit.", "branchId",
                                        field="branchId")  # fmt: skip
            bid = scope
        branch = Branch.objects.filter(pk=bid).first() if bid else None
        if dept is not None and dept.branch_id and branch is not None and branch.pk != dept.branch_id:
            raise HrAutomationError(f'"{dept.name}" belongs to another unit.', "departmentId", field="departmentId")
        out["branch"] = branch
    if creating or "designationId" in data or "departmentId" in data:
        desig = None
        raw = data.get("designationId") if "designationId" in data else (current.designation_id if current else None)
        if raw not in (None, ""):
            desig = Designation.objects.filter(pk=common.to_id(raw)).first()
            if desig is None or (dept is not None and desig.department_id not in (None, dept.pk)):
                raise HrAutomationError("The designation is not one of the department's.", "designationId",
                                        field="designationId")  # fmt: skip
        out["designation"] = desig
    if creating or "employmentType" in data or "departmentId" in data:
        kind = str(data.get("employmentType") or (dept.category if dept else "") or "staff")
        if kind not in C.EMPLOYMENT_TYPES:
            raise HrAutomationError("Employment type must be staff or production.", "employmentType",
                                    field="employmentType")  # fmt: skip
        if dept is not None and kind != (dept.category or "staff"):
            raise HrAutomationError(f'"{dept.name}" is a {dept.category or "staff"} department.', "employmentType",
                                    field="employmentType")  # fmt: skip
        out["employment_type"] = kind
    if creating or "count" in data:
        out["count"] = common.integer(data, "count", 1, 500, label="How many", default=1)
    if creating or "reason" in data:
        out["reason"] = common.choice(data, "reason", C.REASON_KEYS, default="new_position", label="Reason")
    if "replacementForId" in data or "replacementFor" in data:
        raw = data.get("replacementForId", data.get("replacementFor"))
        res = None
        if raw not in (None, ""):
            res = ResignationRequest.objects.select_related("employee").filter(pk=common.to_id(raw)).first()
            if res is None or (scope is not None and res.employee.branch_id != scope):
                raise HrAutomationError("The resignation was not found.", "replacementForId", field="replacementForId")
        out["replacement_for"] = res
    if creating or "priority" in data:
        out["priority"] = common.choice(data, "priority", C.PRIORITIES, default="normal", label="Priority")
    if "requiredBy" in data or creating:
        out["required_by"] = common.day(data, "requiredBy", label="Required by")
    if "title" in data or creating:
        out["title"] = common.text(data, "title", label="Title")
    if common.salary_visible(request):
        for key, attr in (("salaryMin", "salary_min"), ("salaryMax", "salary_max")):
            if key in data or creating:
                out[attr] = common.decimal(data, key, 0, 99999999, label="Salary")
    for key, attr in (("experienceMin", "experience_min"), ("experienceMax", "experience_max")):
        if key in data or creating:
            out[attr] = common.decimal(data, key, 0, 60, label="Experience (years)", places=1)
    if "qualification" in data or creating:
        out["qualification"] = common.text(data, "qualification", label="Qualification", limit=500)
    if "skills" in data or creating:
        out["skills"] = common.string_list(data, "skills")
    if "jobDescription" in data or creating:
        out["job_description"] = common.text(data, "jobDescription", label="Job description", limit=common.LONG_MAX)
    if "notes" in data or creating:
        out["notes"] = common.text(data, "notes", label="Notes", limit=4000)
    smin = out.get("salary_min", current.salary_min if current else None)
    smax = out.get("salary_max", current.salary_max if current else None)
    common.check_range(smin, smax, "salaryMin", "salary")
    emin = out.get("experience_min", current.experience_min if current else None)
    emax = out.get("experience_max", current.experience_max if current else None)
    common.check_range(emin, emax, "experienceMin", "experience")
    return out


def _replacement_exists(res, exclude_id=None):
    from ..models import HiringRequisition

    return (
        HiringRequisition.objects.filter(replacement_for=res)
        .exclude(status__in=("cancelled", "rejected"))
        .exclude(pk=exclude_id)
        .first()
    )


def create(data, request=None, *, raised_role="hr", by=None, auto=False):
    from ..models import HiringRequisition

    by = by or common.hr_name(request)
    fields = _fields(data, request)
    res = fields.get("replacement_for")
    if res is not None:
        other = _replacement_exists(res)
        if other is not None:
            raise HrAutomationError(
                f"{other.ref_no} already replaces this resignation.", "replacement_exists", 409,
                requisitionId=other.pk, refNo=other.ref_no,
            )  # fmt: skip
        fields.setdefault("reason", "replacement")
    submit = common.flag(data.get("submit"), "submit") if "submit" in data else False
    with transaction.atomic():
        year = ist_today().year
        r = HiringRequisition(
            ref_no=f"REQ-{year}-{next_ref(f'REQ-{year}'):04d}",
            raised_by=by,
            raised_role=raised_role if raised_role in C.RAISED_ROLES else "hr",
            created_by=by,
            auto_created=auto,
            status="draft",
            status_changed_at=common.now(),
            **fields,
        )
        _step(r, "raised", by=by, role=r.raised_role, comment="Raised automatically" if auto else "")
        r.save()
        _log(r, "raised", f"Hiring requirement raised ({r.ref_no})", by=by,
             actor_type="system" if auto else "hr")  # fmt: skip
        if submit:
            _submit(r, by)
    if request is not None:
        log_action(request, "create", "recruitment", record_id=r.pk,
                   description=f"Hiring requirement {r.ref_no}: {r.count} x {_title(r)} raised")  # fmt: skip
    return r


def update(r, data, request):
    if r.status not in C.REQ_EDITABLE:
        raise HrAutomationError("Only a draft or a requirement waiting for HR can be changed.", "not_editable", 409)
    fields = _fields(data, request, current=r)
    res = fields.get("replacement_for")
    if res is not None and res.pk != r.replacement_for_id:
        other = _replacement_exists(res, exclude_id=r.pk)
        if other is not None:
            raise HrAutomationError(f"{other.ref_no} already replaces this resignation.", "replacement_exists", 409,
                                    requisitionId=other.pk, refNo=other.ref_no)  # fmt: skip
    changed = [k for k, v in fields.items() if getattr(r, k) != v]
    for k, v in fields.items():
        setattr(r, k, v)
    if changed:
        r.save()
        by = common.hr_name(request)
        _log(r, "edited", "Hiring requirement edited", by=by, detail=", ".join(changed))
        log_action(request, "update", "recruitment", record_id=r.pk,
                   description=f"Hiring requirement {r.ref_no} edited ({', '.join(changed)})")  # fmt: skip
    return r


def _submit(r, by: str) -> None:
    _set_status(r, "submitted")
    r.submitted_at = common.now()
    _step(r, "submitted", by=by)
    r.save()
    _log(r, "submitted", "Sent for HR's approval", by=by)


def submit(r, request):
    if r.status != "draft":
        raise HrAutomationError("Only a draft can be sent for approval.", "not_draft", 409)
    _submit(r, common.hr_name(request))
    return r


def _comment(data, *, required: bool, key="comment") -> str:
    comment = str(data.get(key) or data.get("reason") or "").strip()
    if len(comment) > approval.REJECT_REMARK_MAX:
        raise HrAutomationError(f"The remark must be at most {approval.REJECT_REMARK_MAX} characters.", key, field=key)
    if required and len(comment) < approval.REJECT_REMARK_MIN:
        raise HrAutomationError(approval.REJECT_REMARK_MESSAGE, approval.REJECT_REMARK_CODE, field=key)
    return comment


def _decision(data) -> str:
    decision = str(data.get("decision") or "").strip().lower()
    if decision in ("approve", "approved"):
        return "approve"
    if decision in ("reject", "rejected"):
        return "reject"
    raise HrAutomationError("decision must be approve or reject.", "decision", field="decision")


def decide(r, data, request):
    """HR's decision on a submitted requirement (approval right requisition_approve). Approve -> approved, or md_review
    when Settings -> Recruitment asks for the MD; reject (remark required) -> rejected."""
    if r.status != "submitted":
        raise HrAutomationError("This requirement is not waiting for HR's decision.", "not_waiting", 409)
    if request is not None:
        refused = hr_access.approval_refusal(request, C.APPROVAL_KIND)
        if refused is not None:
            raise HrAutomationError(refused.data["error"], "approval_not_permitted", 403, kind=C.APPROVAL_KIND)
    decision = _decision(data)
    comment = _comment(data, required=decision == "reject")
    by = common.hr_name(request)
    if decision == "reject":
        _set_status(r, "rejected")
        r.reject_reason = comment
        _step(r, "hr", by=by, decision="rejected", comment=comment)
        r.save()
        _log(r, "rejected", "Rejected by HR", by=by, detail=comment)
    elif config.get().require_md_requisition:
        _set_status(r, "md_review")
        r.md_status = "pending"
        _step(r, "hr", by=by, decision="approved", comment=comment)
        r.save()
        _log(r, "hr_approved", "Approved by HR: waiting for the Managing Director", by=by, detail=comment)
    else:
        _approve(r, by, comment, role="hr")
    if request is not None:
        hr_access.log_decision(request, C.APPROVAL_KIND, r, "approved" if decision == "approve" else "rejected",
                               what=f"hiring requirement {r.ref_no}")  # fmt: skip
    return r


def _approve(r, by, comment, *, role):
    _set_status(r, "approved")
    r.approved_at = common.now()
    r.approved_by = by
    _step(r, role, by=by, role=role, decision="approved", comment=comment)
    r.save()
    _log(r, "approved", "Approved: a job opening can be published", by=by, actor_type="md" if role == "md" else "hr",
         detail=comment)  # fmt: skip


def md_decide(r, data, *, actor_name: str, request=None):
    """The MD's decision on a requirement in md_review: approve -> approved, reject (remark required) -> rejected."""
    if r.status != "md_review" or r.md_status != "pending":
        raise HrAutomationError("This requirement is not waiting for the MD's decision.", "not_md_review", 409)
    decision = _decision(data)
    comment = _comment(data, required=decision == "reject")
    r.md_status = "approved" if decision == "approve" else "rejected"
    r.md_by = actor_name
    r.md_at = common.now()
    r.md_comment = comment
    if decision == "approve":
        _approve(r, actor_name, comment, role="md")
    else:
        _set_status(r, "rejected")
        r.reject_reason = comment
        _step(r, "md", by=actor_name, role="md", decision="rejected", comment=comment)
        r.save()
        _log(r, "rejected", "Rejected by the Managing Director", by=actor_name, actor_type="md", detail=comment)
    return r


def hold(r, data, request):
    if r.status not in C.REQ_HOLDABLE:
        raise HrAutomationError("This requirement can't be put on hold now.", "not_holdable", 409)
    reason = _comment(data, required=True, key="reason")
    by = common.hr_name(request)
    r.status_before_hold = r.status
    _set_status(r, "on_hold")
    r.hold_reason = reason
    _step(r, "hold", by=by, comment=reason)
    r.save()
    _log(r, "on_hold", "Put on hold", by=by, detail=reason)
    return r


def _close_openings(r, status: str, by: str) -> int:
    from ..models import Job

    qs = Job.objects.filter(requisition=r, status__in=["draft", C.PUBLISHED_DB, "published", "paused"])
    ids = list(qs.values_list("id", flat=True))
    if ids:
        Job.objects.filter(pk__in=ids).update(status=status, closed_at=common.now())
        for job_id in ids:
            activity.log(C.MODULE, C.REF_OPENING, job_id, status, f"Opening {status} with {r.ref_no}",
                         actor_type="system", actor_name=by)  # fmt: skip
    return len(ids)


def cancel(r, data, request):
    if r.status not in C.REQ_CANCELLABLE:
        raise HrAutomationError("This requirement can't be cancelled now.", "not_cancellable", 409)
    reason = _comment(data, required=True, key="reason")
    by = common.hr_name(request)
    _set_status(r, "cancelled")
    r.cancel_reason = reason
    _step(r, "cancel", by=by, comment=reason)
    r.save()
    closed = _close_openings(r, "closed", by)
    _log(r, "cancelled", "Cancelled", by=by, detail=reason + (f"\n{closed} opening(s) closed" if closed else ""))
    return r


def reopen(r, data, request):
    from ..models import Job

    if r.status not in C.REQ_REOPENABLE:
        raise HrAutomationError("Only a requirement on hold, cancelled, rejected or filled can be reopened.",
                                "not_reopenable", 409)  # fmt: skip
    reason = _comment(data, required=False, key="reason")
    by = common.hr_name(request)
    if r.status == "on_hold":
        target = r.status_before_hold if r.status_before_hold in C.REQ_HOLDABLE else "approved"
    elif r.status == "filled":
        target = "open" if Job.objects.filter(requisition=r, status=C.PUBLISHED_DB).exists() else "approved"
    else:
        target = "draft"
        r.md_status = ""
    _set_status(r, target)
    r.status_before_hold = ""
    _step(r, "reopen", by=by, comment=reason)
    r.save()
    _log(r, "reopened", f"Reopened ({C.REQ_STATUS_LABEL.get(target, target)})", by=by, detail=reason)
    return r


def mark_filled(r, data, request, *, by=None, automatic=False):
    if r.status not in ("approved", "open", "on_hold"):
        raise HrAutomationError("Only an approved or open requirement can be marked filled.", "not_open", 409)
    comment = _comment(data or {}, required=False)
    by = by or common.hr_name(request)
    _set_status(r, "filled")
    r.filled_at = common.now()
    _step(r, "filled", by=by, role="system" if automatic else "hr", comment=comment)
    r.save()
    closed = _close_openings(r, "filled", by)
    _log(r, "filled", "Filled" + (" (every position joined)" if automatic else ""), by=by,
         actor_type="system" if automatic else "hr",
         detail=comment + (f"\n{closed} opening(s) marked filled" if closed else ""))  # fmt: skip
    return r


def opening_published(r, by: str) -> None:
    """A job opening of the requirement was published: approved -> open."""
    if r.status == "approved":
        _set_status(r, "open")
        _step(r, "opened", by=by)
        r.save()
        _log(r, "opened", "Open: a job opening was published", by=by)


def add_filled(r, by: str, *, note: str = "", data: dict | None = None) -> None:
    """One more position of the requirement filled (an onboarding insert / a hired applicant). Reaching the count fills
    it (and its openings)."""
    from ..models import HiringRequisition

    with transaction.atomic():
        r = HiringRequisition.objects.select_for_update().get(pk=r.pk)
        r.filled_count += 1
        r.save(update_fields=["filled_count", "updated_at"])
        _log(r, "position_filled", f"Position filled ({r.filled_count} of {r.count})", by=by, actor_type="system",
             detail=note, data=data)  # fmt: skip
        if r.filled_count >= r.count and r.status in ("approved", "open", "on_hold"):
            mark_filled(r, {}, None, by=by, automatic=True)


# ─────────────────────────── suggestions ───────────────────────────


def suggestions(request=None, table=None) -> list[dict]:
    """Departments short of people (gap > 0) and accepted resignations nobody replaces yet: "Raise requirement" prefills
    from one."""
    from ..models import HiringRequisition, ResignationRequest
    from ..offboarding import constants as OC
    from ..offboarding import records as off_records
    from . import headcount

    out = []
    table = table or headcount.table(request)
    for row in table["departments"]:
        if not row["planned"]:
            continue
        short_children = [c for c in row["designations"] if c["planned"] and c["gap"] > 0]
        if short_children:
            for c in short_children:
                out.append(_gap_item(c))
        elif row["gap"] > 0:
            out.append(_gap_item(row))
    replaced = set(
        HiringRequisition.objects.exclude(status__in=("cancelled", "rejected"))
        .exclude(replacement_for__isnull=True)
        .values_list("replacement_for_id", flat=True)
    )
    qs = ResignationRequest.objects.select_related("employee__department", "employee__designation", "employee__branch")
    qs = qs.filter(offboarding_stage__in=(*OC.NOTICE, "separated"), withdrawn_at__isnull=True).exclude(pk__in=replaced)
    scope = common.scope(request)
    if scope is not None:
        qs = qs.filter(employee__branch_id=scope)
    today = ist_today()
    for r in qs.order_by("confirmed_lwd", "id")[:100]:
        lwd = off_records.effective_lwd(r)
        if r.offboarding_stage == "separated" and lwd and (today - lwd).days > 60:
            continue  # long gone: no longer a suggestion
        emp = r.employee
        out.append(
            {
                "key": f"resignation:{r.pk}",
                "kind": "resignation",
                "title": f"Replace {off_records.person_name(emp)}",
                "detail": f"Resignation {r.ref_no or r.pk} accepted"
                + (f": last working day {lwd.isoformat()}" if lwd else ""),
                "departmentId": emp.department_id,
                "departmentName": emp.department.name if emp.department_id else None,
                "designationId": emp.designation_id,
                "designationTitle": emp.designation.title if emp.designation_id else None,
                "branchId": emp.branch_id,
                "branchName": emp.branch.name if emp.branch_id else None,
                "employmentType": emp.employment_type or "staff",
                "count": 1,
                "resignation": _resignation_ref(r),
                "prefill": {
                    "departmentId": emp.department_id,
                    "designationId": emp.designation_id,
                    "branchId": emp.branch_id,
                    "employmentType": emp.employment_type or "staff",
                    "count": 1,
                    "reason": "replacement",
                    "replacementForId": r.pk,
                    "requiredBy": common.iso(lwd),
                },
            }
        )
    return out


def _gap_item(row: dict) -> dict:
    what = row["designationTitle"] or row["departmentName"]
    return {
        "key": f"gap:{row['departmentId']}:{row['designationId'] or 0}",
        "kind": "gap",
        "title": f"{what}: {row['gap']} short",
        "detail": (
            f"Sanctioned {row['sanctioned']}, active {row['active']}, joining {row['joining']}, leaving "
            f"{row['leaving']}, open {row['open']}"
        ),
        "departmentId": row["departmentId"],
        "departmentName": row["departmentName"],
        "designationId": row["designationId"],
        "designationTitle": row["designationTitle"],
        "branchId": row["branchId"],
        "branchName": row["branchName"],
        "employmentType": row["employmentType"],
        "count": row["gap"],
        "resignation": None,
        "prefill": {
            "departmentId": row["departmentId"],
            "designationId": row["designationId"],
            "branchId": row["branchId"],
            "employmentType": row["employmentType"],
            "count": row["gap"],
            "reason": "new_position",
        },
    }
