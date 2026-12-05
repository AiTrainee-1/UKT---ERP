from decimal import Decimal
from typing import TYPE_CHECKING

from . import approval_workflow as approval, salary_split
from .notification_targets import target_for

if TYPE_CHECKING:
    from .models import Employee


def _float_or_none(value) -> float | None:
    if value is None:
        return None
    return float(value)


def _production_split(emp) -> dict | None:
    if not hasattr(emp, "production_split"):
        return None
    from .salary_revision.production_split import api_json

    return api_json(emp)


def _dt(value):
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        text = value.isoformat()
        if text.endswith("+00:00"):
            return text[:-6] + "Z"
        return text
    return value


def department_json(dept, employee_count: int | None = None, branch_name: str | None = None) -> dict:
    data = {
        "id": dept.id,
        "name": dept.name,
        "description": dept.description,
        # Staff or Production (org_category.py); the branch tells two same-named departments apart in a picker.
        "category": dept.category or "staff",
        "branchId": dept.branch_id,
    }
    if branch_name is not None:
        data["branchName"] = branch_name
    if employee_count is not None:
        data["employeeCount"] = employee_count
    return data


def employee_json(emp, department_name: str | None = None) -> dict:
    designation_title = None
    if hasattr(emp, "designation") and emp.designation_id and emp.designation:
        designation_title = emp.designation.title
    branch_name = None
    branch_code = None
    branch_address = None
    branch_lat = None
    branch_lng = None
    if hasattr(emp, "branch") and emp.branch_id and emp.branch:
        branch_name = emp.branch.name
        branch_code = emp.branch.code
        branch_address = emp.branch.address or emp.branch.location
        branch_lat = _float_or_none(emp.branch.geofence_lat)
        branch_lng = _float_or_none(emp.branch.geofence_lng)
    reporting_manager = None
    if hasattr(emp, "reporting_manager") and emp.reporting_manager_id and emp.reporting_manager:
        mgr = emp.reporting_manager
        mgr_title = None
        if mgr.designation_id and mgr.designation:
            mgr_title = mgr.designation.title
        reporting_manager = {
            "id": mgr.id,
            "name": f"{mgr.first_name} {mgr.last_name}".strip(),
            "designationTitle": mgr_title,
        }
    return {
        "id": emp.id,
        "employeeCode": emp.employee_code,
        "firstName": emp.first_name,
        "lastName": emp.last_name,
        "name": f"{emp.first_name} {emp.last_name}".strip(),
        "gender": emp.gender,
        "dateOfBirth": emp.date_of_birth.isoformat() if emp.date_of_birth else None,
        "email": emp.email,
        "phone": emp.phone,
        "photoUrl": emp.photo_url,
        "bloodGroup": emp.blood_group,
        "emergencyContact": emp.emergency_contact,
        "role": emp.role,
        "employmentType": emp.employment_type,
        "departmentId": emp.department_id,
        "departmentName": department_name,
        "designationId": emp.designation_id,
        "designationTitle": designation_title,
        "branchId": emp.branch_id,
        "branchName": branch_name,
        "branchCode": branch_code,
        "branchAddress": branch_address,
        "branchLat": branch_lat,
        "branchLng": branch_lng,
        "unitCode": emp.unit_code,
        "salaryType": emp.salary_type,
        "salaryAmount": _float_or_none(emp.salary_amount),
        # The mandatory 50% + 50% split of salaryAmount (salary_split.py), or null when none is recorded.
        "salaryBreakup": salary_split.json_of(emp),
        "salaryPerShift": _float_or_none(emp.salary_per_shift),
        # Production employees only: the Overall Shift Salary (salaryPerShift) in two parts, as in force now:
        # {shiftSalary, others, overall, recorded} (salary_revision/production_split.api_json; nothing recorded = the whole
        # rate is the Per-Day Shift Salary, recorded false); null without a rate.
        "productionSplit": _production_split(emp),
        # Production employees only: weekly | biweekly | monthly (production_cycles.py), null = not assigned yet.
        "productionPayCycle": emp.production_pay_cycle,
        "status": emp.status,
        "bankName": emp.bank_name,
        "bankAccount": emp.bank_account,
        "bankIfsc": emp.bank_ifsc,
        "idProof": emp.id_proof,
        "pfNumber": emp.pf_number,
        "esiNumber": emp.esi_number,
        "uanNumber": emp.uan_number,
        "address": emp.address,
        "joinDate": emp.join_date,
        "fatherName": emp.father_name,
        "motherName": emp.mother_name,
        "biometricDeviceId": emp.biometric_device_id,
        "hasPassword": bool(emp.password_hash),
        "passwordUpdatedAt": _dt(emp.password_updated_at),
        "locationTrackingEnabled": emp.location_tracking_enabled,
        "coEmpEnabled": emp.co_emp_enabled,
        # TDS category (pf_esi.py): tax deducted at source, never together with Co Emp. tdsPercent is null unless tdsEnabled.
        "tdsEnabled": emp.tds_enabled,
        "tdsPercent": _float_or_none(emp.tds_percent) if emp.tds_enabled else None,
        "nationality": emp.nationality,
        "workstation": emp.workstation,
        "zone": emp.zone,
        "staffTier": emp.staff_tier,
        "reportingManagerId": emp.reporting_manager_id,
        "reportingManager": reporting_manager,
        "isConfirmed": bool(emp.confirmation_date),
        "confirmationDate": emp.confirmation_date.isoformat() if emp.confirmation_date else None,
        "createdAt": _dt(emp.created_at),
    }


def family_dependent_json(dep) -> dict:
    return {
        "id": dep.id,
        "name": dep.name,
        "relation": dep.relation,
        "dateOfBirth": dep.date_of_birth.isoformat() if dep.date_of_birth else None,
        "isInsuranceNominee": dep.is_insurance_nominee,
        "coveredUnderHealthScheme": dep.covered_under_health_scheme,
    }


def co_portal_employee_json(emp) -> dict:
    """Safe-subset employee payload for the Co HRMS Portal's read-only sync
    (backend/api/co_portal_views.py). Deliberately a standalone dict literal
    rather than a filtered view of employee_json() -a field added there in
    the future (salary, bank, PF/ESI/UAN, etc.) must never leak into this
    external-facing endpoint just by inheriting it silently.
    """
    dept_name = emp.department.name if emp.department_id and emp.department else None
    designation_title = emp.designation.title if emp.designation_id and emp.designation else None
    branch_name = branch_code = None
    if emp.branch_id and emp.branch:
        branch_name = emp.branch.name
        branch_code = emp.branch.code
    return {
        "id": emp.id,
        "employeeCode": emp.employee_code,
        "firstName": emp.first_name,
        "lastName": emp.last_name,
        "gender": emp.gender,
        "dateOfBirth": emp.date_of_birth.isoformat() if emp.date_of_birth else None,
        "email": emp.email,
        "phone": emp.phone,
        "photoUrl": emp.photo_url,
        "status": emp.status,
        "employmentType": emp.employment_type,
        "departmentId": emp.department_id,
        "departmentName": dept_name,
        "designationId": emp.designation_id,
        "designationTitle": designation_title,
        "branchId": emp.branch_id,
        "branchName": branch_name,
        "branchCode": branch_code,
        "joinDate": emp.join_date,
        "updatedAt": _dt(emp.updated_at),
    }


def salary_record_json(record, employee_name: str | None = None) -> dict:
    return {
        "id": record.id,
        "employeeId": record.employee_id,
        "employeeName": employee_name,
        "month": record.month,
        "year": record.year,
        "amount": _float_or_none(record.amount),
        "type": record.type,
        "weekNumber": record.week_number,
        "status": record.status,
        "notes": record.notes,
        "createdAt": _dt(record.created_at),
    }


# The leave form's reason categories (models.LeaveRequest.REASON_CATEGORY_CHOICES), as the apps and the HR portal word them.
_REASON_CATEGORY_LABEL = {"sick": "Sick Leave", "emergency": "Emergency", "personal": "Personal", "other": "Other Reasons"}


def leave_request_json(record, employee_name: str | None = None, cfg=None) -> dict:
    emp = getattr(record, "employee", None)
    # Auto-derive name from the joined employee when caller doesn't supply it
    resolved_name = employee_name or (
        f"{emp.first_name} {emp.last_name}" if emp else None
    )
    return {
        "id": record.id,
        "employeeId": record.employee_id,
        "employeeName": resolved_name,
        "employeeCode": emp.employee_code if emp else None,
        "department": emp.department.name if emp and emp.department_id and emp.department else None,
        "designation": emp.designation.title if emp and emp.designation_id and emp.designation else None,
        "type": record.type,
        "startDate": record.start_date,
        "endDate": record.end_date,
        "totalDays": float(record.total_days) if record.total_days is not None else 1,
        "isHalfDay": record.is_half_day,
        "halfDaySlot": record.half_day_slot,
        "reason": record.reason,
        # added 2026-10-31: the reason the employee picked ("sick" | "emergency" | "personal" | "other", "" on older
        # requests) and its words. Descriptive only: no leave type or balance depends on it.
        "reasonCategory": getattr(record, "reason_category", "") or "",
        "reasonCategoryLabel": _REASON_CATEGORY_LABEL.get(getattr(record, "reason_category", "") or ""),
        "status": record.status,
        "hrComment": record.hr_comment,
        "approvedBy": record.approved_by,
        "approverRole": record.approver_role,
        "createdAt": _dt(record.created_at),
        # The approval pipeline: who it waits for now and how far it has got (approval_workflow.py)
        "approval": approval.progress("leave", record, cfg),
    }


def notification_json(record, employee_name: str | None = None, context: dict | None = None) -> dict:
    """`context`: notification_targets.build_context of the whole page, so the targets of a list cost no query per row."""
    return {
        "id": record.id,
        "employeeId": record.employee_id,
        "employeeName": employee_name,
        "type": record.type,
        "title": record.title or "",
        "message": record.message,
        "isRead": record.is_read,
        "createdAt": _dt(record.created_at),
        # added 2026-11-02: where the apps' View button leads (notification_targets.py), null when there is nothing to open
        "target": target_for(record, context),
    }


def job_json(job, department_name: str | None = None, applicant_count: int | None = None) -> dict:
    data = {
        "id": job.id,
        "title": job.title,
        "departmentId": job.department_id,
        "departmentName": department_name,
        "description": job.description,
        "requirements": job.requirements,
        "salaryRange": job.salary_range,
        "status": job.status,
        "createdAt": _dt(job.created_at),
        # Recruitment & Workforce (2026-11-30, additive): the reference and the careers page address part (the old
        # /apply/job/<id> form redirects to /careers/<slug> when there is one)
        "refNo": getattr(job, "ref_no", None),
        "slug": getattr(job, "slug", None),
    }
    if applicant_count is not None:
        data["applicantCount"] = applicant_count
    return data


def applicant_json(applicant, job_title: str | None = None) -> dict:
    return {
        "id": applicant.id,
        "jobId": applicant.job_id,
        "jobTitle": job_title,
        "name": applicant.name,
        "email": applicant.email,
        "phone": applicant.phone,
        "coverLetter": applicant.cover_letter,
        "experience": applicant.experience,
        "status": applicant.status,
        "interviewDate": applicant.interview_date,
        "notes": applicant.notes,
        "createdAt": _dt(applicant.created_at),
        # Recruitment & Workforce (2026-11-30, additive)
        "refNo": getattr(applicant, "ref_no", None),
        "stage": getattr(applicant, "stage", None),
    }


def attendance_json(record) -> dict:
    return {
        "id": record.id,
        "employeeId": record.employee_id,
        "date": record.date,
        "present": record.present,
        "hoursWorked": _float_or_none(record.hours_worked),
        "notes": record.notes,
        "createdAt": _dt(record.created_at),
    }


def employee_full_name(emp: "Employee") -> str:
    return f"{emp.first_name} {emp.last_name}"


def parse_decimal(value) -> Decimal | None:
    if value is None:
        return None
    return Decimal(str(value))
