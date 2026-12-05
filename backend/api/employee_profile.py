"""Employee Profile (HR portal /hr/employees/:id; owner brief 2026-12-01): one read of every profile category, per-section
edits with their own rights, and the change history.

    GET   /api/employees/<id>/profile                 header, sections, completeness, permissions, recent activity
    PATCH /api/employees/<id>/profile/<section>       saves ONE section (personal, contact, emergency, employment,
                                                      education, experience, family, bank, governmentIds, statutory,
                                                      salary); every changed field is audited old -> new
    GET   /api/employees/<id>/profile/history         that audit, newest first (plus the older Activity Logs rows)

Rules kept from what was there:
  * Every field the old Edit Employee form saves still goes through employee_views._employee_update_locked (the one
    PATCH /api/employees/<id> rule): branch scope and the "no branch" refusal, Unit Code renewal, the employee-code checks
    (uniqueness, contract workers), Staff / Production department and designation kinds, the mandatory 50% + 50% salary
    split, photo compression, the production shift auto-assignment. The fields that form never had (nationality,
    workstation, zone, staff tier, UAN, reporting manager, probation / confirmation dates) are checked here and written in
    the same transaction. Format checks below only run on a value that changed, so an older record saves as it is.
  * Nothing the mobile app or the Employee Web App reads changes: they keep GET /api/employees/<id>, /api/my/family and
    /api/my/documents, which read the same columns and rows.

Rights (permission_tree.py, employees.profile.*): a section is shown when its key is View or Edit (unset: it follows the
page, as before). Edit needs, besides the Employees section at Edit (the server's gate for every write under
/api/employees/): the section key at Edit when a role sets it (or the key it follows, government_ids -> bank), else the
old "Edit employee" right, which is what edited these fields before. Sensitive sections (bank, governmentIds, statutory,
salary) come back masked without View; the others come back empty with hidden: true.
"""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Max
from django.utils import timezone

from . import salary_split
from .salary_revision import production_split
from .serializers import _dt, family_dependent_json

# ───────────────────────────── sections and rights ─────────────────────────────

SECTIONS = (
    "personal",
    "contact",
    "emergency",
    "employment",
    "education",
    "experience",
    "family",
    "bank",
    "governmentIds",
    "statutory",
    "salary",
    "other",
)
SECTION_LABELS = {
    "personal": "Personal",
    "contact": "Contact",
    "emergency": "Emergency contact",
    "employment": "Employment",
    "education": "Education",
    "experience": "Experience",
    "family": "Family",
    "bank": "Bank",
    "governmentIds": "Government IDs",
    "statutory": "Statutory",
    "salary": "Salary",
    "other": "Other",
    "documents": "Documents",
}
SECTION_KEYS = {
    "personal": "employees.profile.personal",
    "contact": "employees.profile.contact",
    "emergency": "employees.profile.contact",
    "employment": "employees.profile.employment",
    "education": "employees.profile.education",
    "experience": "employees.profile.education",
    "family": "employees.profile.family",
    "bank": "employees.profile.bank",
    "governmentIds": "employees.profile.government_ids",
    "statutory": "employees.profile.government_ids",
    "salary": "employees.profile.salary",
    "other": "employees.profile.employment",
    "documents": "employees.profile.documents",
}
SENSITIVE = frozenset({"bank", "governmentIds", "statutory", "salary"})
LIST_SECTIONS = frozenset({"education", "experience", "family"})
EDIT_PAGE_KEY = "employees.edit"  # the old Edit Employee form: what edited every profile field before
DOCUMENTS_KEY = "employees.profile.documents"
DOCUMENTS_LEGACY_EDIT_KEY = "recruitment.documents.employee.extra"  # what uploaded employee documents before
# URL spellings of a section
SECTION_ALIASES = {
    "government-ids": "governmentIds",
    "government_ids": "governmentIds",
    "governmentids": "governmentIds",
}

# Identifier-like values a masked section still shows the last 4 characters of; everything else is blanked.
IDENTIFIER_FIELDS = frozenset(
    {
        "bankAccount",
        "bankIfsc",
        "idProof",
        "aadhaarNumber",
        "panNumber",
        "voterId",
        "passportNumber",
        "drivingLicence",
        "pfNumber",
        "esiNumber",
        "uanNumber",
    }
)
# kept encrypted at rest (as Staff Onboarding keeps them): the audit records them masked, never in full
ENCRYPTED_FIELDS = frozenset({"aadhaarNumber", "panNumber"})


def section_name(raw: str) -> str | None:
    raw = str(raw or "").strip()
    if raw in SECTIONS:
        return raw
    return SECTION_ALIASES.get(raw.lower())


def _hr_user(request):
    actor = getattr(request, "hr_actor", None)
    if actor is not None:
        return actor
    from .models import HRUser

    hr_user_id = (getattr(request, "jwt_user", None) or {}).get("hrUserId")
    if not hr_user_id:
        return None
    return HRUser.objects.select_related("role").filter(id=hr_user_id, is_active=True).first()


class Access:
    """What the HR account behind a request may see and change on profiles (one resolve of its permissions)."""

    def __init__(self, request):
        from .permission_registry import effective_permissions

        self.request = request
        self.hr_user = _hr_user(request)
        self.super = bool(self.hr_user is not None and self.hr_user.is_super_admin)
        self.perms = effective_permissions(self.hr_user) if self.hr_user is not None and not self.super else {}

    def level(self, key: str) -> str:
        from .permission_registry import resolve_permission

        if self.super:
            return "edit"
        if self.hr_user is None:
            return "hidden"
        return resolve_permission(self.perms, key)

    def sees(self, key: str) -> bool:
        return self.level(key) in ("view", "edit")

    def explicit(self, key: str) -> bool:
        """The role / account sets this key itself, or the key it follows instead of its dotted parent (inherits)."""
        from .permission_registry import INHERITS

        if self.super:
            return True
        return key in self.perms or (key in INHERITS and INHERITS[key] in self.perms)

    def path_level(self, path: str) -> str:
        """The level the permission middleware checks for an API path (relative to /api/); an ungated path is "edit"."""
        from .permission_registry import resolve_module

        module = resolve_module(path)
        return "edit" if module is None else self.level(module)

    # sections
    def can_view(self, section: str) -> bool:
        return self.sees(SECTION_KEYS[section])

    def can_edit(self, section: str, employee_id: int) -> bool:
        if section == "other" or not self.can_view(section):
            return False
        if self.path_level(f"employees/{employee_id}/profile/{section}") != "edit":
            return False
        key = SECTION_KEYS[section]
        if self.explicit(key):
            return self.level(key) == "edit"
        return self.level(EDIT_PAGE_KEY) == "edit"

    # documents
    def documents_view(self) -> bool:
        return self.sees(DOCUMENTS_KEY)

    def documents_edit(self, employee_id: int) -> bool:
        if not self.documents_view():
            return False
        if self.path_level(f"employees/{employee_id}/documents") != "edit":
            return False
        if self.explicit(DOCUMENTS_KEY):
            return self.level(DOCUMENTS_KEY) == "edit"
        return self.level(DOCUMENTS_LEGACY_EDIT_KEY) == "edit"

    def item_visible(self, legacy_path: str | None) -> bool:
        """One document: the Documents key, and (while that key is unset) the right its own module's endpoint needs."""
        if not self.documents_view():
            return False
        if self.explicit(DOCUMENTS_KEY) or not legacy_path:
            return True
        return self.path_level(legacy_path) in ("view", "edit")

    def salary_visible(self) -> bool:
        from .hr_automation.variables import salary_visible

        return salary_visible(self.request)

    def permissions_json(self, employee_id: int) -> dict:
        view = {s: self.can_view(s) for s in SECTIONS}
        edit = {s: self.can_edit(s, employee_id) for s in SECTIONS}
        view["documents"] = self.documents_view()
        edit["documents"] = self.documents_edit(employee_id)
        return {"canView": view, "canEdit": edit}


# ───────────────────────────── reading ─────────────────────────────


def employee_queryset():
    from .models import Employee

    return Employee.objects.select_related(
        "department",
        "designation",
        "branch",
        "reporting_manager",
        "reporting_manager__designation",
        "factory_label",
    )


def scoped_employee(request, pk: int, *, lock: bool = False):
    from .branch_scope import scope_to_branch

    qs = employee_queryset()
    if lock:
        qs = qs.select_for_update(of=("self",))
    return scope_to_branch(qs, request).filter(pk=pk).first()


def _iso(value):
    if value is None:
        return None
    if isinstance(value, datetime):
        return _dt(value)
    if isinstance(value, date):
        return value.isoformat()
    return value


def _money(value) -> float | None:
    return float(value) if value is not None else None


def _name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip()


def _person(emp) -> dict | None:
    if emp is None:
        return None
    return {
        "id": emp.id,
        "name": _name(emp),
        "employeeCode": emp.employee_code,
        "designationTitle": emp.designation.title if emp.designation_id and emp.designation else None,
    }


def _age(dob) -> int | None:
    if not dob:
        return None
    from .clock import ist_today

    today = ist_today()
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))


def _photo(emp) -> str | None:
    from .employee_photo import photo_link

    return photo_link(emp.id, emp.photo_url)


def _hod(emp) -> dict | None:
    from .hod_scope import effective_manager

    manager = effective_manager(emp)
    if manager is None or manager.employee_id is None:
        return None
    from .models import Employee

    head = Employee.objects.select_related("designation").filter(pk=manager.employee_id).first()
    return _person(head)


def _current_shift(emp) -> dict | None:
    from django.db.models import Q

    from .clock import ist_today
    from .models import EmployeeShiftAssignment

    today = ist_today()
    a = (
        EmployeeShiftAssignment.objects.select_related("shift")
        .filter(employee=emp, effective_from__lte=today)
        .filter(Q(effective_to__isnull=True) | Q(effective_to__gte=today))
        .order_by("-effective_from", "-id")
        .first()
    )
    if a is None:
        return None
    start = a.custom_start_time or (a.shift.start_time if a.shift_id else None)
    end = a.custom_end_time or (a.shift.end_time if a.shift_id else None)
    return {
        "id": a.id,
        "name": a.shift.name if a.shift_id else None,
        "startTime": start.strftime("%H:%M") if start else None,
        "endTime": end.strftime("%H:%M") if end else None,
        "effectiveFrom": _iso(a.effective_from),
        "effectiveTo": _iso(a.effective_to),
        "saturdayOff": a.saturday_off,
    }


def _promotions(emp) -> list[dict]:
    from .models import Promotion

    rows = Promotion.objects.filter(employee=emp).select_related(
        "previous_department", "previous_designation", "new_department", "new_designation"
    )
    return [
        {
            "id": p.id,
            "effectiveDate": _iso(p.effective_date),
            "fromDepartment": p.previous_department.name if p.previous_department_id else None,
            "fromDesignation": p.previous_designation.title if p.previous_designation_id else None,
            "toDepartment": p.new_department.name if p.new_department_id else None,
            "toDesignation": p.new_designation.title if p.new_designation_id else None,
            "notes": p.notes,
            "by": p.promoted_by,
        }
        for p in rows[:50]
    ]


def _increments(emp) -> list[dict]:
    from .models import SalaryIncrement

    return [
        {
            "id": i.id,
            "effectiveDate": _iso(i.effective_date),
            "previousSalary": _money(i.previous_salary),
            "newSalary": _money(i.new_salary),
            "percent": _money(i.percent),
            "notes": i.notes,
            "by": i.added_by,
            "payBasis": i.pay_basis,
        }
        for i in SalaryIncrement.objects.filter(employee=emp)[:50]
    ]


def _salary_revision(emp) -> dict | None:
    """The employee's open Promotion & Increment request (draft, waiting, or approved and not yet in effect), if any."""
    from .models import SalaryRevision
    from .salary_revision.serializers import status_label

    rev = SalaryRevision.objects.filter(employee=emp, status__in=SalaryRevision.OPEN_STATUSES).first()
    if rev is None:
        return None
    return {
        "id": rev.pk,
        "kind": rev.kind,
        "status": rev.status,
        "statusLabel": status_label(rev),
        "newAmount": _money(rev.new_amount),
        "effectiveDate": _iso(rev.effective_date),
    }


def _onboarding_candidate(emp):
    from .models import OnboardingCandidate

    return OnboardingCandidate.objects.filter(employee=emp).order_by("-inserted_at", "-id").first()


def education_json(e) -> dict:
    return {
        "id": e.id,
        "level": e.level,
        "course": e.course,
        "institution": e.institution,
        "boardUniversity": e.board_university,
        "yearOfPassing": e.year_of_passing,
        "score": e.score,
    }


def experience_json(x) -> dict:
    return {
        "id": x.id,
        "company": x.company,
        "designation": x.designation,
        "fromDate": _iso(x.from_date),
        "toDate": _iso(x.to_date),
        "lastSalary": _money(x.last_salary),
        "reasonForLeaving": x.reason_for_leaving,
    }


def _managed(emp, section: str) -> bool:
    """The profile keeps its own rows for this list once HR has saved it (even as an empty list)."""
    from .models import EmployeeEducation, EmployeeExperience, EmployeeProfileChange

    model = EmployeeEducation if section == "education" else EmployeeExperience
    return (
        model.objects.filter(employee=emp).exists()
        or EmployeeProfileChange.objects.filter(employee=emp, section=section).exists()
    )


def list_rows(emp, section: str, candidate=None) -> tuple[list[dict], str]:
    """(rows, source) of education / experience: the profile's own rows ("profile"), else what the candidate entered
    in Staff Onboarding ("onboarding"), else none ("none")."""
    from .models import EmployeeEducation, EmployeeExperience

    if _managed(emp, section):
        if section == "education":
            return [education_json(e) for e in EmployeeEducation.objects.filter(employee=emp)], "profile"
        return [experience_json(x) for x in EmployeeExperience.objects.filter(employee=emp)], "profile"
    candidate = candidate if candidate is not None else _onboarding_candidate(emp)
    if candidate is None:
        return [], "none"
    if section == "education":
        rows = [education_json(e) for e in candidate.education.all()]
    else:
        rows = [experience_json(x) for x in candidate.experience.all()]
    return rows, ("onboarding" if rows else "none")


def family_rows(emp) -> list[dict]:
    from .models import FamilyDependent

    labels = dict(FamilyDependent.RELATION_CHOICES)
    return [
        {**family_dependent_json(d), "relationLabel": labels.get(d.relation, d.relation)}
        for d in FamilyDependent.objects.filter(employee=emp).order_by("id")
    ]


GOVERNMENT_ID_COLUMNS = {
    "aadhaarNumber": "aadhaar_number",
    "panNumber": "pan_number",
    "voterId": "voter_id",
    "passportNumber": "passport_number",
    "drivingLicence": "driving_licence",
}


def government_ids(emp, candidate=None) -> tuple[dict, str]:
    """({aadhaarNumber, panNumber, voterId, passportNumber, drivingLicence}, source): the profile's own row ("profile"),
    else Aadhaar / PAN as the candidate entered them in Staff Onboarding ("onboarding"), else nothing ("none"). An
    encrypted value that can no longer be read (JWT_SECRET rotated) comes back as None."""
    from django.core.exceptions import ObjectDoesNotExist

    from .models import EmployeeProfileDetail
    from .onboarding import crypto

    out = dict.fromkeys(GOVERNMENT_ID_COLUMNS)
    detail = EmployeeProfileDetail.objects.filter(employee=emp).first()
    if detail is not None:
        for key, column in GOVERNMENT_ID_COLUMNS.items():
            value = getattr(detail, column)
            out[key] = (crypto.decrypt(value) if key in ENCRYPTED_FIELDS else value) or None
        return out, "profile"
    candidate = candidate if candidate is not None else _onboarding_candidate(emp)
    if candidate is None:
        return out, "none"
    try:
        personal = candidate.personal
    except ObjectDoesNotExist:
        return out, "none"
    out["aadhaarNumber"] = crypto.decrypt(personal.aadhaar_number) or None
    out["panNumber"] = crypto.decrypt(personal.pan_number) or None
    return out, ("onboarding" if out["aadhaarNumber"] or out["panNumber"] else "none")


def _shift_text(shift: dict | None) -> str | None:
    if not shift:
        return None
    times = " - ".join(t for t in (shift.get("startTime"), shift.get("endTime")) if t)
    return f"{shift.get('name') or 'Shift'} ({times})" if times else shift.get("name")


def _exit_date(emp) -> str | None:
    """The last working day of an accepted resignation (confirmed, else the one asked for)."""
    from .models import ResignationRequest

    r = (
        ResignationRequest.objects.filter(employee=emp, status="approved")
        .order_by("-created_at", "-id")
        .only("confirmed_lwd", "last_working_date", "separation_effective_date")
        .first()
    )
    if r is None:
        return None
    return _iso(r.separation_effective_date or r.confirmed_lwd or r.last_working_date)


def _pf_esi_category(emp) -> str:
    if emp.tds_enabled:
        return "tds"
    if emp.co_emp_enabled:
        return "co_emp"
    return "none"


def raw_sections(emp, candidate=None) -> tuple[dict, dict]:
    """(sections, meta) with every value as stored, before masking."""
    dept = emp.department if emp.department_id else None
    desig = emp.designation if emp.designation_id else None
    branch = emp.branch if emp.branch_id else None
    education, education_source = list_rows(emp, "education", candidate)
    ids, ids_source = government_ids(emp, candidate)
    shift = _current_shift(emp)
    experience, experience_source = list_rows(emp, "experience", candidate)
    sections = {
        "personal": {
            "firstName": emp.first_name,
            "lastName": emp.last_name,
            "fullName": _name(emp),
            "gender": emp.gender,
            "dateOfBirth": _iso(emp.date_of_birth),
            "age": _age(emp.date_of_birth),
            "bloodGroup": emp.blood_group,
            "nationality": emp.nationality,
            "fatherName": emp.father_name,
            "motherName": emp.mother_name,
            "photoUrl": _photo(emp),
        },
        "contact": {
            "phone": emp.phone,
            "email": emp.email,
            "address": emp.address,
            "branchAddress": (branch.address or branch.location) if branch else None,
        },
        "emergency": {
            "emergencyContact": emp.emergency_contact,
        },
        "employment": {
            "employeeCode": emp.employee_code,
            "employmentType": emp.employment_type,
            "departmentId": emp.department_id,
            "departmentName": dept.name if dept else None,
            "designationId": emp.designation_id,
            "designationTitle": desig.title if desig else None,
            "branchId": emp.branch_id,
            "branchName": branch.name if branch else None,
            "unitCode": emp.unit_code,
            "role": emp.role,
            "joinDate": emp.join_date,
            "reportingManagerId": emp.reporting_manager_id,
            "reportingManager": _person(emp.reporting_manager) if emp.reporting_manager_id else None,
            "hod": _hod(emp),
            "workstation": emp.workstation,
            "zone": emp.zone,
            "staffTier": emp.staff_tier,
            "probationEndDate": _iso(emp.probation_end_date),
            "confirmationDate": _iso(emp.confirmation_date),
            "isConfirmed": bool(emp.confirmation_date),
            "biometricDeviceId": emp.biometric_device_id,
            "status": emp.status,
            "isFactory": emp.is_factory,
            "factoryLabel": (
                {"id": emp.factory_label_id, "name": emp.factory_label.name} if emp.factory_label_id else None
            ),
            "productionPayCycle": emp.production_pay_cycle,
            "currentShift": shift,
            "shift": _shift_text(shift),
            "exitDate": _exit_date(emp),
            "promotions": _promotions(emp),
        },
        "education": education,
        "experience": experience,
        "family": family_rows(emp),
        "bank": {
            "bankName": emp.bank_name,
            "bankAccount": emp.bank_account,
            "bankIfsc": emp.bank_ifsc,
        },
        "governmentIds": {
            "aadhaarNumber": ids["aadhaarNumber"],
            "panNumber": ids["panNumber"],
            "voterId": ids["voterId"],
            "passportNumber": ids["passportNumber"],
            "drivingLicence": ids["drivingLicence"],
            "idProof": emp.id_proof,
        },
        "statutory": {
            "pfNumber": emp.pf_number,
            "esiNumber": emp.esi_number,
            "uanNumber": emp.uan_number,
            "coEmpEnabled": emp.co_emp_enabled,
            "tdsEnabled": emp.tds_enabled,
            "tdsPercent": _money(emp.tds_percent) if emp.tds_enabled else None,
            "pfEsiCategory": _pf_esi_category(emp),
        },
        "salary": {
            "salaryType": emp.salary_type,
            "salaryAmount": _money(emp.salary_amount),
            "salaryBreakup": salary_split.json_of(emp),
            "salaryPerShift": _money(emp.salary_per_shift),
            # Production: the Overall Shift Salary's two parts, Per-Day Shift Salary + Others (owner 2026-12-05,
            # salary_revision/production_split.py), as in force now; null without a rate
            "productionSplit": production_split.api_json(emp),
            "productionPayCycle": emp.production_pay_cycle,
            "initialSalary": _money(emp.initial_salary),
            "increments": _increments(emp),
            "salaryRevision": _salary_revision(emp),
        },
        "other": {
            "hasPassword": bool(emp.password_hash),
            "passwordUpdatedAt": _iso(emp.password_updated_at),
            "lastMobileLoginAt": _iso(emp.last_mobile_login_at),
            "locationTrackingEnabled": emp.location_tracking_enabled,
            "createdAt": _iso(emp.created_at),
            "updatedAt": _iso(emp.updated_at),
        },
    }
    meta = {
        "educationSource": education_source,
        "experienceSource": experience_source,
        "onboardingCandidateId": candidate.id if candidate is not None else None,
        "onboardingRef": candidate.ref_no if candidate is not None else None,
        "governmentIdsSource": ids_source,
    }
    return sections, meta


def mask_text(value) -> str | None:
    """ "XXXX XXXX 1234" (onboarding/crypto.mask, as the onboarding pages show Aadhaar / PAN), None for nothing."""
    from .onboarding.crypto import mask

    return mask(value) or None


def _masked(section: str, data: dict) -> dict:
    out = {}
    for key, value in data.items():
        out[key] = mask_text(value) if key in IDENTIFIER_FIELDS and isinstance(value, str) else None
    out["masked"] = True
    return out


def _hidden(data: dict) -> dict:
    return {**dict.fromkeys(data), "hidden": True}


def apply_masks(sections: dict, access: Access) -> dict:
    out = {}
    for name, data in sections.items():
        if access.can_view(name):
            if name == "experience" and not access.salary_visible():
                # a previous employer's salary is a salary figure (as on the onboarding pages)
                data = [{**row, "lastSalary": None} for row in data]
            out[name] = data
        elif name in LIST_SECTIONS:
            out[name] = []
        elif name in SENSITIVE:
            out[name] = _masked(name, data)
        else:
            out[name] = _hidden(data)
    return out


# completeness: (section, field, label); which values count as filled
_COMPLETENESS = (
    ("personal", "gender", "Gender"),
    ("personal", "dateOfBirth", "Date of birth"),
    ("personal", "bloodGroup", "Blood group"),
    ("personal", "nationality", "Nationality"),
    ("personal", "fatherName", "Father's name"),
    ("personal", "motherName", "Mother's name"),
    ("personal", "photoUrl", "Photo"),
    ("contact", "phone", "Phone"),
    ("contact", "email", "Email"),
    ("contact", "address", "Address"),
    ("emergency", "emergencyContact", "Emergency contact"),
    ("employment", "departmentId", "Department"),
    ("employment", "designationId", "Designation"),
    ("employment", "joinDate", "Join date"),
    ("employment", "reportingManagerId", "Reporting manager"),
    ("bank", "bankName", "Bank name"),
    ("bank", "bankAccount", "Account number"),
    ("bank", "bankIfsc", "IFSC"),
    ("governmentIds", "aadhaarNumber", "Aadhaar"),
    ("governmentIds", "panNumber", "PAN"),
    ("education", None, "Education"),
    ("family", None, "Family members"),
)


def completeness(emp, sections: dict) -> dict:
    """How much of the profile is filled (computed on the stored values, whatever the viewer may see)."""
    items = list(_COMPLETENESS)
    if emp.employment_type == "production":
        items.append(("salary", "salaryPerShift", "Salary per shift"))
    else:
        items.append(("salary", "salaryAmount", "Salary"))
    if emp.co_emp_enabled:
        items += [
            ("statutory", "pfNumber", "PF number"),
            ("statutory", "esiNumber", "ESI number"),
            ("statutory", "uanNumber", "UAN"),
        ]
    missing = []
    for section, field, label in items:
        value = sections[section] if field is None else sections[section].get(field)
        if value in (None, "", [], {}):
            missing.append({"section": section, "field": field, "label": label})
    total = len(items)
    filled = total - len(missing)
    return {
        "percent": round(filled * 100 / total) if total else 100,
        "filled": filled,
        "total": total,
        "missing": missing,
    }


def header_json(emp, hod) -> dict:
    return {
        "id": emp.id,
        "employeeCode": emp.employee_code,
        "name": _name(emp),
        "firstName": emp.first_name,
        "lastName": emp.last_name,
        "photoUrl": _photo(emp),
        "designationId": emp.designation_id,
        "designationTitle": emp.designation.title if emp.designation_id and emp.designation else None,
        "departmentId": emp.department_id,
        "departmentName": emp.department.name if emp.department_id and emp.department else None,
        "branchId": emp.branch_id,
        "branchName": emp.branch.name if emp.branch_id and emp.branch else None,
        "unitCode": emp.unit_code,
        "employmentType": emp.employment_type,
        "status": emp.status,
        "joinDate": emp.join_date,
        "isConfirmed": bool(emp.confirmation_date),
        "hod": hod,
        "reportingManager": _person(emp.reporting_manager) if emp.reporting_manager_id else None,
        "isFactory": emp.is_factory,
    }


# what each section's dialog may send (the rest of a section is read-only)
EDITABLE = {
    "personal": (
        "firstName",
        "lastName",
        "gender",
        "dateOfBirth",
        "bloodGroup",
        "nationality",
        "fatherName",
        "motherName",
        "photoUrl",
    ),
    "contact": ("phone", "email", "address"),
    "emergency": ("emergencyContact",),
    "employment": (
        "employeeCode",
        "employmentType",
        "departmentId",
        "designationId",
        "branchId",
        "role",
        "joinDate",
        "reportingManagerId",
        "workstation",
        "zone",
        "staffTier",
        "probationEndDate",
        "confirmationDate",
        "biometricDeviceId",
    ),
    "education": ("items",),
    "experience": ("items",),
    "family": ("items",),
    "bank": ("bankName", "bankAccount", "bankIfsc"),
    "governmentIds": ("aadhaarNumber", "panNumber", "voterId", "passportNumber", "drivingLicence", "idProof"),
    "statutory": ("pfNumber", "esiNumber", "uanNumber"),
    "salary": ("salaryType", "salaryAmount", "salaryBreakup", "salaryPerShift", "productionSplit"),
}


def options_json() -> dict:
    from .models import FamilyDependent
    from .onboarding.constants import BLOOD_GROUPS, EDUCATION_LEVELS

    return {
        "genders": [{"value": v, "label": v.title()} for v in GENDERS],
        "bloodGroups": list(BLOOD_GROUPS),
        "relations": [{"value": v, "label": label} for v, label in FamilyDependent.RELATION_CHOICES],
        "educationLevels": list(EDUCATION_LEVELS),
        "employmentTypes": [{"value": "staff", "label": "Staff"}, {"value": "production", "label": "Production"}],
        "salaryTypes": list(SALARY_TYPES),
    }


def build_profile(request, emp, access: Access | None = None) -> dict:
    access = access or Access(request)
    candidate = _onboarding_candidate(emp)
    sections, meta = raw_sections(emp, candidate)
    return {
        "employee": header_json(emp, sections["employment"]["hod"]),
        "sections": apply_masks(sections, access),
        "completeness": completeness(emp, sections),
        "permissions": access.permissions_json(emp.id),
        "editable": {s: list(fields) for s, fields in EDITABLE.items() if access.can_edit(s, emp.id)},
        "options": options_json(),
        "meta": meta,
        "recentActivity": history(request, emp.id, page=1, page_size=5, access=access)["items"],
    }


# ───────────────────────────── validation ─────────────────────────────

GENDERS = ("male", "female", "other")
SALARY_TYPES = ("monthly", "weekly")
MAX_LIST_ROWS = 30
IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
UAN_RE = re.compile(r"^\d{12}$")
ESI_RE = re.compile(r"^\d{10}(\d{7})?$")
ACCOUNT_RE = re.compile(r"^\d{6,20}$")
AADHAAR_RE = re.compile(r"^\d{12}$")
PAN_RE = re.compile(r"^[A-Z]{5}\d{4}[A-Z]$")
TEXT_LIMITS = {"address": 1000, "emergencyContact": 300, "idProof": 300}
MAX_SALARY = Decimal("99999999.99")  # salary_amount: 10 digits, 2 decimals
MAX_PER_SHIFT = Decimal("999999.99")  # salary_per_shift: 8 digits, 2 decimals


class Refusal(Exception):
    def __init__(self, status: int, body: dict):
        super().__init__(body.get("error"))
        self.status = status
        self.body = body


def _refuse(message: str, status: int = 400, **extra):
    raise Refusal(status, {"error": message, **extra})


def _text(value, limit: int = 200) -> str | None:
    text = str(value if value is not None else "").strip()
    return text[:limit] or None


def _date(value):
    if value in (None, ""):
        return None
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value).strip()[:10])


def _decimal(value):
    if value in (None, ""):
        return None
    try:
        out = Decimal(str(value).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        raise ValueError(value)
    if not out.is_finite():
        raise ValueError(value)
    return out


def _id(value):
    if value in (None, "", 0, "0"):
        return None
    if isinstance(value, bool):
        raise ValueError(value)
    return int(str(value).strip())


def _stored(emp) -> dict:
    """The current value of every editable field, normalised the way a submitted value is."""
    return {
        "firstName": emp.first_name or None,
        "lastName": emp.last_name or None,
        "gender": emp.gender or None,
        "dateOfBirth": emp.date_of_birth,
        "bloodGroup": emp.blood_group or None,
        "nationality": emp.nationality or None,
        "fatherName": emp.father_name or None,
        "motherName": emp.mother_name or None,
        "photoUrl": emp.photo_url or None,
        "phone": emp.phone or None,
        "email": emp.email or None,
        "address": emp.address or None,
        "emergencyContact": emp.emergency_contact or None,
        "employeeCode": emp.employee_code or None,
        "employmentType": emp.employment_type,
        "departmentId": emp.department_id,
        "designationId": emp.designation_id,
        "branchId": emp.branch_id,
        "role": emp.role or None,
        "joinDate": emp.join_date or None,
        "reportingManagerId": emp.reporting_manager_id,
        "workstation": emp.workstation or None,
        "zone": emp.zone or None,
        "staffTier": emp.staff_tier or None,
        "probationEndDate": emp.probation_end_date,
        "confirmationDate": emp.confirmation_date,
        "biometricDeviceId": emp.biometric_device_id or None,
        "bankName": emp.bank_name or None,
        "bankAccount": emp.bank_account or None,
        "bankIfsc": emp.bank_ifsc or None,
        "idProof": emp.id_proof or None,
        "pfNumber": emp.pf_number or None,
        "esiNumber": emp.esi_number or None,
        "uanNumber": emp.uan_number or None,
        **{k: v or None for k, v in government_ids(emp)[0].items()},
        "salaryType": emp.salary_type or None,
        "salaryAmount": emp.salary_amount,
        "salaryPerShift": emp.salary_per_shift,
    }


def _same_as_stored(raw, stored) -> bool:
    if raw == stored:
        return True
    if isinstance(stored, date) and isinstance(raw, str):
        return raw.strip()[:10] == stored.isoformat()
    if isinstance(stored, str) and isinstance(raw, str):
        return raw.strip() == stored.strip()
    return False


def _clean_field(field: str, raw, emp, current: dict):
    """The submitted value normalised (what is compared with the stored one and saved), or raises ValueError(message).
    Format rules: a value that did not change is never refused, so an older record can always be saved as it is."""
    from .email_service import _ADDRESS
    from .onboarding.constants import BLOOD_GROUPS

    if field != "photoUrl" and _same_as_stored(raw, current.get(field)):
        return current.get(field)
    if field in ("dateOfBirth", "probationEndDate", "confirmationDate", "joinDate"):
        try:
            value = _date(raw)
        except ValueError:
            raise ValueError("Enter a date (YYYY-MM-DD).")
        if field == "dateOfBirth" and value is not None:
            from .clock import ist_today

            if value > ist_today() or value.year < 1900:
                raise ValueError("Check the date of birth.")
        if field == "joinDate":
            return value.isoformat() if value else None
        return value
    if field in ("departmentId", "designationId", "branchId", "reportingManagerId"):
        try:
            value = _id(raw)
        except (TypeError, ValueError):
            raise ValueError("Choose from the list.")
        if field == "reportingManagerId" and value is not None:
            from .models import Employee

            if value == emp.pk:
                raise ValueError("An employee cannot report to themselves.")
            if not Employee.objects.filter(pk=value).exists():
                raise ValueError("That employee does not exist.")
        if field == "branchId" and value is None:
            raise ValueError("Select a branch -an employee with no branch is hidden from every branch login")
        return value
    if field in ("salaryAmount", "salaryPerShift"):
        try:
            value = _decimal(raw)
        except ValueError:
            raise ValueError("Enter an amount.")
        limit = MAX_SALARY if field == "salaryAmount" else MAX_PER_SHIFT
        if value is not None and not (Decimal("0") <= value <= limit):
            raise ValueError("Check the amount.")
        return value.quantize(Decimal("0.01")) if value is not None else None
    if field == "photoUrl":
        if raw in (None, ""):
            return None
        text = str(raw).strip()
        if not (text.startswith("data:image/") or text.startswith("http://") or text.startswith("https://")):
            raise ValueError("Upload a picture.")
        return text
    value = _text(raw, TEXT_LIMITS.get(field, 200))
    stored = current.get(field)
    if field == "firstName" and not value:
        raise ValueError("First name is required.")
    if field == "employeeCode" and not value:
        raise ValueError("Employee code is required")
    if field == "gender" and value:
        value = value.lower()
        if value not in GENDERS:
            raise ValueError("Choose male, female or other.")
    if field == "employmentType":
        value = (value or "").lower()
        if value not in ("staff", "production"):
            raise ValueError("employmentType must be 'staff' or 'production'")
    if field == "salaryType" and value != stored and value not in SALARY_TYPES:
        raise ValueError("Choose monthly or weekly.")
    if field == "bloodGroup" and value:
        value = value.upper().replace(" ", "")
        if value != stored and value not in BLOOD_GROUPS:
            raise ValueError("Choose a blood group from the list.")
    if field == "email" and value and value != stored and not _ADDRESS.fullmatch(value):
        raise ValueError("Enter a valid email address.")
    if field == "phone" and value and value != stored:
        digits = re.sub(r"\D", "", value)
        if not 10 <= len(digits) <= 15:
            raise ValueError("Enter a phone number of 10 to 15 digits.")
    if field == "bankIfsc" and value:
        value = value.upper().replace(" ", "")
        if value != stored and not IFSC_RE.match(value):
            raise ValueError("The IFSC looks like SBIN0001234.")
    if field == "bankAccount" and value:
        value = value.replace(" ", "")
        if value != stored and not ACCOUNT_RE.match(value):
            raise ValueError("The account number has 6 to 20 digits.")
    if field == "uanNumber" and value:
        value = value.replace(" ", "")
        if value != stored and not UAN_RE.match(value):
            raise ValueError("The UAN has 12 digits.")
    if field == "esiNumber" and value:
        value = value.replace(" ", "")
        if value != stored and not ESI_RE.match(value):
            raise ValueError("The ESI number has 10 or 17 digits.")
    if field == "pfNumber" and value:
        value = value.upper()
    if field == "aadhaarNumber" and value:
        value = re.sub(r"[\s-]", "", value)
        if value != stored and not AADHAAR_RE.match(value):
            raise ValueError("The Aadhaar number has 12 digits.")
    if field == "panNumber" and value:
        value = value.upper().replace(" ", "")
        if value != stored and not PAN_RE.match(value):
            raise ValueError("The PAN looks like ABCDE1234F.")
    if field in ("voterId", "passportNumber", "drivingLicence") and value:
        value = value.upper()[:40]
    return value


# fields the old PATCH /api/employees/<id> saves (employee_views._employee_update_locked); the rest are saved here
LEGACY_FIELDS = frozenset(
    {
        "firstName",
        "lastName",
        "gender",
        "dateOfBirth",
        "bloodGroup",
        "fatherName",
        "motherName",
        "photoUrl",
        "phone",
        "email",
        "address",
        "emergencyContact",
        "employeeCode",
        "employmentType",
        "departmentId",
        "designationId",
        "branchId",
        "role",
        "joinDate",
        "biometricDeviceId",
        "bankName",
        "bankAccount",
        "bankIfsc",
        "idProof",
        "pfNumber",
        "esiNumber",
        "salaryType",
        "salaryAmount",
        "salaryBreakup",
        "salaryPerShift",
        "productionSplit",
    }
)
EXTRA_COLUMNS = {
    "nationality": "nationality",
    "reportingManagerId": "reporting_manager_id",
    "workstation": "workstation",
    "zone": "zone",
    "staffTier": "staff_tier",
    "probationEndDate": "probation_end_date",
    "confirmationDate": "confirmation_date",
    "uanNumber": "uan_number",
}
# what a section's read side carries that a dialog may send back unchanged (ignored)
READ_ONLY = {
    "personal": {"fullName", "age"},
    "contact": {"branchAddress"},
    "employment": {
        "departmentName",
        "designationTitle",
        "branchName",
        "unitCode",
        "reportingManager",
        "hod",
        "isConfirmed",
        "status",
        "isFactory",
        "factoryLabel",
        "productionPayCycle",
        "currentShift",
        "promotions",
        "shift",
        "exitDate",
    },
    "statutory": {"coEmpEnabled", "tdsEnabled", "tdsPercent", "pfEsiCategory"},
    "salary": {"productionPayCycle", "initialSalary", "increments"},
}
_META_KEYS = {"masked", "hidden"}

FIELD_LABELS = {
    "firstName": "First name",
    "lastName": "Last name",
    "gender": "Gender",
    "dateOfBirth": "Date of birth",
    "bloodGroup": "Blood group",
    "nationality": "Nationality",
    "fatherName": "Father's name",
    "motherName": "Mother's name",
    "photoUrl": "Photo",
    "phone": "Phone",
    "email": "Email",
    "address": "Address",
    "emergencyContact": "Emergency contact",
    "employeeCode": "Employee code",
    "employmentType": "Employment type",
    "departmentId": "Department",
    "designationId": "Designation",
    "branchId": "Branch",
    "unitCode": "Unit code",
    "role": "Role",
    "joinDate": "Join date",
    "reportingManagerId": "Reporting manager",
    "workstation": "Workstation",
    "zone": "Zone",
    "staffTier": "Staff tier",
    "probationEndDate": "Probation end date",
    "confirmationDate": "Confirmation date",
    "biometricDeviceId": "Biometric device ID",
    "bankName": "Bank name",
    "bankAccount": "Account number",
    "bankIfsc": "IFSC",
    "idProof": "ID proof",
    "pfNumber": "PF number",
    "esiNumber": "ESI number",
    "uanNumber": "UAN",
    "salaryType": "Salary type",
    "salaryAmount": "Monthly salary",
    "salaryBreakup": "Salary split",
    "salaryPerShift": "Overall Shift Salary",
    "productionSplit": "Shift salary split",
}
# extra fields a section's save can change on its own (diffed with the section)
DERIVED = {"employment": ("unitCode",), "salary": ("salaryBreakup",)}
# fields a section saves through their own rule (not field by field)
SPLIT_FIELDS = ("salaryBreakup", "productionSplit")


def _section_body(section: str, body) -> dict:
    if section in LIST_SECTIONS and isinstance(body, list):
        return {"items": body}
    if not hasattr(body, "keys"):
        _refuse("Send the section's fields as a JSON object.")
    allowed = set(EDITABLE[section])
    ignored = READ_ONLY.get(section, set()) | _META_KEYS
    unknown = sorted(k for k in body.keys() if k not in allowed and k not in ignored)
    if unknown:
        _refuse(
            f"Not part of the {SECTION_LABELS[section]} section: {', '.join(unknown)}.",
            code="unknown_fields",
            fields=unknown,
        )
    return {k: body[k] for k in body.keys() if k in allowed}


# ───────────────────────────── display values (the audit) ─────────────────────────────


def _display(emp) -> dict:
    """What the audit shows for each field: names for ids, plain text for dates and amounts, a marker for the photo."""
    from .employee_photo import is_embedded, photo_digest

    breakup = salary_split.breakup_of(emp)
    shift_parts = production_split.effective_split(emp) if emp.employment_type == "production" else None
    photo = emp.photo_url or None
    if photo and is_embedded(photo):
        photo = f"Photo {photo_digest(photo)[:8]}"
    manager = emp.reporting_manager if emp.reporting_manager_id else None
    stored = _stored(emp)
    out = {k: (_iso(v) if isinstance(v, (date, datetime)) else v) for k, v in stored.items()}
    for key in ENCRYPTED_FIELDS:  # never kept in full outside their encrypted column
        out[key] = mask_text(out.get(key))
    out.update(
        {
            "photoUrl": photo,
            "departmentId": emp.department.name if emp.department_id and emp.department else None,
            "designationId": emp.designation.title if emp.designation_id and emp.designation else None,
            "branchId": emp.branch.name if emp.branch_id and emp.branch else None,
            "reportingManagerId": f"{_name(manager)} ({manager.employee_code})" if manager else None,
            "unitCode": emp.unit_code or None,
            "salaryAmount": salary_split.rupees(emp.salary_amount) if emp.salary_amount is not None else None,
            "salaryPerShift": salary_split.rupees(emp.salary_per_shift) if emp.salary_per_shift is not None else None,
            "productionSplit": (
                f"{production_split.LABELS[production_split.SHIFT]} {salary_split.rupees(shift_parts[production_split.SHIFT])}, "
                f"Others {salary_split.rupees(shift_parts[production_split.OTHERS_KEY])}"
                if shift_parts
                else None
            ),
            "salaryBreakup": (
                ", ".join(
                    f"{salary_split.LABELS[c]} {salary_split.rupees(breakup[c])}" for c in salary_split.COMPONENTS
                )
                if breakup
                else None
            ),
        }
    )
    return {k: (str(v) if v is not None and not isinstance(v, str) else v) for k, v in out.items()}


def _diff(before: dict, after: dict, fields) -> list[dict]:
    return [
        {"field": f, "label": FIELD_LABELS.get(f, f), "old": before.get(f), "new": after.get(f)}
        for f in fields
        if before.get(f) != after.get(f)
    ]


# ───────────────────────────── saving ─────────────────────────────


class _SectionRequest:
    """The request as employee_views._employee_update_locked reads it, with `data` narrowed to this section's changed
    fields (everything else - the token, branch scope, the address for the audit row - is the real request's)."""

    def __init__(self, request, data: dict):
        self._wrapped = request
        self.data = data

    def __getattr__(self, name):
        return getattr(self._wrapped, name)


def _audit_floor(pk: int) -> int:
    from .models import AuditLog

    return AuditLog.objects.filter(module="employees", record_id=pk).aggregate(m=Max("id"))["m"] or 0


def record_change(request, emp, section: str, changes: list[dict], *, floor: int | None = None, action="update"):
    """The audit of one save: an EmployeeProfileChange row, and the Activity Logs row with old -> new values (the row
    the old update rule wrote in this save when there is one, else a new one)."""
    from .audit_utils import build_log_entry
    from .auth import get_hr_display_name
    from .models import AuditLog, EmployeeProfileChange

    label = SECTION_LABELS.get(section, section)
    who = f"{emp.employee_code} - {_name(emp)}"
    names = ", ".join(c["label"] for c in changes[:6]) + (" ..." if len(changes) > 6 else "")
    summary = f"Profile - {label}: {names} ({who})" if section != "documents" else f"{changes[0]['label']} ({who})"
    old = {c["label"]: c["old"] for c in changes}
    new = {c["label"]: c["new"] for c in changes}
    audit_id = None
    if floor is not None:
        row = AuditLog.objects.filter(module="employees", record_id=emp.pk, id__gt=floor).order_by("id").first()
        if row is not None:
            AuditLog.objects.filter(pk=row.pk).update(record_description=summary, old_values=old, new_values=new)
            audit_id = row.pk
    if audit_id is None:
        try:
            entry = build_log_entry(
                request, action, "employees", record_id=emp.pk, description=summary, old_values=old, new_values=new
            )
            entry.save()
            audit_id = entry.pk
        except Exception:  # the audit never fails a save
            audit_id = None
    jwt = getattr(request, "jwt_user", None) or {}
    hr_user_id = jwt.get("hrUserId")
    return EmployeeProfileChange.objects.create(
        employee=emp,
        section=section,
        summary=summary,
        changes=changes,
        changed_by=get_hr_display_name(request),
        hr_user_id=hr_user_id if isinstance(hr_user_id, int) else None,
        audit_log_id=audit_id,
    )


def update_section(request, pk: int, section: str, body) -> dict:
    """Saves one section; returns {"ok", "section", "changes", "profile"}. Raises Refusal (status, body)."""
    access = Access(request)
    if section not in EDITABLE:
        _refuse("This section cannot be edited here.", 400, code="not_editable")
    if not access.can_edit(section, pk):
        _refuse(f"You can't edit the {SECTION_LABELS[section]} section.", 403, code="section_not_editable")
    data = _section_body(section, body)
    with transaction.atomic():
        emp = scoped_employee(request, pk, lock=True)
        if emp is None:
            _refuse("Employee not found", 404)
        if section in LIST_SECTIONS:
            changes = _save_list(emp, section, data.get("items"), salary_visible=access.salary_visible())
            if changes:
                record_change(request, emp, section, changes)
        else:
            changes = _save_fields(request, emp, section, data)
    emp = employee_queryset().get(pk=pk)
    return {
        "ok": True,
        "section": section,
        "changes": mask_changes(section, changes, access),
        "profile": build_profile(request, emp, access),
    }


def _save_fields(request, emp, section: str, data: dict) -> list[dict]:
    errors: dict[str, str] = {}
    clean: dict = {}
    current = _stored(emp)
    for field, raw in data.items():
        if field == "salaryBreakup":
            if raw in (None, ""):
                clean[field] = None
                continue
            parts, problem = salary_split.parse_breakup(raw)
            if problem:
                errors[field] = problem
            else:
                clean[field] = parts
            continue
        if field == "productionSplit":
            if raw in (None, ""):
                continue  # nothing sent: the split stays as it is
            parts, problem = production_split.parse(raw)
            if problem:
                errors[field] = problem
            else:
                clean[field] = parts
            continue
        try:
            clean[field] = _clean_field(field, raw, emp, current)
        except ValueError as exc:
            errors[field] = str(exc)
    if errors:
        first = next(iter(errors.values()))
        _refuse(first, 400, code="invalid", errors=errors)

    stored = current
    changed = {}
    for field, value in clean.items():
        if field in SPLIT_FIELDS:
            continue
        if field == "photoUrl":
            from .employee_photo import is_own_photo_link, photo_link

            # the profile sends the photo as its signed link: sent back unchanged, the stored picture stays
            if value is not None and (is_own_photo_link(emp.pk, value) or value == photo_link(emp.pk, emp.photo_url)):
                continue
        if value != stored.get(field):
            changed[field] = value
    if "salaryBreakup" in clean:
        submitted = clean["salaryBreakup"]
        stored_split = salary_split.breakup_of(emp)
        if "salaryAmount" in changed or (submitted is not None and submitted != stored_split):
            changed["salaryBreakup"] = (
                {salary_split.JSON_KEYS[c]: str(v) for c, v in submitted.items()} if submitted is not None else None
            )
    if "productionSplit" in clean:
        # a production worker's Per-Day Shift Salary + Others (the salary lock lets it through only with a first rate, or
        # unchanged; employee_views checks it adds up to the Overall Shift Salary)
        submitted = clean["productionSplit"]
        if "salaryPerShift" in changed or submitted != production_split.effective_split(emp):
            changed["productionSplit"] = production_split.to_json(submitted)
    if not changed:
        return []

    before = _display(emp)
    legacy = {}
    for field, value in changed.items():
        if field not in LEGACY_FIELDS:
            continue
        if isinstance(value, Decimal):
            value = str(value)
        elif isinstance(value, date):
            value = value.isoformat()
        legacy[field] = value
    extra = {EXTRA_COLUMNS[f]: v for f, v in changed.items() if f in EXTRA_COLUMNS}
    ids = {f: v for f, v in changed.items() if f in GOVERNMENT_ID_COLUMNS}

    floor = None
    if legacy:
        from .employee_views import _employee_update_locked

        floor = _audit_floor(emp.pk)
        response = _employee_update_locked(_SectionRequest(request, legacy), emp.pk)
        if response.status_code >= 400:
            body = dict(response.data) if hasattr(response.data, "keys") else {"error": str(response.data)}
            raise Refusal(response.status_code, body)
    if extra:
        from .models import Employee

        Employee.objects.filter(pk=emp.pk).update(**extra, updated_at=timezone.now())
    if ids:
        _save_government_ids(emp, ids)
    emp = employee_queryset().get(pk=emp.pk)
    after = _display(emp)
    fields = [f for f in EDITABLE[section] if f != "salaryBreakup"] + list(DERIVED.get(section, ()))
    changes = _diff(before, after, fields)
    if changes:
        record_change(request, emp, section, changes, floor=floor)
    return changes


def _save_government_ids(emp, values: dict) -> None:
    """Writes the changed ID numbers to the profile's own row (Aadhaar / PAN encrypted). The row's first save starts
    from the onboarding candidate's Aadhaar / PAN, which the profile showed until then."""
    from .models import EmployeeProfileDetail
    from .onboarding import crypto

    detail = EmployeeProfileDetail.objects.select_for_update().filter(employee=emp).first()
    if detail is None:
        detail = EmployeeProfileDetail(employee=emp)
        seeded, source = government_ids(emp)
        if source == "onboarding":
            detail.aadhaar_number = crypto.encrypt(seeded["aadhaarNumber"])
            detail.pan_number = crypto.encrypt(seeded["panNumber"])
    for key, value in values.items():
        column = GOVERNMENT_ID_COLUMNS[key]
        setattr(detail, column, crypto.encrypt(value) if key in ENCRYPTED_FIELDS else (value or ""))
    detail.save()


# lists: family, education, experience


def _bool(value) -> bool:
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def _family_text(row: dict) -> str:
    from .models import FamilyDependent

    label = dict(FamilyDependent.RELATION_CHOICES).get(row["relation"], row["relation"])
    bits = [f"{row['name']} ({label})"]
    if row.get("dateOfBirth"):
        bits.append(f"born {row['dateOfBirth']}")
    if row.get("isInsuranceNominee"):
        bits.append("insurance nominee")
    if row.get("coveredUnderHealthScheme"):
        bits.append("health scheme")
    return ", ".join(bits)


def _education_text(row: dict) -> str:
    bits = [row.get("level") or "other", row.get("course") or "", row.get("institution") or ""]
    if row.get("yearOfPassing"):
        bits.append(str(row["yearOfPassing"]))
    if row.get("score"):
        bits.append(str(row["score"]))
    return ", ".join(b for b in bits if b)


def _experience_text(row: dict) -> str:
    span = " to ".join(x for x in (row.get("fromDate") or "", row.get("toDate") or "") if x)
    bits = [row.get("company") or "", row.get("designation") or "", span]
    return ", ".join(b for b in bits if b)


def _list_changes(section: str, before: list[str], after: list[str]) -> list[dict]:
    label = SECTION_LABELS[section]
    removed = [t for t in before if t not in after]
    added = [t for t in after if t not in before]
    out = [{"field": section, "label": f"{label} removed", "old": t, "new": None} for t in removed]
    out += [{"field": section, "label": f"{label} added", "old": None, "new": t} for t in added]
    return out


def _rows(items) -> list:
    if items is None:
        return []
    if not isinstance(items, list):
        _refuse("Send the rows as a list in `items`.")
    if len(items) > MAX_LIST_ROWS:
        _refuse(f"At most {MAX_LIST_ROWS} rows.")
    return [row if hasattr(row, "get") else {} for row in items]


def _save_list(emp, section: str, items, *, salary_visible: bool = True) -> list[dict]:
    rows = _rows(items)
    if section == "family":
        return _save_family(emp, rows)
    if section == "education":
        return _save_education(emp, rows)
    return _save_experience(emp, rows, salary_visible=salary_visible)


def _save_family(emp, rows: list) -> list[dict]:
    from .models import FamilyDependent

    relations = {v for v, _ in FamilyDependent.RELATION_CHOICES}
    by_label = {label.lower(): v for v, label in FamilyDependent.RELATION_CHOICES}
    existing = {d.id: d for d in FamilyDependent.objects.filter(employee=emp)}
    errors: dict[str, str] = {}
    clean = []
    for i, raw in enumerate(rows):
        name = _text(raw.get("name"), 120)
        relation = str(raw.get("relation") or "").strip().lower()
        relation = relation if relation in relations else by_label.get(relation, relation)
        if not name:
            errors[f"items.{i}.name"] = "Enter the name."
        if relation not in relations:
            errors[f"items.{i}.relation"] = "Choose the relation from the list."
        try:
            dob = _date(raw.get("dateOfBirth"))
        except ValueError:
            dob = None
            errors[f"items.{i}.dateOfBirth"] = "Enter a date (YYYY-MM-DD)."
        row_id = raw.get("id")
        try:
            row_id = int(row_id) if row_id not in (None, "") else None
        except (TypeError, ValueError):
            row_id = None
        if row_id is not None and row_id not in existing:
            errors[f"items.{i}.id"] = "This family member is not on this employee's record."
        clean.append(
            {
                "id": row_id,
                "name": name,
                "relation": relation,
                "dateOfBirth": dob,
                "isInsuranceNominee": _bool(raw.get("isInsuranceNominee", False)),
                "coveredUnderHealthScheme": _bool(raw.get("coveredUnderHealthScheme", False)),
            }
        )
    if errors:
        _refuse(next(iter(errors.values())), 400, code="invalid", errors=errors)
    before = [_family_text(r) for r in family_rows(emp)]
    keep = set()
    for row in clean:
        values = {
            "name": row["name"],
            "relation": row["relation"],
            "date_of_birth": row["dateOfBirth"],
            "is_insurance_nominee": row["isInsuranceNominee"],
            "covered_under_health_scheme": row["coveredUnderHealthScheme"],
        }
        if row["id"] is not None:
            FamilyDependent.objects.filter(pk=row["id"], employee=emp).update(**values)
            keep.add(row["id"])
        else:
            keep.add(FamilyDependent.objects.create(employee=emp, **values).pk)
    FamilyDependent.objects.filter(employee=emp).exclude(pk__in=keep).delete()
    after = [_family_text(r) for r in family_rows(emp)]
    return _list_changes("family", before, after)


def _save_education(emp, rows: list) -> list[dict]:
    from .clock import ist_today
    from .models import EmployeeEducation
    from .onboarding.constants import EDUCATION_LEVELS

    year_now = ist_today().year
    errors: dict[str, str] = {}
    clean = []
    for i, raw in enumerate(rows):
        level = str(raw.get("level") or "other").strip().lower()
        if level not in EDUCATION_LEVELS:
            errors[f"items.{i}.level"] = "Choose the level from the list."
        year = raw.get("yearOfPassing")
        try:
            year = int(year) if year not in (None, "") else None
        except (TypeError, ValueError):
            year = None
            errors[f"items.{i}.yearOfPassing"] = "Enter the year, like 2022."
        if year is not None and not 1950 <= year <= year_now + 1:
            errors[f"items.{i}.yearOfPassing"] = "Check the year."
        row = EmployeeEducation(
            employee=emp,
            level=level,
            course=_text(raw.get("course")) or "",
            institution=_text(raw.get("institution")) or "",
            board_university=_text(raw.get("boardUniversity")) or "",
            year_of_passing=year,
            score=_text(raw.get("score"), 40) or "",
            sort=i,
        )
        if not (row.course or row.institution):
            errors[f"items.{i}.course"] = "Enter the course or the institution."
        clean.append(row)
    if errors:
        _refuse(next(iter(errors.values())), 400, code="invalid", errors=errors)
    before_rows, source = list_rows(emp, "education")
    before = [_education_text(r) for r in before_rows]
    EmployeeEducation.objects.filter(employee=emp).delete()
    EmployeeEducation.objects.bulk_create(clean)
    after = [_education_text(education_json(r)) for r in EmployeeEducation.objects.filter(employee=emp)]
    changes = _list_changes("education", before, after)
    if not changes and source == "onboarding":
        # the first save of rows taken over unchanged from onboarding: recorded, so the profile keeps its own rows
        changes = [{"field": "education", "label": "Education saved", "old": None, "new": f"{len(after)} row(s)"}]
    return changes


def _save_experience(emp, rows: list, *, salary_visible: bool = True) -> list[dict]:
    """Replaces the experience rows. A caller who cannot see salaries got every `lastSalary` as null (apply_masks), so
    their null is not a real value: each row they send back with its `id` keeps the stored salary, and a salary they
    send is ignored (they could not have seen it) - a save by them never wipes or sets a previous employer's salary."""
    from .models import EmployeeExperience

    before_rows, source = list_rows(emp, "experience")
    stored_salary = {r.get("id"): r.get("lastSalary") for r in before_rows if r.get("id") is not None}
    errors: dict[str, str] = {}
    clean = []
    for i, raw in enumerate(rows):
        if not salary_visible:
            raw = {**raw, "lastSalary": stored_salary.get(raw.get("id"))}
        dates = {}
        for key in ("fromDate", "toDate"):
            try:
                dates[key] = _date(raw.get(key))
            except ValueError:
                dates[key] = None
                errors[f"items.{i}.{key}"] = "Enter a date (YYYY-MM-DD)."
        if dates["fromDate"] and dates["toDate"] and dates["toDate"] < dates["fromDate"]:
            errors[f"items.{i}.toDate"] = "The end date is before the start date."
        try:
            salary = _decimal(raw.get("lastSalary"))
        except ValueError:
            salary = None
            errors[f"items.{i}.lastSalary"] = "Enter an amount."
        if salary is not None and not Decimal("0") <= salary < Decimal("10000000000"):
            salary = None
            errors[f"items.{i}.lastSalary"] = "Check the amount."
        company = _text(raw.get("company")) or ""
        if not company:
            errors[f"items.{i}.company"] = "Enter the company."
        clean.append(
            EmployeeExperience(
                employee=emp,
                company=company,
                designation=_text(raw.get("designation")) or "",
                from_date=dates["fromDate"],
                to_date=dates["toDate"],
                last_salary=salary.quantize(Decimal("0.01")) if salary is not None else None,
                reason_for_leaving=_text(raw.get("reasonForLeaving"), 500) or "",
                sort=i,
            )
        )
    if errors:
        _refuse(next(iter(errors.values())), 400, code="invalid", errors=errors)
    before = [_experience_text(r) for r in before_rows]
    EmployeeExperience.objects.filter(employee=emp).delete()
    EmployeeExperience.objects.bulk_create(clean)
    after = [_experience_text(experience_json(r)) for r in EmployeeExperience.objects.filter(employee=emp)]
    changes = _list_changes("experience", before, after)
    if not changes and source == "onboarding":
        changes = [{"field": "experience", "label": "Experience saved", "old": None, "new": f"{len(after)} row(s)"}]
    return changes


# ───────────────────────────── history ─────────────────────────────


def mask_changes(section: str, changes: list[dict], access: Access) -> list[dict]:
    if section == "documents":
        visible = access.documents_view()
    elif section in SECTION_KEYS:
        visible = access.can_view(section)  # (an experience row's audit text never carries the salary figure)
    else:
        visible = True
    if visible:
        return [{**c, "masked": False} for c in changes]
    out = []
    for c in changes:
        keep = c.get("field") in IDENTIFIER_FIELDS
        out.append(
            {
                **c,
                "old": mask_text(c.get("old")) if keep else None,
                "new": mask_text(c.get("new")) if keep else None,
                "masked": True,
            }
        )
    return out


def _change_json(row, access: Access) -> dict:
    return {
        "id": f"chg-{row.id}",
        "kind": "document" if row.section == "documents" else "profile",
        "section": row.section,
        "sectionLabel": SECTION_LABELS.get(row.section, row.section),
        "summary": row.summary,
        "changes": mask_changes(row.section, row.changes or [], access),
        "by": row.changed_by or None,
        "at": _iso(row.created_at),
    }


def _audit_json(row) -> dict:
    return {
        "id": f"log-{row.id}",
        "kind": "activity",
        "section": None,
        "sectionLabel": {"create": "Created", "update": "Updated", "delete": "Deleted"}.get(row.action, row.action),
        "summary": row.record_description or "",
        "changes": [],
        "by": row.user_name or None,
        "at": _iso(row.created_at),
    }


def history(request, pk: int, *, page: int = 1, page_size: int = 25, section: str | None = None, access=None) -> dict:
    """This employee's profile changes (EmployeeProfileChange) and the older Activity Logs rows about the employee (the
    Edit Employee form, Add Employee ...), newest first; values of a section the viewer may not see are masked."""
    from .models import AuditLog, EmployeeProfileChange

    access = access or Access(request)
    page = max(1, int(page or 1))
    page_size = max(1, min(int(page_size or 25), 100))
    changes = EmployeeProfileChange.objects.filter(employee_id=pk)
    if section:
        changes = changes.filter(section=section)
    need = page * page_size
    rows = [_change_json(c, access) for c in changes.order_by("-created_at", "-id")[:need]]
    total = changes.count()
    if not section:
        own = EmployeeProfileChange.objects.filter(employee_id=pk).exclude(audit_log_id=None)
        logs = AuditLog.objects.filter(module="employees", record_id=pk).exclude(
            id__in=own.values_list("audit_log_id", flat=True)
        )
        rows += [_audit_json(a) for a in logs.order_by("-created_at", "-id")[:need]]
        total += logs.count()
    rows.sort(key=lambda r: r["at"] or "", reverse=True)
    start = (page - 1) * page_size
    return {"items": rows[start : start + page_size], "total": total, "page": page, "pageSize": page_size}
