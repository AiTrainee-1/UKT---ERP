"""Recruitment & Workforce on the HR Automation engine: the queue handler of module "recruitment" (the acknowledgement of
a careers application, the interview reminder) and the {{variables}} of its records (applicant, requisition,
job_opening, interview) for Compose and previews.

The handler is asked just before a job goes: it skips an email that is no longer wanted (the applicant was deleted, the
acknowledgement was switched off meanwhile; the interview was cancelled, completed or moved) and fills the values fresh.
"""

from __future__ import annotations

from ..hr_automation import queue, variables
from . import config
from . import constants as C


def handle(job):
    from ..models import Applicant, Interview

    if job.ref_type == C.REF_APPLICANT:
        a = Applicant.objects.select_related("job").filter(pk=job.ref_id).first()
        if a is None:
            return queue.Decision(send=False, reason="The applicant no longer exists.")
        if job.email_type == "recruitment_application_received" and not config.get().ack_email_enabled:
            return queue.Decision(
                send=False, reason="The acknowledgement email is switched off in Recruitment settings."
            )
        return queue.Decision(
            params={"candidate_name": a.name, "job_title": a.job.title if a.job_id else "", "application_ref": a.ref_no}
        )
    if job.ref_type == C.REF_INTERVIEW:
        from . import interviews

        i = Interview.objects.select_related("applicant__job").filter(pk=job.ref_id).first()
        if i is None or i.status != "scheduled":
            return queue.Decision(send=False, reason="The interview is no longer scheduled.")
        if (job.params or {}).get("scheduledAt") != i.scheduled_at.isoformat():
            return queue.Decision(send=False, reason="The interview was moved: a new reminder is planned.")
        return queue.Decision(params=interviews.params(i))
    return None


# ─────────────────────────── {{variables}} ───────────────────────────


def applicant_values(ref_id) -> dict:
    from ..models import Applicant

    a = Applicant.objects.select_related("job__department").filter(pk=ref_id).first()
    if a is None:
        return {}
    job = a.job if a.job_id else None
    nxt = a.interview_rounds.filter(status="scheduled").order_by("scheduled_at").first()
    from .interviews import local_text

    return {
        "candidate_name": a.name or "",
        "email": a.email or "",
        "phone": a.phone or "",
        "job_title": job.title if job else "",
        "interview_date": local_text(nxt.scheduled_at) if nxt else (a.interview_date or ""),
        "applicant_status": a.status or "",
        "application_ref": a.ref_no or "",
        "application_stage": C.STAGE_LABEL.get(a.stage or "applied", a.stage or ""),
        "department": job.department.name if job and job.department_id else "",
        "opening_ref": (job.ref_no or "") if job else "",
        "interview_location": nxt.location_or_link if nxt else "",
        "interview_mode": C.MODE_LABEL.get(nxt.mode, nxt.mode) if nxt else "",
    }


def requisition_values(ref_id) -> dict:
    from ..models import HiringRequisition

    r = HiringRequisition.objects.select_related("department", "designation", "branch").filter(pk=ref_id).first()
    if r is None:
        return {}
    return {
        "requisition_ref": r.ref_no,
        "requisition_title": r.title or (r.designation.title if r.designation_id else ""),
        "department": r.department.name if r.department_id else "",
        "designation": r.designation.title if r.designation_id else "",
        "unit": r.branch.name if r.branch_id else "",
        "positions": str(r.count),
        "requisition_status": C.REQ_STATUS_LABEL.get(r.status, r.status),
        "required_by": r.required_by.strftime("%d %B %Y") if r.required_by else "",
    }


def opening_values(ref_id) -> dict:
    from ..models import Job

    j = Job.objects.select_related("department").filter(pk=ref_id).first()
    if j is None:
        return {}
    return {
        "job_title": j.title or "",
        "opening_ref": j.ref_no or "",
        "department": j.department.name if j.department_id else "",
        "location": j.location or "",
        "closing_date": j.closing_date.strftime("%d %B %Y") if j.closing_date else "",
    }


def interview_values(ref_id) -> dict:
    from ..models import Interview
    from . import interviews

    i = Interview.objects.select_related("applicant__job").filter(pk=ref_id).first()
    return interviews.params(i) if i is not None else {}


APPLICANT_EXTRA = [
    ("application_ref", "Application reference", "APP-2026-0012"),
    ("application_stage", "Application stage", "Interview"),
    ("department", "Department", "Quality"),
    ("opening_ref", "Job opening reference", "JOB-2026-0004"),
    ("interview_location", "Interview location / link", "Head office, 12 Mill Road"),
    ("interview_mode", "Interview mode", "In person"),
]
REQUISITION_CATALOG = [
    ("requisition_ref", "Requirement reference", "REQ-2026-0003"),
    ("requisition_title", "Position", "Quality Inspector"),
    ("department", "Department", "Quality"),
    ("designation", "Designation", "Quality Inspector"),
    ("unit", "Unit", "Unit 1"),
    ("positions", "Number of positions", "2"),
    ("requisition_status", "Status", "Approved"),
    ("required_by", "Required by", "15 January 2027"),
]
OPENING_CATALOG = [
    ("job_title", "Job title", "Quality Inspector"),
    ("opening_ref", "Opening reference", "JOB-2026-0004"),
    ("department", "Department", "Quality"),
    ("location", "Location", "Tirupur"),
    ("closing_date", "Closing date", "31 December 2026"),
]
INTERVIEW_CATALOG = [
    ("candidate_name", "Candidate name", "Meena Iyer"),
    ("job_title", "Job title", "Quality Inspector"),
    ("application_ref", "Application reference", "APP-2026-0012"),
    ("interview_round", "Round", "Round 1"),
    ("interview_datetime", "Date and time", "Monday, 07 December 2026 at 10:30 AM"),
    ("interview_duration", "Duration", "45 minutes"),
    ("interview_mode", "Mode", "In person"),
    ("interview_location", "Location / link", "Head office, 12 Mill Road"),
    ("interviewers", "Interviewers", "Suresh Kumar, Priya Sharma"),
]


def register() -> None:
    """Hook Recruitment & Workforce into the engine (idempotent; done at import and from apps.ready)."""
    queue.register_handler(C.MODULE, handle)
    variables.register(variables.ANY, C.REF_APPLICANT, applicant_values)
    variables.register_catalog(variables.ANY, APPLICANT_EXTRA, ref_type=C.REF_APPLICANT)
    variables.register(variables.ANY, C.REF_REQUISITION, requisition_values)
    variables.register_catalog(variables.ANY, REQUISITION_CATALOG, ref_type=C.REF_REQUISITION)
    variables.register(variables.ANY, C.REF_OPENING, opening_values)
    variables.register_catalog(variables.ANY, OPENING_CATALOG, ref_type=C.REF_OPENING)
    variables.register(variables.ANY, C.REF_INTERVIEW, interview_values)
    variables.register_catalog(variables.ANY, INTERVIEW_CATALOG, ref_type=C.REF_INTERVIEW)


register()
