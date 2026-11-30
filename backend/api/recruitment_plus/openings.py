"""Job openings: the Job table with its additive columns (migration 0202). Create (blank or from an approved hiring
requirement), edit, publish / pause / close / duplicate, the list and the JSON the pages read. /api/jobs (the old
Interviews page and the public apply form) keeps working on the same rows.

A published opening is stored as the old status "open" (constants.PUBLISHED_DB), so every older reader (the HR
dashboard, the MD portal, the Report Center, the old apply form) still counts it; the API answers "published".
"""

from __future__ import annotations

import re

from django.db import transaction
from django.db.models import Count, Q
from django.utils.text import slugify

from ..audit_utils import log_action
from ..clock import ist_today
from ..hr_automation import activity
from ..hr_automation.errors import HrAutomationError
from ..hr_automation.refs import next_ref
from . import common, config
from . import constants as C

KEY = "recruitment.openings"


def status_of(job) -> str:
    return "published" if job.status in (C.PUBLISHED_DB, "published") else (job.status or "draft")


def db_statuses(statuses) -> list[str]:
    out = []
    for s in statuses:
        out += [C.PUBLISHED_DB, "published"] if s == "published" else [s]
    return out


def is_published(job) -> bool:
    return job.status in (C.PUBLISHED_DB, "published")


def accepting(job, today=None) -> bool:
    """Takes applications now: published and not past its closing date."""
    today = today or ist_today()
    return is_published(job) and (job.closing_date is None or job.closing_date >= today)


def scoped(request=None):
    from ..models import Job

    qs = Job.objects.select_related("department", "designation", "branch", "requisition", "rule_set")
    scope = common.scope(request)
    if scope is not None:
        qs = qs.filter(Q(branch_id=scope) | Q(branch__isnull=True, department__branch_id=scope))
    return qs


def get(request, pk):
    job = scoped(request).filter(pk=pk).first()
    if job is None:
        raise HrAutomationError("Job opening not found.", "not_found", 404)
    return job


def careers_url(job, origin: str = "") -> str | None:
    if not job.slug or not is_published(job):
        return None
    return f"{origin}/careers/{job.slug}"


def stage_counts(job_ids) -> dict:
    from ..models import Applicant

    out: dict = {}
    for item in Applicant.objects.filter(job_id__in=job_ids).values("job_id", "stage").annotate(n=Count("id")):
        out.setdefault(item["job_id"], {})[item["stage"] or "applied"] = item["n"]
    return out


def _origin(request) -> str:
    if request is None:
        return ""
    from ..settlement_automation.service import public_origin

    try:
        return public_origin(request)
    except Exception:
        return ""


def row(job, request=None, *, salary=None, stages=None, careers_on=None, origin=None) -> dict:
    salary = common.salary_visible(request) if salary is None else salary
    if stages is None:
        stages = stage_counts([job.pk]).get(job.pk, {})
    careers_on = config.get().careers_enabled if careers_on is None else careers_on
    origin = _origin(request) if origin is None else origin
    status = status_of(job)
    return {
        "id": job.pk,
        "ref": job.ref_no,
        "refNo": job.ref_no,
        "title": job.title,
        "slug": job.slug,
        "status": status,
        "statusLabel": C.OPENING_STATUS_LABEL.get(status, status),
        "requisition": {"id": job.requisition_id, "ref": job.requisition.ref_no, "status": job.requisition.status}
        if job.requisition_id
        else None,
        "department": {"id": job.department_id, "name": job.department.name} if job.department_id else None,
        "designation": {"id": job.designation_id, "title": job.designation.title} if job.designation_id else None,
        "branch": {"id": job.branch_id, "name": job.branch.name} if job.branch_id else None,
        "employmentType": job.employment_type or "staff",
        "openings": job.openings or 1,
        "location": job.location or "",
        "experienceMin": common.num(job.experience_min),
        "experienceMax": common.num(job.experience_max),
        "salaryMin": common.num(job.salary_min) if salary else None,
        "salaryMax": common.num(job.salary_max) if salary else None,
        "salaryRange": job.salary_range if salary else None,
        "showSalary": bool(job.show_salary),
        "salaryHidden": not salary,
        "skills": list(job.skills or []),
        "qualification": job.qualification or "",
        "employmentTerms": job.employment_terms or "",
        "closingDate": common.iso(job.closing_date),
        "publishedAt": common.iso(job.published_at),
        "closedAt": common.iso(job.closed_at),
        "channels": list(job.channels or []),
        "ruleSet": {"id": job.rule_set_id, "name": job.rule_set.name} if job.rule_set_id else None,
        "views": job.views or 0,
        "applicantsCount": sum(stages.values()),
        "stageCounts": stages,
        "hiredCount": stages.get("hired", 0),
        "careersUrl": careers_url(job, origin) if careers_on else None,
        "acceptingApplications": accepting(job),
        "description": job.description or "",
        "requirements": job.requirements or "",
        "createdBy": job.created_by or None,
        "createdAt": common.iso(job.created_at),
        "updatedAt": common.iso(job.updated_at),
    }


def allowed(job, request=None) -> dict:
    edit = common.can(request, KEY)
    status = status_of(job)
    return {
        "edit": edit and status not in ("closed", "filled"),
        "publish": edit and status in ("draft", "paused"),
        "pause": edit and status == "published",
        "close": edit and status in ("draft", "published", "paused"),
        "duplicate": edit,
    }


def detail(job, request=None) -> dict:
    out = row(job, request)
    out["salaryVisible"] = common.salary_visible(request)
    out["careersEnabled"] = bool(config.get().careers_enabled)
    out["allowed"] = allowed(job, request)
    out["activity"] = [activity.entry_json(e) for e in activity.entries(C.MODULE, C.REF_OPENING, job.pk, 100)]
    return out


def counts(qs) -> dict:
    out = {s: 0 for s in C.OPENING_STATUS_KEYS}
    for item in qs.order_by().values("status").annotate(n=Count("id")):
        status = "published" if item["status"] in (C.PUBLISHED_DB, "published") else item["status"]
        out[status] = out.get(status, 0) + item["n"]
    for tab, statuses in C.OPENING_TABS.items():
        out[tab] = sum(out.get(s, 0) for s in statuses)
    out["total"] = out["all"] = sum(out.get(s, 0) for s in C.OPENING_STATUS_KEYS)
    return out


def listing(request) -> dict:
    qs = scoped(request)
    p = request.query_params
    department = common.param_id(request, "department")
    branch = common.param_id(request, "branch")
    if department:
        qs = qs.filter(department_id=department)
    if branch:
        qs = qs.filter(Q(branch_id=branch) | Q(branch__isnull=True, department__branch_id=branch))
    requisition = common.param_id(request, "requisition")
    if requisition:
        qs = qs.filter(requisition_id=requisition)
    if p.get("employmentType"):
        qs = qs.filter(employment_type=p["employmentType"])
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(title__icontains=q) | Q(ref_no__icontains=q) | Q(department__name__icontains=q) | Q(location__icontains=q)
        )
    totals = counts(qs)
    statuses = []
    tab = (p.get("tab") or "").strip()
    if tab in C.OPENING_TABS:
        statuses = list(C.OPENING_TABS[tab])
    if p.get("status"):
        statuses = [s.strip() for s in p["status"].split(",") if s.strip()]
    if statuses:
        qs = qs.filter(status__in=db_statuses(statuses))
    page, size = common.page_of(request)
    total = qs.count()
    jobs = list(qs.order_by("-created_at", "-id")[(page - 1) * size : page * size])
    stages = stage_counts([j.pk for j in jobs])
    salary = common.salary_visible(request)
    careers_on = bool(config.get().careers_enabled)
    origin = _origin(request)
    return {
        "items": [
            row(j, request, salary=salary, stages=stages.get(j.pk, {}), careers_on=careers_on, origin=origin)
            for j in jobs
        ],
        "total": total,
        "page": page,
        "pageSize": size,
        "counts": totals,
        "salaryVisible": salary,
        "careersEnabled": careers_on,
    }


# ─────────────────────────── writing ───────────────────────────


def _log(job, event, title, *, by, detail="", actor_type="hr"):
    activity.log(C.MODULE, C.REF_OPENING, job.pk, event, title, actor_type=actor_type, actor_name=by, detail=detail)


def ensure_ref(job) -> None:
    """A reference number and a careers address for an opening that has none yet (the old /api/jobs rows)."""
    from ..models import Job

    fields = []
    if not job.ref_no:
        year = ist_today().year
        job.ref_no = f"JOB-{year}-{next_ref(f'JOB-{year}'):04d}"
        fields.append("ref_no")
    if not job.slug:
        base = slugify(job.title or "")[:60].strip("-") or "opening"
        slug = f"{base}-{job.ref_no.lower()}"
        n = 2
        while Job.objects.filter(slug=slug).exclude(pk=job.pk).exists():
            slug = f"{base}-{job.ref_no.lower()}-{n}"
            n += 1
        job.slug = slug
        fields.append("slug")
    if fields and job.pk:
        job.save(update_fields=fields)


def _fields(data, request, *, current=None, requisition=None) -> dict:
    from ..models import Branch, Department, Designation, HiringRuleSet

    out: dict = {}
    creating = current is None
    scope = common.scope(request)
    pre = _prefill(requisition) if requisition is not None else {}

    def has(key):
        return key in data or (creating and key in pre)

    def val(key):
        return data.get(key) if key in data else pre.get(key)

    src = {k: val(k) for k in set(data) | set(pre)}
    if creating or "title" in data:
        out["title"] = common.text(src, "title", required=True, label="Title")
    dept = current.department if current is not None else None
    if creating or "departmentId" in data:
        dept = Department.objects.select_related("branch").filter(pk=common.to_id(val("departmentId"))).first()
        if dept is None or (scope is not None and dept.branch_id not in (None, scope)):
            raise HrAutomationError("Choose the department.", "departmentId", field="departmentId")
        out["department"] = dept
    if creating or "branchId" in data or "departmentId" in data:
        bid = common.to_id(val("branchId")) or (dept.branch_id if dept else None)
        if scope is not None:
            if bid not in (None, scope):
                raise HrAutomationError("You can only open positions for your own unit.", "branchId", field="branchId")
            bid = scope
        branch = Branch.objects.filter(pk=bid).first() if bid else None
        if dept is not None and dept.branch_id and branch is not None and branch.pk != dept.branch_id:
            raise HrAutomationError(f'"{dept.name}" belongs to another unit.', "departmentId", field="departmentId")
        out["branch"] = branch
    if creating or "designationId" in data or "departmentId" in data:
        raw = val("designationId") if (creating or "designationId" in data) else current.designation_id
        desig = None
        if raw not in (None, ""):
            desig = Designation.objects.filter(pk=common.to_id(raw)).first()
            if desig is None or (dept is not None and desig.department_id not in (None, dept.pk)):
                raise HrAutomationError("The designation is not one of the department's.", "designationId",
                                        field="designationId")  # fmt: skip
        out["designation"] = desig
    if creating or "employmentType" in data or "departmentId" in data:
        kind = str(val("employmentType") or (dept.category if dept else "") or "staff")
        if kind not in C.EMPLOYMENT_TYPES:
            raise HrAutomationError("Employment type must be staff or production.", "employmentType",
                                    field="employmentType")  # fmt: skip
        if dept is not None and kind != (dept.category or "staff"):
            raise HrAutomationError(f'"{dept.name}" is a {dept.category or "staff"} department.', "employmentType",
                                    field="employmentType")  # fmt: skip
        out["employment_type"] = kind
    if has("openings") or creating:
        out["openings"] = common.integer(src, "openings", 1, 500, label="Number of openings", default=1)
    if has("location") or creating:
        out["location"] = common.text(src, "location", label="Location")
    for key, attr in (("experienceMin", "experience_min"), ("experienceMax", "experience_max")):
        if has(key) or creating:
            out[attr] = common.decimal(src, key, 0, 60, label="Experience (years)", places=1)
    if common.salary_visible(request):
        for key, attr in (("salaryMin", "salary_min"), ("salaryMax", "salary_max")):
            if has(key) or creating:
                out[attr] = common.decimal(src, key, 0, 99999999, label="Salary")
        if "showSalary" in data:
            out["show_salary"] = common.flag(data.get("showSalary"), "showSalary")
        if "salaryRange" in data:
            out["salary_range"] = common.text(data, "salaryRange", label="Salary range") or None
    if has("skills") or creating:
        out["skills"] = common.string_list(src, "skills")
    if has("qualification") or creating:
        out["qualification"] = common.text(src, "qualification", label="Qualification", limit=500)
    if has("employmentTerms") or creating:
        out["employment_terms"] = common.text(src, "employmentTerms", label="Employment terms", limit=500)
    if has("description") or creating:
        out["description"] = common.text(src, "description", label="Description", limit=common.LONG_MAX) or None
    if "requirements" in data:
        out["requirements"] = common.text(data, "requirements", label="Requirements", limit=common.LONG_MAX) or None
    if "closingDate" in data or creating:
        out["closing_date"] = common.day(data, "closingDate", label="Closing date")
    if "channels" in data or creating:
        channels = common.string_list(data, "channels") or (["careers"] if creating else [])
        bad = [c for c in channels if c not in C.CHANNELS]
        if bad:
            raise HrAutomationError(
                f"Unknown channel '{bad[0]}'.", "channels", field="channels", allowed=list(C.CHANNELS)
            )
        out["channels"] = channels
    if "ruleSetId" in data:
        rs = None
        if data.get("ruleSetId") not in (None, ""):
            rs = HiringRuleSet.objects.filter(pk=common.to_id(data.get("ruleSetId"))).first()
            if rs is None:
                raise HrAutomationError("The rule set was not found.", "ruleSetId", field="ruleSetId")
        out["rule_set"] = rs
    elif creating and requisition is None:
        out["rule_set"] = None
    smin = out.get("salary_min", current.salary_min if current else None)
    smax = out.get("salary_max", current.salary_max if current else None)
    common.check_range(smin, smax, "salaryMin", "salary")
    emin = out.get("experience_min", current.experience_min if current else None)
    emax = out.get("experience_max", current.experience_max if current else None)
    common.check_range(emin, emax, "experienceMin", "experience")
    return out


def _prefill(r) -> dict:
    """What an opening takes from its hiring requirement (the body overrides any of it)."""
    return {
        "title": r.title or (r.designation.title if r.designation_id else ""),
        "departmentId": r.department_id,
        "designationId": r.designation_id,
        "branchId": r.branch_id,
        "employmentType": r.employment_type,
        "openings": max(1, r.count - r.filled_count),
        "experienceMin": r.experience_min,
        "experienceMax": r.experience_max,
        "salaryMin": r.salary_min,
        "salaryMax": r.salary_max,
        "skills": list(r.skills or []),
        "qualification": r.qualification,
        "description": r.job_description,
    }


def create(data, request):
    from ..models import Job
    from . import requisitions

    requisition = None
    if data.get("requisitionId") not in (None, ""):
        requisition = requisitions.scoped(request).filter(pk=common.to_id(data.get("requisitionId"))).first()
        if requisition is None:
            raise HrAutomationError("The hiring requirement was not found.", "requisitionId", field="requisitionId")
        if requisition.status not in C.REQ_CAN_OPEN:
            raise HrAutomationError(
                f"{requisition.ref_no} is {C.REQ_STATUS_LABEL.get(requisition.status, requisition.status).lower()}: "
                "only an approved requirement can be opened as a job opening.",
                "requisition_not_approved",
                409,
                field="requisitionId",
            )
    fields = _fields(data, request, requisition=requisition)
    by = common.hr_name(request)
    publish_now = common.flag(data.get("publish"), "publish") if "publish" in data else False
    with transaction.atomic():
        job = Job(status="draft", requisition=requisition, created_by=by, **fields)
        year = ist_today().year
        job.ref_no = f"JOB-{year}-{next_ref(f'JOB-{year}'):04d}"
        job.save()
        ensure_ref(job)
        _log(job, "created", f"Job opening created ({job.ref_no})", by=by,
             detail=f"From {requisition.ref_no}" if requisition else "")  # fmt: skip
        if publish_now:
            publish(job, request)
    log_action(request, "create", "recruitment", record_id=job.pk,
               description=f"Job opening {job.ref_no}: {job.title} created")  # fmt: skip
    return job


def update(job, data, request):
    if status_of(job) in ("closed", "filled"):
        raise HrAutomationError("A closed or filled opening can't be changed. Duplicate it instead.", "closed", 409)
    fields = _fields(data, request, current=job)
    changed = [k for k, v in fields.items() if getattr(job, k) != v]
    for k, v in fields.items():
        setattr(job, k, v)
    if changed:
        job.save()
        by = common.hr_name(request)
        _log(job, "edited", "Job opening edited", by=by, detail=", ".join(changed))
        log_action(request, "update", "recruitment", record_id=job.pk,
                   description=f"Job opening {job.ref_no or job.pk} edited ({', '.join(changed)})")  # fmt: skip
    ensure_ref(job)
    return job


def publish(job, request):
    from . import requisitions

    if status_of(job) not in ("draft", "paused"):
        raise HrAutomationError("Only a draft or a paused opening can be published.", "not_publishable", 409)
    if not (job.title or "").strip() or not job.department_id:
        raise HrAutomationError("Give the opening a title and a department before publishing.", "incomplete", 400)
    if job.closing_date and job.closing_date < ist_today():
        raise HrAutomationError("The closing date has passed: change it first.", "closingDate", 400,
                                field="closingDate")  # fmt: skip
    r = job.requisition if job.requisition_id else None
    if r is not None and r.status not in C.REQ_CAN_OPEN:
        raise HrAutomationError(
            f"Its hiring requirement {r.ref_no} is {C.REQ_STATUS_LABEL.get(r.status, r.status).lower()}.",
            "requisition_not_open",
            409,
        )
    by = common.hr_name(request)
    ensure_ref(job)
    job.status = C.PUBLISHED_DB
    if job.published_at is None:
        job.published_at = common.now()
    job.closed_at = None
    job.save(update_fields=["status", "published_at", "closed_at", "updated_at"])
    _log(job, "published", "Published", by=by)
    if r is not None:
        requisitions.opening_published(r, by)
    return job


def pause(job, request):
    if status_of(job) != "published":
        raise HrAutomationError("Only a published opening can be paused.", "not_published", 409)
    job.status = "paused"
    job.save(update_fields=["status", "updated_at"])
    _log(job, "paused", "Paused (no new applications)", by=common.hr_name(request))
    return job


def close(job, data, request, *, status="closed"):
    if status_of(job) not in ("draft", "published", "paused"):
        raise HrAutomationError("This opening is already closed.", "closed", 409)
    reason = common.text(data or {}, "reason", label="Reason", limit=1000)
    job.status = status
    job.closed_at = common.now()
    job.save(update_fields=["status", "closed_at", "updated_at"])
    _log(job, status, "Closed" if status == "closed" else "Filled", by=common.hr_name(request), detail=reason)
    return job


def duplicate(job, request):
    from ..models import Job

    by = common.hr_name(request)
    copy = Job(
        title=re.sub(r"( \(copy\))+$", "", job.title or "") + " (copy)",
        department_id=job.department_id,
        description=job.description,
        requirements=job.requirements,
        salary_range=job.salary_range,
        status="draft",
        requisition_id=job.requisition_id if job.requisition_id and job.requisition.status in C.REQ_CAN_OPEN else None,
        branch_id=job.branch_id,
        designation_id=job.designation_id,
        employment_type=job.employment_type,
        openings=job.openings,
        location=job.location,
        experience_min=job.experience_min,
        experience_max=job.experience_max,
        salary_min=job.salary_min,
        salary_max=job.salary_max,
        show_salary=job.show_salary,
        skills=list(job.skills or []),
        qualification=job.qualification,
        employment_terms=job.employment_terms,
        channels=list(job.channels or []),
        rule_set_id=job.rule_set_id,
        created_by=by,
    )
    with transaction.atomic():
        year = ist_today().year
        copy.ref_no = f"JOB-{year}-{next_ref(f'JOB-{year}'):04d}"
        copy.save()
        ensure_ref(copy)
        _log(copy, "created", f"Job opening created as a copy of {job.ref_no or job.pk}", by=by)
    return copy


def check_filled(job, by: str) -> None:
    """Every opening of a published / paused opening hired: it becomes filled."""
    from ..models import Applicant

    if status_of(job) not in ("published", "paused"):
        return
    hired = Applicant.objects.filter(job=job, stage="hired").count()
    if hired >= (job.openings or 1):
        job.status = "filled"
        job.closed_at = common.now()
        job.save(update_fields=["status", "closed_at", "updated_at"])
        _log(job, "filled", f"Filled ({hired} hired)", by=by, actor_type="system")
