"""Applicants: the Applicant table with its additive columns (migration 0202). HR adds one (with a resume), the careers page
adds one (public, careers.py), the old apply form still adds one (/api/applicants). Here: duplicate detection, the
resume, screening, the stage (kept in step with the old `status`), the rejection email, bulk actions, Start onboarding
(staff only, through Staff Onboarding's own registration) and the JSON the pages read.
"""

from __future__ import annotations

import logging
import os
import re

from django.core.files.base import ContentFile
from django.db import transaction
from django.db.models import Count, Q

from .. import approval_workflow as approval
from .. import email_service, hr_access
from ..audit_utils import log_action
from ..clock import ist_today
from ..hr_automation import activity, mail
from ..hr_automation.errors import HrAutomationError
from ..hr_automation.refs import next_ref
from . import common, config
from . import constants as C

logger = logging.getLogger(__name__)

KEY = "recruitment.applicants"
PHONE_RE = re.compile(r"^[6-9]\d{9}$")


# ─────────────────────────── reading ───────────────────────────


def scoped(request=None):
    from ..models import Applicant

    qs = Applicant.objects.select_related(
        "job__department", "job__branch", "job__designation", "job__requisition", "job__rule_set",
        "duplicate_of__job", "onboarding_candidate",
    )  # fmt: skip
    scope = common.scope(request)
    if scope is not None:
        qs = qs.filter(Q(job__branch_id=scope) | Q(job__branch__isnull=True, job__department__branch_id=scope))
    return qs


def get(request, pk):
    a = scoped(request).filter(pk=pk).first()
    if a is None:
        raise HrAutomationError("Applicant not found.", "not_found", 404)
    return a


def phone10(value) -> str:
    d = "".join(ch for ch in str(value or "") if ch.isdigit())
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    elif len(d) == 11 and d.startswith("0"):
        d = d[1:]
    return d


def _stage(a) -> str:
    return a.stage or C.STAGE_FROM_LEGACY.get(a.status or "", "applied")


def row(a, request=None, *, salary=None, interviews=None) -> dict:
    from . import openings

    salary = common.salary_visible(request) if salary is None else salary
    job = a.job if a.job_id else None
    dup = a.duplicate_of if a.duplicate_of_id else None
    oc = a.onboarding_candidate if a.onboarding_candidate_id else None
    stage = _stage(a)
    return {
        "id": a.pk,
        "ref": a.ref_no,
        "refNo": a.ref_no,
        "name": a.name,
        "email": a.email,
        "phone": a.phone,
        "city": a.city or "",
        "opening": {
            "id": job.pk,
            "title": job.title,
            "ref": job.ref_no,
            "employmentType": job.employment_type or "staff",
            "status": openings.status_of(job),
            "departmentName": job.department.name if job.department_id else None,
        }
        if job
        else None,
        "source": a.source or "other",
        "sourceLabel": C.SOURCE_LABEL.get(a.source or "other", a.source),
        "referredBy": a.referred_by or "",
        "currentCompany": a.current_company or "",
        "currentDesignation": a.current_designation or "",
        "experienceYears": common.num(a.experience_years),
        "currentCtc": common.num(a.current_ctc) if salary else None,
        "expectedCtc": common.num(a.expected_ctc) if salary else None,
        "salaryHidden": not salary,
        "noticeDays": a.notice_days,
        "stage": stage,
        "stageLabel": C.STAGE_LABEL.get(stage, stage),
        "stageChangedAt": common.iso(a.stage_changed_at),
        "status": a.status,
        "rating": a.rating,
        "tags": list(a.tags or []),
        "score": common.num(a.match_score),
        "aiScore": common.num(a.match_score),
        "geminiScore": common.num(a.ai_score),
        "aiRecommendation": a.ai_recommendation or None,
        "engine": a.engine or None,
        "duplicateOf": {
            "id": dup.pk,
            "name": dup.name,
            "ref": dup.ref_no,
            "openingTitle": dup.job.title if dup.job_id else None,
        }
        if dup
        else None,
        "owner": a.owner or "",
        "hasResume": bool(a.resume),
        "resumeUrl": f"/api/recruitment/applicants/{a.pk}/resume" if a.resume else None,
        "onboardingCandidateId": a.onboarding_candidate_id,
        "onboarding": {"id": oc.pk, "refNo": oc.ref_no, "status": oc.status} if oc else None,
        "rejectedReason": a.rejected_reason or "",
        "interviewsCount": interviews if interviews is not None else None,
        "createdAt": common.iso(a.created_at),
        "updatedAt": common.iso(a.updated_at),
    }


def screening_json(a) -> dict | None:
    if a.match_score is None and not a.engine:
        return None
    return {
        "score": common.num(a.match_score),
        "localScore": common.num(a.local_score),
        "geminiScore": common.num(a.ai_score),
        "breakdown": a.score_breakdown,
        "summary": a.ai_summary or "",
        "strengths": list(a.ai_strengths or []),
        "gaps": list(a.ai_gaps or []),
        "recommendation": a.ai_recommendation or None,
        "engine": a.engine or "local",
        "model": a.ai_model or None,
        "redacted": bool(a.ai_redacted),
        "screenedAt": common.iso(a.screened_at),
        "screenedWithAiAt": common.iso(a.screened_with_ai_at),
        "note": a.ai_note or None,
        "extracted": a.extracted or {},
    }


def allowed(a, request=None) -> dict:
    edit = common.can(request, KEY)
    stage = _stage(a)
    staff = bool(a.job_id and (a.job.employment_type or "staff") == "staff")
    open_oc = bool(a.onboarding_candidate_id and a.onboarding_candidate.status not in _onboarding_closed())
    return {
        "edit": edit,
        "move": edit and stage != "hired",
        "reject": edit and stage not in C.CLOSED_STAGES,
        "schedule": edit and stage not in C.CLOSED_STAGES,
        "screen": edit and bool(a.resume_text or a.resume),
        "startOnboarding": edit
        and staff
        and not open_oc
        and stage not in C.CLOSED_STAGES
        and common.can(request, "recruitment.onboarding.candidates"),
        "decide": hr_access_may(request, "interview_result"),
    }


def hr_access_may(request, kind) -> bool:
    if request is None:
        return True
    actor = hr_access.request_actor(request)
    return bool(actor is not None and hr_access.may_approve(actor, kind))


def _onboarding_closed():
    from ..onboarding import constants as NC

    return NC.CLOSED


def detail(a, request=None) -> dict:
    from . import interviews

    salary = common.salary_visible(request)
    rounds = list(a.interview_rounds.order_by("scheduled_at", "id"))
    applicant = row(a, request, salary=salary, interviews=len(rounds))
    applicant.update(
        coverLetter=a.cover_letter or "",
        experience=a.experience or "",
        notes=a.notes or "",
        consentAt=common.iso(a.consent_at),
        resumeText=a.resume_text or "",
        interviewDate=a.interview_date,
    )
    others = duplicates_of(a)
    return {
        "applicant": applicant,
        "resume": {
            "filename": a.resume_name or os.path.basename(a.resume.name),
            "contentType": C.RESUME_TYPES.get(
                os.path.splitext(a.resume_name or a.resume.name)[1].lower(), "application/octet-stream"
            ),
            "size": _size(a.resume),
            "url": f"/api/recruitment/applicants/{a.pk}/resume",
        }
        if a.resume
        else None,  # fmt: skip
        "resumePurgedAt": common.iso(a.resume_purged_at),
        "screening": screening_json(a),
        "interviews": [interviews.row(i) for i in rounds],
        "stageHistory": [
            {"stage": h.get("stage"), "at": h.get("at"), "by": h.get("by"), "reason": h.get("reason") or ""}
            for h in (a.stage_history or [])
        ],
        "activity": [activity.entry_json(e) for e in activity.entries(C.MODULE, C.REF_APPLICANT, a.pk, 100)],
        "duplicates": [
            {
                "id": o.pk,
                "ref": o.ref_no,
                "name": o.name,
                "stage": _stage(o),
                "openingTitle": o.job.title if o.job_id else None,
                "createdAt": common.iso(o.created_at),
            }
            for o in others
        ],  # fmt: skip
        "allowed": allowed(a, request),
        "salaryVisible": salary,
        "onboarding": (
            {
                "id": a.onboarding_candidate.pk,
                "refNo": a.onboarding_candidate.ref_no,
                "status": a.onboarding_candidate.status,
            }
            if a.onboarding_candidate_id
            else None
        ),  # fmt: skip
    }


def _size(f):
    try:
        return f.size
    except Exception:
        return None


def listing(request) -> dict:
    from ..models import Interview

    qs = scoped(request)
    p = request.query_params
    opening = common.param_id(request, "opening") or common.param_id(request, "jobId")
    if opening:
        qs = qs.filter(job_id=opening)
    requisition = common.param_id(request, "requisition")
    if requisition:
        qs = qs.filter(job__requisition_id=requisition)
    if p.get("source"):
        qs = qs.filter(source__in=[s.strip() for s in p["source"].split(",") if s.strip()])
    for key, lookup in (("scoreMin", "match_score__gte"), ("scoreMax", "match_score__lte")):
        if p.get(key) not in (None, ""):
            try:
                qs = qs.filter(**{lookup: float(p[key])})
            except ValueError:
                raise HrAutomationError(f"{key} must be a number.", key, field=key)
    for key, lookup in (("from", "created_at__date__gte"), ("to", "created_at__date__lte")):
        if p.get(key):
            try:
                qs = qs.filter(**{lookup: common.parse_date(p[key])})
            except ValueError:
                raise HrAutomationError(f"{key} must be a date like 2026-12-01.", key, field=key)
    if p.get("tag"):
        qs = qs.filter(tags__contains=[p["tag"]])
    q = (p.get("q") or "").strip()
    if q:
        qs = qs.filter(
            Q(name__icontains=q)
            | Q(email__icontains=q)
            | Q(phone__icontains=q)
            | Q(ref_no__icontains=q)
            | Q(city__icontains=q)
            | Q(current_company__icontains=q)
        )
    counts = {s: 0 for s in C.STAGE_KEYS}
    for item in qs.order_by().values("stage").annotate(n=Count("id")):
        counts[item["stage"] or "applied"] = counts.get(item["stage"] or "applied", 0) + item["n"]
    counts["total"] = sum(counts[s] for s in C.STAGE_KEYS)
    if p.get("stage"):
        qs = qs.filter(stage__in=[s.strip() for s in p["stage"].split(",") if s.strip()])
    page, size = common.page_of(request)
    total = qs.count()
    sort = {"score": ("-match_score", "-created_at"), "oldest": ("created_at", "id")}.get(p.get("sort") or "", None)
    rows = list(qs.order_by(*(sort or ("-created_at", "-id")))[(page - 1) * size : page * size])
    n_interviews = dict(
        Interview.objects.filter(applicant_id__in=[a.pk for a in rows])
        .values("applicant_id")
        .annotate(n=Count("id"))
        .values_list("applicant_id", "n")
    )
    salary = common.salary_visible(request)
    return {
        "items": [row(a, request, salary=salary, interviews=n_interviews.get(a.pk, 0)) for a in rows],
        "total": total,
        "page": page,
        "pageSize": size,
        "counts": counts,
        "salaryVisible": salary,
    }


# ─────────────────────────── duplicates ───────────────────────────


def find_duplicate(email: str, phone: str, *, exclude_id=None):
    """Another application still open (not hired / rejected / withdrawn) with the same email or mobile number, made within
    Settings' duplicate window: the oldest one."""
    from datetime import timedelta

    from ..models import Applicant

    days = int(config.get().duplicate_window_days or 90)
    since = common.now() - timedelta(days=days)
    qs = Applicant.objects.filter(created_at__gte=since).exclude(stage__in=C.CLOSED_STAGES).exclude(pk=exclude_id)
    match = Q()
    if email:
        match |= Q(email__iexact=email)
    phone = phone10(phone)
    if len(phone) == 10:
        match |= Q(phone__endswith=phone)
    if not match:
        return None
    for other in qs.filter(match).order_by("created_at", "id"):
        if (email and (other.email or "").lower() == email.lower()) or (
            len(phone) == 10 and phone10(other.phone) == phone
        ):
            return other.duplicate_of if other.duplicate_of_id else other
    return None


def duplicates_of(a) -> list:
    from ..models import Applicant

    phone = phone10(a.phone)
    match = Q(email__iexact=a.email) if a.email else Q()
    if len(phone) == 10:
        match |= Q(phone__endswith=phone)
    if not match:
        return []
    return list(Applicant.objects.select_related("job").filter(match).exclude(pk=a.pk).order_by("-created_at")[:10])


# ─────────────────────────── the resume ───────────────────────────


def check_resume(upload) -> tuple[str, bytes]:
    """(filename, bytes) of an uploaded resume: pdf / docx (by extension AND content), at most 5 MB."""
    name = os.path.basename(str(getattr(upload, "name", "") or "resume").replace("\\", "/")).strip() or "resume"
    ext = os.path.splitext(name)[1].lower()
    if ext not in C.RESUME_TYPES:
        raise HrAutomationError("The resume must be a PDF or a Word (.docx) file.", "resume", field="resume")
    if (getattr(upload, "size", 0) or 0) > C.RESUME_MAX_BYTES:
        raise HrAutomationError("The resume must be at most 5 MB.", "resume", field="resume")
    content = upload.read()
    if not content:
        raise HrAutomationError("The resume file is empty.", "resume", field="resume")
    if len(content) > C.RESUME_MAX_BYTES:
        raise HrAutomationError("The resume must be at most 5 MB.", "resume", field="resume")
    if (ext == ".pdf" and not content.startswith(b"%PDF")) or (ext == ".docx" and not content.startswith(b"PK")):
        raise HrAutomationError("The resume file is damaged or not really a PDF / Word file.", "resume", field="resume")
    return name, content


def store_resume(a, name: str, content: bytes) -> None:
    """Keep the file (served only through the HR view) and its text (for screening and search)."""
    from . import screening_ai

    a.resume.save(f"{a.ref_no or 'applicant'}{os.path.splitext(name)[1].lower()}", ContentFile(content), save=False)
    a.resume_name = name[:200]
    a.resume_purged_at = None
    try:
        a.resume_text = (screening_ai.extract_text(content, name) or "")[:100000]
    except Exception:
        logger.exception("Could not read the text of applicant %s's resume", a.pk)
        a.resume_text = ""


def screen(a, *, use_ai: bool = True, rule_set=None, by: str = "System", client=None) -> dict | None:
    """Screen the applicant's resume against its opening's rule set (else the opening's own requirements) and store the
    result. None when there is no resume text."""
    from . import screening_ai

    if not (a.resume_text or "").strip():
        return None
    job = a.job
    rule_set = rule_set or (job.rule_set if job.rule_set_id else None)
    result = screening_ai.screen(a.resume_text, rule_set=rule_set, opening=job, use_ai=use_ai, client=client)
    fields = screening_ai.apply_to_applicant(a, result)
    a.save(update_fields=[*fields, "updated_at"])
    activity.log(
        C.MODULE, C.REF_APPLICANT, a.pk, "screened",
        f"Screened: {result['score']:g} ({'Gemini + local' if result['engine'] == 'gemini' else 'local engine'})",
        actor_type="system" if by == "System" else "hr", actor_name="" if by == "System" else by,
        detail=result["note"] or result["summary"],
        data={"score": result["score"], "engine": result["engine"], "model": result["model"]},
    )  # fmt: skip
    return result


def screen_later(applicant_id: int) -> None:
    """A public application's screening (background.run, after the commit)."""
    from ..models import Applicant

    a = Applicant.objects.select_related("job__rule_set", "job__department").filter(pk=applicant_id).first()
    if a is not None:
        screen(a)


# ─────────────────────────── creating ───────────────────────────


def _new_ref() -> str:
    year = ist_today().year
    return f"APP-{year}-{next_ref(f'APP-{year}'):04d}"


def read_fields(data, *, salary: bool, creating: bool, public: bool = False) -> dict:
    """The applicant's own fields from a body (HR's camelCase or the careers form's snake_case)."""

    def key(camel, snake):
        return camel if camel in data or snake not in data else snake

    out: dict = {}
    if creating or "name" in data:
        out["name"] = common.text(data, "name", required=True, label="Name", limit=120)
    if creating or "email" in data:
        email = common.text(data, "email", required=True, label="Email", limit=200)
        if not email_service._ADDRESS.fullmatch(email):
            raise HrAutomationError(f"'{email}' is not a valid email address.", "email", field="email")
        out["email"] = email
    if creating or "phone" in data:
        raw = common.text(data, "phone", required=True, label="Mobile number", limit=30)
        phone = phone10(raw)
        if not PHONE_RE.match(phone):
            raise HrAutomationError("Mobile number must be a 10-digit Indian mobile number.", "phone", field="phone")
        out["phone"] = phone
    for camel, snake, attr, label in (
        ("city", "city", "city", "City"),
        ("currentCompany", "current_company", "current_company", "Current company"),
        ("currentDesignation", "current_designation", "current_designation", "Current designation"),
        ("referredBy", "referred_by", "referred_by", "Referred by"),
        ("owner", "owner", "owner", "Owner"),
    ):
        k = key(camel, snake)
        if k in data:
            out[attr] = common.text(data, k, label=label)
    k = key("experienceYears", "experience_years")
    if k in data:
        out["experience_years"] = common.decimal(data, k, 0, 60, label="Experience (years)", places=1)
    k = key("noticeDays", "notice_days")
    if k in data:
        out["notice_days"] = common.integer(data, k, 0, 365, label="Notice period (days)")
    if salary:
        for camel, snake, attr in (("currentCtc", "current_ctc", "current_ctc"),
                                   ("expectedCtc", "expected_ctc", "expected_ctc")):  # fmt: skip
            k = key(camel, snake)
            if k in data:
                out[attr] = common.decimal(data, k, 0, 99999999, label="CTC")
    k = key("coverLetter", "cover_letter")
    if k in data:
        out["cover_letter"] = common.text(data, k, label="Cover letter", limit=5000) or None
    if not public:
        if "notes" in data:
            out["notes"] = common.text(data, "notes", label="Notes", limit=4000) or None
        if "source" in data or creating:
            out["source"] = common.choice(data, "source", C.SOURCE_KEYS, default="other", label="Source")
        if "tags" in data:
            out["tags"] = common.string_list(data, "tags", limit=20, item_max=40)
        if "rating" in data:
            out["rating"] = common.integer(data, "rating", 1, 5, label="Rating")
    return out


def _new_applicant(job, fields: dict, *, by: str, actor_type: str, stage: str = "applied"):
    from ..models import Applicant

    t = common.now()
    a = Applicant(
        job=job,
        ref_no=_new_ref(),
        stage=stage,
        status=C.LEGACY_STATUS.get(stage, "applied"),
        stage_changed_at=t,
        stage_history=[{"stage": stage, "at": t.isoformat(), "by": by}],
        **fields,
    )
    a.duplicate_of = find_duplicate(a.email, a.phone)
    return a


def after_legacy_apply(a) -> None:
    """An application from the old public form (POST /api/applicants): a reference, the stage history, the careers
    source, the duplicate flag and its timeline line."""
    t = common.now()
    a.ref_no = a.ref_no or _new_ref()
    a.source = "careers"
    a.stage = "applied"
    a.stage_changed_at = a.stage_changed_at or t
    a.stage_history = a.stage_history or [{"stage": "applied", "at": t.isoformat(), "by": "Apply form"}]
    a.duplicate_of = find_duplicate(a.email, a.phone, exclude_id=a.pk)
    a.save(update_fields=["ref_no", "source", "stage", "stage_changed_at", "stage_history", "duplicate_of",
                          "updated_at"])  # fmt: skip
    activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "applied", f"Applied through the apply form ({a.ref_no})",
                 actor_type="candidate", actor_name=a.name)  # fmt: skip


def create(data, files, request):
    """HR adds an applicant (multipart with an optional resume). Screened at once when there is a resume."""
    from . import openings

    job_id = common.to_id(data.get("openingId") or data.get("jobId"))
    job = openings.scoped(request).filter(pk=job_id).first() if job_id else None
    if job is None:
        raise HrAutomationError("Choose the job opening.", "openingId", field="openingId")
    if openings.status_of(job) in ("closed", "filled"):
        raise HrAutomationError("This opening is closed: reopen it (or duplicate it) first.", "closed", 409)
    fields = read_fields(data, salary=common.salary_visible(request), creating=True)
    upload = files.get("resume") if files else None
    resume = check_resume(upload) if upload else None
    by = common.hr_name(request)
    with transaction.atomic():
        a = _new_applicant(job, fields, by=by, actor_type="hr")
        a.owner = a.owner or by
        a.save()
        if resume:
            store_resume(a, *resume)
            a.save()
        activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "added", f"Applicant added by HR ({a.ref_no})",
                     actor_type="hr", actor_name=by,
                     detail=f"Possible duplicate of {a.duplicate_of.ref_no or a.duplicate_of.pk}" if a.duplicate_of_id
                     else "")  # fmt: skip
    log_action(request, "create", "recruitment", record_id=a.pk,
               description=f"Applicant {a.ref_no}: {a.name} added for {job.title}")  # fmt: skip
    screen_flag = common.flag(data.get("screen"), "screen") if "screen" in data else True
    if resume and screen_flag:
        try:
            screen(a, by=by)
        except Exception:
            logger.exception("Screening applicant %s failed", a.pk)
    return a


def update(a, data, request):
    from . import openings

    fields = read_fields(data, salary=common.salary_visible(request), creating=False)
    if "openingId" in data or "jobId" in data:
        job = openings.scoped(request).filter(pk=common.to_id(data.get("openingId") or data.get("jobId"))).first()
        if job is None:
            raise HrAutomationError("Choose the job opening.", "openingId", field="openingId")
        fields["job"] = job
    changed = [k for k, v in fields.items() if getattr(a, k) != v]
    for k, v in fields.items():
        setattr(a, k, v)
    if changed:
        if {"email", "phone"} & set(changed):
            a.duplicate_of = find_duplicate(a.email, a.phone, exclude_id=a.pk)
            changed.append("duplicate_of")
        a.save()
        by = common.hr_name(request)
        activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "edited", "Profile edited", actor_type="hr", actor_name=by,
                     detail=", ".join(changed))  # fmt: skip
    return a


# ─────────────────────────── the stage ───────────────────────────


def set_stage(a, stage: str, *, by: str, reason: str = "", actor_type: str = "hr") -> bool:
    """Move the applicant (stage history, the old status kept in step, the timeline). False when it already is."""
    old = _stage(a)
    if old == stage:
        return False
    t = common.now()
    a.stage = stage
    a.stage_changed_at = t
    a.stage_history = [*(a.stage_history or []), {"stage": stage, "at": t.isoformat(), "by": by, "reason": reason}]
    if stage in C.LEGACY_STATUS:
        a.status = C.LEGACY_STATUS[stage]
    if stage == "rejected":
        a.rejected_reason = reason
    a.save(update_fields=["stage", "stage_changed_at", "stage_history", "status", "rejected_reason", "updated_at"])
    activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "stage_changed",
                 f"{C.STAGE_LABEL.get(old, old)} -> {C.STAGE_LABEL.get(stage, stage)}", actor_type=actor_type,
                 actor_name=by if actor_type != "system" else "", detail=reason, data={"from": old, "to": stage})  # fmt: skip
    if stage == "hired":
        from . import integration

        integration.applicant_hired(a, by)
    return True


def move(a, data, request, *, by=None):
    """POST /stage {stage, reason, sendEmail}: a rejection needs the reason (+ the regret email when sendEmail); selected /
    rejected need the approval right interview_result (as the old Interviews page); hired is final; an applicant with an
    onboarding still running becomes hired only when Staff Onboarding inserts them."""
    stage = common.choice(data, "stage", C.STAGE_KEYS, label="Stage")
    reason = str(data.get("reason") or "").strip()
    if len(reason) > approval.REJECT_REMARK_MAX:
        raise HrAutomationError(f"The reason must be at most {approval.REJECT_REMARK_MAX} characters.", "reason",
                                field="reason")  # fmt: skip
    current = _stage(a)
    if current == stage:
        return a, None
    if current == "hired":
        raise HrAutomationError("A hired applicant's stage is final.", "hired_final", 409)
    if stage == "rejected" and len(reason) < approval.REJECT_REMARK_MIN:
        raise HrAutomationError(approval.REJECT_REMARK_MESSAGE, approval.REJECT_REMARK_CODE, field="reason")
    if stage == "hired" and a.onboarding_candidate_id and a.onboarding_candidate.status != "inserted":
        raise HrAutomationError(
            f"{a.name} is being onboarded ({a.onboarding_candidate.ref_no}): they become hired when Staff Onboarding "
            "inserts them into the HRMS.",
            "onboarding_pending",
            409,
        )
    if stage in ("selected", "rejected") and request is not None:
        refused = hr_access.approval_refusal(request, "interview_result")
        if refused is not None:
            raise HrAutomationError(refused.data["error"], "approval_not_permitted", 403, kind="interview_result")
    by = by or common.hr_name(request)
    set_stage(a, stage, by=by, reason=reason)
    email = None
    if stage == "rejected" and data.get("sendEmail") not in (None, "", False, "false", "0", 0):
        email = send_rejection(a, request)
    if request is not None:
        log_action(request, "update", "recruitment", record_id=a.pk,
                   description=f"Applicant {a.ref_no or a.pk} {a.name}: {C.STAGE_LABEL.get(current)} -> "
                   f"{C.STAGE_LABEL.get(stage)}")  # fmt: skip
    return a, email


def legacy_status_changed(a, new_status: str, by: str) -> None:
    """The old Interviews page changed `status` (PATCH /api/applicants/<id>/status): the stage follows."""
    stage = C.STAGE_FROM_LEGACY.get(new_status)
    if not stage or _stage(a) == stage or _stage(a) == "hired":
        return
    if C.LEGACY_STATUS.get(_stage(a)) == new_status:
        return  # already a stage of that status (offered is "selected")
    set_stage(a, stage, by=by, reason="Changed on the Interviews page")


def send_rejection(a, request=None):
    """The regret email (catalog type recruitment_application_rejected). Returns {status, logId, error}."""
    ps = mail.smtp_account(request)
    log = email_service.send_email(
        "recruitment_application_rejected",
        to_email=a.email,
        params={
            "candidate_name": a.name,
            "job_title": a.job.title if a.job_id else "",
            "application_ref": a.ref_no or "",
        },
        ps=ps,
        recipient_name=a.name,
        related_module=C.MODULE,
        ref_type=C.REF_APPLICANT,
        ref_id=a.pk,
        sent_by_id=mail.hr_user_id(request),
    )
    ok = log is not None and log.status == email_service.EMAIL_SENT
    activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "email_sent" if ok else "email_failed",
                 ("Regret email sent to " if ok else "Regret email not sent to ") + (a.email or ""),
                 actor_type="hr" if request is not None else "system", actor_name=common.hr_name(request),
                 detail="" if ok else (log.error_message if log is not None else ""),
                 data={"logId": log.pk if log is not None else None})  # fmt: skip
    return {
        "status": log.status if log is not None else "blocked",
        "logId": log.pk if log is not None else None,
        "error": (log.error_message or None) if log is not None and not ok else None,
    }


# ─────────────────────────── bulk ───────────────────────────


def bulk(data, request) -> dict:
    """{ids, action: stage | reject | screen, stage?, reason?, sendEmail?} -> {done, skipped: [{id, reason}], emails}."""
    ids = data.get("ids")
    if not isinstance(ids, list) or not ids:
        raise HrAutomationError("Choose the applicants.", "ids", field="ids")
    if len(ids) > 200:
        raise HrAutomationError("At most 200 applicants at once.", "ids", field="ids")
    action = common.choice(data, "action", ("stage", "reject", "screen"), label="Action")
    found = {a.pk: a for a in scoped(request).filter(pk__in=[common.to_id(i) for i in ids if common.to_id(i)])}
    done, skipped, emails = 0, [], {"sent": 0, "failed": 0}
    for raw in ids:
        pk = common.to_id(raw)
        a = found.get(pk)
        if a is None:
            skipped.append({"id": pk, "reason": "Not found"})
            continue
        try:
            if action == "screen":
                if screen(a, by=common.hr_name(request)) is None:
                    skipped.append({"id": pk, "reason": "No resume text to screen"})
                    continue
            else:
                body = {
                    "stage": "rejected" if action == "reject" else data.get("stage"),
                    "reason": data.get("reason"),
                    "sendEmail": data.get("sendEmail"),
                }
                _a, email = move(a, body, request)
                if email is not None:
                    emails["sent" if email["status"] == "sent" else "failed"] += 1
            done += 1
        except HrAutomationError as exc:
            if exc.status == 403 or exc.code in ("stage", approval.REJECT_REMARK_CODE):
                raise  # the same for every row: refuse the whole request
            skipped.append({"id": pk, "reason": exc.message})
    return {"done": done, "skipped": skipped, "emails": emails}


# ─────────────────────────── Start onboarding ───────────────────────────

ONBOARDING_SOURCE = {
    "careers": ("other", "Careers page"),
    "naukri": ("naukri", ""),
    "indeed": ("indeed", ""),
    "linkedin": ("linkedin", ""),
    "referral": ("referral", ""),
    "walk_in": ("walk_in", ""),
    "consultant": ("consultant", ""),
    "other": ("other", ""),
}


def start_onboarding(a, data, request):
    """Staff only: Staff Onboarding's own registration (onboarding.services.register) prefilled from the applicant and the
    opening; the candidate carries the applicant and the opening's hiring requirement. The applicant becomes "offered".
    Every refusal of the registration (code taken, duplicate ...) is passed on."""
    from ..onboarding import services as onboarding

    job = a.job
    if (job.employment_type or "staff") != "staff":
        raise HrAutomationError("Staff Onboarding is for staff openings only.", "not_staff", 400)
    if not common.can(request, "recruitment.onboarding.candidates"):
        raise HrAutomationError("Your role may not register onboarding candidates.", "onboarding_not_permitted", 403)
    if a.onboarding_candidate_id and a.onboarding_candidate.status not in _onboarding_closed():
        raise HrAutomationError(
            f"{a.name} is already being onboarded ({a.onboarding_candidate.ref_no}).", "already_started", 409,
            candidateId=a.onboarding_candidate_id, refNo=a.onboarding_candidate.ref_no,
        )  # fmt: skip
    if _stage(a) in C.CLOSED_STAGES:
        raise HrAutomationError(f"This applicant is {C.STAGE_LABEL[_stage(a)].lower()}.", "closed", 409)
    parts = (a.name or "").split()
    source, detail = ONBOARDING_SOURCE.get(a.source or "other", ("other", ""))
    if a.source == "referral" and a.referred_by:
        detail = f"Referred by {a.referred_by}"
    payload = {
        "firstName": data.get("firstName") or (parts[0] if parts else a.name),
        "lastName": data.get("lastName") if "lastName" in data else " ".join(parts[1:]),
        "email": data.get("email") or a.email,
        "phone": data.get("phone") or a.phone,
        "proposedEmployeeCode": data.get("proposedEmployeeCode"),
        "branchId": data.get("branchId") or job.branch_id or (job.department.branch_id if job.department_id else None),
        "departmentId": data.get("departmentId") or job.department_id,
        "designationId": data.get("designationId") or job.designation_id,
        "recruitmentSource": source,
        "sourceDetail": (data.get("sourceDetail") or detail or f"Applicant {a.ref_no}")[:200],
        "experienceType": data.get("experienceType")
        or ("experienced" if a.experience_years and a.experience_years > 0 else "fresher"),
        "expectedJoiningDate": data.get("expectedJoiningDate"),
        "notes": data.get("notes") or "",
        "applicantId": a.pk,
        "requisitionId": job.requisition_id,
    }
    for key in ("submissionDays", "language", "documents"):
        if key in data:
            payload[key] = data[key]
    c = onboarding.register(payload, request)
    by = common.hr_name(request)
    a.onboarding_candidate = c
    a.save(update_fields=["onboarding_candidate", "updated_at"])
    if _stage(a) not in ("offered",):
        set_stage(a, "offered", by=by, reason=f"Onboarding started ({c.ref_no})")
    activity.log(C.MODULE, C.REF_APPLICANT, a.pk, "onboarding_started", f"Staff Onboarding started ({c.ref_no})",
                 actor_type="hr", actor_name=by, data={"candidateId": c.pk})  # fmt: skip
    return c


# ─────────────────────────── retention ───────────────────────────


def purge_old_resumes(now=None) -> dict:
    """Settings' applicant_retention_days: the resume (file and text) of a rejected / withdrawn applicant goes that many
    days after the decision (the row, its profile and its screening result stay)."""
    from datetime import timedelta

    from ..models import Applicant

    days = int(config.get().applicant_retention_days or 180)
    cutoff = (now or common.now()) - timedelta(days=days)
    qs = Applicant.objects.filter(stage__in=("rejected", "withdrawn"), stage_changed_at__lt=cutoff).exclude(resume="")
    purged = 0
    for a in qs.iterator():
        a.resume.delete(save=False)
        a.resume = ""
        a.resume_text = ""  # the text is the resume too
        a.resume_purged_at = common.now()
        a.save(update_fields=["resume", "resume_text", "resume_purged_at", "updated_at"])
        purged += 1
    return {"purged": purged, "cutoff": cutoff.isoformat()}
