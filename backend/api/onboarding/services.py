"""HR's steps of Staff Onboarding. Every refusal is an HrAutomationError (views answer {error, code, ...} with its status).

register / update / check_code      the candidate's registration (code reserved, duplicates refused, rejoining noted)
resend_invitation / cancel / reopen
review / request_corrections / request_document     verification, item by item; only rejected parts reopen
reveal                              one sensitive number, audited
update_employment / confirm_salary  HR's employment configuration (a salary change clears the confirmation)
issue_letters / revoke_letter       letters through hr_automation.letters (salary letters need the confirmation)
confirm_joining                     joined (+ ready for final approval when every check passes)
update_task / update_settings
set_status / refresh                the stage history and the automatic stages after verification
"""

from __future__ import annotations

import re
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone

from ..audit_utils import log_action
from ..auth import get_hr_display_name
from ..branch_scope import get_branch_scope
from ..clock import ist_today
from ..hr_automation import activity, letters, variables
from ..hr_automation.errors import HrAutomationError
from ..hr_automation.refs import next_ref
from . import automation, crypto, records
from . import constants as C

TEXT_MAX = 200
NOTES_MAX = 2000
KEY_RE = re.compile(r"^[a-z][a-z0-9_]{1,39}$")


def now():
    return timezone.now()


def hr_name(request) -> str:
    return get_hr_display_name(request) if request is not None else "System"


def origin(request) -> str:
    from ..settlement_automation.service import public_origin

    return public_origin(request) if request is not None else ""


# ─────────────────────────── salary visibility (the engine's rule) ───────────────────────────

EMPLOYMENT_KEY = "recruitment.onboarding.candidates"  # the employment step (salary is configured there)


def salary_allowed(request) -> bool:
    """May this HR account see the candidate's salary figures (employment, previous salary)? The engine's rule
    (variables.salary_visible: the profile's salary switch AND Salary or Payroll access) or Edit on the employment step,
    where HR enters them. No request (a system step): yes."""
    if request is None or variables.salary_visible(request):
        return True
    from ..reporting.access import permission_level

    return permission_level(request, EMPLOYMENT_KEY) == "edit"


def uses_salary(template) -> bool:
    """A letter that prints salary figures: marked salary-related, or its title / text uses a salary variable."""
    names = set(variables.used(f"{template.title or ''}\n{template.body or ''}"))
    return bool(template.salary_related or names & variables.SALARY_VARIABLES)


def letter_values(c, request, employee=None) -> dict:
    """The {{variables}} a letter is issued with: salary figures blank when the issuing account may not see them."""
    values = variables.context(C.MODULE, C.REF_TYPE, c.pk, employee=employee)
    return values if request is None or variables.salary_visible(request) else variables.without_salary(values)


def _text(data, key, *, required=False, label=None, limit=TEXT_MAX) -> str:
    value = str(data.get(key) or "").replace("\r\n", "\n").strip()
    if required and not value:
        raise HrAutomationError(f"{label or key} is required.", key, field=key)
    if len(value) > limit:
        raise HrAutomationError(f"{label or key} must be at most {limit} characters.", key, field=key)
    return value


def _int(data, key, lo, hi, *, label=None, default=None):
    raw = data.get(key)
    if raw in (None, ""):
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        value = lo - 1
    if not lo <= value <= hi:
        raise HrAutomationError(f"{label or key} must be between {lo} and {hi}.", key, field=key)
    return value


def _flag(value, key) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int,)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in ("true", "false", "1", "0", "yes", "no"):
        return value.strip().lower() in ("true", "1", "yes")
    raise HrAutomationError(f"{key} must be true or false.", key, field=key)


def _date(data, key, *, label=None, required=False):
    try:
        value = records.parse_date(data.get(key))
    except ValueError:
        raise HrAutomationError(f"{label or key} must be a date like 2026-12-01.", key, field=key)
    if required and value is None:
        raise HrAutomationError(f"{label or key} is required.", key, field=key)
    return value


def _id(value):
    try:
        return int(str(value).strip()) if value not in (None, "") else None
    except (TypeError, ValueError):
        return None


# ─────────────────────────── status and the automatic stages ───────────────────────────


TIMESTAMPS = {"verified": "verified_at", "ready_for_approval": "ready_at"}


def set_status(c, status: str, *, by: str = "System", actor_type: str | None = None) -> bool:
    """Move the candidate to `status` (a line in the stage history and the timeline). False when it already is."""
    if c.status == status:
        return False
    t = now()
    old = c.status
    c.status = status
    c.status_changed_at = t
    c.stage_history = [*(c.stage_history or []), {"status": status, "at": t.isoformat(), "by": by or "System"}]
    fields = ["status", "status_changed_at", "stage_history", "updated_at"]
    stamp = TIMESTAMPS.get(status)
    if stamp:
        setattr(c, stamp, t)
        fields.append(stamp)
    c.save(update_fields=fields)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        c.pk,
        "status_changed",
        f"Status: {C.STATUS_LABEL.get(status, status)}",
        actor_type=actor_type or ("system" if (by or "System") == "System" else "hr"),
        actor_name="" if (by or "System") == "System" else by,
        data={"from": old, "to": status},
    )
    return True


def refresh(c, *, by: str = "System") -> None:
    """After verification the stage follows the facts: letters issued -> acknowledgements -> ready to join; joining
    confirmed -> ready for final approval once every check passes (HR is told)."""
    if c.status not in C.POST_VERIFY:
        return
    employment = records.one(c, "employment")
    if c.joined_at and employment and employment.actual_joining_date:
        target = "ready_for_approval" if records.validation_ok(c) else "joined"
    else:
        issued = records.active_letters(c)
        if not issued:
            target = "verified"
        elif any(x.requires_ack and x.ack_status != "accepted" for x in issued):
            target = "acknowledgement_pending"
        else:
            keys = {x.template.key for x in issued if x.template_id}
            target = "ready_to_join" if all(k in keys for k in records.required_letter_keys()) else "letters_issued"
    if target != c.status:
        set_status(c, target, by=by)
        if target == "ready_for_approval":
            automation.on_ready(c)


def after_review(c, *, by: str) -> None:
    if c.status in ("submitted", "resubmitted"):
        set_status(c, "under_verification", by=by)
    if c.status == "under_verification" and records.all_verified(c):
        set_status(c, "verified", by=by)
        refresh(c, by=by)
    elif c.status in C.POST_VERIFY and not records.all_verified(c):
        set_status(c, "under_verification", by=by)


# ─────────────────────────── registration ───────────────────────────


def _branch_and_org(data, request, *, current=None):
    """(branch, department, designation) from branchId / departmentId / designationId (the current ones when a key is
    absent), checked: a branch login keeps its own unit; staff departments / designations only; the department belongs
    to the unit; the designation to the department."""
    from ..models import Branch, Department, Designation
    from ..org_category import employee_mismatch

    scope = get_branch_scope(request)
    branch = current.branch if current is not None else None
    if "branchId" in data or current is None:
        bid = _id(data.get("branchId"))
        if scope is not None:
            if bid is not None and bid != scope:
                raise HrAutomationError(
                    "You can only register candidates for your own unit.", "branchId", field="branchId"
                )
            bid = scope
        branch = Branch.objects.filter(pk=bid).first() if bid else None
        if branch is None:
            raise HrAutomationError("Choose the working unit.", "branchId", field="branchId")
    department = current.department if current is not None else None
    if "departmentId" in data or current is None:
        department = Department.objects.filter(pk=_id(data.get("departmentId"))).first()
        if department is None:
            raise HrAutomationError("Choose the department.", "departmentId", field="departmentId")
    designation = current.designation if current is not None else None
    if "designationId" in data or current is None:
        designation = Designation.objects.filter(pk=_id(data.get("designationId"))).first()
        if designation is None:
            raise HrAutomationError("Choose the designation.", "designationId", field="designationId")
    mismatch = employee_mismatch("staff", department, designation)
    if mismatch:
        raise HrAutomationError(mismatch, "staff_only", field="departmentId")
    if department is not None and department.branch_id and branch is not None and department.branch_id != branch.pk:
        raise HrAutomationError(f'"{department.name}" belongs to another unit.', "departmentId", field="departmentId")
    if designation is not None and department is not None and designation.department_id not in (None, department.pk):
        raise HrAutomationError(
            f'"{designation.title}" is a designation of another department.', "designationId", field="designationId"
        )
    return branch, department, designation


def _email(data, key="email", *, required=True) -> str:
    value = _text(data, key, required=required, label="Email")
    if value and not records.valid_email(value):
        raise HrAutomationError(f"'{value}' is not a valid email address.", "invalid_email", field=key)
    return value


def _phone(data, key="phone", *, required=True, label="Mobile number") -> str:
    raw = _text(data, key, required=required, label=label)
    if not raw:
        return ""
    value = records.phone10(raw)
    if not records.PHONE_RE.match(value):
        raise HrAutomationError(f"{label} must be a 10-digit Indian mobile number.", key, field=key)
    return value


def _duplicate(email: str, phone: str, *, exclude_id=None):
    from ..models import OnboardingCandidate

    qs = OnboardingCandidate.objects.exclude(status__in=C.CLOSED).exclude(pk=exclude_id)
    for c in qs.filter(email__iexact=email) if email else []:
        return c
    if phone:
        for c in qs.filter(phone__endswith=phone[-10:]):
            if records.phone10(c.phone) == phone:
                return c
    return None


def _refuse_duplicate(email, phone, *, exclude_id=None):
    other = _duplicate(email, phone, exclude_id=exclude_id)
    if other is not None:
        raise HrAutomationError(
            f"{records.full_name(other)} ({other.ref_no}) is already being onboarded with this email or mobile number.",
            "duplicate",
            409,
            candidateId=other.pk,
            refNo=other.ref_no,
        )


def find_former_employee(email="", phone="", aadhaar=""):
    """An Employee with the same email, mobile number or Aadhaar (id_proof): (employee, "email" | "phone" | "aadhaar"),
    or (None, "")."""
    from django.db.models import TextField, Value
    from django.db.models.functions import Replace

    from ..models import Employee

    def strip(field, *chars):
        expr = field
        for ch in chars:
            expr = Replace(expr, Value(ch, output_field=TextField()), Value("", output_field=TextField()),
                           output_field=TextField())  # fmt: skip
        return expr

    if email:
        emp = Employee.objects.filter(email__iexact=email).order_by("id").first()
        if emp is not None:
            return emp, "email"
    if phone and len(phone) >= 10:
        cleaned = Employee.objects.annotate(p=strip("phone", " ", "-", "+"))
        emp = cleaned.filter(p__endswith=phone[-10:]).order_by("id").first()
        if emp is not None:
            return emp, "phone"
    if aadhaar and len(aadhaar) == 12:
        cleaned = Employee.objects.annotate(a=strip("id_proof", " ", "-"))
        emp = cleaned.filter(a__contains=aadhaar).order_by("id").first()
        if emp is not None:
            return emp, "aadhaar"
    return None, ""


def _code(data, key="proposedEmployeeCode", *, exclude_id=None) -> str:
    code = _text(data, key, required=True, label="Employee code", limit=40)
    problem = records.code_problem(code, exclude_candidate_id=exclude_id)
    if problem:
        raise HrAutomationError(problem, "code_taken", 409, field=key, reason=problem)
    return code


def check_code(code: str, *, exclude_id=None) -> dict:
    problem = records.code_problem(code, exclude_candidate_id=exclude_id)
    return {"available": problem is None, "reason": problem or ""}


def _overrides(data) -> dict:
    raw = data.get("documents")
    if raw in (None, ""):
        return {}
    if not isinstance(raw, list):
        raise HrAutomationError("documents must be a list of {key, requirement}.", "documents", field="documents")
    known = {str(e.get("key")) for e in records.settings_row().document_requirements or []}
    out = {}
    for item in raw:
        key = str((item or {}).get("key") or "").strip()
        requirement = str((item or {}).get("requirement") or "").strip()
        if key not in known:
            raise HrAutomationError(f"Unknown document '{key}'.", "documents", field="documents")
        if requirement not in C.REQUIREMENTS:
            raise HrAutomationError(
                f"The requirement of '{key}' must be mandatory, optional or not_applicable.",
                "documents",
                field="documents",
            )
        out[key] = requirement
    return out


def _requisition(data):
    """The hiring requirement the joiner fills (Recruitment & Workforce, 2026-11-30, additive `requisitionId`): an open
    one (approved / open / on hold), else 400."""
    from ..models import HiringRequisition

    if data.get("requisitionId") in (None, ""):
        return None
    r = HiringRequisition.objects.filter(pk=_id(data.get("requisitionId"))).first()
    if r is None or r.status in ("draft", "cancelled", "rejected"):
        raise HrAutomationError("The hiring requirement was not found or is not approved.", "requisitionId",
                                field="requisitionId")  # fmt: skip
    return r


def register(data, request):
    """Save & start onboarding: the reference number, the reserved code, the portal link, the invitation and the reminder
    plan. Returns the candidate."""
    from ..models import Applicant, OnboardingCandidate, ScreeningCandidate

    s = records.settings_row()
    first = _text(data, "firstName", required=True, label="First name")
    last = _text(data, "lastName", label="Last name")
    email = _email(data)
    phone = _phone(data)
    code = _code(data)
    branch, department, designation = _branch_and_org(data, request)
    source = _text(data, "recruitmentSource", label="Recruitment source") or "other"
    if source not in C.SOURCE_KEYS:
        raise HrAutomationError(
            "Choose a recruitment source from the list.", "recruitmentSource", field="recruitmentSource"
        )
    experience = _text(data, "experienceType", label="Experience") or "fresher"
    if experience not in C.EXPERIENCE_TYPES:
        raise HrAutomationError("Experience must be fresher or experienced.", "experienceType", field="experienceType")
    joining = _date(data, "expectedJoiningDate", label="Expected joining date")
    days = _int(data, "submissionDays", 1, 30, label="Submission days", default=s.submission_days or 3)
    language = _text(data, "language") or "en"
    if language not in (s.languages or ["en"]):
        language = "en"
    overrides = _overrides(data)
    applicant = Applicant.objects.filter(pk=_id(data.get("applicantId"))).first() if data.get("applicantId") else None
    screening = (
        ScreeningCandidate.objects.filter(pk=_id(data.get("screeningCandidateId"))).first()
        if data.get("screeningCandidateId")
        else None
    )
    requisition = _requisition(data)
    _refuse_duplicate(email, phone)
    former, match = find_former_employee(email, phone)
    by = hr_name(request)
    t = now()
    try:
        with transaction.atomic():
            year = ist_today().year
            ref_no = f"ONB-{year}-{next_ref(f'ONB-{year}'):04d}"
            c = OnboardingCandidate.objects.create(
                ref_no=ref_no,
                first_name=first,
                last_name=last,
                email=email,
                phone=phone,
                proposed_employee_code=code,
                branch=branch,
                department=department,
                designation=designation,
                recruitment_source=source,
                source_detail=_text(data, "sourceDetail", label="Source detail"),
                experience_type=experience,
                expected_joining_date=joining,
                submission_deadline=ist_today() + timedelta(days=days),
                status="registered",
                status_changed_at=t,
                stage_history=[{"status": "registered", "at": t.isoformat(), "by": by}],
                created_by=by,
                notes=_text(data, "notes", label="Notes", limit=NOTES_MAX),
                language=language,
                applicant=applicant,
                screening_candidate=screening,
                requisition=requisition,
                former_employee=former,
                former_employee_match=match,
                document_overrides=overrides,
            )
            records.ensure_rows(c)
            records.build_documents(c)
            activity.log(
                C.MODULE, C.REF_TYPE, c.pk, "registered", f"Candidate registered ({ref_no})", actor_type="hr",
                actor_name=by, detail=f"Employee code {code} reserved",
            )  # fmt: skip
            if former is not None:
                activity.log(
                    C.MODULE, C.REF_TYPE, c.pk, "rejoining_detected",
                    f"Possible rejoining: {former.employee_code} {former.first_name} {former.last_name} ({match})",
                    actor_type="system", data={"employeeId": former.pk, "match": match},
                )  # fmt: skip
            link = automation.issue_link(c, by=by, origin=origin(request))
            automation.plan_registration(c, link, by=by)
    except IntegrityError:
        raise HrAutomationError(
            f"Employee code {code} was reserved a moment ago by another candidate.", "code_taken", 409,
            field="proposedEmployeeCode", reason="reserved",
        )  # fmt: skip
    log_action(
        request, "create", "onboarding", record_id=c.pk,
        description=f"Onboarding {c.ref_no}: {records.full_name(c)} registered (code {code})",
    )  # fmt: skip
    return c


# ─────────────────────────── editing ───────────────────────────


def _open(c):
    if c.status in C.CLOSED:
        raise HrAutomationError(
            f"This onboarding is {C.STATUS_LABEL[c.status].lower()}: it can't be changed.", "closed", 409
        )


def update(c, data, request):
    """PATCH: registration fields while the candidate is open. A new deadline / joining date re-plans the reminders; a new
    email gets a new portal link and the invitation again."""
    _open(c)
    by = hr_name(request)
    changed = []
    resend = False
    with transaction.atomic():
        if "firstName" in data:
            c.first_name = _text(data, "firstName", required=True, label="First name")
            changed.append("firstName")
        if "lastName" in data:
            c.last_name = _text(data, "lastName", label="Last name")
            changed.append("lastName")
        if "email" in data:
            email = _email(data)
            if email.lower() != (c.email or "").lower():
                _refuse_duplicate(email, "", exclude_id=c.pk)
                c.email = email
                resend = True
                changed.append("email")
        if "phone" in data:
            phone = _phone(data)
            if phone != c.phone:
                _refuse_duplicate("", phone, exclude_id=c.pk)
                c.phone = phone
                changed.append("phone")
        if "proposedEmployeeCode" in data:
            code = _text(data, "proposedEmployeeCode", required=True, label="Employee code", limit=40)
            if code != c.proposed_employee_code:
                c.proposed_employee_code = _code(data, exclude_id=c.pk)
                changed.append("proposedEmployeeCode")
        if {"branchId", "departmentId", "designationId"} & set(data.keys()):
            c.branch, c.department, c.designation = _branch_and_org(data, request, current=c)
            changed.append("organisation")
        if "recruitmentSource" in data:
            source = _text(data, "recruitmentSource") or "other"
            if source not in C.SOURCE_KEYS:
                raise HrAutomationError("Choose a recruitment source from the list.", "recruitmentSource")
            c.recruitment_source = source
            changed.append("recruitmentSource")
        if "sourceDetail" in data:
            c.source_detail = _text(data, "sourceDetail")
        experience_changed = False
        if "experienceType" in data:
            experience = _text(data, "experienceType")
            if experience not in C.EXPERIENCE_TYPES:
                raise HrAutomationError("Experience must be fresher or experienced.", "experienceType")
            experience_changed = experience != c.experience_type
            c.experience_type = experience
        if "documents" in data:
            c.document_overrides = {**(c.document_overrides or {}), **_overrides(data)}
            experience_changed = True
        joining_changed = False
        if "expectedJoiningDate" in data:
            joining = _date(data, "expectedJoiningDate", label="Expected joining date")
            joining_changed = joining != c.expected_joining_date
            c.expected_joining_date = joining
        deadline_changed = False
        if "submissionDeadline" in data or "submissionDays" in data:
            if "submissionDeadline" in data:
                deadline = _date(data, "submissionDeadline", label="Submission deadline", required=True)
            else:
                deadline = ist_today() + timedelta(days=_int(data, "submissionDays", 1, 30, default=3))
            if deadline < ist_today():
                raise HrAutomationError("The deadline can't be in the past.", "submissionDeadline")
            deadline_changed = deadline != c.submission_deadline
            c.submission_deadline = deadline
            if deadline_changed and c.status in C.PRE_SUBMIT:
                c.overdue = False
        if "notes" in data:
            c.notes = _text(data, "notes", limit=NOTES_MAX)
        if "language" in data:
            language = _text(data, "language")
            if language not in (records.settings_row().languages or ["en"]):
                raise HrAutomationError("This language is not offered.", "language")
            c.language = language
        try:
            c.save()
        except IntegrityError:
            raise HrAutomationError("This employee code was reserved a moment ago.", "code_taken", 409)
        employment = records.one(c, "employment")
        if employment is not None:
            employment.employee_code = c.proposed_employee_code
            employment.branch_id, employment.department_id = c.branch_id, c.department_id
            employment.designation_id = c.designation_id
            employment.save(update_fields=["employee_code", "branch", "department", "designation", "updated_at"])
        if experience_changed:
            changed.append("experienceType")
            records.sync_requirements(c)
        if resend:
            link = automation.issue_link(c, by=by, origin=origin(request) or automation.origin_of(c))
            automation._schedule(c, "invitation", f"invitation:L{link.pk}", "onboarding_invitation",
                                 due=now(), params={"linkId": link.pk}, created_by=by)  # fmt: skip
        if deadline_changed:
            changed.append("submissionDeadline")
            automation.plan_submission(c)
        if joining_changed:
            changed.append("expectedJoiningDate")
            automation.plan_joining(c)
    if changed:
        activity.log(C.MODULE, C.REF_TYPE, c.pk, "updated", "Registration details changed", actor_type="hr",
                     actor_name=by, detail=", ".join(changed))  # fmt: skip
        log_action(request, "update", "onboarding", record_id=c.pk,
                   description=f"Onboarding {c.ref_no}: {', '.join(changed)} changed")  # fmt: skip
    return c


def resend_invitation(c, request):
    _open(c)
    by = hr_name(request)
    with transaction.atomic():
        link = automation.issue_link(c, by=by, origin=origin(request) or automation.origin_of(c))
        automation._schedule(c, "invitation", f"invitation:L{link.pk}", "onboarding_invitation", due=now(),
                             params={"linkId": link.pk}, created_by=by)  # fmt: skip
        if c.status in C.PRE_SUBMIT:
            automation.plan_submission(c)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "invitation_resent", "Invitation sent again with a new link",
                 actor_type="hr", actor_name=by)  # fmt: skip
    log_action(request, "update", "onboarding", record_id=c.pk, description=f"Onboarding {c.ref_no}: invitation resent")
    return c


def cancel(c, data, request):
    from ..hr_automation import portal

    if c.status == "inserted":
        raise HrAutomationError(
            "This candidate is already an employee: the onboarding can't be cancelled.", "inserted", 409
        )
    _open(c)
    reason = _text(data, "reason", required=True, label="The reason", limit=NOTES_MAX)
    did_not_join = _flag(data.get("didNotJoin", False), "didNotJoin")
    by = hr_name(request)
    with transaction.atomic():
        c.cancelled_at, c.cancelled_by, c.cancel_reason = now(), by, reason
        c.save(update_fields=["cancelled_at", "cancelled_by", "cancel_reason", "updated_at"])
        set_status(c, "did_not_join" if did_not_join else "cancelled", by=by)
        stopped = automation.cancel_all(c, f"Onboarding {'did not join' if did_not_join else 'cancelled'}")
        portal.revoke(C.REF_TYPE, c.pk, C.PORTAL_PURPOSE)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "cancelled", "Did not join" if did_not_join else "Onboarding cancelled",
                 actor_type="hr", actor_name=by, detail=reason, data={"jobsCancelled": stopped})  # fmt: skip
    log_action(request, "update", "onboarding", record_id=c.pk,
               description=f"Onboarding {c.ref_no}: {'did not join' if did_not_join else 'cancelled'} ({reason})")  # fmt: skip
    return c


def reopen(c, request):
    if c.status not in C.CANCELLED:
        raise HrAutomationError("Only a cancelled onboarding can be reopened.", "not_cancelled", 409)
    problem = records.code_problem(c.proposed_employee_code, exclude_candidate_id=c.pk)
    if problem:
        raise HrAutomationError(problem, "code_taken", 409, reason=problem)
    _refuse_duplicate(c.email, records.phone10(c.phone), exclude_id=c.pk)
    previous = next(
        (e.get("status") for e in reversed(c.stage_history or []) if e.get("status") in C.OPEN), "registered"
    )
    by = hr_name(request)
    s = records.settings_row()
    try:
        with transaction.atomic():
            c.cancelled_at, c.cancelled_by, c.cancel_reason = None, "", ""
            if previous in C.PRE_SUBMIT and (not c.submission_deadline or c.submission_deadline < ist_today()):
                c.submission_deadline = ist_today() + timedelta(days=s.submission_days or 3)
                c.overdue = False
            c.save()
            set_status(c, previous, by=by)
            if previous in C.PRE_SUBMIT:
                link = automation.issue_link(c, by=by, origin=origin(request) or automation.origin_of(c))
                automation._schedule(c, "invitation", f"invitation:L{link.pk}", "onboarding_invitation", due=now(),
                                     params={"linkId": link.pk}, created_by=by)  # fmt: skip
                automation.plan_submission(c)
            automation.plan_joining(c)
    except IntegrityError:
        raise HrAutomationError("The employee code was reserved by another candidate.", "code_taken", 409)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "reopened", "Onboarding reopened", actor_type="hr", actor_name=by)
    log_action(request, "update", "onboarding", record_id=c.pk, description=f"Onboarding {c.ref_no}: reopened")
    return c


# ─────────────────────────── verification ───────────────────────────


def review(c, items, request):
    """[{kind: section|document, key|id, decision: verified|correction|waived, reason}] -> applied together."""
    if c.status not in C.REVIEWABLE:
        raise HrAutomationError("The candidate has not submitted the form yet.", "not_submitted", 409)
    if not isinstance(items, list) or not items:
        raise HrAutomationError("Choose what to verify.", "items", field="items")
    secs = records.sections_by_key(c)
    docs = {d.pk: d for d in records.current_documents(c)}
    by_key = {d.doc_type: d for d in docs.values()}
    plan = []
    for raw in items:
        raw = raw or {}
        kind = str(raw.get("kind") or "").strip()
        decision = str(raw.get("decision") or "").strip()
        reason = str(raw.get("reason") or "").strip()[:NOTES_MAX]
        if kind == "section":
            section = secs.get(str(raw.get("key") or ""))
            if section is None or not records.section_applicable(c, section.key):
                raise HrAutomationError(f"Unknown section '{raw.get('key')}'.", "item", field="items")
            if decision not in ("verified", "correction"):
                raise HrAutomationError("A section is verified or sent back for correction.", "decision", field="items")
            target = section
        elif kind == "document":
            doc = docs.get(_id(raw.get("id"))) if raw.get("id") not in (None, "") else by_key.get(str(raw.get("key")))
            if doc is None:
                raise HrAutomationError("Unknown document.", "item", field="items")
            if decision not in ("verified", "correction", "waived"):
                raise HrAutomationError("A document is verified, sent back or waived.", "decision", field="items")
            if decision == "verified" and not doc.file:
                raise HrAutomationError(
                    f"{doc.label} was not uploaded: it can't be verified.", "no_file", field="items"
                )
            target = doc
        else:
            raise HrAutomationError("kind must be section or document.", "item", field="items")
        if decision == "correction" and not reason:
            raise HrAutomationError("Give the reason for the correction.", "reason", field="items")
        plan.append((kind, target, decision, reason))
    by = hr_name(request)
    t = now()
    counts = {"verified": 0, "correction": 0, "waived": 0}
    with transaction.atomic():
        for kind, target, decision, reason in plan:
            target.status = decision
            target.remark = reason if decision != "verified" else (reason or "")
            target.reviewed_by, target.reviewed_at = by, t
            if kind == "section":
                target.locked = decision == "verified"
                target.save(update_fields=["status", "remark", "reviewed_by", "reviewed_at", "locked", "updated_at"])
            else:
                target.save(update_fields=["status", "remark", "reviewed_by", "reviewed_at"])
            counts[decision] += 1
        after_review(c, by=by)
    summary = ", ".join(f"{n} {word}" for word, n in (("verified", counts["verified"]), ("sent back", counts["correction"]),
                                                       ("waived", counts["waived"])) if n)  # fmt: skip
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "reviewed", f"Verification: {summary}", actor_type="hr", actor_name=by,
                 detail="\n".join(f"{getattr(t_, 'label', None) or C.SECTION_LABEL.get(getattr(t_, 'key', ''), '')}: "
                                  f"{d}{(' - ' + r) if r else ''}" for _k, t_, d, r in plan))  # fmt: skip
    return c


def correction_items(c) -> list[dict]:
    items = []
    for section in c.sections.all():
        if section.status == "correction" and records.section_applicable(c, section.key):
            items.append({"kind": "section", "key": section.key, "label": C.SECTION_LABEL[section.key],
                          "reason": section.remark})  # fmt: skip
    for doc in records.current_documents(c):
        if doc.status == "correction" or (doc.requested_extra and doc.status == "missing"):
            items.append({"kind": "document", "key": doc.doc_type, "label": doc.label, "reason": doc.remark})
    return items


def request_corrections(c, data, request):
    """One correction request from every item marked for correction (and every extra document asked for): status
    correction_required, only those items editable, the correction email + reminder + the deadline's overdue check."""
    from ..models import OnboardingCandidate, OnboardingCorrection

    if c.status not in C.REVIEWABLE:
        raise HrAutomationError("The candidate has not submitted the form yet.", "not_submitted", 409)
    items = correction_items(c)
    if not items:
        raise HrAutomationError("Mark at least one section or document for correction first.", "nothing_to_correct")
    days = _int(
        data, "deadlineDays", 1, 30, label="Days to correct", default=records.settings_row().correction_days or 2
    )
    message = _text(data, "message", label="The message", limit=NOTES_MAX)
    by = hr_name(request)
    with transaction.atomic():
        c.corrections.filter(resolved_at__isnull=True).update(resolved_at=now())
        correction = OnboardingCorrection.objects.create(
            candidate=c, items=items, message=message, requested_by=by, deadline=ist_today() + timedelta(days=days)
        )
        OnboardingCandidate.objects.filter(pk=c.pk).update(overdue=False)
        c.overdue = False
        set_status(c, "correction_required", by=by)
        automation.plan_correction(c, correction, by=by)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "corrections_requested",
                 f"Corrections requested ({len(items)} item{'s' if len(items) != 1 else ''})", actor_type="hr",
                 actor_name=by, detail="\n".join(f"{i['label']}: {i['reason']}" for i in items),
                 data={"correctionId": correction.pk})  # fmt: skip
    log_action(request, "update", "onboarding", record_id=c.pk,
               description=f"Onboarding {c.ref_no}: {len(items)} correction(s) requested")  # fmt: skip
    return c


def request_document(c, data, request):
    """HR asks for one more document (or switches on one that was not applicable). With sendNow (default) and a
    submitted form it goes out at once as a correction request (only that document opens)."""
    from ..models import OnboardingDocument

    _open(c)
    if c.status not in C.REVIEWABLE + C.PRE_SUBMIT:
        raise HrAutomationError("Documents can't be requested at this stage.", "invalid_stage", 409)
    label = _text(data, "label", required=True, label="The document name", limit=120)
    requirement = _text(data, "requirement") or "mandatory"
    if requirement not in ("mandatory", "optional"):
        raise HrAutomationError("The requirement must be mandatory or optional.", "requirement", field="requirement")
    reason = _text(data, "reason", label="The reason", limit=NOTES_MAX)
    key = _text(data, "key", limit=40).lower()
    if key and not KEY_RE.match(key):
        raise HrAutomationError("The key may use small letters, digits and _ only.", "key", field="key")
    existing = c.documents.filter(superseded=False, doc_type=key).first() if key else None
    by = hr_name(request)
    with transaction.atomic():
        if existing is not None:
            if records.applicable(existing) and existing.status != "missing":
                raise HrAutomationError(
                    f"{existing.label} is already part of this onboarding: send it back for correction instead.",
                    "document_exists",
                    409,
                )
            existing.requirement, existing.requested_extra, existing.remark = requirement, True, reason
            existing.label = label or existing.label
            existing.save(update_fields=["requirement", "requested_extra", "remark", "label"])
            doc = existing
        else:
            if not key:
                base = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")[:30] or "document"
                key = f"extra_{base}"
                n = 2
                while c.documents.filter(doc_type=key).exists():
                    key = f"extra_{base}_{n}"
                    n += 1
            doc = OnboardingDocument.objects.create(
                candidate=c, doc_type=key, label=label, requirement=requirement, remark=reason, requested_extra=True,
                sort=1000 + c.documents.count(),
            )  # fmt: skip
        activity.log(C.MODULE, C.REF_TYPE, c.pk, "document_requested", f"Document requested: {doc.label}",
                     actor_type="hr", actor_name=by, detail=reason)  # fmt: skip
        send = _flag(data.get("sendNow", True), "sendNow")
        if send and c.status in C.REVIEWABLE:
            request_corrections(c, data, request)
    return c


def reveal(c, field, request) -> dict:
    labels = {"aadhaar": "Aadhaar number", "pan": "PAN number", "account": "Bank account number"}
    if field not in labels:
        raise HrAutomationError("field must be aadhaar, pan or account.", "field", field="field")
    personal = records.one(c, "personal")
    bank = records.one(c, "bank")
    cipher = {
        "aadhaar": personal.aadhaar_number if personal else "",
        "pan": personal.pan_number if personal else "",
        "account": bank.account_number if bank else "",
    }[field]
    value = crypto.decrypt(cipher)
    if value is None:
        raise HrAutomationError("This value can't be read any more (the server's secret changed).", "unreadable", 409)
    if not value:
        raise HrAutomationError("Nothing is saved for this field.", "not_found", 404)
    by = hr_name(request)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "data_revealed", f"{labels[field]} viewed", actor_type="hr", actor_name=by)
    log_action(request, "reveal", "onboarding", record_id=c.pk,
               description=f"Onboarding {c.ref_no}: {labels[field]} viewed")  # fmt: skip
    return {"field": field, "value": value}


# ─────────────────────────── employment ───────────────────────────


def update_employment(c, data, request):
    from .. import salary_split
    from ..models import DepartmentManager, Employee, ShiftTemplate

    _open(c)
    records.ensure_rows(c)
    employment = c.employment
    by = hr_name(request)
    salary_changed = False
    with transaction.atomic():
        if "employeeCode" in data:
            code = _text(data, "employeeCode", required=True, label="Employee code", limit=40)
            if code != c.proposed_employee_code:
                c.proposed_employee_code = _code(data, "employeeCode", exclude_id=c.pk)
                try:
                    with transaction.atomic():
                        c.save(update_fields=["proposed_employee_code", "updated_at"])
                except IntegrityError:
                    raise HrAutomationError("This employee code was reserved a moment ago.", "code_taken", 409)
            employment.employee_code = c.proposed_employee_code
        if {"branchId", "departmentId", "designationId"} & set(data.keys()):
            c.branch, c.department, c.designation = _branch_and_org(data, request, current=c)
            c.save(update_fields=["branch", "department", "designation", "updated_at"])
            employment.branch, employment.department, employment.designation = c.branch, c.department, c.designation
        if "reportingManagerId" in data:
            mid = _id(data.get("reportingManagerId"))
            if mid is None:
                employment.reporting_manager = None
            else:
                manager = Employee.objects.filter(pk=mid, status="active").first()
                if manager is None or not DepartmentManager.objects.filter(employee=manager, is_active=True).exists():
                    raise HrAutomationError(
                        "Choose an active Department Head as the reporting manager.", "reportingManagerId",
                        field="reportingManagerId",
                    )  # fmt: skip
                employment.reporting_manager = manager
        if "salaryAmount" in data or "salaryBreakup" in data:
            if not salary_allowed(request):
                raise HrAutomationError("Your account may not see or change salaries.", "salary_hidden", 403)
            amount = employment.salary_amount
            if "salaryAmount" in data:
                try:
                    amount = records.money(data.get("salaryAmount"))
                except ValueError:
                    raise HrAutomationError("The salary must be an amount.", "salaryAmount", field="salaryAmount")
                if amount is not None and not 0 < amount < 100000000:
                    raise HrAutomationError("The salary must be more than 0.", "salaryAmount", field="salaryAmount")
            stored = None
            if employment.salary_breakup:
                parsed, _err = salary_split.parse_breakup(employment.salary_breakup)
                stored = parsed
            submitted = data.get("salaryBreakup") if data.get("salaryBreakup") not in (None, "") else None
            breakup, error = salary_split.resolve(
                amount, submitted, stored, total_changed=amount != employment.salary_amount
            )
            if error:
                raise HrAutomationError(error, "salaryBreakup", field="salaryBreakup")
            new_json = {salary_split.JSON_KEYS[k]: str(v) for k, v in breakup.items()} if breakup else None
            salary_changed = amount != employment.salary_amount or new_json != employment.salary_breakup
            employment.salary_amount, employment.salary_breakup = amount, new_json
            if salary_changed:
                employment.salary_confirmed_by, employment.salary_confirmed_at = "", None
        if "shiftId" in data:
            sid = _id(data.get("shiftId"))
            if sid is None:
                employment.shift = None
            else:
                shift = ShiftTemplate.objects.filter(pk=sid, is_active=True, shift_type="staff").first()
                if shift is None or (shift.branch_id and shift.branch_id != c.branch_id):
                    raise HrAutomationError("Choose an active staff shift of the candidate's unit.", "shiftId",
                                            field="shiftId")  # fmt: skip
                employment.shift = shift
        if "saturdayOff" in data:
            employment.saturday_off = _flag(data["saturdayOff"], "saturdayOff")
        if "actualJoiningDate" in data:
            employment.actual_joining_date = _date(data, "actualJoiningDate", label="Joining date")
        if "probationMonths" in data:
            employment.probation_months = _int(data, "probationMonths", 0, 24, label="Probation months")
        for key, attr in (("pfApplicable", "pf_applicable"), ("esiApplicable", "esi_applicable")):
            if key in data:
                setattr(employment, attr, _flag(data[key], key))
        if "notes" in data:
            employment.notes = _text(data, "notes", limit=NOTES_MAX)
        employment.updated_by = by
        employment.save()
        refresh(c, by=by)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "employment_updated", "Employment details saved", actor_type="hr",
                 actor_name=by, detail="Salary changed: confirmation needed again" if salary_changed else "")  # fmt: skip
    log_action(request, "update", "onboarding", record_id=c.pk, description=f"Onboarding {c.ref_no}: employment saved")
    return c


def confirm_salary(c, request):
    _open(c)
    records.ensure_rows(c)
    employment = c.employment
    if not employment.salary_amount:
        raise HrAutomationError("Enter the approved salary first.", "no_salary")
    by = hr_name(request)
    if not employment.salary_confirmed_at:
        employment.salary_confirmed_by, employment.salary_confirmed_at = by, now()
        employment.save(update_fields=["salary_confirmed_by", "salary_confirmed_at", "updated_at"])
        # (no figure in the timeline or the audit line: a View-only account reads them)
        activity.log(C.MODULE, C.REF_TYPE, c.pk, "salary_confirmed", "Salary confirmed", actor_type="hr", actor_name=by)
        log_action(request, "update", "onboarding", record_id=c.pk,
                   description=f"Onboarding {c.ref_no}: salary confirmed")  # fmt: skip
        refresh(c, by=by)
    return c


# ─────────────────────────── letters ───────────────────────────


def issue_letters(c, data, request):
    from ..models import LetterTemplate

    if c.status not in C.POST_VERIFY:
        raise HrAutomationError("Company letters are issued after the candidate's details are verified.",
                                "not_verified", 409)  # fmt: skip
    letters.ensure_defaults()
    keys = data.get("templateKeys")
    if keys in (None, "", []):
        keys = records.required_letter_keys()
    if not isinstance(keys, list) or not keys:
        raise HrAutomationError("Choose the letters to issue.", "templateKeys", field="templateKeys")
    keys = list(dict.fromkeys(str(k) for k in keys))
    templates = {t.key: t for t in LetterTemplate.objects.filter(module=C.MODULE, key__in=keys)}
    unknown = [k for k in keys if k not in templates]
    if unknown:
        raise HrAutomationError(f"Unknown letter template: {', '.join(unknown)}.", "template", field="templateKeys")
    inactive = [templates[k].name for k in keys if not templates[k].is_active]
    if inactive:
        raise HrAutomationError(f"Switched off: {', '.join(inactive)}.", "inactive", 409)
    employment = records.one(c, "employment")
    salary_letters = [templates[k].name for k in keys if uses_salary(templates[k])]
    if salary_letters and request is not None and not variables.salary_visible(request):
        raise HrAutomationError(
            f"Your account may not see salaries, so it can't issue: {', '.join(salary_letters)}.", "salary_hidden", 403
        )
    if any(templates[k].salary_related for k in keys) and not (employment and employment.salary_confirmed_at):
        raise HrAutomationError(
            "Salary letters are issued only after the salary is confirmed.", "salary_not_confirmed", 409
        )
    send = _flag(data.get("send", True), "send")
    by = hr_name(request)
    with transaction.atomic():
        values = letter_values(c, request)
        issued = [
            letters.issue(templates[k], module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk, values=values, issued_by=by)
            for k in keys
        ]
        c.letters_issued_at = now()
        c.save(update_fields=["letters_issued_at", "updated_at"])
        if send:
            automation.on_letters(c, issued, by=by)
        refresh(c, by=by)
    log_action(request, "letter_issue", "onboarding", record_id=c.pk,
               description=f"Onboarding {c.ref_no}: " + ", ".join(x.ref_no for x in issued))  # fmt: skip
    return c


def letter_of(c, letter_id):
    from ..models import IssuedLetter

    letter = IssuedLetter.objects.filter(pk=letter_id, module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk).first()
    if letter is None:
        raise HrAutomationError("Letter not found.", "not_found", 404)
    return letter


def revoke_letter(c, letter_id, data, request):
    letter = letter_of(c, letter_id)
    by = hr_name(request)
    letters.revoke(letter, data.get("reason"), by=by)
    refresh(c, by=by)
    log_action(request, "letter_revoke", "onboarding", record_id=c.pk,
               description=f"Onboarding {c.ref_no}: letter {letter.ref_no} revoked")  # fmt: skip
    return c


# ─────────────────────────── joining ───────────────────────────


def confirm_joining(c, data, request):
    from ..hr_automation import queue
    from ..models import LetterTemplate

    if c.status not in C.POST_VERIFY:
        raise HrAutomationError("Joining is confirmed after the candidate's details are verified.", "not_verified", 409)
    joined_on = _date(data, "actualJoiningDate", label="The joining date", required=True)
    if joined_on > ist_today():
        raise HrAutomationError("Joining can be confirmed on or after the joining day.", "future_date",
                                field="actualJoiningDate")  # fmt: skip
    if joined_on < ist_today() - timedelta(days=90):
        raise HrAutomationError("The joining date is too far in the past.", "actualJoiningDate",
                                field="actualJoiningDate")  # fmt: skip
    records.ensure_rows(c)
    by = hr_name(request)
    first_time = c.joined_at is None
    with transaction.atomic():
        c.employment.actual_joining_date = joined_on
        c.employment.updated_by = by
        c.employment.save(update_fields=["actual_joining_date", "updated_by", "updated_at"])
        c.joined_at = now()
        c.save(update_fields=["joined_at", "updated_at"])
        queue.cancel(C.MODULE, C.REF_TYPE, c.pk, "joining", "Joining confirmed")
        if c.status not in ("joined", "ready_for_approval"):
            set_status(c, "joined", by=by)
        report = None
        s = records.settings_row()
        if first_time and s.joining_report_on_join:
            tpl = LetterTemplate.objects.filter(module=C.MODULE, key="joining_report", is_active=True).first()
            if tpl is not None and not any(x.template_id == tpl.pk for x in records.active_letters(c)):
                report = letters.issue(tpl, module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk,
                                       values=letter_values(c, request), issued_by=by)  # fmt: skip
        refresh(c, by=by)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "joined", f"Joining confirmed: {joined_on.isoformat()}", actor_type="hr",
                 actor_name=by, detail=f"Joining report {report.ref_no} issued" if report else "")  # fmt: skip
    log_action(request, "update", "onboarding", record_id=c.pk,
               description=f"Onboarding {c.ref_no}: joined on {joined_on.isoformat()}")  # fmt: skip
    return c


# ─────────────────────────── tasks ───────────────────────────


def update_task(c, task_id, data, request):
    task = c.tasks.filter(pk=task_id).first()
    if task is None:
        raise HrAutomationError("Task not found.", "not_found", 404)
    by = hr_name(request)
    if "status" in data:
        status = _text(data, "status")
        if status not in ("open", "done"):
            raise HrAutomationError("status must be open or done.", "status", field="status")
        if status != task.status:
            task.status = status
            task.done_by, task.done_at = (by, now()) if status == "done" else ("", None)
    if "notes" in data:
        task.notes = _text(data, "notes", limit=NOTES_MAX)
    task.save()
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "task_updated", f"{task.label}: {task.status}", actor_type="hr",
                 actor_name=by, detail=task.notes)  # fmt: skip
    return task


# ─────────────────────────── settings ───────────────────────────

LIMITS = {
    "submissionDays": ("submission_days", 1, 30),
    "firstReminderHours": ("first_reminder_hours", 1, 240),
    "finalReminderHoursBefore": ("final_reminder_hours_before", 0, 240),
    "correctionDays": ("correction_days", 1, 30),
    "correctionReminderHours": ("correction_reminder_hours", 1, 240),
    "ackReminderHours": ("ack_reminder_hours", 1, 240),
    "joiningReminderDaysBefore": ("joining_reminder_days_before", 0, 14),
}


def _document_requirements(raw) -> list[dict]:
    if not isinstance(raw, list) or not raw:
        raise HrAutomationError("documentRequirements must be a list.", "documentRequirements")
    if len(raw) > 40:
        raise HrAutomationError("At most 40 documents.", "documentRequirements")
    out, seen = [], set()
    for item in raw:
        item = item or {}
        key = str(item.get("key") or "").strip()
        label = str(item.get("label") or "").strip()
        if not KEY_RE.match(key):
            raise HrAutomationError(f"Document key '{key}': small letters, digits and _ only.", "documentRequirements")
        if key in seen:
            raise HrAutomationError(f"Document key '{key}' is listed twice.", "documentRequirements")
        if not label or len(label) > 120:
            raise HrAutomationError(f"Document '{key}' needs a name (at most 120 characters).", "documentRequirements")
        fresher = str(item.get("fresher") or "").strip()
        experienced = str(item.get("experienced") or "").strip()
        if fresher not in C.REQUIREMENTS or experienced not in C.REQUIREMENTS:
            raise HrAutomationError(f"Document '{key}': mandatory, optional or not_applicable.", "documentRequirements")
        seen.add(key)
        out.append({"key": key, "label": label, "fresher": fresher, "experienced": experienced,
                    "helpText": str(item.get("helpText") or "").strip()[:300]})  # fmt: skip
    return out


def _letter_keys(raw, key) -> list[str]:
    from ..models import LetterTemplate

    if not isinstance(raw, list):
        raise HrAutomationError(f"{key} must be a list of letter template keys.", key, field=key)
    keys = list(dict.fromkeys(str(k) for k in raw))
    known = set(LetterTemplate.objects.filter(module=C.MODULE, key__in=keys).values_list("key", flat=True))
    unknown = [k for k in keys if k not in known]
    if unknown:
        raise HrAutomationError(f"Unknown letter template: {', '.join(unknown)}.", key, field=key)
    return keys


def update_settings(data, request):
    from ..models import OnboardingSettings

    if get_branch_scope(request) is not None:
        raise HrAutomationError(
            "These settings are company-wide: a branch login can look but not change them.", "branch_scope", 403
        )
    letters.ensure_defaults()
    row = OnboardingSettings.get()
    fields = {}
    for key, (attr, lo, hi) in LIMITS.items():
        if key in data:
            fields[attr] = _int(data, key, lo, hi)
            if fields[attr] is None:
                raise HrAutomationError(f"{key} must be between {lo} and {hi}.", key, field=key)
    for key, attr, limit in (("reportingTime", "reporting_time", 50), ("reportingLocation", "reporting_location", 300),
                             ("hrContactName", "hr_contact_name", 120), ("hrContactPhone", "hr_contact_phone", 40)):  # fmt: skip
        if key in data:
            fields[attr] = _text(data, key, limit=limit)
    if "hrContactEmail" in data:
        fields["hr_contact_email"] = _email(data, "hrContactEmail", required=False)
    for key, attr in (("enabled", "enabled"), ("joiningReportOnJoin", "joining_report_on_join"),
                      ("requireOtp", "require_otp")):  # fmt: skip
        if key in data:
            fields[attr] = _flag(data[key], key)
    if "documentRequirements" in data:
        fields["document_requirements"] = _document_requirements(data["documentRequirements"])
    if "lettersAfterVerification" in data:
        fields["letters_after_verification"] = _letter_keys(
            data["lettersAfterVerification"], "lettersAfterVerification"
        )
    if "lettersAfterInsert" in data:
        fields["letters_after_insert"] = _letter_keys(data["lettersAfterInsert"], "lettersAfterInsert")
    if "languages" in data:
        langs = data["languages"]
        if not isinstance(langs, list) or not langs or any(x not in C.LANGUAGES for x in langs) or "en" not in langs:
            raise HrAutomationError("languages: English plus any of " + ", ".join(C.LANGUAGES) + ".", "languages")
        fields["languages"] = list(dict.fromkeys(langs))
    for attr, value in fields.items():
        setattr(row, attr, value)
    row.updated_by = hr_name(request)
    row.save()
    log_action(request, "update", "onboarding", record_id=row.pk, description="Onboarding settings saved",
               new_values={k: v for k, v in fields.items() if k != "document_requirements"})  # fmt: skip
    return row
