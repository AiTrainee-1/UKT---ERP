"""How Recruitment & Workforce follows Staff Onboarding (phase 2) and Resignation & Offboarding (phase 3), and the figures
it adds to the recruitment dashboard and New Joinees.

    on_resignation_accepted(r, by)    offboarding.services.accept: with Settings auto_replacement_draft on, a DRAFT
                                      replacement requirement (once per resignation); either way the resignation is a
                                      suggestion until a requirement replaces it
    on_onboarding_inserted(c, emp, by) onboarding.insert: the linked applicant becomes "hired", the requirement's
                                      filled_count grows (once), its opening becomes filled when every opening is hired
    applicant_hired(a, by)            the same for an applicant hired without onboarding (production) / via the stage
    joinee_sources(employee_ids)      New Joinees' `source` (onboarding / applicant / opening / requirement)
    dashboard(request)                the recruitment dashboard's additive figures

Every hook is wrapped by safe(): a failure is logged and never undoes or blocks the onboarding / offboarding step.
"""

from __future__ import annotations

import logging
import statistics
from datetime import timedelta

from django.db import transaction
from django.db.models import Count, Q

from ..clock import FACTORY_TZ, ist_today
from ..hr_automation import activity
from . import common, config
from . import constants as C

logger = logging.getLogger(__name__)


def safe(fn, *args, **kwargs):
    try:
        with transaction.atomic():
            return fn(*args, **kwargs)
    except Exception:
        logger.exception("Recruitment hook %s failed", getattr(fn, "__name__", fn))
        return None


# ─────────────────────────── phase 3: an accepted resignation ───────────────────────────


def on_resignation_accepted(r, by: str = "System"):
    """A DRAFT replacement requirement when Settings -> Recruitment auto_replacement_draft is on (OFF by default) and
    nothing replaces this resignation yet. Returns the requirement or None."""
    from ..models import HiringRequisition
    from ..offboarding import constants as OC
    from ..offboarding import records as off_records
    from . import requisitions

    if not config.get().auto_replacement_draft:
        return None
    if HiringRequisition.objects.filter(replacement_for=r).exclude(status__in=("cancelled", "rejected")).exists():
        return None
    emp = r.employee
    if emp is None or emp.department_id is None:
        return None
    lwd = off_records.effective_lwd(r)
    data = {
        "departmentId": emp.department_id,
        "designationId": emp.designation_id,
        "branchId": emp.branch_id or (emp.department.branch_id if emp.department_id else None),
        "employmentType": emp.employment_type or "staff",
        "count": 1,
        "reason": "replacement",
        "replacementForId": r.pk,
        "priority": "normal",
        "requiredBy": lwd.isoformat() if lwd else None,
        "notes": f"Drafted automatically when resignation {r.ref_no or r.pk} of {off_records.person_name(emp)} "
        f"({emp.employee_code}) was accepted.",
    }
    req = requisitions.create(data, None, raised_role="system", by="System", auto=True)
    activity.log(OC.MODULE, OC.REF_TYPE, r.pk, "replacement_drafted",
                 f"Replacement hiring requirement drafted ({req.ref_no})", actor_type="system",
                 data={"requisitionId": req.pk})  # fmt: skip
    return req


# ─────────────────────────── phase 2: an inserted joiner ───────────────────────────


def on_onboarding_inserted(c, emp, by: str = "System") -> None:
    """The linked applicant -> hired (which counts the requirement once and fills the opening); a joiner with a
    requirement but no applicant counts it directly (once: the requirement's timeline remembers the candidate)."""
    from ..models import ActivityEntry, Applicant, HiringRequisition
    from . import applicants, requisitions

    a = (
        Applicant.objects.select_related("job__requisition", "onboarding_candidate")
        .filter(Q(onboarding_candidate=c) | Q(pk=c.applicant_id or 0))
        .first()
    )
    if a is not None:
        if a.onboarding_candidate_id != c.pk:
            a.onboarding_candidate = c
            a.save(update_fields=["onboarding_candidate", "updated_at"])
        applicants.set_stage(a, "hired", by=by, reason=f"Inserted into the HRMS as {emp.employee_code}",
                             actor_type="system")  # fmt: skip
        return
    if c.requisition_id:
        r = HiringRequisition.objects.filter(pk=c.requisition_id).first()
        counted = ActivityEntry.objects.filter(
            module=C.MODULE, ref_type=C.REF_REQUISITION, ref_id=c.requisition_id, event="position_filled",
            data__candidateId=c.pk,
        ).exists()  # fmt: skip
        if r is not None and not counted:
            requisitions.add_filled(r, by, note=f"{c.ref_no}: {emp.employee_code}", data={"candidateId": c.pk})


def applicant_hired(a, by: str = "System") -> None:
    """Count the hire into its requirement once (the onboarding candidate's requirement, else the opening's) and fill the
    opening when every opening is hired."""
    from ..models import Applicant
    from . import openings, requisitions

    job = a.job if a.job_id else None
    if a.filled_counted_at is None:
        updated = Applicant.objects.filter(pk=a.pk, filled_counted_at__isnull=True).update(
            filled_counted_at=common.now()
        )
        if updated:
            r = None
            if a.onboarding_candidate_id and a.onboarding_candidate.requisition_id:
                r = a.onboarding_candidate.requisition
            elif job is not None and job.requisition_id:
                r = job.requisition
            if r is not None:
                requisitions.add_filled(r, by, note=f"{a.ref_no or a.pk}: {a.name}", data={"applicantId": a.pk})
    if job is not None:
        job.refresh_from_db()
        openings.check_filled(job, by)


# ─────────────────────────── New Joinees ───────────────────────────


def joinee_sources(employee_ids) -> dict:
    """{employee id: {onboardingId, onboardingRef, recruitmentSource, applicantId, applicantRef, openingId, openingTitle,
    requisitionId, requisitionRef}} for the employees that joined through Staff Onboarding."""
    from ..models import Applicant, OnboardingCandidate

    out = {}
    cands = list(
        OnboardingCandidate.objects.filter(employee_id__in=list(employee_ids), status="inserted").select_related(
            "requisition", "applicant__job"
        )
    )
    linked = {
        a.onboarding_candidate_id: a
        for a in Applicant.objects.select_related("job").filter(onboarding_candidate__in=cands)
    }
    for c in cands:
        a = linked.get(c.pk) or (c.applicant if c.applicant_id else None)
        job = a.job if a is not None and a.job_id else None
        r = c.requisition if c.requisition_id else (job.requisition if job is not None and job.requisition_id else None)
        out[c.employee_id] = {
            "onboardingId": c.pk,
            "onboardingRef": c.ref_no,
            "recruitmentSource": c.recruitment_source,
            "applicantId": a.pk if a is not None else None,
            "applicantRef": a.ref_no if a is not None else None,
            "openingId": job.pk if job is not None else None,
            "openingTitle": job.title if job is not None else None,
            "requisitionId": r.pk if r is not None else None,
            "requisitionRef": r.ref_no if r is not None else None,
        }
    return out


# ─────────────────────────── the recruitment dashboard ───────────────────────────


def dashboard(request) -> dict:
    """The additive keys of GET /api/recruitment/dashboard (scoped like the rest of it)."""
    from ..models import OnboardingCandidate
    from ..onboarding import constants as NC
    from . import applicants, headcount, interviews, openings, requisitions

    table = headcount.table(request)
    t = table["totals"]
    req_qs = requisitions.scoped(request)
    by_status = requisitions.counts(req_qs)
    job_qs = openings.scoped(request)
    app_qs = applicants.scoped(request)
    pipeline = {s: 0 for s in C.STAGE_KEYS}
    for item in app_qs.order_by().values("stage").annotate(n=Count("id")):
        pipeline[item["stage"] or "applied"] = pipeline.get(item["stage"] or "applied", 0) + item["n"]
    today = ist_today()
    month_start = today.replace(day=1)
    by_source = {}
    for item in app_qs.filter(created_at__date__gte=month_start).order_by().values("source").annotate(n=Count("id")):
        by_source[item["source"] or "other"] = item["n"]
    days = []
    hired = app_qs.filter(stage="hired", stage_changed_at__isnull=False).order_by("-stage_changed_at")
    for created, changed in hired.values_list("created_at", "stage_changed_at")[:500]:
        days.append(max(0, (changed - created).days))
    monday = today - timedelta(days=today.weekday())
    from datetime import datetime

    week_start = datetime.combine(monday, datetime.min.time(), tzinfo=FACTORY_TZ)
    iv = interviews.scoped(request).filter(
        scheduled_at__gte=week_start, scheduled_at__lt=week_start + timedelta(days=7)
    )
    joiners = OnboardingCandidate.objects.select_related("department", "designation").exclude(status__in=NC.CLOSED)
    scope = common.scope(request)
    if scope is not None:
        joiners = joiners.filter(branch_id=scope)
    joiners = joiners.filter(Q(expected_joining_date__gte=today) | Q(expected_joining_date__isnull=True)).order_by(
        "expected_joining_date", "id"
    )[:10]
    suggestions = requisitions.suggestions(request, table=table)
    return {
        "workforce": {k: t[k] for k in ("sanctioned", "active", "joining", "leaving", "open", "gap")}
        | {"departmentsShort": t["departmentsShort"], "departmentsNotSet": t["departmentsNotSet"]},
        "requisitionsByStatus": {k: by_status.get(k, 0) for k in C.REQ_STATUS_KEYS},
        "requisitionsWaiting": by_status.get("submitted", 0) + by_status.get("md_review", 0),
        "openingsPublished": job_qs.filter(status__in=[C.PUBLISHED_DB, "published"]).count(),
        "pipeline": pipeline,
        "applicantsBySource": by_source,
        "applicantsThisMonth": sum(by_source.values()),
        "timeToHireDays": round(statistics.median(days), 1) if days else None,
        "interviewsThisWeek": iv.exclude(status="cancelled").count(),
        "upcomingJoiners": [
            {
                "id": c.pk,
                "refNo": c.ref_no,
                "name": f"{c.first_name} {c.last_name}".strip(),
                "department": c.department.name if c.department_id else None,
                "designation": c.designation.title if c.designation_id else None,
                "expectedJoiningDate": common.iso(c.expected_joining_date),
                "status": c.status,
            }
            for c in joiners
        ],
        "suggestions": {
            "departmentsShort": sum(1 for s in suggestions if s["kind"] == "gap"),
            "resignationsWithoutReplacement": sum(1 for s in suggestions if s["kind"] == "resignation"),
        },
    }
