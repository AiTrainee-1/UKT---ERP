"""The {{variables}} an HR email or letter can use, and how they are filled.

Two registries:

    register(module, ref_type, provider)      provider(ref_id) -> {name: value} for one record ("*" = any module)
    register_catalog(module, entries)         [(name, label, sample), ...] - what the editors offer as chips; with
                                              `ref_type=` the entries belong to that record type (any module)

context(module, ref_type, ref_id) is the company's values (company_name, company_address, company_phone, company_email,
company_website, hr_contact, today) with the record's provider values on top. Rendering follows email_service's rules: an
unknown or empty variable renders as nothing and never raises.

Phase 1 registers the record types the HR pages compose from today: "employee", "resignation", "applicant",
"screening_candidate", and "test" (sample values, for previews and the test portal). Phases 2-4 register theirs
(onboarding_candidate ...) from their own modules.
"""

from __future__ import annotations

import logging
import re

logger = logging.getLogger(__name__)

PLACEHOLDER = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
ANY = "*"

_PROVIDERS: dict[tuple[str, str], object] = {}
_CATALOGS: dict[tuple[str, str], list[tuple[str, str, str]]] = {}


def register(module: str, ref_type: str, provider) -> None:
    """provider(ref_id) -> dict of values for one record of `ref_type` ("*" module = every module)."""
    _PROVIDERS[(module or ANY, ref_type)] = provider


def register_catalog(module: str, entries, *, ref_type: str = "") -> None:
    """The variables the editors offer for `module` (or, with ref_type, for that record type in every module): a list of
    (name, label, sample). Registering again adds to the list (a name already there is replaced)."""
    key = (module or ANY, ref_type or "")
    current = {name: (name, label, sample) for name, label, sample in _CATALOGS.get(key, [])}
    for name, label, sample in entries:
        current[name] = (name, label, sample)
    _CATALOGS[key] = list(current.values())


def _provider(module: str, ref_type: str):
    return _PROVIDERS.get((module, ref_type)) or _PROVIDERS.get((ANY, ref_type))


# Salary figures (2026-11-28, lead review): only an HR account that may see salaries gets them filled in or offered
# (the employee profile's salary switch AND Salary or Payroll access: reporting rc_employee_details.can_see_salary), so a
# Recruitment-only role can never read a salary through an email preview or a variable.
SALARY_VARIABLES = frozenset(
    {
        "fixed_salary",
        "salary_per_shift",
        "salary_shift_salary",
        "salary_shift_others",
        "salary_basic",
        "salary_da",
        "salary_retention",
        "salary_other",
        "salary_petrol",
        "salary_rha",
        "salary_special",
        "salary_ca",
        "gross_salary",
        "annual_ctc",
        "fnf_earnings",
        "fnf_deductions",
        "fnf_net",
    }
)


def salary_visible(request) -> bool:
    """May the HR account behind `request` see salary figures? (None / no request: a system send, which may.)"""
    if request is None:
        return True
    from ..reporting.access import permission_level

    def visible(key: str) -> bool:
        return permission_level(request, key) in ("view", "edit")

    return visible("employees.profile.salary") and (visible("salary") or visible("payroll"))


def without_salary(values: dict) -> dict:
    """`values` with every salary figure blanked (the variable stays, so the text still renders)."""
    return {k: ("" if k in SALARY_VARIABLES else v) for k, v in values.items()}


def catalog(module: str = "", ref_type: str = "", *, include_salary: bool = True) -> list[dict]:
    """[{name, label, sample}] for the editors: the company's variables, the record type's, then the module's.
    `include_salary=False` leaves the salary figures out (SALARY_VARIABLES)."""
    return [v for v in _catalog(module, ref_type) if include_salary or v["name"] not in SALARY_VARIABLES]


def _catalog(module: str = "", ref_type: str = "") -> list[dict]:
    seen: dict[str, dict] = {}
    keys = [(ANY, "company")]
    if ref_type:
        keys.append((ANY, ref_type))
    if module and module != "all":
        keys.append((module, ""))
        if ref_type:
            keys.append((module, ref_type))
    for key in keys:
        for name, label, sample in _CATALOGS.get(key, []):
            seen[name] = {"name": name, "label": label, "sample": sample}
    return list(seen.values())


def known_names(module: str = "", ref_type: str = "") -> set[str]:
    return {v["name"] for v in catalog(module, ref_type)}


def company_values() -> dict[str, str]:
    from ..clock import ist_today
    from ..document_pdf import fmt_date
    from ..models import PayrollSettings

    ps = PayrollSettings.get()  # (leaves the pictures out)
    contact = ", ".join(
        b for b in ((ps.hr_contact_name or "").strip(), ps.hr_contact_phone or "", ps.hr_contact_email or "") if b
    )
    return {
        "company_name": ps.company_name or "UKTextiles",
        "company_address": ps.company_address or "",
        "company_phone": ps.company_phone or "",
        "company_email": ps.company_email or "",
        "company_website": ps.company_website or "",
        "hr_contact": contact,
        "today": fmt_date(ist_today(), ""),
    }


def record_values(module: str, ref_type: str, ref_id) -> dict[str, str]:
    """The provider's values for one record ({} when there is no provider, no record, or the provider fails)."""
    provider = _provider(module, ref_type) if ref_type else None
    if provider is None:
        return {}
    try:
        values = provider(ref_id) or {}
    except Exception:
        logger.exception("Variables of %s %s could not be read", ref_type, ref_id)
        return {}
    return {str(k): "" if v is None else str(v) for k, v in values.items()}


def context(module: str, ref_type: str, ref_id, *, employee=None) -> dict[str, str]:
    """The company's values, then (when given) the employee's, then the record's own: what {{variables}} render from."""
    values = company_values()
    if employee is not None and ref_type != "employee":
        values.update(record_values(module, "employee", employee.pk))
    values.update(record_values(module, ref_type, ref_id))
    return values


def sample_values(module: str = "", ref_type: str = "") -> dict[str, str]:
    """Every offered variable with its sample, the company's real values on top: a preview with no record."""
    values = {v["name"]: v["sample"] for v in catalog(module, ref_type)}
    for key in ((module or ANY, ""), (ANY, "test")):
        for name, _label, sample in _CATALOGS.get(key, []):
            values.setdefault(name, sample)
    values.update({k: v for k, v in company_values().items() if v})
    return values


def render(text: str, values: dict) -> str:
    """{{name}} -> its value; an unknown or empty one -> "" (never raises)."""
    values = values or {}
    return PLACEHOLDER.sub(lambda m: str(values.get(m.group(1), "") or ""), str(text or ""))


def used(text: str) -> list[str]:
    """The variable names `text` uses, in order, once each."""
    out: list[str] = []
    for name in PLACEHOLDER.findall(str(text or "")):
        if name not in out:
            out.append(name)
    return out


# ─────────────────────────── the record types of phase 1 ───────────────────────────


def _rupee(amount) -> str:
    from ..document_pdf import rupee

    return rupee(amount) if amount not in (None, "") else ""


def _name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip()


def employee_values(emp) -> dict[str, str]:
    """An employee's variables (also used under a resignation)."""
    from ..document_pdf import fmt_date
    from ..salary_revision import production_split
    from ..unit_labels import unit_label

    manager = emp.reporting_manager if emp.reporting_manager_id else None
    monthly = emp.salary_type == "monthly" and emp.salary_amount
    shift_parts = production_split.effective_split(emp) if emp.employment_type == "production" else None
    return {
        "employee_name": _name(emp),
        "first_name": emp.first_name or "",
        "employee_code": emp.employee_code or "",
        "department": emp.department.name if emp.department_id and emp.department else "",
        "designation": emp.designation.title if emp.designation_id and emp.designation else "",
        "unit": (unit_label(emp.branch) or "") if emp.branch_id else "",
        "branch": emp.branch.name if emp.branch_id and emp.branch else "",
        "joining_date": fmt_date(emp.join_date, ""),
        "email": emp.email or "",
        "phone": emp.phone or "",
        "reporting_manager": _name(manager) if manager else "",
        "fixed_salary": _rupee(emp.salary_amount) if monthly else "",
        "salary_per_shift": _rupee(emp.salary_per_shift) if emp.salary_per_shift else "",
        # the production salary structure (owner 2026-12-05): Overall Shift Salary = Per-Day Shift Salary + Others
        "salary_shift_salary": _rupee(shift_parts[production_split.SHIFT]) if shift_parts else "",
        "salary_shift_others": _rupee(shift_parts[production_split.OTHERS_KEY]) if shift_parts else "",
        "salary_basic": _rupee(emp.salary_basic),
        "salary_da": _rupee(emp.salary_da),
        "salary_retention": _rupee(emp.salary_retaining_allowance),
        "salary_other": _rupee(emp.salary_other_allowance),
        "salary_petrol": _rupee(emp.salary_petrol_allowance),
        "salary_rha": _rupee(emp.salary_hra),
        "salary_special": _rupee(emp.salary_special_allowance),
        "salary_ca": _rupee(emp.salary_ca),
    }


def _employee(ref_id) -> dict[str, str]:
    from ..models import Employee

    emp = (
        Employee.objects.select_related("department", "designation", "branch", "reporting_manager")
        .filter(pk=ref_id)
        .first()
    )
    return employee_values(emp) if emp else {}


def _resignation(ref_id) -> dict[str, str]:
    from ..clock import FACTORY_TZ
    from ..document_pdf import fmt_date
    from ..models import ResignationRequest

    r = (
        ResignationRequest.objects.select_related(
            "employee__department", "employee__designation", "employee__branch", "employee__reporting_manager"
        )
        .filter(pk=ref_id)
        .first()
    )
    if r is None:
        return {}
    values = employee_values(r.employee) if r.employee_id else {}
    values.update(
        {
            "resignation_date": fmt_date(r.created_at.astimezone(FACTORY_TZ).date(), "") if r.created_at else "",
            "last_working_date": fmt_date(r.last_working_date, ""),
            "resignation_reason": r.reason or "",
            "resignation_status": r.status or "",
        }
    )
    return values


def _applicant(ref_id) -> dict[str, str]:
    from ..models import Applicant

    a = Applicant.objects.select_related("job").filter(pk=ref_id).first()
    if a is None:
        return {}
    return {
        "candidate_name": a.name or "",
        "email": a.email or "",
        "phone": a.phone or "",
        "job_title": a.job.title if a.job_id and a.job else "",
        "interview_date": a.interview_date or "",
        "applicant_status": a.status or "",
    }


def _screening_candidate(ref_id) -> dict[str, str]:
    from ..models import ScreeningCandidate

    c = ScreeningCandidate.objects.select_related("department").filter(pk=ref_id).first()
    if c is None:
        return {}
    return {
        "candidate_name": c.candidate_name or "",
        "email": c.email or "",
        "phone": c.phone or "",
        "city": c.city or "",
        "department": c.department.name if c.department_id and c.department else "",
    }


COMPANY_CATALOG = [
    ("company_name", "Company name", "UK Textiles"),
    ("company_address", "Company address", "12 Mill Road, Tirupur"),
    ("company_phone", "Company phone", "0421 245 6789"),
    ("company_email", "Company email", "hr@uktextiles.example"),
    ("company_website", "Company website", "www.uktextiles.example"),
    ("hr_contact", "HR contact (name, phone, email)", "HR Department, 98765 43210"),
    ("today", "Today's date", "28 November 2026"),
]
EMPLOYEE_CATALOG = [
    ("employee_name", "Employee name", "Priya Sharma"),
    ("first_name", "First name", "Priya"),
    ("employee_code", "Employee code", "UKT0042"),
    ("department", "Department", "Weaving"),
    ("designation", "Designation", "Senior Weaver"),
    ("unit", "Unit", "U-1"),
    ("branch", "Branch", "Unit 1 - Tirupur"),
    ("joining_date", "Date of joining", "01 December 2026"),
    ("email", "Email", "priya@example.com"),
    ("phone", "Phone", "98765 43210"),
    ("reporting_manager", "Reporting manager", "Suresh Kumar"),
    ("fixed_salary", "Fixed monthly salary", "₹25,000.00"),
    ("salary_per_shift", "Overall Shift Salary", "₹650.00"),
    ("salary_shift_salary", "Per-Day Shift Salary", "₹500.00"),
    ("salary_shift_others", "Others (per shift)", "₹150.00"),
    ("salary_basic", "Basic", "₹9,000.00"),
    ("salary_da", "DA", "₹2,500.00"),
    ("salary_retention", "Retention allowance", "₹1,000.00"),
    ("salary_other", "Other allowance", "₹4,000.00"),
    ("salary_petrol", "Petrol allowance", "₹2,000.00"),
    ("salary_rha", "RHA", "₹3,500.00"),
    ("salary_special", "Special allowance", "₹2,000.00"),
    ("salary_ca", "CA", "₹1,000.00"),
]
RESIGNATION_CATALOG = [
    ("resignation_date", "Date of resignation", "01 November 2026"),
    ("last_working_date", "Last working date", "30 November 2026"),
    ("resignation_reason", "Reason given", "Relocating"),
    ("resignation_status", "Resignation status", "approved"),
]
APPLICANT_CATALOG = [
    ("candidate_name", "Candidate name", "Meena Iyer"),
    ("email", "Email", "meena@example.com"),
    ("phone", "Phone", "98765 43210"),
    ("job_title", "Job applied for", "Quality Inspector"),
    ("interview_date", "Interview date", "05 December 2026, 10:30 AM"),
    ("applicant_status", "Application status", "shortlisted"),
]
SCREENING_CATALOG = [
    ("candidate_name", "Candidate name", "Meena Iyer"),
    ("email", "Email", "meena@example.com"),
    ("phone", "Phone", "98765 43210"),
    ("city", "City", "Tirupur"),
    ("department", "Department", "Quality"),
]
# What the default letters use beyond the employee's own values; phases 2 and 3 fill them from their records.
ONBOARDING_CATALOG = [
    ("probation_period", "Probation period", "6 months"),
    ("work_location", "Work location", "Unit 1, Tirupur"),
    ("working_hours", "Working hours", "9:00 AM to 6:00 PM, Monday to Saturday"),
    ("offer_valid_until", "Offer valid until", "05 December 2026"),
    ("gross_salary", "Gross monthly salary", "₹25,000.00"),
    ("annual_ctc", "Annual CTC", "₹3,00,000.00"),
]
OFFBOARDING_CATALOG = [
    *RESIGNATION_CATALOG,
    ("relieving_date", "Relieving date", "30 November 2026"),
    ("notice_period", "Notice period", "30 days"),
    ("service_period", "Period of service", "01 January 2022 to 30 November 2026"),
    ("fnf_earnings", "Full and final: earnings", "₹32,400.00"),
    ("fnf_deductions", "Full and final: deductions", "₹2,150.00"),
    ("fnf_net", "Full and final: net amount", "₹30,250.00"),
    ("fnf_payment_date", "Full and final: payment date", "15 December 2026"),
]


def _test(_ref_id) -> dict[str, str]:
    values = {}
    for entries in (EMPLOYEE_CATALOG, ONBOARDING_CATALOG, OFFBOARDING_CATALOG, APPLICANT_CATALOG):
        for name, _label, sample in entries:
            values.setdefault(name, sample)
    return values


register_catalog(ANY, COMPANY_CATALOG, ref_type="company")
register_catalog(ANY, EMPLOYEE_CATALOG, ref_type="employee")
register_catalog(ANY, [*EMPLOYEE_CATALOG, *RESIGNATION_CATALOG], ref_type="resignation")
register_catalog(ANY, APPLICANT_CATALOG, ref_type="applicant")
register_catalog(ANY, SCREENING_CATALOG, ref_type="screening_candidate")
register_catalog(ANY, [*EMPLOYEE_CATALOG, *ONBOARDING_CATALOG, *OFFBOARDING_CATALOG], ref_type="test")
register_catalog("onboarding", [*EMPLOYEE_CATALOG, *ONBOARDING_CATALOG])
register_catalog("offboarding", [*EMPLOYEE_CATALOG, *OFFBOARDING_CATALOG])
register(ANY, "employee", _employee)
register(ANY, "resignation", _resignation)
register(ANY, "applicant", _applicant)
register(ANY, "screening_candidate", _screening_candidate)
register(ANY, "test", _test)
