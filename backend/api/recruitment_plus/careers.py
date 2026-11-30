"""The public careers page (no login): the published openings, one opening, and the application form.

Rules: Settings -> Recruitment careers_enabled (off = no opening is listed and nobody can apply: 404 careers_disabled);
throttled per IP (DEFAULT_THROTTLE_RATES careers / careers_apply); a honeypot field (`website`) a person never sees: a
form that fills it is answered like a success and nothing is stored; consent is required; the resume is a pdf / docx of at
most 5 MB (checked by content too). An application to an opening the same email already has open is refused (409
already_applied); the same email / phone on another open application is only flagged (duplicate_of). After the commit:
the acknowledgement email is queued (catalog type recruitment_application_received, Settings ack_email_enabled) and,
when the opening has a rule set and Settings auto_screen_on_apply is on, the screening runs off the request.
"""

from __future__ import annotations

import re

from django.db import transaction
from django.db.models import F, Q

from ..clock import ist_today
from ..hr_automation import activity, queue
from ..hr_automation.errors import HrAutomationError
from . import applicants, background, common, config, openings
from . import constants as C

SUMMARY_LEN = 220


LOGO_TYPES = {"image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "image/svg+xml"}


def company() -> dict:
    """The brand band: the company name and, when Settings -> Company has a logo, its public address
    (/api/careers/logo?v=<when Settings last changed>, so a new logo is never served from a stale cache)."""
    from ..models import PayrollSettings

    ps = PayrollSettings.get()
    has_logo = PayrollSettings.objects.filter(pk=1, company_logo__startswith="data:image/").exists() if ps.pk else False
    version = int(ps.updated_at.timestamp()) if getattr(ps, "updated_at", None) else 0
    return {
        "name": ps.company_name or "UKTextiles",
        "logoUrl": f"/api/careers/logo?v={version}" if has_logo else None,
        "tagline": None,
    }


def logo() -> tuple[str, bytes] | None:
    """(content type, bytes) of Settings -> Company's logo (a base64 data URL on PayrollSettings), or None."""
    from ..image_compress import split_data_url
    from ..models import PayrollSettings

    value = PayrollSettings.objects.filter(pk=1).values_list("company_logo", flat=True).first()
    parts = split_data_url(value)
    if parts is None or parts[0] not in LOGO_TYPES or not parts[1]:
        return None
    return ("image/jpeg" if parts[0] == "image/jpg" else parts[0]), parts[1]


def _plain(text: str) -> str:
    text = re.sub(r"<[^>]+>", " ", str(text or ""))
    text = re.sub(r"(^|\n)\s*(#+|-|\*)\s*", r"\1", text)
    text = text.replace("**", "")
    return re.sub(r"\s+", " ", text).strip()


def _summary(job) -> str:
    plain = _plain(job.description or job.requirements or "")
    return plain if len(plain) <= SUMMARY_LEN else plain[: SUMMARY_LEN - 1].rsplit(" ", 1)[0] + "…"


def _location(job) -> str | None:
    if job.location:
        return job.location
    if job.branch_id and job.branch:
        return job.branch.location or job.branch.name
    if job.department_id and job.department and job.department.branch_id:
        b = job.department.branch
        return b.location or b.name
    return None


def card(job) -> dict:
    show = bool(job.show_salary)
    return {
        "slug": job.slug,
        "ref": job.ref_no,
        "title": job.title,
        "department": job.department.name if job.department_id else None,
        "location": _location(job),
        "employmentType": job.employment_type or "staff",
        "employmentTypeLabel": "Production" if job.employment_type == "production" else "Staff",
        "experienceMin": common.num(job.experience_min),
        "experienceMax": common.num(job.experience_max),
        "showSalary": show,
        "salaryMin": common.num(job.salary_min) if show else None,
        "salaryMax": common.num(job.salary_max) if show else None,
        "closingDate": common.iso(job.closing_date),
        "publishedAt": common.iso(job.published_at),
        "summary": _summary(job),
        "openings": job.openings or 1,
    }


def _published():
    from ..models import Job

    today = ist_today()
    return (
        Job.objects.select_related("department__branch", "branch")
        .filter(status__in=[C.PUBLISHED_DB, "published"])
        .exclude(slug__isnull=True)
        .exclude(slug="")
        .filter(Q(closing_date__isnull=True) | Q(closing_date__gte=today))
    )


def listing(params) -> dict:
    s = config.get()
    out = {
        "enabled": bool(s.careers_enabled),
        "company": company(),
        "intro": s.careers_intro or "",
        "blurb": s.company_blurb or "",
        "openings": [],
        "filters": {"departments": [], "locations": [], "types": []},
    }
    if not s.careers_enabled:
        return out
    jobs = list(_published().order_by("-published_at", "-id"))
    cards = [card(j) for j in jobs]
    out["filters"] = {
        "departments": sorted({c["department"] for c in cards if c["department"]}),
        "locations": sorted({c["location"] for c in cards if c["location"]}),
        "types": sorted({c["employmentType"] for c in cards}),
    }
    q = str(params.get("q") or "").strip().lower()
    dept = str(params.get("department") or "").strip().lower()
    loc = str(params.get("location") or "").strip().lower()
    kind = str(params.get("type") or params.get("employmentType") or "").strip().lower()
    for c, j in zip(cards, jobs):
        if q and q not in f"{c['title']} {c['department'] or ''} {c['summary']} {' '.join(j.skills or [])}".lower():
            continue
        if dept and (c["department"] or "").lower() != dept:
            continue
        if loc and (c["location"] or "").lower() != loc:
            continue
        if kind and c["employmentType"] != kind:
            continue
        out["openings"].append(c)
    out["items"] = out["openings"]  # (the same list under the older name)
    return out


def _opening(slug: str):
    from ..models import Job

    s = config.get()
    if not s.careers_enabled:
        raise HrAutomationError("The careers page is not available.", "careers_disabled", 404)
    job = (
        Job.objects.select_related("department__branch", "branch", "rule_set")
        .filter(slug=str(slug or "").strip())
        .exclude(status="draft")
        .first()
    )
    if job is None:
        raise HrAutomationError("This job opening was not found.", "not_found", 404)
    return job


def detail(slug: str) -> dict:
    from ..models import Job

    job = _opening(slug)
    if openings.is_published(job):
        Job.objects.filter(pk=job.pk).update(views=F("views") + 1)
    out = card(job)
    out.update(
        description=job.description or "",
        requirements=job.requirements or "",
        qualification=job.qualification or "",
        skills=list(job.skills or []),
        employmentTerms=job.employment_terms or "",
        acceptingApplications=openings.accepting(job),
        status=openings.status_of(job),
        company=company(),
    )
    return out


HONEYPOT = "website"


def apply(slug: str, data, files, request) -> dict:
    """POST /api/careers/<slug>/apply (multipart). Returns {ref, message}."""
    from ..models import Applicant

    job = _opening(slug)
    if str(data.get(HONEYPOT) or "").strip():
        # a bot filled the field a person never sees: answered like a success, nothing stored
        return {"ref": f"APP-{ist_today().year}-0000", "message": "Thank you. Your application has been received."}
    if not openings.accepting(job):
        raise HrAutomationError("This opening is no longer taking applications.", "closed", 409)
    fields = applicants.read_fields(data, salary=True, creating=True, public=True)
    if not common.flag(data.get("consent") or False, "consent"):
        raise HrAutomationError(
            "Please agree to the processing of your application to continue.", "consent", field="consent"
        )
    upload = files.get("resume") if files else None
    if upload is None:
        raise HrAutomationError("Attach your resume (PDF or Word, at most 5 MB).", "resume", field="resume")
    name, content = applicants.check_resume(upload)
    same = (
        Applicant.objects.filter(job=job, email__iexact=fields["email"])
        .exclude(stage__in=("rejected", "withdrawn"))
        .first()
    )
    if same is not None:
        raise HrAutomationError(
            f"You have already applied for this position (reference {same.ref_no}).", "already_applied", 409,
            ref=same.ref_no,
        )  # fmt: skip
    s = config.get()
    with transaction.atomic():
        a = applicants._new_applicant(job, {**fields, "source": "careers"}, by="Careers page", actor_type="candidate")
        a.consent_at = common.now()
        a.save()
        applicants.store_resume(a, name, content)
        a.save()
        activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "applied", f"Applied on the careers page ({a.ref_no})",
                     actor_type="candidate", actor_name=a.name,
                     detail=f"Possible duplicate of {a.duplicate_of.ref_no}" if a.duplicate_of_id else "")  # fmt: skip
        if s.ack_email_enabled:
            try:
                queue.schedule(
                    C.MODULE, C.REF_APPLICANT, a.pk, "ack", f"recruitment:applicant:{a.pk}:ack",
                    "recruitment_application_received", [a.email], due_at=common.now(),
                    params={"candidate_name": a.name, "job_title": job.title, "application_ref": a.ref_no},
                    recipient_name=a.name, created_by="careers",
                )  # fmt: skip
            except Exception:
                activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "email_not_planned",
                             "The acknowledgement email could not be planned", actor_type="system")  # fmt: skip
        if s.auto_screen_on_apply and job.rule_set_id and a.resume_text:
            pk = a.pk
            transaction.on_commit(lambda: background.run(applicants.screen_later, pk, name=f"screen-applicant-{pk}"))
    return {
        "ref": a.ref_no,
        "message": f"Thank you, {a.name}. Your application for {job.title} has been received (reference {a.ref_no}).",
    }
