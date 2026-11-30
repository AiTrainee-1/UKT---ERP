"""The emails of Staff Onboarding, all through the HR Automation queue (hr_automation/queue.py).

Each event plans its jobs (unique event keys, so nothing is ever sent twice); the queue's handler for module "onboarding"
(handle) is asked just before each one goes: it skips an email whose stage is already done (a reminder after the form
was submitted, an acknowledgement reminder once everything is accepted ...), marks the candidate overdue when the
overdue check fires, and fills the values fresh (the candidate's current details, the current portal link). The
"onboarding_candidate" {{variables}} provider (letters, Compose) is the same function.

    plan_registration    invitation now, reminder at +first_reminder_hours, deadline reminder at the deadline's end -
                         final_reminder_hours_before, the overdue check at the deadline's end, the joining reminder
    plan_submission      the three submission jobs again (deadline changed, new link, reopened)
    plan_joining         joining date - N days at 09:00 (India time)
    on_submitted         candidate confirmation + HR review (or resubmission) notice
    plan_correction      correction email now + reminder + the correction deadline's overdue check
    on_letters           the letters email (PDFs attached) + acknowledgement reminder
    on_ready             HR's "ready for final approval" notice
    on_inserted          every waiting job cancelled; the welcome email (with letters after insert attached)
    cancel_all           cancel / did not join

HR recipients: Settings -> Automation's "HR notification emails" (HrAutomationSettings.hr_notify_emails), else the
onboarding HR contact email, else Settings -> HR Contact's email; with none, an HR notice is not planned (activity line).
"""

from __future__ import annotations

import logging
from datetime import datetime, time, timedelta

from django.utils import timezone

from ..clock import FACTORY_TZ, ist_today
from ..hr_automation import activity, portal, queue, variables
from ..hr_automation.mail import parse_addresses
from . import constants as C
from . import crypto, records

logger = logging.getLogger(__name__)

HR_TYPES = ("onboarding_overdue_hr", "onboarding_review_hr", "onboarding_resubmitted_hr", "onboarding_approval_hr")
LINK_TYPES = (
    "onboarding_invitation",
    "onboarding_reminder",
    "onboarding_deadline_reminder",
    "onboarding_submitted",
    "onboarding_correction",
    "onboarding_correction_reminder",
    "onboarding_letters",
    "onboarding_ack_reminder",
)


def now():
    return timezone.now()


def day_end(d) -> datetime:
    """The end of an India day (the next midnight)."""
    return datetime.combine(d + timedelta(days=1), time.min, tzinfo=FACTORY_TZ)


def at_time(d, hour=9, minute=0) -> datetime:
    return datetime.combine(d, time(hour, minute), tzinfo=FACTORY_TZ)


def fmt(d) -> str:
    from ..document_pdf import fmt_date

    return fmt_date(d, "")


def hr_recipients() -> list[str]:
    from ..models import HrAutomationSettings, PayrollSettings

    good = [a for a in parse_addresses(HrAutomationSettings.get().hr_notify_emails) if records.valid_email(a)]
    if good:
        return good
    for address in (records.settings_row().hr_contact_email, PayrollSettings.get().hr_contact_email):
        if records.valid_email(address):
            return [str(address).strip()]
    return []


# ─────────────────────────── the portal link ───────────────────────────


def portal_url(c) -> str:
    return crypto.decrypt(c.portal_link_enc) or ""


def origin_of(c) -> str:
    url = portal_url(c)
    route = portal.ROUTES[C.PORTAL_PURPOSE]
    return url.split(route + "/", 1)[0] if route + "/" in url else ""


def active_link(c):
    from ..models import PortalLink

    return (
        PortalLink.objects.filter(
            purpose=C.PORTAL_PURPOSE, ref_type=C.REF_TYPE, ref_id=c.pk, revoked_at__isnull=True, expires_at__gt=now()
        )
        .order_by("-created_at", "-id")
        .first()
    )


def link_days(c) -> int:
    """At least Settings -> Automation's link lifetime, and long enough to outlast the submission deadline."""
    from ..models import HrAutomationSettings

    days = int(HrAutomationSettings.get().portal_link_days or 7)
    if c.submission_deadline:
        days = max(days, (c.submission_deadline - ist_today()).days + 3)
    lo, hi = portal.LINK_DAYS
    return max(lo, min(hi, days))


def issue_link(c, *, by: str, origin: str):
    """A fresh portal link (older ones and their sessions revoked); its address kept encrypted on the candidate."""
    link, token = portal.issue_link(C.PORTAL_PURPOSE, C.REF_TYPE, c.pk, c.email, created_by=by, days=link_days(c))
    url = f"{origin}{portal.ROUTES[C.PORTAL_PURPOSE]}/{token}"
    c.portal_link_enc = crypto.encrypt(url)
    c.save(update_fields=["portal_link_enc", "updated_at"])
    return link


def ensure_link(c, *, min_days: int = 2) -> str:
    """The candidate's working portal address: a new link when there is none or it ends within `min_days` (a later stage
    - corrections, letters - may come after the first link's lifetime)."""
    link = active_link(c)
    if link is not None and link.expires_at > now() + timedelta(days=min_days) and c.portal_link_enc:
        return portal_url(c)
    issue_link(c, by="", origin=origin_of(c))
    return portal_url(c)


# ─────────────────────────── the values ({{variables}}) ───────────────────────────


def _bullets(lines) -> str:
    return "\n".join(f"• {line}" for line in lines if line)


def _rupee(amount) -> str:
    from ..document_pdf import rupee

    return rupee(amount) if amount not in (None, "") else ""


BREAKUP_VARS = {
    "basic": "salary_basic",
    "da": "salary_da",
    "retainingAllowance": "salary_retention",
    "otherAllowance": "salary_other",
    "petrolAllowance": "salary_petrol",
    "hra": "salary_rha",
    "specialAllowance": "salary_special",
    "ca": "salary_ca",
}


def hr_contact() -> dict:
    from ..models import PayrollSettings

    s = records.settings_row()
    ps = PayrollSettings.get()
    if (s.hr_contact_name or s.hr_contact_phone or s.hr_contact_email).strip():
        return {"name": s.hr_contact_name, "phone": s.hr_contact_phone, "email": s.hr_contact_email}
    return {"name": ps.hr_contact_name or "", "phone": ps.hr_contact_phone or "", "email": ps.hr_contact_email or ""}


def hr_contact_text() -> str:
    contact = hr_contact()
    return ", ".join(v.strip() for v in (contact["name"], contact["phone"], contact["email"]) if (v or "").strip())


def candidate_values(c, *, with_link: bool = True) -> dict[str, str]:
    """Every {{variable}} of a candidate (the email catalog's onboarding types, the onboarding letters, Compose)."""
    from ..unit_labels import unit_label

    s = records.settings_row()
    employment = records.one(c, "employment")
    branch = c.branch if c.branch_id else None
    joining = employment.actual_joining_date if employment and employment.actual_joining_date else None
    manager = employment.reporting_manager if employment and employment.reporting_manager_id else None
    if manager is None:
        hod = records.department_hod(c.department_id)
        manager = hod.employee if hod else None
    docs = [d for d in records.current_documents(c) if records.applicable(d)]
    missing, _total = records.completion(c)
    corr = records.open_correction(c) or c.corrections.order_by("-requested_at", "-id").first()
    letters = records.active_letters(c)
    shift = employment.shift if employment and employment.shift_id else None
    salary = employment.salary_amount if employment else None
    name = records.full_name(c)
    values = {
        "candidate_name": name,
        "employee_name": name,
        "first_name": c.first_name or "",
        "onboarding_id": c.ref_no,
        "employee_code": (employment.employee_code if employment and employment.employee_code else "")
        or c.proposed_employee_code,
        "designation": c.designation.title if c.designation_id and c.designation else "",
        "department": c.department.name if c.department_id and c.department else "",
        "unit": (unit_label(branch) or "") if branch else "",
        "branch": branch.name if branch else "",
        "email": c.email or "",
        "phone": c.phone or "",
        "expected_joining_date": fmt(c.expected_joining_date),
        "joining_date": fmt(joining or c.expected_joining_date),
        "submission_deadline": fmt(c.submission_deadline),
        "required_documents": _bullets(
            f"{d.label}{'' if d.requirement == 'mandatory' else ' (optional)'}" for d in docs
        ),
        "pending_items": _bullets(m["label"] for m in missing),
        "correction_items": _bullets(
            f"{i.get('label')}: {i.get('reason')}" if i.get("reason") else i.get("label")
            for i in (corr.items if corr else [])
        ),
        "correction_deadline": fmt(corr.deadline) if corr else "",
        "correction_message": (corr.message or "") if corr else "",
        "reporting_time": s.reporting_time or "",
        "reporting_location": s.reporting_location or (branch.address or branch.name if branch else ""),
        "hr_contact": hr_contact_text(),
        "candidate_link": f"{origin_of(c)}/hr/recruitment/onboarding/candidates/{c.pk}",
        "reporting_manager": f"{manager.first_name} {manager.last_name}".strip() if manager else "",
        "fixed_salary": _rupee(salary) if salary else "",
        "gross_salary": _rupee(salary) if salary else "",
        "annual_ctc": _rupee(salary * 12) if salary else "",
        "probation_period": f"{employment.probation_months} months"
        if employment and employment.probation_months
        else "",
        "work_location": (branch.name + (f", {branch.address}" if branch.address else "")) if branch else "",
        "working_hours": f"{shift.start_time.strftime('%I:%M %p')} to {shift.end_time.strftime('%I:%M %p')}"
        if shift
        else "",
        "offer_valid_until": fmt(c.expected_joining_date),
        "letters_list": _bullets(f"{x.title} ({x.ref_no})" for x in letters),
        "pending_acknowledgements": _bullets(
            f"{x.title} ({x.ref_no})" for x in letters if x.requires_ack and x.ack_status != "accepted"
        ),
        "deadline": fmt(c.submission_deadline),
    }
    breakup = (employment.salary_breakup if employment else None) or {}
    for key, var in BREAKUP_VARS.items():
        values[var] = _rupee(breakup.get(key)) if breakup.get(key) not in (None, "") else ""
    if with_link:
        values["portal_link"] = portal_url(c)
    return values


def provider(ref_id) -> dict[str, str]:
    from ..models import OnboardingCandidate

    c = OnboardingCandidate.objects.select_related("branch", "department", "designation").filter(pk=ref_id).first()
    return candidate_values(c) if c else {}


CATALOG = [
    *variables.EMPLOYEE_CATALOG,
    *variables.ONBOARDING_CATALOG,
    ("candidate_name", "Candidate name", "Arun Kumar"),
    ("onboarding_id", "Onboarding ID", "ONB-2026-0012"),
    ("expected_joining_date", "Expected joining date", "01 December 2026"),
    ("submission_deadline", "Submission deadline", "30 November 2026"),
    ("portal_link", "Onboarding portal link", "https://hrms.example/onboarding/…"),
    ("required_documents", "Required documents (list)", "• Passport-size photograph\n• Identity proof"),
    ("pending_items", "Pending items (list)", "• Bank details"),
    ("correction_items", "Correction items (list)", "• Bank passbook: the photo is not clear"),
    ("correction_deadline", "Correction deadline", "02 December 2026"),
    ("reporting_time", "Reporting time", "09:00 AM"),
    ("reporting_location", "Reporting location", "Head Office, 12 Mill Road, Tirupur"),
    ("candidate_link", "The candidate's HRMS page (for HR)", "https://hrms.example/hr/recruitment/onboarding/…"),
    ("letters_list", "Issued letters (list)", "• Offer letter (UKT/HR/OFR/2026/0001)"),
    ("pending_acknowledgements", "Letters waiting for acceptance (list)", "• Policy handbook (UKT/HR/POL/2026/0001)"),
]


# ─────────────────────────── planning ───────────────────────────


def _key(c, suffix: str) -> str:
    return f"onboarding:{c.pk}:{suffix}"


def _bump(c) -> int:
    c.automation_seq = (c.automation_seq or 0) + 1
    c.save(update_fields=["automation_seq", "updated_at"])
    return c.automation_seq


def _schedule(c, stage, suffix, email_type, *, due, params=None, attachments=None, created_by="system"):
    """One queue job for the candidate (or HR). With no address to send to, nothing is planned (an activity line says
    so). Stored params are the values of the moment (the handler fills them again when the email goes)."""
    hr = email_type in HR_TYPES
    to = hr_recipients() if hr else [c.email]
    if not to:
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            c.pk,
            "email_not_planned",
            f"No HR address for: {email_type}",
            detail="Add the HR notification emails in Recruitment -> Settings -> Automation.",
        )
        return None
    stored = variables.without_salary(candidate_values(c, with_link=False))  # no salary figure kept in the queue
    stored.update(params or {})
    stored["candidateId"] = c.pk
    try:
        return queue.schedule(
            C.MODULE,
            C.REF_TYPE,
            c.pk,
            stage,
            _key(c, suffix),
            email_type,
            to,
            due_at=max(due, now()) if due else now(),
            params=stored,
            attachments=attachments,
            recipient_name="HR" if hr else records.full_name(c),
            created_by=created_by or "system",
        )
    except Exception:  # a bad address stored on the candidate never breaks the HR step that planned the email
        logger.exception("Could not plan %s for onboarding candidate %s", email_type, c.pk)
        return None


def plan_registration(c, link, *, by: str = "") -> None:
    s = records.settings_row()
    if not s.enabled:
        return
    _schedule(c, "invitation", f"invitation:L{link.pk}", "onboarding_invitation", due=now(), params={"linkId": link.pk},
              created_by=by)  # fmt: skip
    plan_submission(c)
    plan_joining(c)


def plan_submission(c) -> None:
    """The reminder, the deadline reminder and the overdue check of the current deadline (the waiting ones of an earlier
    plan are cancelled first)."""
    queue.cancel(C.MODULE, C.REF_TYPE, c.pk, "submission", "Planned again")
    s = records.settings_row()
    if not s.enabled or c.status not in C.PRE_SUBMIT or not c.submission_deadline:
        return
    seq = _bump(c)
    end = day_end(c.submission_deadline)
    t = now()
    final_due = end - timedelta(hours=max(0, s.final_reminder_hours_before or 0))
    first_due = (c.invited_at or c.created_at or t) + timedelta(hours=max(1, s.first_reminder_hours or 24))
    if t < first_due < final_due:
        _schedule(c, "submission", f"submission:{seq}:reminder", "onboarding_reminder", due=first_due)
    if final_due > t:
        _schedule(c, "submission", f"submission:{seq}:deadline_reminder", "onboarding_deadline_reminder", due=final_due)
    if end > t:
        _schedule(c, "submission", f"submission:{seq}:overdue", "onboarding_overdue_hr", due=end,
                  params={"kind": "submission"})  # fmt: skip


def plan_joining(c) -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, c.pk, "joining", "Planned again")
    s = records.settings_row()
    if not s.enabled or not c.expected_joining_date or c.joined_at or c.status in C.CLOSED:
        return
    if c.expected_joining_date <= ist_today():
        return
    due = at_time(c.expected_joining_date - timedelta(days=max(0, s.joining_reminder_days_before or 0)))
    seq = _bump(c)
    _schedule(c, "joining", f"joining:{seq}:reminder", "onboarding_joining_reminder", due=max(due, now()))


def on_submitted(c, *, resubmitted: bool, correction=None) -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, c.pk, "submission", "Form submitted")
    if resubmitted:
        queue.cancel(C.MODULE, C.REF_TYPE, c.pk, "correction", "Corrections resubmitted")
    if not records.settings_row().enabled:
        return
    n = c.submission_count
    _schedule(c, "review", f"submitted:{n}", "onboarding_submitted", due=now())
    if resubmitted:
        _schedule(c, "review", f"review:{n}", "onboarding_resubmitted_hr", due=now(),
                  params={"correctionId": correction.pk if correction else None})  # fmt: skip
    else:
        _schedule(c, "review", f"review:{n}", "onboarding_review_hr", due=now())


def plan_correction(c, correction, *, by: str = "") -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, c.pk, "correction", "A new correction request")
    s = records.settings_row()
    if not s.enabled:
        return
    params = {"correctionId": correction.pk}
    _schedule(c, "correction", f"correction:{correction.pk}", "onboarding_correction", due=now(), params=params,
              created_by=by)  # fmt: skip
    end = day_end(correction.deadline) if correction.deadline else None
    reminder = now() + timedelta(hours=max(1, s.correction_reminder_hours or 24))
    if end is None or reminder < end:
        _schedule(c, "correction", f"correction:{correction.pk}:reminder", "onboarding_correction_reminder",
                  due=reminder, params=params)  # fmt: skip
    if end is not None:
        _schedule(c, "correction", f"correction:{correction.pk}:overdue", "onboarding_overdue_hr", due=end,
                  params={**params, "kind": "correction"})  # fmt: skip


def on_letters(c, letters, *, by: str = "") -> None:
    if not letters:
        return
    ids = sorted(x.pk for x in letters)
    batch = f"{ids[0]}-{ids[-1]}"
    _schedule(c, "letters", f"letters:{batch}", "onboarding_letters", due=now(), attachments={"letterIds": ids},
              params={"letterIds": ids}, created_by=by)  # fmt: skip
    if any(x.requires_ack for x in letters):
        hours = max(1, records.settings_row().ack_reminder_hours or 24)
        _schedule(c, "ack", f"ack:{batch}", "onboarding_ack_reminder", due=now() + timedelta(hours=hours))


def on_ready(c) -> None:
    n = sum(1 for e in c.stage_history or [] if e.get("status") == "ready_for_approval")
    _schedule(c, "approval", f"approval:{n}", "onboarding_approval_hr", due=now())


def on_inserted(c, letter_ids=(), *, by: str = "") -> None:
    queue.cancel(C.MODULE, C.REF_TYPE, c.pk, None, "Inserted into HRMS")
    ids = sorted(int(i) for i in letter_ids or [])
    _schedule(c, "welcome", "welcome", "onboarding_welcome", due=now(),
              attachments={"letterIds": ids} if ids else None, created_by=by)  # fmt: skip


def cancel_all(c, reason: str) -> int:
    return queue.cancel(C.MODULE, C.REF_TYPE, c.pk, None, reason)


# ─────────────────────────── the queue handler ───────────────────────────


def _skip(reason: str):
    return queue.Decision(send=False, reason=reason)


def _stage_done(c, job) -> str | None:
    """Why this email is no longer needed (None = send it)."""
    from ..models import OnboardingCorrection, PortalLink

    t = job.email_type
    params = job.params or {}
    if c.status in C.CANCELLED:
        return "The onboarding was cancelled."
    if c.status == "inserted" and t != "onboarding_welcome":
        return "The candidate is already inserted into the HRMS."
    if t == "onboarding_invitation":
        link = PortalLink.objects.filter(pk=params.get("linkId")).first()
        if link is not None and link.revoked_at is not None:
            return "A newer link was sent."
    if t in ("onboarding_reminder", "onboarding_deadline_reminder") and c.status not in C.PRE_SUBMIT:
        return "The form was already submitted."
    if t in ("onboarding_correction", "onboarding_correction_reminder") or (
        t == "onboarding_overdue_hr" and params.get("kind") == "correction"
    ):
        corr = OnboardingCorrection.objects.filter(pk=params.get("correctionId")).first()
        if corr is None or corr.resolved_at is not None or c.status != "correction_required":
            return "The corrections were already resubmitted."
    if t == "onboarding_overdue_hr" and params.get("kind") != "correction" and c.status not in C.PRE_SUBMIT:
        return "The form was submitted in time."
    if t == "onboarding_ack_reminder":
        if not any(x.requires_ack and x.ack_status == "pending" for x in records.active_letters(c)):
            return "Every document was already answered."
    if t == "onboarding_joining_reminder" and c.joined_at:
        return "Joining is already confirmed."
    if t == "onboarding_approval_hr" and c.status != "ready_for_approval":
        return "The candidate is no longer waiting for the final approval."
    if t == "onboarding_letters":
        from ..models import IssuedLetter

        ids = [int(i) for i in (job.attachments or {}).get("letterIds") or [] if str(i).isdigit()]
        if (
            ids
            and not IssuedLetter.objects.filter(
                pk__in=ids, revoked_at__isnull=True, superseded_by__isnull=True
            ).exists()
        ):
            return "The letters were revoked or replaced by newer versions."
    return None


def handle(job):
    """The queue's question for every due onboarding email: send it (with fresh values) or skip it."""
    from ..models import OnboardingCandidate, OnboardingCorrection

    if job.ref_type != C.REF_TYPE:
        return None  # not a candidate's email (another record of the module): sent as stored
    c = OnboardingCandidate.objects.select_related("branch", "department", "designation").filter(pk=job.ref_id).first()
    if c is None:
        return _skip("The onboarding candidate no longer exists.")
    reason = _stage_done(c, job)
    if reason:
        return _skip(reason)
    params = job.params or {}
    t = job.email_type
    if t == "onboarding_overdue_hr":
        mark_overdue(c, params)
    if t in LINK_TYPES and t != "onboarding_invitation":
        try:
            ensure_link(c)
        except Exception:
            logger.exception("Could not renew the portal link of onboarding candidate %s", c.pk)
    values = candidate_values(c)
    if params.get("correctionId"):
        corr = OnboardingCorrection.objects.filter(pk=params["correctionId"]).first()
        if corr is not None:
            values["correction_items"] = _bullets(
                f"{i.get('label')}: {i.get('reason')}" if i.get("reason") else i.get("label") for i in corr.items or []
            )
            values["correction_deadline"] = fmt(corr.deadline)
            values["correction_message"] = corr.message or ""
            if params.get("kind") == "correction":
                values["deadline"] = fmt(corr.deadline)
    if params.get("letterIds"):
        from ..models import IssuedLetter

        sent = IssuedLetter.objects.filter(
            pk__in=params["letterIds"], revoked_at__isnull=True, superseded_by__isnull=True
        ).order_by("id")
        values["letters_list"] = _bullets(f"{x.title} ({x.ref_no})" for x in sent)
    to = hr_recipients() if t in HR_TYPES else [c.email]
    return queue.Decision(params=values, to=to)


def mark_overdue(c, params) -> None:
    from ..models import OnboardingCandidate

    if c.overdue:
        return
    OnboardingCandidate.objects.filter(pk=c.pk).update(overdue=True, updated_at=now())
    c.overdue = True
    what = "corrections" if params.get("kind") == "correction" else "submission"
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "overdue", f"Overdue: the {what} deadline passed", actor_type="system")


def after_send(job, log) -> None:
    """A sent email moves the candidate on: the invitation -> Invitation sent; the correction email is linked to its
    request."""
    from ..models import OnboardingCandidate, OnboardingCorrection

    if job.ref_type != C.REF_TYPE:
        return
    if job.email_type == "onboarding_invitation":
        from . import services

        c = OnboardingCandidate.objects.filter(pk=job.ref_id).first()
        if c is None:
            return
        OnboardingCandidate.objects.filter(pk=c.pk).update(invited_at=log.created_at or now())
        c.invited_at = log.created_at or now()
        if c.status == "registered":
            services.set_status(c, "invitation_sent", by="System")
    elif job.email_type == "onboarding_correction":
        corr_id = (job.params or {}).get("correctionId")
        if corr_id:
            OnboardingCorrection.objects.filter(pk=corr_id, email_log__isnull=True).update(email_log=log)


# ─────────────────────────── registration with the engine ───────────────────────────


def _otp_policy() -> bool:
    return bool(records.settings_row().require_otp)


def register() -> None:
    """Hook Staff Onboarding into the engine (idempotent; done at import and from apps.ready)."""
    queue.register_handler(C.MODULE, handle)
    queue.register_after_send(C.MODULE, after_send)
    variables.register(variables.ANY, C.REF_TYPE, provider)
    variables.register_catalog(variables.ANY, CATALOG, ref_type=C.REF_TYPE)
    portal.register_otp_policy(C.PORTAL_PURPOSE, _otp_policy)


register()
