"""Reading one candidate: its rows (created on demand), document requirements, which parts are editable in the portal, what
is still missing before it can be submitted, the final validation checklist, progress, stage durations and the JSON the
HR pages read. No step changes the workflow here (services.py does)."""

from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from django.core.exceptions import ObjectDoesNotExist
from django.utils import timezone

from .. import email_service
from . import constants as C

PHONE_RE = re.compile(r"^[6-9]\d{9}$")
PINCODE_RE = re.compile(r"^\d{6}$")
IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
PAN_RE = re.compile(r"^[A-Z]{5}\d{4}[A-Z]$")
AADHAAR_RE = re.compile(r"^\d{12}$")
ACCOUNT_RE = re.compile(r"^\d{6,20}$")
UAN_RE = re.compile(r"^\d{12}$")
ESI_RE = re.compile(r"^\d{10}(\d{7})?$")


def settings_row():
    from ..models import OnboardingSettings

    return OnboardingSettings.get()


def iso(value):
    return value.isoformat() if value else None


def full_name(c) -> str:
    return f"{c.first_name or ''} {c.last_name or ''}".strip()


def digits(value) -> str:
    return "".join(ch for ch in str(value or "") if ch.isdigit())


def phone10(value) -> str:
    """The 10-digit mobile number in a phone value (+91 / 0 prefixes dropped), or the digits as typed."""
    d = digits(value)
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    elif len(d) == 11 and d.startswith("0"):
        d = d[1:]
    return d


def valid_email(value) -> bool:
    return bool(email_service._ADDRESS.fullmatch(str(value or "").strip()))


def parse_date(value) -> date | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value).strip()[:10])
    except ValueError:
        raise ValueError(str(value))


def money(value) -> Decimal | None:
    if value in (None, ""):
        return None
    try:
        amount = Decimal(str(value).replace(",", "").strip())
    except InvalidOperation:
        raise ValueError(str(value))
    if not amount.is_finite():
        raise ValueError(str(value))
    return amount.quantize(Decimal("0.01"))


# ─────────────────────────── the candidate's rows ───────────────────────────


def one(c, attr):
    try:
        return getattr(c, attr)
    except ObjectDoesNotExist:
        return None


def ensure_rows(c) -> None:
    """The 1-1 rows, the six sections and the employment row (idempotent)."""
    from ..models import OnboardingBank, OnboardingEmployment, OnboardingPersonal, OnboardingSection

    OnboardingPersonal.objects.get_or_create(
        candidate=c, defaults={"personal_email": c.email or "", "mobile": phone10(c.phone), "full_name": full_name(c)}
    )
    OnboardingBank.objects.get_or_create(candidate=c)
    have = set(c.sections.values_list("key", flat=True))
    for key in C.SECTION_KEYS:
        if key not in have:
            OnboardingSection.objects.get_or_create(candidate=c, key=key)
    OnboardingEmployment.objects.get_or_create(
        candidate=c,
        defaults={
            "employee_code": c.proposed_employee_code,
            "branch_id": c.branch_id,
            "department_id": c.department_id,
            "designation_id": c.designation_id,
        },
    )


def requirement_for(c, entry: dict) -> str:
    override = (c.document_overrides or {}).get(entry.get("key"))
    if override in C.REQUIREMENTS:
        return override
    value = entry.get(c.experience_type) or entry.get("fresher") or "optional"
    return value if value in C.REQUIREMENTS else "optional"


def build_documents(c) -> None:
    """One current document row per Settings document requirement (not-applicable ones too, so a change from fresher to
    experienced can switch them on), created once."""
    from ..models import OnboardingDocument

    have = set(c.documents.filter(superseded=False).values_list("doc_type", flat=True))
    for index, entry in enumerate(settings_row().document_requirements or []):
        key = str(entry.get("key") or "").strip()
        if not key or key in have:
            continue
        OnboardingDocument.objects.create(
            candidate=c,
            doc_type=key,
            label=str(entry.get("label") or key)[:200],
            help_text=str(entry.get("helpText") or "")[:500],
            requirement=requirement_for(c, entry),
            sort=index,
        )
        have.add(key)


def sync_requirements(c) -> None:
    """After the experience type or HR's overrides change: the requirement of every document not uploaded yet follows the
    Settings table again (an uploaded or reviewed one keeps its own)."""
    entries = {str(e.get("key")): e for e in settings_row().document_requirements or []}
    build_documents(c)
    for doc in c.documents.filter(superseded=False, requested_extra=False, status="missing"):
        entry = entries.get(doc.doc_type)
        if entry is None:
            continue
        requirement = requirement_for(c, entry)
        if requirement != doc.requirement:
            doc.requirement = requirement
            doc.save(update_fields=["requirement"])


def current_documents(c):
    return list(c.documents.filter(superseded=False).order_by("sort", "id"))


def applicable(doc) -> bool:
    return doc.requirement != "not_applicable" or doc.requested_extra


def sections_by_key(c) -> dict:
    return {s.key: s for s in c.sections.all()}


def section_applicable(c, key: str) -> bool:
    return key != "experience" or c.experience_type == "experienced"


def open_correction(c):
    return c.corrections.filter(resolved_at__isnull=True).order_by("-requested_at", "-id").first()


def open_items(c) -> tuple[set, set]:
    """(section keys, document keys) of the open correction request: the only parts editable during corrections."""
    corr = open_correction(c) if c.status == "correction_required" else None
    if corr is None:
        return set(), set()
    sections = {i.get("key") for i in corr.items or [] if i.get("kind") == "section"}
    docs = {i.get("key") for i in corr.items or [] if i.get("kind") == "document"}
    return sections, docs


def section_editable(c, section, items) -> bool:
    if section is None or not section_applicable(c, section.key):
        return False
    if c.status in C.PRE_SUBMIT:
        return not section.locked
    if c.status == "correction_required":
        return section.key in items[0]
    return False


def document_editable(c, doc, items) -> bool:
    if doc.status in ("verified", "waived") or not applicable(doc):
        return False
    if c.status in C.PRE_SUBMIT:
        return True
    if c.status == "correction_required":
        return doc.doc_type in items[1]
    return False


# ─────────────────────────── completeness (before submitting) ───────────────────────────


def _filled(value) -> bool:
    return bool(str(value or "").strip())


def completion(c) -> tuple[list[dict], int]:
    """(missing, total): every required field / document still missing, as {step, field, label}, and how many required
    things there are in all (the profile %)."""
    personal = one(c, "personal")
    bank = one(c, "bank")
    checks: list[tuple[str, str, str, bool]] = []

    def need(step, field, label, ok):
        checks.append((step, field, label, bool(ok)))

    p = personal
    need("personal", "fullName", "Full name", p and _filled(p.full_name))
    need("personal", "dateOfBirth", "Date of birth", p and p.date_of_birth)
    need("personal", "gender", "Gender", p and _filled(p.gender))
    need("contact", "mobile", "Mobile number", p and _filled(p.mobile))
    need("contact", "currentAddress.line1", "Current address", p and _filled(p.current_line1))
    need("contact", "currentAddress.city", "City", p and _filled(p.current_city))
    need("contact", "currentAddress.state", "State", p and _filled(p.current_state))
    need("contact", "currentAddress.pincode", "Pincode", p and _filled(p.current_pincode))
    if p is not None and not p.permanent_same:
        need("contact", "permanentAddress.line1", "Permanent address", _filled(p.permanent_line1))
        need("contact", "permanentAddress.city", "Permanent address city", _filled(p.permanent_city))
        need("contact", "permanentAddress.state", "Permanent address state", _filled(p.permanent_state))
        need("contact", "permanentAddress.pincode", "Permanent address pincode", _filled(p.permanent_pincode))
    need("emergency", "name", "Emergency contact name", p and _filled(p.emergency_name))
    need("emergency", "relation", "Emergency contact relation", p and _filled(p.emergency_relation))
    need("emergency", "phone", "Emergency contact phone", p and _filled(p.emergency_phone))
    education = list(c.education.all())
    need(
        "education",
        "items",
        "At least one qualification",
        any(_filled(e.level) and (_filled(e.course) or _filled(e.institution)) for e in education),
    )
    if c.experience_type == "experienced":
        need(
            "experience",
            "items",
            "At least one previous job",
            any(_filled(x.company) and x.from_date for x in c.experience.all()),
        )
    need("bank", "accountHolder", "Account holder name", bank and _filled(bank.account_holder))
    need("bank", "bankName", "Bank name", bank and _filled(bank.bank_name))
    need("bank", "accountNumber", "Account number", bank and _filled(bank.account_number))
    need("bank", "ifsc", "IFSC", bank and _filled(bank.ifsc))
    docs = current_documents(c)
    mandatory = {d.doc_type: d for d in docs if applicable(d) and d.requirement == "mandatory"}
    indian = p is None or (p.nationality or "Indian").strip().lower() in ("", "indian", "india")
    if indian:
        need("statutory", "aadhaarNumber", "Aadhaar number", p and _filled(p.aadhaar_number))
    if "pan" in mandatory:
        need("statutory", "panNumber", "PAN number", p and _filled(p.pan_number))
    for doc in docs:
        if applicable(doc) and doc.requirement == "mandatory":
            need("documents", doc.doc_type, doc.label, doc.status in ("uploaded", "verified", "waived"))
    missing = [{"step": s, "field": f, "label": label} for s, f, label, ok in checks if not ok]
    return missing, len(checks)


def profile_percent(c) -> int:
    missing, total = completion(c)
    return int(round(100 * (total - len(missing)) / total)) if total else 0


# ─────────────────────────── HOD, letters, validation ───────────────────────────


def department_hod(department_id):
    """The Department Head (DepartmentManager) holding the department: the earliest active holder, as hod_scope's
    department rule picks it for an employee. None when nobody holds it."""
    from ..models import ManagerDepartmentAssignment

    if not department_id:
        return None
    row = (
        ManagerDepartmentAssignment.objects.select_related("manager__employee")
        .filter(department_id=department_id, manager__is_active=True)
        .order_by("created_at", "id")
        .first()
    )
    return row.manager if row else None


def active_letters(c):
    """The candidate's issued letters that still count (not revoked, not superseded)."""
    from ..models import IssuedLetter

    return list(
        IssuedLetter.objects.select_related("template")
        .filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk, revoked_at__isnull=True, superseded_by__isnull=True)
        .order_by("issued_at", "id")
    )


def required_letter_keys() -> list[str]:
    """Settings' letters after verification whose template exists and is switched on."""
    from ..models import LetterTemplate

    keys = [str(k) for k in settings_row().letters_after_verification or []]
    active = set(
        LetterTemplate.objects.filter(module=C.MODULE, key__in=keys, is_active=True).values_list("key", flat=True)
    )
    return [k for k in keys if k in active]


def code_problem(code: str, *, exclude_candidate_id=None) -> str | None:
    """Why `code` cannot be this candidate's employee code (None when it is free)."""
    from ..models import Employee, OnboardingCandidate

    code = str(code or "").strip()
    if not code:
        return "Enter the employee code."
    emp = Employee.objects.filter(employee_code__iexact=code).first()
    if emp is not None:
        return f"Employee code {code} already belongs to {emp.first_name} {emp.last_name}".strip() + "."
    from ..contract_workforce.service import employee_code_conflict

    clash = employee_code_conflict(code)
    if clash:
        return clash + "."
    other = (
        OnboardingCandidate.objects.filter(proposed_employee_code__iexact=code)
        .exclude(status__in=C.CLOSED)
        .exclude(pk=exclude_candidate_id)
        .first()
    )
    if other is not None:
        return f"Employee code {code} is reserved for {full_name(other)} ({other.ref_no})."
    return None


def validation(c) -> list[dict]:
    """The owner's ten final checks: [{key, label, ok, detail}]."""
    secs = sections_by_key(c)
    docs = [d for d in current_documents(c) if applicable(d)]
    employment = one(c, "employment")

    def verified(keys):
        bad = [
            C.SECTION_LABEL[k]
            for k in keys
            if section_applicable(c, k) and getattr(secs.get(k), "status", "") != "verified"
        ]
        return not bad, ("Not verified yet: " + ", ".join(bad)) if bad else "Verified"

    personal_ok, personal_detail = verified(("personal", "emergency", "education", "experience", "statutory"))
    open_docs = [
        d.label
        for d in docs
        if (d.requirement == "mandatory" and d.status not in ("verified", "waived"))
        or d.status in ("uploaded", "correction")
    ]
    bank_ok, bank_detail = verified(("bank",))
    salary = employment.salary_amount if employment else None
    if not salary or salary <= 0:
        salary_ok, salary_detail = False, "Enter the approved salary."
    elif not employment.salary_confirmed_at:
        salary_ok, salary_detail = False, "The salary is not confirmed yet."
    else:
        salary_ok, salary_detail = True, f"Confirmed by {employment.salary_confirmed_by or 'HR'}"
    hod = employment.reporting_manager if employment and employment.reporting_manager_id else None
    default = department_hod(c.department_id)
    if not c.department_id:
        dept_ok, dept_detail = False, "Choose the department."
    elif hod is None and default is None:
        dept_ok, dept_detail = False, "The department has no Department Head: choose the reporting manager."
    else:
        person = hod or default.employee
        dept_ok, dept_detail = True, f"Reports to {person.first_name} {person.last_name}".strip()
    shift = employment.shift if employment and employment.shift_id else None
    shift_ok = shift is not None and shift.is_active
    letters = active_letters(c)
    issued_keys = {x.template.key for x in letters if x.template_id}
    missing_letters = [k for k in required_letter_keys() if k not in issued_keys]
    ack_letters = [x for x in letters if x.requires_ack]
    not_accepted = [x.title for x in ack_letters if x.ack_status != "accepted"]
    joined = bool(c.joined_at and employment and employment.actual_joining_date)
    code = employment.employee_code if employment and employment.employee_code else c.proposed_employee_code
    problem = code_problem(code, exclude_candidate_id=c.pk)
    if c.status == "inserted":
        problem = None
    return [
        {
            "key": "personal_verified",
            "label": "Personal information verified",
            "ok": personal_ok,
            "detail": personal_detail,
        },
        {
            "key": "documents_verified",
            "label": "Required documents verified",
            "ok": not open_docs,
            "detail": ("Pending: " + ", ".join(open_docs)) if open_docs else "All verified",
        },
        {"key": "bank_verified", "label": "Bank details verified", "ok": bank_ok, "detail": bank_detail},
        {"key": "salary_confirmed", "label": "Approved salary configured", "ok": salary_ok, "detail": salary_detail},
        {
            "key": "department_hod",
            "label": "Department and Department Head assigned",
            "ok": dept_ok,
            "detail": dept_detail,
        },
        {
            "key": "shift_assigned",
            "label": "Staff shift assigned",
            "ok": shift_ok,
            "detail": shift.name if shift_ok else "Choose the staff shift.",
        },
        {
            "key": "letters_issued",
            "label": "Required company letters issued",
            "ok": not missing_letters,
            "detail": ("Not issued: " + ", ".join(missing_letters)) if missing_letters else "Issued",
        },
        {
            "key": "acknowledgements",
            "label": "Employee acknowledgement completed",
            "ok": not not_accepted,
            "detail": ("Waiting: " + ", ".join(not_accepted)) if not_accepted else "Complete",
        },
        {
            "key": "joining_confirmed",
            "label": "Actual joining confirmed",
            "ok": joined,
            "detail": employment.actual_joining_date.isoformat() if joined else "Confirm the joining date.",
        },
        {
            "key": "code_available",
            "label": "Employee code availability confirmed",
            "ok": problem is None,
            "detail": problem or f"{code} is free",
        },
    ]


def validation_ok(c) -> bool:
    return all(v["ok"] for v in validation(c))


def all_verified(c) -> bool:
    """Every applicable section verified, every mandatory document verified / waived, nothing uploaded and unreviewed and
    nothing sent back."""
    secs = sections_by_key(c)
    for key in C.SECTION_KEYS:
        if section_applicable(c, key) and getattr(secs.get(key), "status", "") != "verified":
            return False
    for d in current_documents(c):
        if not applicable(d):
            continue
        if d.status in ("uploaded", "correction"):
            return False
        if d.requirement == "mandatory" and d.status not in ("verified", "waived"):
            return False
    return True


# ─────────────────────────── progress and stages ───────────────────────────


def progress(c) -> dict:
    docs = [
        d for d in current_documents(c) if applicable(d) and (d.requirement == "mandatory" or d.status != "missing")
    ]
    letters = [x for x in active_letters(c) if x.requires_ack]
    return {
        "profilePercent": profile_percent(c),
        "documentsVerified": sum(1 for d in docs if d.status in ("verified", "waived")),
        "documentsTotal": len(docs),
        "lettersAccepted": sum(1 for x in letters if x.ack_status == "accepted"),
        "lettersTotal": len(letters),
    }


def days_in_stage(c, now=None) -> int:
    start = c.status_changed_at or c.created_at
    if not start:
        return 0
    return max(0, int(((now or timezone.now()) - start).total_seconds() // 86400))


def stage_durations(c, now=None) -> list[dict]:
    now = now or timezone.now()
    rows = []
    history = list(c.stage_history or [])
    for i, entry in enumerate(history):
        try:
            start = datetime.fromisoformat(entry.get("at"))
        except (TypeError, ValueError):
            continue
        end = None
        if i + 1 < len(history):
            try:
                end = datetime.fromisoformat(history[i + 1].get("at"))
            except (TypeError, ValueError):
                end = None
        current = i + 1 == len(history)
        until = end or now
        rows.append(
            {
                "status": entry.get("status"),
                "label": C.STATUS_LABEL.get(entry.get("status"), entry.get("status")),
                "from": entry.get("at"),
                "to": None if current else (end.isoformat() if end else None),
                "by": entry.get("by") or "",
                "days": round(max(0.0, (until - start).total_seconds() / 86400), 1),
                "current": current,
            }
        )
    return rows
