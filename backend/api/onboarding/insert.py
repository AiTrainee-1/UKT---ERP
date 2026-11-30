""" "Insert into HRMS": the verified candidate becomes a staff Employee, in ONE transaction.

    the Employee            employee_views._create_employee_from_data (the same path as Add Employee: code check, unit
                            code, salary + 50/50 split, photo compressed into photo_url), then the columns it does not
                            take (UAN, nationality, reporting manager, probation end)
    documents               every verified document -> an EmployeeDocument (constants.EMPLOYEE_DOCUMENT_CATEGORY; others
                            "staff_letter"); the photo is the employee photo instead
    shift                   EmployeeShiftAssignment from the joining date (Saturday off as configured)
    HOD                     an explicit ManagerEmployeeAssignment only when the reporting manager is not the department's
                            Department Head (the department rule covers the rest)
    tasks                   biometric enrolment, ID card, mobile activation
    letters                 the candidate's issued letters linked to the employee
    the candidate           status inserted, inserted_at / by, employee

Any failure rolls all of it back (400 insert_failed / 409 validation_failed). Idempotent: the candidate row is locked
first, and an inserted candidate answers its employee again. After the commit: the waiting emails stop, the portal closes,
the letters after insert are issued and the welcome email is queued.
"""

from __future__ import annotations

import base64
import logging

from django.core.files.base import ContentFile
from django.db import transaction
from django.utils import timezone

from ..audit_utils import log_action
from ..hr_automation import activity, letters, portal
from ..hr_automation.errors import HrAutomationError
from . import automation, crypto, records, services
from . import constants as C

logger = logging.getLogger(__name__)


def add_months(d, months: int):
    """The same day `months` later (the month's last day when it is shorter)."""
    import calendar

    month = d.month - 1 + months
    year, month = d.year + month // 12, month % 12 + 1
    return d.replace(year=year, month=month, day=min(d.day, calendar.monthrange(year, month)[1]))


def _address(p) -> str:
    def block(prefix):
        parts = [getattr(p, f"{prefix}_{k}") for k in ("line1", "line2", "city", "district", "state")]
        text = ", ".join(x.strip() for x in parts if (x or "").strip())
        pincode = getattr(p, f"{prefix}_pincode")
        return f"{text} - {pincode}" if pincode else text

    current = block("current")
    if p.permanent_same:
        return current
    permanent = block("permanent")
    return f"{current}\nPermanent: {permanent}" if permanent else current


def _photo_data_url(c) -> str | None:
    doc = c.documents.filter(superseded=False, doc_type=C.PHOTO_KEY, status="verified").first()
    if doc is None or not doc.file:
        return None
    with doc.file.open("rb") as f:
        data = f.read()
    mime = doc.content_type if doc.content_type.startswith("image/") else "image/jpeg"
    return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"


def employee_data(c) -> dict:
    """The camelCase dict _create_employee_from_data takes (the Add Employee body)."""
    p = c.personal
    bank = c.bank
    employment = c.employment
    aadhaar = crypto.decrypt(p.aadhaar_number) or ""
    pan = crypto.decrypt(p.pan_number) or ""
    id_proof = " | ".join(x for x in (f"Aadhaar {aadhaar}" if aadhaar else "", f"PAN {pan}" if pan else "") if x)
    emergency = " ".join(
        x
        for x in (p.emergency_name, f"({p.emergency_relation})" if p.emergency_relation else "", p.emergency_phone)
        if x
    )
    return {
        "employeeCode": employment.employee_code or c.proposed_employee_code,
        "firstName": c.first_name,
        "lastName": c.last_name,
        "phone": p.mobile or c.phone,
        "email": p.personal_email or c.email,
        "employmentType": "staff",
        "branchId": c.branch_id,
        "departmentId": c.department_id,
        "designationId": c.designation_id,
        "joinDate": employment.actual_joining_date.isoformat(),
        "salaryType": "monthly",
        "salaryAmount": str(employment.salary_amount) if employment.salary_amount is not None else None,
        "salaryBreakup": employment.salary_breakup or None,
        "dateOfBirth": p.date_of_birth.isoformat() if p.date_of_birth else None,
        "gender": p.gender or None,
        "address": _address(p) or None,
        "bankName": bank.bank_name or None,
        "bankAccount": crypto.decrypt(bank.account_number) or None,
        "bankIfsc": bank.ifsc or None,
        "esiNumber": p.esi_number or None,
        "idProof": id_proof or None,
        "fatherName": p.father_or_spouse_name or None,
        "bloodGroup": p.blood_group or None,
        "emergencyContact": emergency or None,
        "photoUrl": _photo_data_url(c),
    }


def _documents(c, emp, by: str) -> int:
    from ..models import EmployeeDocument

    n = 0
    for doc in c.documents.filter(superseded=False, status="verified").exclude(doc_type=C.PHOTO_KEY).order_by("sort"):
        if not doc.file:
            continue
        with doc.file.open("rb") as f:
            content = f.read()
        row = EmployeeDocument(
            employee=emp,
            category=C.EMPLOYEE_DOCUMENT_CATEGORY.get(doc.doc_type, C.OTHER_DOCUMENT_CATEGORY),
            original_filename=doc.original_filename or doc.label,
            uploaded_by=f"Onboarding {c.ref_no} ({by})"[:200],
        )
        row.file.save(doc.original_filename or f"{doc.doc_type}.pdf", ContentFile(content), save=False)
        row.save()
        n += 1
    return n


def _shift(c, emp, by: str):
    from ..models import EmployeeShiftAssignment

    employment = c.employment
    return EmployeeShiftAssignment.objects.create(
        employee=emp,
        shift=employment.shift,
        effective_from=employment.actual_joining_date,
        assigned_by=by,
        notes=f"Staff Onboarding {c.ref_no}",
        saturday_off=employment.saturday_off,
    )


def _hod(c, emp) -> bool:
    """An individual HOD assignment only when HR chose someone other than the department's Department Head."""
    from ..models import DepartmentManager, ManagerEmployeeAssignment

    manager_emp = c.employment.reporting_manager
    if manager_emp is None:
        return False
    default = records.department_hod(c.department_id)
    if default is not None and default.employee_id == manager_emp.pk:
        return False
    dm = DepartmentManager.objects.filter(employee=manager_emp, is_active=True).first()
    if dm is None:
        raise HrAutomationError("The reporting manager is no longer an active Department Head.", "reporting_manager")
    ManagerEmployeeAssignment.objects.get_or_create(manager=dm, employee=emp)
    return True


def insert(c, request):
    """Returns (candidate, employee, created). Raises HrAutomationError with the reason; nothing is left half done."""
    from ..employee_views import _create_employee_from_data
    from ..models import Employee, IssuedLetter, OnboardingCandidate, OnboardingTask

    by = services.hr_name(request)
    try:
        with transaction.atomic():
            c = (
                OnboardingCandidate.objects.select_for_update(of=("self",))
                .select_related("branch", "department", "designation")
                .get(pk=c.pk)
            )
            if c.status == "inserted" and c.employee_id:
                emp = Employee.objects.filter(pk=c.employee_id).first()
                if emp is not None:
                    return c, emp, False
            if c.status in C.CANCELLED:
                raise HrAutomationError("This onboarding was cancelled.", "closed", 409)
            if c.status != "ready_for_approval":
                failing = [v for v in records.validation(c) if not v["ok"]]
                raise HrAutomationError(
                    "The candidate is not ready for the final approval.", "validation_failed", 409, checks=failing
                )
            failing = [v for v in records.validation(c) if not v["ok"]]
            if failing:
                raise HrAutomationError(
                    "Complete every check before inserting: " + ", ".join(v["label"] for v in failing),
                    "validation_failed",
                    409,
                    checks=failing,
                )
            data = employee_data(c)
            emp, error, _warnings = _create_employee_from_data(data, request, strict=bool(c.last_name))
            if error:
                raise HrAutomationError(f"The employee could not be created: {error}", "insert_failed", 400)
            p = c.personal
            employment = c.employment
            extra = {}
            if p.uan_number:
                extra["uan_number"] = p.uan_number
            if p.nationality:
                extra["nationality"] = p.nationality
            if employment.reporting_manager_id:
                extra["reporting_manager_id"] = employment.reporting_manager_id
            else:
                hod = records.department_hod(c.department_id)
                if hod is not None:
                    extra["reporting_manager_id"] = hod.employee_id
            if employment.probation_months:
                extra["probation_end_date"] = add_months(employment.actual_joining_date, employment.probation_months)
            if extra:
                Employee.objects.filter(pk=emp.pk).update(**extra)
            documents = _documents(c, emp, by)
            _shift(c, emp, by)
            explicit_hod = _hod(c, emp)
            for key, label in C.TASKS:
                OnboardingTask.objects.get_or_create(candidate=c, key=key, defaults={"label": label})
            IssuedLetter.objects.filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk).update(employee=emp)
            c.employee = emp
            c.inserted_at = timezone.now()
            c.inserted_by = by
            c.overdue = False
            c.save(update_fields=["employee", "inserted_at", "inserted_by", "overdue", "updated_at"])
            services.set_status(c, "inserted", by=by)
    except HrAutomationError:
        raise
    except Exception as exc:  # anything the database refused: nothing was kept
        logger.exception("Insert into HRMS failed for onboarding candidate %s", c.pk)
        raise HrAutomationError(f"The employee could not be created: {exc}", "insert_failed", 400)

    # after the commit: none of this can undo the employee
    portal.revoke(C.REF_TYPE, c.pk, C.PORTAL_PURPOSE)
    issued_ids = []
    try:
        letters.ensure_defaults()
        from ..models import LetterTemplate

        keys = [str(k) for k in records.settings_row().letters_after_insert or []]
        for tpl in LetterTemplate.objects.filter(module=C.MODULE, key__in=keys, is_active=True):
            letter = letters.issue(
                tpl,
                module=C.MODULE,
                ref_type=C.REF_TYPE,
                ref_id=c.pk,
                values=services.letter_values(c, request, employee=emp),
                employee=emp,
                issued_by=by,
            )
            issued_ids.append(letter.pk)
    except Exception:
        logger.exception("Letters after insert failed for onboarding candidate %s", c.pk)
        activity.log(C.MODULE, C.REF_TYPE, c.pk, "letters_failed", "The letters after insert could not be issued",
                     actor_type="system")  # fmt: skip
    automation.on_inserted(c, issued_ids, by=by)
    # Recruitment & Workforce (2026-11-30): the linked applicant -> hired, the hiring requirement's filled count (never
    # undoes the insert: integration.safe)
    from ..recruitment_plus import integration as recruitment

    recruitment.safe(recruitment.on_onboarding_inserted, c, emp, by)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        c.pk,
        "inserted",
        f"Inserted into HRMS as {emp.employee_code}",
        actor_type="hr",
        actor_name=by,
        detail=f"{documents} document(s) linked"
        + ("; reporting manager assigned individually" if explicit_hod else ""),
        data={"employeeId": emp.pk},
    )
    log_action(
        request,
        "create",
        "onboarding",
        record_id=c.pk,
        description=f"Onboarding {c.ref_no}: inserted into HRMS as employee {emp.employee_code} (id {emp.pk})",
    )
    log_action(
        request,
        "create",
        "employees",
        record_id=emp.pk,
        description=f"Created employee {emp.employee_code} -{emp.first_name} {emp.last_name} (Staff Onboarding {c.ref_no})",
    )
    return c, emp, True
