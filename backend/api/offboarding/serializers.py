"""The JSON of the HR pages (api-database-reference.md "Staff Offboarding" has every shape). Salary figures only for
accounts that pass variables.salary_visible; exit interview answers only for accounts with the approval right
exit_feedback_view."""

from __future__ import annotations

from django.db.models import Q
from django.utils import timezone

from .. import approval_workflow as approval
from ..hr_automation import activity, letters, queue
from ..unit_labels import unit_label
from . import constants as C
from . import records
from . import settlement as settle

iso = records.iso


def interview_allowed(request) -> bool:
    """May this HR account read exit interview answers? The approval right exit_feedback_view (which, for a role on the
    old rule, follows Edit on the Exit interview tab); no request (a system step): yes."""
    from .services import may

    return may(request, "exit_feedback_view")


def _branch(b) -> dict | None:
    return {"id": b.pk, "name": b.name, "unit": unit_label(b)} if b else None


def employee_json(emp) -> dict | None:
    if emp is None:
        return None
    return {
        "id": emp.pk,
        "code": emp.employee_code,
        "name": records.person_name(emp),
        "email": emp.email or None,
        "phone": emp.phone or None,
        "status": emp.status,
        "employmentType": emp.employment_type,
        "department": {"id": emp.department_id, "name": emp.department.name} if emp.department_id else None,
        "designation": {"id": emp.designation_id, "title": emp.designation.title} if emp.designation_id else None,
        "branch": _branch(emp.branch if emp.branch_id else None),
        "joinDate": emp.join_date or None,
    }


def next_job(r):
    from ..models import AutomationJob as J

    return (
        J.objects.filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=r.pk, status=J.STATUS_SCHEDULED)
        .order_by("due_at", "id")
        .first()
    )


def handover_json(h) -> dict | None:
    if h is None:
        return None
    return {
        "summary": h.summary,
        "items": list(h.items or []),
        "handedTo": {"id": h.handed_to_id, "code": h.handed_to.employee_code, "name": records.person_name(h.handed_to)}
        if h.handed_to_id
        else None,
        "submittedAt": iso(h.submitted_at),
        "submittedBy": h.submitted_by or None,
        "submittedVia": h.submitted_via or None,
        "hodAcknowledgedBy": h.hod_acknowledged_by or None,
        "hodAcknowledgedAt": iso(h.hod_acknowledged_at),
    }


def clearance_task_json(t) -> dict:
    return {
        "id": t.pk,
        "deptKey": t.dept_key,
        "label": t.label,
        "instructions": t.instructions,
        "assigneeName": t.assignee_name or None,
        "assigneeEmail": t.assignee_email or None,
        "required": t.required,
        "custom": t.custom,
        "status": t.status,
        "statusLabel": C.CLEARANCE_LABEL.get(t.status, t.status),
        "remarks": t.remarks,
        "file": {"name": t.file_name, "url": f"/api/offboarding/requests/{t.resignation_id}/clearance/{t.pk}/file"}
        if t.file
        else None,
        "decidedBy": t.decided_by_name or None,
        "decidedVia": t.decided_via or None,
        "decidedAt": iso(t.decided_at),
        "requestedAt": iso(t.requested_at),
        "reminderCount": t.reminder_count,
    }


def interview_json(i, *, allowed: bool, enabled: bool) -> dict:
    """Without the right: only whether it was submitted (confidential)."""
    out = {
        "enabled": enabled,
        "submitted": bool(i and i.submitted_at),
        "submittedAt": iso(i.submitted_at) if i else None,
        "confidential": True,
        "canRead": allowed,
    }
    if allowed and i is not None and i.submitted_at:
        out["answers"] = {
            "ratings": dict(i.ratings or {}),
            "primaryReason": i.primary_reason,
            "primaryReasonLabel": C.EXIT_REASON_LABEL.get(i.primary_reason, i.primary_reason),
            "reasons": list(i.reasons or []),
            "suggestions": i.suggestions,
            "wouldRejoin": i.would_rejoin,
            "wouldRecommend": i.would_recommend,
            "submittedVia": i.submitted_via,
        }
    else:
        out["answers"] = None
    return out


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


def request_row(r, *, show_salary: bool, letters_count: int | None = None) -> dict:
    emp = r.employee if r.employee_id else None
    tasks = list(r.clearance_tasks.all())
    handover = records.one(r, "handover")
    interview = records.one(r, "exit_interview")
    job = next_job(r)
    notice = records.notice_block(r)
    end = records.effective_lwd(r)
    return {
        "id": r.pk,
        "refNo": r.ref_no,
        "employee": employee_json(emp),
        "employeeId": r.employee_id,
        "employeeName": records.person_name(emp),
        "employeeCode": emp.employee_code if emp else None,
        "reason": r.reason,
        "source": r.source,
        "submittedOn": iso(records.submitted_on(r)),
        "createdAt": iso(r.created_at),
        "status": r.status,
        "stage": r.offboarding_stage,
        "stageLabel": C.STAGE_LABEL.get(r.offboarding_stage, r.offboarding_stage),
        "stageOwner": C.STAGE_OWNER.get(r.offboarding_stage, ""),
        "stageChangedAt": iso(r.stage_changed_at),
        "daysInStage": records.days_in_stage(r),
        "pendingAction": C.PENDING_ACTION.get(r.offboarding_stage, ""),
        "mdStatus": r.md_status or None,
        "lastWorkingDate": iso(end),
        "requestedLwd": iso(r.requested_lwd),
        "computedLwd": iso(r.computed_lwd),
        "confirmedLwd": iso(r.confirmed_lwd),
        "lwdReached": notice["lwdReached"],
        "notice": notice,
        "earlyRelease": r.early_release,
        "noticeWaiver": r.notice_waiver,
        "withdrawalRequested": bool(r.withdrawal_requested_at),
        "handover": {
            "submitted": bool(handover and handover.submitted_at),
            "submittedAt": iso(handover.submitted_at) if handover else None,
            "hodAcknowledged": bool(handover and handover.hod_acknowledged_at),
        },
        "clearance": records.clearance_summary(tasks),
        "interview": {
            "submitted": bool(interview and interview.submitted_at),
            "submittedAt": iso(interview.submitted_at) if interview else None,
        },
        "settlement": settle.summary_json(r, show=show_salary),
        "documentsIssued": letters_count if letters_count is not None else len(records.active_letters(r)),
        "acceptedAt": iso(r.accepted_at),
        "separatedAt": iso(r.separated_at),
        "completedAt": iso(r.completed_at),
        "nextEmail": {
            "id": job.pk,
            "emailType": job.email_type,
            "label": queue.email_catalog.label(job.email_type),
            "dueAt": iso(job.due_at),
        }
        if job
        else None,
    }


def _emails(r, limit=30):
    from ..hr_automation.views import email_row
    from ..models import EmailMessageLog, PortalLink

    links = list(
        PortalLink.objects.filter(
            Q(purpose=C.PORTAL_PURPOSE, ref_type=C.REF_TYPE, ref_id=r.pk)
            | Q(
                purpose=C.CLEARANCE_PURPOSE,
                ref_type=C.CLEARANCE_REF_TYPE,
                ref_id__in=list(r.clearance_tasks.values_list("id", flat=True)),
            )
        ).values_list("id", flat=True)
    )
    qs = (
        EmailMessageLog.objects.select_related("sent_by")
        .prefetch_related("attachments")
        .filter(Q(ref_type=C.REF_TYPE, ref_id=r.pk) | Q(ref_type="portal_link", ref_id__in=links))
        .order_by("-created_at", "-id")[:limit]
    )
    return [email_row(m) for m in qs]


def allowed_actions(r, request) -> dict:
    from .services import may

    stage = r.offboarding_stage
    open_ = stage not in C.CLOSED and not r.withdrawn_at
    progress = approval.progress(C.WORKFLOW, r)
    s = records.settlement_of(r)
    step = settle.next_step(s)
    show = records_salary(request)
    accepted_open = bool(r.accepted_at) and open_ and not r.separated_at
    settings = records.settings_row()
    may_approve = may(request, C.WORKFLOW)
    return {
        "compose": True,
        "approve": bool(progress["canAct"].get("hr")) and stage in C.REVIEW,
        "reject": bool(progress["canReject"].get("hr")) and stage in C.REVIEW,
        "mdDecision": r.md_status == "pending" and open_ and may_approve,
        "changeLwd": open_ and not r.separated_at,
        "earlyRelease": accepted_open and may(request, settings.early_release_right or C.WORKFLOW),
        "noticeWaiver": open_ and not r.separated_at and may(request, settings.waiver_right or C.WORKFLOW),
        "requestWithdrawal": open_ and not r.separated_at and not r.withdrawal_requested_at,
        "decideWithdrawal": open_ and bool(r.withdrawal_requested_at),
        "withdraw": open_ and not r.separated_at,
        "handover": bool(r.accepted_at) and open_,
        "clearance": bool(r.accepted_at) and open_,
        "resendClearance": bool(r.accepted_at) and open_,
        "prepareSettlement": bool(r.accepted_at) and open_ and show and (s is None or s.status == "draft"),
        "editSettlement": show and s is not None and s.status == "draft" and open_,
        "submitSettlement": show and s is not None and s.status == "draft" and s.items.exists(),
        "advanceSettlement": show and step is not None and may(request, "settlement_approve"),
        "markPaid": show and settle.approved(s) and s.status not in ("paid", "closed"),
        "closeSettlement": show and s is not None and s.status == "paid",
        "issueLetters": stage not in ("rejected", "withdrawn"),
        "sendPortalLink": stage not in ("rejected", "withdrawn"),
        "confirmSeparation": stage == "ready_for_separation" and not r.separated_at,
        "canConfirmSeparation": may(request, "separation_confirm"),
        "complete": bool(r.separated_at) and not r.completed_at,
        "readInterview": interview_allowed(request),
        "salaryVisible": show,
    }


def records_salary(request) -> bool:
    from ..hr_automation.variables import salary_visible

    return salary_visible(request)


def detail(r, request) -> dict:
    from ..models import AutomationJob as J
    from ..models import IssuedLetter, PortalLink

    show = records_salary(request)
    s_row = records.settings_row()
    link = (
        PortalLink.objects.filter(purpose=C.PORTAL_PURPOSE, ref_type=C.REF_TYPE, ref_id=r.pk)
        .order_by("-created_at", "-id")
        .first()
    )
    issued = list(
        IssuedLetter.objects.select_related("template")
        .filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=r.pk)
        .order_by("-issued_at", "-id")
    )
    jobs = list(
        J.objects.filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=r.pk, status=J.STATUS_SCHEDULED).order_by(
            "due_at", "id"
        )
    )
    active = [x for x in issued if x.revoked_at is None and x.superseded_by_id is None]
    expected = list(dict.fromkeys([*(s_row.letters_on_accept or []), *(s_row.letters_on_separation or [])]))
    emp = r.employee
    hod = records.employee_hod(emp)
    row = request_row(r, show_salary=show, letters_count=len(active))
    row.update(
        {
            "hrRemarks": r.hr_remarks,
            "registeredBy": r.registered_by or None,
            "evidence": {"name": r.evidence_name or "evidence", "url": f"/api/offboarding/requests/{r.pk}/evidence"}
            if r.evidence
            else None,
            "surveyAnswers": [x for x in (r.survey_q1_answer, r.survey_q2_answer, r.survey_q3_answer) if x],
            "personalEmail": r.personal_email or None,
            "personalPhone": r.personal_phone or None,
            "personalEmailVerified": bool(r.personal_email_verified_at),
            "stageHistory": list(r.stage_history or []),
            "md": {
                "status": r.md_status or None,
                "by": r.md_by or None,
                "at": iso(r.md_at),
                "comment": r.md_comment or None,
                "required": s_row.require_md_approval,
            },
            "withdrawal": {
                "requestedAt": iso(r.withdrawal_requested_at),
                "reason": r.withdrawal_reason or None,
                "requestedBy": r.withdrawal_requested_by or None,
                "comment": r.withdrawal_comment or None,
                "withdrawnAt": iso(r.withdrawn_at),
                "withdrawnBy": r.withdrawn_by or None,
            },
            "acceptedBy": r.accepted_by or None,
            "separatedBy": r.separated_by or None,
            "separationEffectiveDate": iso(r.separation_effective_date),
            "completedBy": r.completed_by or None,
            "hrComment": r.hr_comment,
            "deptHeadComment": r.dept_head_comment,
        }
    )
    return {
        "request": row,
        "employee": {
            **(employee_json(emp) or {}),
            "hod": {"employeeId": hod.employee_id, "name": records.person_name(hod.employee)} if hod else None,
            "reportingManager": records.person_name(emp.reporting_manager) if emp.reporting_manager_id else None,
            "headOf": records.headed_departments(emp),
        },
        "approval": approval.progress(C.WORKFLOW, r),
        "notice": row["notice"],
        "handover": handover_json(records.one(r, "handover")),
        "clearance": [clearance_task_json(t) for t in records.clearance_tasks(r)],
        "clearanceSummary": row["clearance"],
        "interview": interview_json(
            records.one(r, "exit_interview"), allowed=interview_allowed(request), enabled=s_row.exit_interview_enabled
        ),
        "settlement": settle.settlement_json(r, show=show),
        "letters": [letters.letter_json(x) for x in issued],
        "documents": {"issued": len(active), "expected": len(expected), "expectedKeys": expected},
        "tasks": [task_json(t) for t in r.offboarding_tasks.all()],
        "portal": {
            "linkActive": bool(link and link.revoked_at is None and link.expires_at > timezone.now()),
            "linkExpiresAt": iso(link.expires_at) if link else None,
            "firstOpenedAt": iso(link.first_opened_at) if link else None,
            "lastOpenedAt": iso(link.last_opened_at) if link else None,
            "openCount": link.open_count if link else 0,
            "verifiedAt": iso(link.otp_verified_at) if link else None,
            "email": link.email if link else None,
        },
        "timeline": [activity.entry_json(e) for e in activity.entries(C.MODULE, C.REF_TYPE, r.pk)],
        "emails": _emails(r),
        "queue": [queue.job_json(j) for j in jobs],
        "nextEmail": queue.job_json(jobs[0]) if jobs else None,
        "daysInStage": records.days_in_stage(r),
        "stageDurations": records.stage_durations(r),
        "validation": records.validation(r) if r.accepted_at else [],
        "separationChecks": dict(r.separation_checks or {}),
        "allowedActions": allowed_actions(r, request),
    }


def settings_json(request) -> dict:
    from ..branch_scope import get_branch_scope
    from ..hr_access import APPROVAL_KINDS, KIND_BY_KEY
    from ..hr_automation.views import _may
    from ..models import Designation, LetterTemplate
    from .services import LIMITS

    letters.ensure_defaults()
    s = records.settings_row()
    names = dict(
        Designation.objects.filter(pk__in=[r.get("designationId") for r in s.notice_by_designation or []]).values_list(
            "id", "title"
        )
    )
    return {
        "enabled": s.enabled,
        "staffOnly": True,
        "defaultNoticeDays": s.default_notice_days,
        "noticeByDesignation": [
            {**row, "designationTitle": names.get(row.get("designationId"))} for row in s.notice_by_designation or []
        ],
        "noticeBasis": s.notice_basis,
        "requireMdApproval": s.require_md_approval,
        "earlyReleaseRight": s.early_release_right,
        "waiverRight": s.waiver_right,
        "clearanceDepartments": list(s.clearance_departments or []),
        "exitInterviewEnabled": s.exit_interview_enabled,
        "reminderOffsets": {**C.DEFAULT_REMINDER_OFFSETS, **(s.reminder_offsets or {})},
        "approvalReminderHours": s.approval_reminder_hours,
        "settlementChain": list(s.settlement_chain or C.default_settlement_chain()),
        "leaveEncashmentEnabled": s.leave_encashment_enabled,
        "compEncashmentEnabled": s.comp_encashment_enabled,
        "gratuityMinYears": s.gratuity_min_years,
        "gratuityRounding": s.gratuity_rounding,
        "wagesDueWorkingDays": s.wages_due_working_days,
        "gratuityDueDays": s.gratuity_due_days,
        "exitPortalDays": s.exit_portal_days,
        "separationReminder": s.separation_reminder,
        "lettersOnSubmit": list(s.letters_on_submit or []),
        "lettersOnAccept": list(s.letters_on_accept or []),
        "lettersOnSeparation": list(s.letters_on_separation or []),
        "updatedBy": s.updated_by or None,
        "updatedAt": iso(s.updated_at),
        # what the editor offers
        "letterTemplates": [
            {"key": t.key, "name": t.name, "salaryRelated": t.salary_related, "isActive": t.is_active}
            for t in LetterTemplate.objects.filter(module=C.MODULE).order_by("name", "id")
        ],
        "approvalKinds": [{"key": k.key, "label": k.label} for k in APPROVAL_KINDS],
        "noticeBases": list(C.NOTICE_BASES),
        "reminderKeys": list(C.REMINDER_KEYS),
        "chainSteps": [{"key": k, "label": C.STEP_LABEL[k]} for k in C.CHAIN_STEPS],
        "gratuityRoundings": ["six_months", "completed"],
        "limits": {key: {"min": lo, "max": hi} for key, (_a, lo, hi) in LIMITS.items()},
        "approvalRights": [
            {
                "kind": k,
                "label": KIND_BY_KEY[k].label if k in KIND_BY_KEY else k,
                "managedIn": "Account Management -> role -> Approvals",
            }
            for k in ("resignation", "separation_confirm", "settlement_approve", "exit_feedback_view")
        ],
        "canChange": _may(request, "recruitment.settings") and get_branch_scope(request) is None,
    }
