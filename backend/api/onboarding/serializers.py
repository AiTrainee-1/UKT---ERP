"""The JSON of the HR pages (api-database-reference.md "Staff Onboarding" has every shape)."""

from __future__ import annotations

from django.db.models import Q

from .. import salary_split
from ..hr_automation import activity, letters, queue
from ..unit_labels import unit_label
from . import constants as C
from . import crypto, records
from .portal_service import education_json, experience_json, personal_json

iso = records.iso


def _person(emp) -> dict | None:
    if emp is None:
        return None
    return {"id": emp.pk, "code": emp.employee_code, "name": f"{emp.first_name} {emp.last_name}".strip()}


def _branch(b) -> dict | None:
    return {"id": b.pk, "name": b.name, "unit": unit_label(b)} if b else None


def next_job(c):
    from ..models import AutomationJob as J

    return (
        J.objects.filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk, status=J.STATUS_SCHEDULED)
        .order_by("due_at", "id")
        .first()
    )


PENDING_ACTION = {
    "registered": "Invitation waiting to be sent",
    "invitation_sent": "Waiting for the candidate to open the portal",
    "portal_accessed": "Waiting for the candidate's details",
    "in_progress": "Candidate is filling the form",
    "submitted": "Verify the submitted details",
    "under_verification": "Finish the verification",
    "correction_required": "Waiting for the candidate's corrections",
    "resubmitted": "Verify the corrections",
    "verified": "Issue the company letters",
    "letters_issued": "Issue the remaining letters",
    "acknowledgement_pending": "Waiting for the candidate's acknowledgement",
    "ready_to_join": "Confirm the joining",
    "joined": "Complete the employment configuration",
    "ready_for_approval": "Approve and insert into HRMS",
    "inserted": "",
    "cancelled": "",
    "did_not_join": "",
}


def candidate_row(c, *, light: bool = False) -> dict:
    job = next_job(c)
    row = {
        "id": c.pk,
        "refNo": c.ref_no,
        "firstName": c.first_name,
        "lastName": c.last_name,
        "name": records.full_name(c),
        "email": c.email,
        "phone": c.phone,
        "proposedEmployeeCode": c.proposed_employee_code,
        "branch": _branch(c.branch if c.branch_id else None),
        "department": {"id": c.department_id, "name": c.department.name} if c.department_id else None,
        "designation": {"id": c.designation_id, "title": c.designation.title} if c.designation_id else None,
        "recruitmentSource": c.recruitment_source,
        "sourceDetail": c.source_detail,
        "experienceType": c.experience_type,
        "expectedJoiningDate": iso(c.expected_joining_date),
        "submissionDeadline": iso(c.submission_deadline),
        "status": c.status,
        "statusLabel": C.STATUS_LABEL.get(c.status, c.status),
        "statusOwner": C.STATUS_OWNER.get(c.status, ""),
        "statusChangedAt": iso(c.status_changed_at),
        "daysInStage": records.days_in_stage(c),
        "overdue": c.overdue,
        "pendingAction": PENDING_ACTION.get(c.status, ""),
        "createdAt": iso(c.created_at),
        "createdBy": c.created_by,
        "invitedAt": iso(c.invited_at),
        "firstOpenedAt": iso(c.first_opened_at),
        "submittedAt": iso(c.submitted_at),
        "verifiedAt": iso(c.verified_at),
        "joinedAt": iso(c.joined_at),
        "insertedAt": iso(c.inserted_at),
        "insertedBy": c.inserted_by or None,
        "employeeId": c.employee_id,
        "cancelledAt": iso(c.cancelled_at),
        "cancelledBy": c.cancelled_by or None,
        "cancelReason": c.cancel_reason or None,
        "rejoining": c.former_employee_id is not None,
        # Recruitment & Workforce (2026-11-30, additive): the applicant and the hiring requirement this joiner came from
        "applicantId": c.applicant_id,
        "requisitionId": c.requisition_id,
        "nextEmail": {
            "id": job.pk,
            "emailType": job.email_type,
            "label": queue.email_catalog.label(job.email_type),
            "dueAt": iso(job.due_at),
        }
        if job
        else None,  # fmt: skip
    }
    if not light:
        row["progress"] = records.progress(c)
    return row


def section_json(c, s) -> dict:
    return {
        "key": s.key,
        "label": C.SECTION_LABEL.get(s.key, s.key),
        "status": s.status,
        "remark": s.remark,
        "reviewedBy": s.reviewed_by or None,
        "reviewedAt": iso(s.reviewed_at),
        "locked": s.locked,
        "applicable": records.section_applicable(c, s.key),
    }


def _file_url(c, doc) -> str:
    return f"/api/onboarding/candidates/{c.pk}/documents/{doc.pk}/file"


def document_json(c, doc, versions) -> dict:
    return {
        "id": doc.pk,
        "key": doc.doc_type,
        "label": doc.label,
        "helpText": doc.help_text,
        "requirement": doc.requirement,
        "applicable": records.applicable(doc),
        "status": doc.status,
        "remark": doc.remark,
        "version": doc.version,
        "requestedExtra": doc.requested_extra,
        "reviewedBy": doc.reviewed_by or None,
        "reviewedAt": iso(doc.reviewed_at),
        "file": {
            "name": doc.original_filename,
            "size": doc.size,
            "contentType": doc.content_type,
            "uploadedAt": iso(doc.uploaded_at),
            "url": _file_url(c, doc),
        }
        if doc.file
        else None,
        "versions": [
            {
                "id": v.pk,
                "version": v.version,
                "name": v.original_filename,
                "size": v.size,
                "contentType": v.content_type,
                "uploadedAt": iso(v.uploaded_at),
                "status": v.status,
                "remark": v.remark,
                "url": _file_url(c, v),
            }
            for v in versions
        ],
    }


def employment_json(c, *, show_salary: bool = True) -> dict:
    """`show_salary` False (services.salary_allowed): the salary figures are null and salaryHidden is true."""
    records.ensure_rows(c)
    e = c.employment
    default = records.department_hod(c.department_id)
    breakup = None
    if e.salary_breakup:
        parts, _err = salary_split.parse_breakup(e.salary_breakup)
        breakup = {salary_split.JSON_KEYS[k]: float(v) for k, v in parts.items()} if parts else None
    shift = e.shift if e.shift_id else None
    return {
        "employeeCode": e.employee_code or c.proposed_employee_code,
        "branch": _branch(c.branch if c.branch_id else None),
        "department": {"id": c.department_id, "name": c.department.name} if c.department_id else None,
        "designation": {"id": c.designation_id, "title": c.designation.title} if c.designation_id else None,
        "reportingManager": _person(e.reporting_manager if e.reporting_manager_id else None),
        "defaultReportingManager": _person(default.employee) if default else None,
        "reportingManagerIsDefault": not e.reporting_manager_id
        or (default is not None and default.employee_id == e.reporting_manager_id),
        "salaryAmount": float(e.salary_amount) if e.salary_amount is not None and show_salary else None,
        "salaryBreakup": breakup if show_salary else None,
        "salaryHidden": not show_salary,
        "salaryConfirmed": e.salary_confirmed_at is not None,
        "salaryConfirmedBy": e.salary_confirmed_by or None,
        "salaryConfirmedAt": iso(e.salary_confirmed_at),
        "shift": {
            "id": shift.pk,
            "name": shift.name,
            "startTime": shift.start_time.strftime("%H:%M"),
            "endTime": shift.end_time.strftime("%H:%M"),
        }
        if shift
        else None,
        "saturdayOff": e.saturday_off,
        "actualJoiningDate": iso(e.actual_joining_date),
        "probationMonths": e.probation_months,
        "pfApplicable": e.pf_applicable,
        "esiApplicable": e.esi_applicable,
        "notes": e.notes,
        "updatedBy": e.updated_by or None,
        "updatedAt": iso(e.updated_at),
    }


def task_json(t) -> dict:
    return {
        "id": t.pk,
        "key": t.key,
        "label": t.label,
        "status": t.status,
        "doneBy": t.done_by or None,
        "doneAt": iso(t.done_at),
        "notes": t.notes,
    }


def correction_json(x) -> dict:
    return {
        "id": x.pk,
        "items": x.items or [],
        "message": x.message,
        "requestedBy": x.requested_by,
        "requestedAt": iso(x.requested_at),
        "deadline": iso(x.deadline),
        "resolvedAt": iso(x.resolved_at),
        "emailLogId": x.email_log_id,
    }


def _emails(c, limit=20):
    from ..hr_automation.views import email_row
    from ..models import EmailMessageLog, PortalLink

    links = list(
        PortalLink.objects.filter(purpose=C.PORTAL_PURPOSE, ref_type=C.REF_TYPE, ref_id=c.pk).values_list(
            "id", flat=True
        )
    )
    qs = (
        EmailMessageLog.objects.select_related("sent_by")
        .prefetch_related("attachments")
        .filter(Q(ref_type=C.REF_TYPE, ref_id=c.pk) | Q(ref_type="portal_link", ref_id__in=links))
        .order_by("-created_at", "-id")[:limit]
    )
    return [email_row(m) for m in qs]


def allowed_actions(c, request) -> dict:
    from .. import hr_access

    open_ = c.status not in C.CLOSED
    employment = records.one(c, "employment")
    has_items = (
        any(s.status == "correction" for s in c.sections.all())
        or c.documents.filter(
            Q(status="correction") | Q(requested_extra=True, status="missing"), superseded=False
        ).exists()
    )
    actor = hr_access.request_actor(request) if request is not None else None
    may_insert = bool(actor is not None and hr_access.may_approve(actor, "onboarding_insert"))
    return {
        "edit": open_,
        "compose": True,
        "resendInvitation": open_,
        "cancel": open_,
        "reopen": c.status in C.CANCELLED,
        "review": c.status in C.REVIEWABLE,
        "requestCorrections": c.status in C.REVIEWABLE and has_items,
        "requestDocument": c.status in C.REVIEWABLE + C.PRE_SUBMIT,
        "editEmployment": open_,
        "confirmSalary": open_
        and employment is not None
        and bool(employment.salary_amount)
        and not employment.salary_confirmed_at,
        "issueLetters": c.status in C.POST_VERIFY,
        "confirmJoining": c.status in C.POST_VERIFY,
        "insert": c.status == "ready_for_approval" and may_insert,
        "canApproveInsert": may_insert,
    }


def detail(c, request) -> dict:
    from django.utils import timezone

    from ..models import AutomationJob as J
    from ..models import IssuedLetter, PortalLink

    from .services import salary_allowed

    records.ensure_rows(c)
    show_salary = salary_allowed(request)
    p = c.personal
    bank = c.bank
    docs = list(c.documents.order_by("sort", "id", "version"))
    current = [d for d in docs if not d.superseded]
    versions = {}
    for d in docs:
        if d.superseded:
            versions.setdefault(d.doc_type, []).append(d)
    link = (
        PortalLink.objects.filter(purpose=C.PORTAL_PURPOSE, ref_type=C.REF_TYPE, ref_id=c.pk)
        .order_by("-created_at", "-id")
        .first()
    )
    issued = list(
        IssuedLetter.objects.select_related("template")
        .filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk)
        .order_by("-issued_at", "-id")
    )
    jobs = list(
        J.objects.filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk, status=J.STATUS_SCHEDULED).order_by(
            "due_at", "id"
        )
    )
    former = c.former_employee if c.former_employee_id else None
    personal = personal_json(p)
    return {
        "candidate": {
            **candidate_row(c),
            "notes": c.notes,
            "language": c.language,
            "documentOverrides": c.document_overrides or {},
        },  # fmt: skip
        "personal": personal,
        "emergency": {"name": p.emergency_name, "relation": p.emergency_relation, "phone": p.emergency_phone},
        "statutory": {
            "aadhaarNumber": crypto.masked(p.aadhaar_number) if p.aadhaar_number else "",
            "panNumber": crypto.masked(p.pan_number) if p.pan_number else "",
            "uanNumber": p.uan_number,
            "esiNumber": p.esi_number,
            "previousPf": p.previous_pf,
            "masked": True,
        },
        "education": [education_json(e) for e in c.education.all()],
        "experience": [
            {**experience_json(x), **({} if show_salary else {"lastSalary": None})} for x in c.experience.all()
        ],
        "bank": {
            "accountHolder": bank.account_holder,
            "bankName": bank.bank_name,
            "branchName": bank.branch_name,
            "accountNumber": crypto.masked(bank.account_number) if bank.account_number else "",
            "ifsc": bank.ifsc,
            "masked": True,
        },
        "sections": [
            section_json(c, s)
            for s in sorted(
                c.sections.all(), key=lambda s: C.SECTION_KEYS.index(s.key) if s.key in C.SECTION_KEYS else 99
            )
        ],  # fmt: skip
        "documents": [document_json(c, d, versions.get(d.doc_type, [])) for d in current],
        "employment": employment_json(c, show_salary=show_salary),
        "letters": [letters.letter_json(x) for x in issued],
        "corrections": [correction_json(x) for x in c.corrections.all()],
        "tasks": [task_json(t) for t in c.tasks.all()],
        "portal": {
            "linkActive": bool(link and link.revoked_at is None and link.expires_at > timezone.now()),
            "linkExpiresAt": iso(link.expires_at) if link else None,
            "firstOpenedAt": iso(link.first_opened_at) if link else None,
            "lastOpenedAt": iso(link.last_opened_at) if link else None,
            "openCount": link.open_count if link else 0,
            "verifiedAt": iso(link.otp_verified_at) if link else None,
            "email": link.email if link else None,
        },
        "timeline": [activity.entry_json(e) for e in activity.entries(C.MODULE, C.REF_TYPE, c.pk)],
        "emails": _emails(c),
        "queue": [queue.job_json(j) for j in jobs],
        "nextEmail": queue.job_json(jobs[0]) if jobs else None,
        "daysInStage": records.days_in_stage(c),
        "stageDurations": records.stage_durations(c),
        "validation": records.validation(c),
        "missing": records.completion(c)[0],
        "rejoining": {
            "employeeId": former.pk,
            "employeeCode": former.employee_code,
            "name": f"{former.first_name} {former.last_name}".strip(),
            "status": former.status,
            "matchedOn": c.former_employee_match,
        }
        if former
        else None,
        "employee": _person(c.employee) if c.employee_id else None,
        "allowedActions": allowed_actions(c, request),
    }


def settings_json(request) -> dict:
    from ..hr_access import KIND_BY_KEY
    from ..models import LetterTemplate, PayrollSettings
    from .services import LIMITS

    letters.ensure_defaults()
    s = records.settings_row()
    ps = PayrollSettings.get()
    from ..branch_scope import get_branch_scope
    from ..hr_automation.views import _may

    kind = KIND_BY_KEY.get("onboarding_insert")
    return {
        "enabled": s.enabled,
        "submissionDays": s.submission_days,
        "firstReminderHours": s.first_reminder_hours,
        "finalReminderHoursBefore": s.final_reminder_hours_before,
        "correctionDays": s.correction_days,
        "correctionReminderHours": s.correction_reminder_hours,
        "ackReminderHours": s.ack_reminder_hours,
        "joiningReminderDaysBefore": s.joining_reminder_days_before,
        "reportingTime": s.reporting_time,
        "reportingLocation": s.reporting_location,
        "hrContactName": s.hr_contact_name,
        "hrContactPhone": s.hr_contact_phone,
        "hrContactEmail": s.hr_contact_email,
        "hrContactDefault": {
            "name": ps.hr_contact_name or "",
            "phone": ps.hr_contact_phone or "",
            "email": ps.hr_contact_email or "",
        },
        "documentRequirements": list(s.document_requirements or []),
        "lettersAfterVerification": list(s.letters_after_verification or []),
        "lettersAfterInsert": list(s.letters_after_insert or []),
        "joiningReportOnJoin": s.joining_report_on_join,
        "requireOtp": s.require_otp,
        "languages": list(s.languages or ["en"]),
        "updatedBy": s.updated_by or None,
        "updatedAt": iso(s.updated_at),
        # what the editor offers
        "letterTemplates": [
            {
                "key": t.key,
                "name": t.name,
                "requiresAck": t.requires_ack,
                "salaryRelated": t.salary_related,
                "isActive": t.is_active,
            }
            for t in LetterTemplate.objects.filter(module=C.MODULE).order_by("name", "id")
        ],  # fmt: skip
        "requirementChoices": list(C.REQUIREMENTS),
        "languageChoices": list(C.LANGUAGES),
        "sources": [{"key": k, "label": v} for k, v in C.SOURCES],
        "limits": {key: {"min": lo, "max": hi} for key, (_a, lo, hi) in LIMITS.items()},
        "approvalRight": {
            "kind": "onboarding_insert",
            "label": kind.label if kind else "Insert candidate into HRMS",
            "managedIn": "Account Management -> role -> Approvals",
        },  # fmt: skip
        "canChange": _may(request, "recruitment.settings") and get_branch_scope(request) is None,
    }
