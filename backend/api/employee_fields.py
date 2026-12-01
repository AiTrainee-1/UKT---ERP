"""The employee field catalog: every employee master-data field a Form may collect and "Apply to profile" may write
(Forms - employee data collection & verification, 2026-12-01; api/forms_module/).

One entry (Field) per profile field the HR portal, the mobile app and the Employee Web App show:

    key                the stable id a form field's `mapping` holds
    label, section     what the form builder lists (SECTIONS order)
    type               the form field type it is asked as (text | textarea | date | dropdown | phone | email | file ...)
    choices            a dropdown's options (what the employee picks; stored as the model expects, e.g. "male")
    sensitive          shown masked (last 4) to the employee and in HR's review; the full value never leaves the server
                       except the NEW value to the HR account that verifies it
    employee_editable  False = HR-only (employment details): a form may show it, never collect it
    writable           False = "Apply to profile" never writes it (employment, salary and statutory amounts never are)

and how it is read and written (read(emp) -> the value as the employee sees it; write(emp, value) sets it on `emp`, or
writes the related row, and returns the Employee columns to save). Salary fields are not in the catalog at all: a form
can never offer them.

Values are plain strings ("YYYY-MM-DD" for a date). `missing(value)` is true for None / "" / a placeholder ("-",
"NA", "nil", "0", ...). `clean(key, raw)` turns what the employee typed into the stored form or raises FieldValueError
with a sentence for the employee. Aadhaar and PAN live in Employee.id_proof as "Aadhaar <12 digits> | PAN <PAN>" (the
format Staff Onboarding writes, onboarding/insert.py); anything else written there is kept. The emergency contact is
Employee.emergency_contact as "Name (Relation) Phone" (also the onboarding format), read back best-effort.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from typing import Any, Callable

SECTIONS: tuple[tuple[str, str], ...] = (
    ("personal", "Personal details"),
    ("contact", "Contact"),
    ("address", "Address"),
    ("emergency", "Emergency contact"),
    ("family", "Family"),
    ("education", "Education"),
    ("experience", "Experience"),
    ("bank", "Bank details"),
    ("government_ids", "Government IDs"),
    ("employment", "Employment (HR only)"),
    ("other", "Other"),
)
SECTION_LABEL = dict(SECTIONS)

PLACEHOLDERS = frozenset(
    {"-", "--", "---", ".", "na", "n/a", "n.a", "n.a.", "nil", "none", "null", "nan", "0", "not available", "xxx", "x"}
)

GENDERS = (("male", "Male"), ("female", "Female"), ("other", "Other"))
BLOOD_GROUPS = ("A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-")
CHILD_SLOTS = 3
MASK_CHAR = "•"


class FieldValueError(ValueError):
    """What the employee typed cannot be stored: the message says why, in plain words."""


@dataclass(frozen=True)
class Field:
    key: str
    label: str
    section: str
    type: str = "text"
    choices: tuple[str, ...] = ()
    sensitive: bool = False
    employee_editable: bool = True
    writable: bool = True
    help: str = ""
    validation: dict = field(default_factory=dict)
    read: Callable[[Any], Any] = lambda emp: None
    write: Callable[[Any, Any], list[str]] | None = None
    clean: Callable[[Any], Any] | None = None
    # another catalog key that must be on record (or sent with this one) before this one can be written
    requires: str | None = None
    # where the Employee Profile (employee_profile.py) shows it: (section, field) for its change history; the field is
    # the profile's own name of what is stored (Aadhaar and PAN are both "idProof")
    profile: tuple[str, str] = ("other", "")
    # in the default "Employee Master Data" form (False: rarely needed, HR adds it when it wants it)
    in_master_form: bool = True

    def to_json(self) -> dict:
        out = {
            "key": self.key,
            "label": self.label,
            "section": self.section,
            "sectionLabel": SECTION_LABEL.get(self.section, self.section),
            "type": self.type,
            "choices": list(self.choices),
            "sensitive": self.sensitive,
            "employeeEditable": self.employee_editable,
            "writable": self.writable,
            "readOnly": not (self.employee_editable and self.writable),
            "help": self.help,
            "validation": dict(self.validation),
        }
        if self.requires:
            out["requires"] = self.requires
        return out


# ─────────────────────────── small helpers ───────────────────────────


def _text(value) -> str:
    if value is None:
        return ""
    return re.sub(r"\s+", " ", str(value)).strip()


def missing(value) -> bool:
    """Nothing on record: None, "", whitespace, a placeholder ("-", "NA", "nil" ...) or an all-zero number."""
    if value is None:
        return True
    if isinstance(value, bool):
        return False
    if isinstance(value, (list, tuple)):
        return not any(not missing(v) for v in value)
    s = _text(value).lower()
    if not s or s in PLACEHOLDERS:
        return True
    return bool(re.fullmatch(r"0+", re.sub(r"[\s\-+]", "", s)))


def mask(value) -> str | None:
    """The last four characters, the rest as dots: "••••••••1234". None when there is nothing."""
    s = re.sub(r"\s+", "", str(value or ""))
    if not s:
        return None
    if len(s) <= 4:
        return MASK_CHAR * 4
    return MASK_CHAR * min(len(s) - 4, 8) + s[-4:]


def _date_text(value) -> str | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


def parse_date(raw) -> date:
    """YYYY-MM-DD, DD-MM-YYYY or DD/MM/YYYY (what people type), else FieldValueError."""
    if isinstance(raw, datetime):
        return raw.date()
    if isinstance(raw, date):
        return raw
    s = _text(raw)
    for fmt in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%Y/%m/%d"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    raise FieldValueError("Enter the date as DD-MM-YYYY.")


def _clean_date(raw, *, past: bool = True) -> str:
    d = parse_date(raw)
    if d.year < 1900:
        raise FieldValueError("Enter a real date.")
    if past and d > date.today():
        raise FieldValueError("The date cannot be in the future.")
    return d.isoformat()


def _clean_text(limit: int = 200):
    def clean(raw) -> str:
        s = _text(raw)
        if len(s) > limit:
            raise FieldValueError(f"Keep it under {limit} characters.")
        return s

    return clean


def _clean_long_text(limit: int = 600):
    def clean(raw) -> str:
        s = "\n".join(_text(line) for line in str(raw or "").splitlines()).strip()
        s = re.sub(r"\n{3,}", "\n\n", s)
        if len(s) > limit:
            raise FieldValueError(f"Keep it under {limit} characters.")
        return s

    return clean


def _clean_name(raw) -> str:
    s = _text(raw)
    if len(s) > 100:
        raise FieldValueError("Keep the name under 100 characters.")
    if s and not re.search(r"[A-Za-z஀-௿]", s):
        raise FieldValueError("Enter a name.")
    return s


def clean_phone(raw) -> str:
    digits = re.sub(r"[\s\-()+]", "", str(raw or ""))
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if not re.fullmatch(r"[6-9]\d{9}", digits):
        raise FieldValueError("Enter a 10-digit mobile number.")
    return digits


def _clean_email(raw) -> str:
    s = _text(raw).lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", s):
        raise FieldValueError("Enter a valid email address.")
    return s


def _clean_choice(choices: tuple[str, ...]):
    def clean(raw) -> str:
        s = _text(raw).lower()
        for choice in choices:
            if choice.lower() == s:
                return choice
        raise FieldValueError("Pick one of the options.")

    return clean


def _clean_blood_group(raw) -> str:
    s = _text(raw).upper().replace(" ", "")
    s = s.replace("POSITIVE", "+").replace("NEGATIVE", "-").replace("+VE", "+").replace("-VE", "-")
    if s in BLOOD_GROUPS:
        return s
    raise FieldValueError("Pick your blood group (A+, B-, O+ ...).")


def _clean_digits(lengths: tuple[int, ...], what: str):
    def clean(raw) -> str:
        digits = re.sub(r"[\s\-]", "", str(raw or ""))
        if not digits.isdigit() or len(digits) not in lengths:
            n = " or ".join(str(x) for x in lengths) if len(lengths) <= 2 else f"{lengths[0]} to {lengths[-1]}"
            raise FieldValueError(f"Enter the {n}-digit {what}.")
        return digits

    return clean


def _clean_bank_account(raw) -> str:
    digits = re.sub(r"[\s\-]", "", str(raw or ""))
    if not re.fullmatch(r"[0-9A-Za-z]{6,20}", digits):
        raise FieldValueError("Enter the account number (6 to 20 digits).")
    return digits.upper()


def _clean_ifsc(raw) -> str:
    s = re.sub(r"\s", "", str(raw or "")).upper()
    if not re.fullmatch(r"[A-Z]{4}0[A-Z0-9]{6}", s):
        raise FieldValueError("Enter the 11-character IFSC code (e.g. SBIN0001234).")
    return s


def _clean_pan(raw) -> str:
    s = re.sub(r"\s", "", str(raw or "")).upper()
    if not re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", s):
        raise FieldValueError("Enter the 10-character PAN (e.g. ABCDE1234F).")
    return s


def _clean_pf(raw) -> str:
    s = re.sub(r"\s", "", str(raw or "")).upper()
    if not re.fullmatch(r"[A-Z0-9/\-]{5,30}", s):
        raise FieldValueError("Enter the PF number as on your PF records.")
    return s


# ─────────────────────────── plain Employee columns ───────────────────────────


def _column(attr: str, *, as_date: bool = False):
    def read(emp):
        value = getattr(emp, attr, None)
        return _date_text(value) if as_date else (value if value is None else str(value))

    def write(emp, value) -> list[str]:
        setattr(emp, attr, parse_date(value) if as_date else value)
        return [attr]

    return read, write


def _gender_read(emp):
    return dict(GENDERS).get((emp.gender or "").lower(), emp.gender or None)


def _gender_write(emp, value) -> list[str]:
    emp.gender = {label: key for key, label in GENDERS}.get(value, str(value).lower())
    return ["gender"]


# ─────────────────────────── Aadhaar / PAN inside id_proof ───────────────────────────

_AADHAAR_RE = re.compile(r"aadh?a+r\s*(?:card|no\.?|number)?\s*[:#\-]?\s*((?:\d[\s\-]?){11}\d)", re.I)
_PAN_RE = re.compile(r"\bpan\s*(?:card|no\.?|number)?\s*[:#\-]?\s*([A-Za-z]{5}\s?\d{4}\s?[A-Za-z])\b", re.I)


def split_id_proof(text) -> tuple[str | None, str | None, str]:
    """(aadhaar, pan, everything else) of Employee.id_proof."""
    s = str(text or "").strip()
    aadhaar = pan = None
    rest = s
    m = _AADHAAR_RE.search(s)
    if m:
        aadhaar = re.sub(r"\D", "", m.group(1))
        rest = rest.replace(m.group(0), "")
    m = _PAN_RE.search(s)
    if m:
        pan = re.sub(r"\s", "", m.group(1)).upper()
        rest = rest.replace(m.group(0), "")
    if aadhaar is None and re.fullmatch(r"(?:\d[\s\-]?){11}\d", s):
        aadhaar, rest = re.sub(r"\D", "", s), ""
    elif pan is None and re.fullmatch(r"[A-Za-z]{5}\d{4}[A-Za-z]", s):
        pan, rest = s.upper(), ""
    rest = " | ".join(p.strip(" ,;:-") for p in rest.split("|") if p.strip(" ,;:-"))
    return aadhaar, pan, rest


def join_id_proof(aadhaar: str | None, pan: str | None, rest: str) -> str | None:
    parts = [f"Aadhaar {aadhaar}" if aadhaar else "", f"PAN {pan}" if pan else "", rest or ""]
    joined = " | ".join(p for p in parts if p)
    return joined or None


def _aadhaar_read(emp):
    return split_id_proof(emp.id_proof)[0]


def _aadhaar_write(emp, value) -> list[str]:
    _old, pan, rest = split_id_proof(emp.id_proof)
    emp.id_proof = join_id_proof(value, pan, rest)
    return ["id_proof"]


def _pan_read(emp):
    return split_id_proof(emp.id_proof)[1]


def _pan_write(emp, value) -> list[str]:
    aadhaar, _old, rest = split_id_proof(emp.id_proof)
    emp.id_proof = join_id_proof(aadhaar, value, rest)
    return ["id_proof"]


# ─────────────────────────── the emergency contact ───────────────────────────


def split_emergency(text) -> dict:
    """{name, relation, phone} of Employee.emergency_contact ("Name (Relation) Phone"), best effort."""
    s = _text(text)
    out = {"name": "", "relation": "", "phone": ""}
    if not s:
        return out
    m = re.search(r"(\+?\d[\d\s\-]{8,}\d)", s)
    if m:
        out["phone"] = re.sub(r"[\s\-]", "", m.group(1))
        s = (s[: m.start()] + " " + s[m.end() :]).strip()
    m = re.search(r"\(([^)]*)\)", s)
    if m:
        out["relation"] = m.group(1).strip()
        s = (s[: m.start()] + " " + s[m.end() :]).strip()
    out["name"] = _text(s.strip(" ,;:-/"))
    return out


def join_emergency(parts: dict) -> str | None:
    name, relation, phone = (_text(parts.get(k)) for k in ("name", "relation", "phone"))
    joined = " ".join(x for x in (name, f"({relation})" if relation else "", phone) if x)
    return joined or None


def _emergency(part: str):
    def read(emp):
        return split_emergency(emp.emergency_contact)[part] or None

    def write(emp, value) -> list[str]:
        parts = split_emergency(emp.emergency_contact)
        parts[part] = value
        emp.emergency_contact = join_emergency(parts)
        return ["emergency_contact"]

    return read, write


# ─────────────────────────── family (FamilyDependent rows) ───────────────────────────


def _cached(emp, key, load):
    """Rows read once per employee object (a form reads many slots of the same list); a write forgets them."""
    store = emp.__dict__.setdefault("_employee_fields_cache", {})
    if key not in store:
        store[key] = load()
    return store[key]


def _forget(emp) -> None:
    emp.__dict__.pop("_employee_fields_cache", None)


def _dependent(emp, relation: str, slot: int):
    """The slot-th (1-based) FamilyDependent of this relation, oldest row first, or None."""
    from .models import FamilyDependent

    rows = _cached(
        emp,
        ("family", relation),
        lambda: list(FamilyDependent.objects.filter(employee_id=emp.pk, relation=relation).order_by("id")),
    )
    return rows[slot - 1] if len(rows) >= slot else None


def _family(relation: str, slot: int, attr: str):
    def read(emp):
        if emp.pk is None:
            return None
        row = _dependent(emp, relation, slot)
        if row is None:
            return None
        value = getattr(row, attr)
        return _date_text(value) if attr == "date_of_birth" else (value or None)

    def write(emp, value) -> list[str]:
        from .models import FamilyDependent

        row = _dependent(emp, relation, slot)
        if row is None:
            # a new row (the slots before it exist: `requires` asks for child 1 before child 2, and a date of birth
            # never comes without the name, which "Apply" writes first)
            row = FamilyDependent(employee_id=emp.pk, relation=relation, name="")
        if attr == "date_of_birth":
            row.date_of_birth = parse_date(value)
        else:
            row.name = value
        row.save()
        _forget(emp)
        return []

    return read, write


# ─────────────────────────── education / experience (the profile's own rows) ───────────────────────────
#
# The Employee Profile (employee_profile.list_rows) shows EmployeeEducation / EmployeeExperience once the profile keeps
# its own rows (any row, or a saved change of that list), else what the candidate entered in Staff Onboarding. A form
# reads the same; writing first copies the onboarding rows over (so nothing the candidate entered is lost when the
# profile switches to its own rows), then fills the row of that slot: an education LEVEL (one row per level), or the
# n-th previous job.

EDUCATION_LEVELS = (
    ("10th", "10th (SSLC)"),
    ("12th", "12th (HSC)"),
    ("diploma", "Diploma / ITI"),
    ("ug", "Degree (UG)"),
    ("pg", "Post-graduate (PG)"),
)
JOB_SLOTS = 2


def _list_model(kind: str):
    from .models import EmployeeEducation, EmployeeExperience

    return EmployeeEducation if kind == "education" else EmployeeExperience


def _managed(emp, kind: str) -> bool:
    from .models import EmployeeProfileChange

    return (
        _list_model(kind).objects.filter(employee_id=emp.pk).exists()
        or EmployeeProfileChange.objects.filter(employee_id=emp.pk, section=kind).exists()
    )


def _onboarding_rows(emp, kind: str) -> list:
    from .models import OnboardingCandidate

    candidate = OnboardingCandidate.objects.filter(employee_id=emp.pk).order_by("-inserted_at", "-id").first()
    if candidate is None:
        return []
    return list(candidate.education.all() if kind == "education" else candidate.experience.all())


def _list_rows(emp, kind: str) -> list:
    if emp.pk is None:
        return []

    def load():
        if _managed(emp, kind):
            return list(_list_model(kind).objects.filter(employee_id=emp.pk).order_by("sort", "id"))
        return _onboarding_rows(emp, kind)

    return _cached(emp, ("list", kind), load)


_LIST_COPY = {
    "education": ("level", "course", "institution", "board_university", "year_of_passing", "score"),
    "experience": ("company", "designation", "from_date", "to_date", "last_salary", "reason_for_leaving"),
}


def _own_rows(emp, kind: str) -> list:
    """The profile's own rows, made from the onboarding rows first when the profile has none yet."""
    model = _list_model(kind)
    if not _managed(emp, kind):
        for i, src in enumerate(_onboarding_rows(emp, kind)):
            model.objects.create(employee_id=emp.pk, sort=i, **{a: getattr(src, a) for a in _LIST_COPY[kind]})
    return list(model.objects.filter(employee_id=emp.pk).order_by("sort", "id"))


def _education(level: str, attr: str):
    def find(rows):
        return next((r for r in rows if (r.level or "").lower() == level), None)

    def read(emp):
        row = find(_list_rows(emp, "education"))
        if row is None:
            return None
        value = getattr(row, attr)
        return None if value in (None, "") else str(value)

    def write(emp, value) -> list[str]:
        rows = _own_rows(emp, "education")
        row = find(rows)
        if row is None:
            row = _list_model("education")(employee_id=emp.pk, level=level, sort=len(rows))
        setattr(row, attr, int(value) if attr == "year_of_passing" else value)
        row.save()
        _forget(emp)
        return []

    return read, write


def _job(slot: int, attr: str):
    def read(emp):
        rows = _list_rows(emp, "experience")
        row = rows[slot - 1] if len(rows) >= slot else None
        if row is None:
            return None
        value = getattr(row, attr)
        if attr in ("from_date", "to_date"):
            return _date_text(value)
        return None if value in (None, "") else str(value)

    def write(emp, value) -> list[str]:
        rows = _own_rows(emp, "experience")
        row = rows[slot - 1] if len(rows) >= slot else None
        if row is None:  # `requires` asks for job 1 before job 2, and the company before the rest
            row = _list_model("experience")(employee_id=emp.pk, sort=len(rows))
        setattr(row, attr, parse_date(value) if attr in ("from_date", "to_date") else value)
        row.save()
        _forget(emp)
        return []

    return read, write


def _clean_year(raw) -> str:
    s = _text(raw)
    if re.fullmatch(r"\d{4}\.0+", s):  # a number question sends 2015.0 at worst
        s = s.split(".")[0]
    if not re.fullmatch(r"\d{4}", s) or not 1950 <= int(s) <= date.today().year + 1:
        raise FieldValueError("Enter the year, like 2015.")
    return s


def _clean_any_date(raw) -> str:
    return _clean_date(raw, past=False)


# ─────────────────────────── employment (read-only) ───────────────────────────


def _employment_type_read(emp):
    return {"staff": "Staff", "production": "Production"}.get(emp.employment_type or "", emp.employment_type or None)


def _related(attr: str, name: str):
    def read(emp):
        obj = getattr(emp, attr, None) if getattr(emp, f"{attr}_id", None) else None
        return getattr(obj, name, None) if obj is not None else None

    return read


def _manager_read(emp):
    mgr = emp.reporting_manager if emp.reporting_manager_id else None
    if mgr is None:
        return None
    return f"{mgr.first_name} {mgr.last_name}".strip() or None


# ─────────────────────────── the photo ───────────────────────────


def _photo_read(emp):
    return "Photo on file" if not missing(emp.photo_url) else None


def _photo_write(emp, value) -> list[str]:
    """value: a data: URL of the uploaded picture (forms_module.files builds it), stored compressed like every photo."""
    from .image_compress import PHOTO, compress_data_url

    emp.photo_url = compress_data_url(value, PHOTO)
    return ["photo_url"]


# ─────────────────────────── the catalog ───────────────────────────


def _f(key, label, section, read=None, write=None, *, column=None, as_date=False, **extra) -> Field:
    if column is not None:
        read, write = _column(column, as_date=as_date)
    return Field(key=key, label=label, section=section, read=read or (lambda emp: None), write=write, **extra)


_PHONE_VALIDATION = {"regex": r"^(\+?91)?[6-9]\d{9}$", "regexMessage": "Enter a 10-digit mobile number."}


def _build() -> tuple[Field, ...]:
    fields: list[Field] = [
        # personal
        _f("first_name", "First name", "personal", column="first_name", clean=_clean_name),
        _f("last_name", "Last name", "personal", column="last_name", clean=_clean_name),
        _f(
            "gender",
            "Gender",
            "personal",
            type="dropdown",
            choices=tuple(label for _k, label in GENDERS),
            read=_gender_read,
            write=_gender_write,
            clean=_clean_choice(tuple(label for _k, label in GENDERS)),
        ),
        _f(
            "date_of_birth",
            "Date of birth",
            "personal",
            type="date",
            column="date_of_birth",
            as_date=True,
            clean=_clean_date,
            help="Also what you type to open a form: a change here changes that too, once HR applies it.",
        ),
        _f(
            "blood_group",
            "Blood group",
            "personal",
            type="dropdown",
            choices=BLOOD_GROUPS,
            column="blood_group",
            clean=_clean_blood_group,
        ),
        _f("nationality", "Nationality", "personal", column="nationality", clean=_clean_text(60)),
        _f(
            "photo",
            "Photo",
            "personal",
            type="file",
            read=_photo_read,
            write=_photo_write,
            help="A clear passport-size photo (JPG, PNG or WEBP).",
            validation={"accept": ["jpg", "jpeg", "png", "webp"]},
        ),
        # contact
        _f(
            "phone",
            "Mobile number",
            "contact",
            type="phone",
            column="phone",
            clean=clean_phone,
            validation=_PHONE_VALIDATION,
            help="Your own mobile number: it is also the number the app sends sign-in codes to.",
        ),
        _f("email", "Email", "contact", type="email", column="email", clean=_clean_email),
        # address
        _f(
            "address",
            "Address",
            "address",
            type="textarea",
            column="address",
            clean=_clean_long_text(600),
            help="House number, street, area, town, district and PIN code.",
        ),
        # emergency (the parts of Employee.emergency_contact)
        _f("emergency_name", "Emergency contact name", "emergency", *_emergency("name"), clean=_clean_name),
        _f(
            "emergency_relation",
            "Emergency contact relation",
            "emergency",
            *_emergency("relation"),
            clean=_clean_text(40),
            help="Father, mother, spouse, brother ...",
        ),
        _f(
            "emergency_phone",
            "Emergency contact number",
            "emergency",
            *_emergency("phone"),
            type="phone",
            clean=clean_phone,
            validation=_PHONE_VALIDATION,
        ),
        # family
        _f("father_name", "Father's name", "family", column="father_name", clean=_clean_name),
        _f("mother_name", "Mother's name", "family", column="mother_name", clean=_clean_name),
        _f(
            "spouse_name",
            "Spouse's name",
            "family",
            *_family("spouse", 1, "name"),
            clean=_clean_name,
        ),
        _f(
            "spouse_date_of_birth",
            "Spouse's date of birth",
            "family",
            *_family("spouse", 1, "date_of_birth"),
            type="date",
            clean=_clean_date,
            requires="spouse_name",
        ),
    ]
    for n in range(1, CHILD_SLOTS + 1):
        fields.append(
            _f(
                f"child{n}_name",
                f"Child {n} - name",
                "family",
                *_family("child", n, "name"),
                clean=_clean_name,
                # child 2 after child 1: the rows are kept in that order
                requires=f"child{n - 1}_name" if n > 1 else None,
            )
        )
        fields.append(
            _f(
                f"child{n}_date_of_birth",
                f"Child {n} - date of birth",
                "family",
                *_family("child", n, "date_of_birth"),
                type="date",
                clean=_clean_date,
                requires=f"child{n}_name",
            )
        )
    # education: one row per level (the 10th row, the degree row ...)
    for level, level_label in EDUCATION_LEVELS:
        first = f"edu_{level}_institution"
        school = level in ("10th", "12th")
        if level != "10th":
            fields.append(
                _f(
                    f"edu_{level}_course",
                    f"{level_label} - {'group' if school else 'course'}",
                    "education",
                    *_education(level, "course"),
                    clean=_clean_text(120),
                    help="e.g. Computer Science, Commerce" if school else "e.g. B.Com, Mechanical, Fitter",
                    requires=first,
                )
            )
        fields.append(
            _f(
                first,
                f"{level_label} - {'school' if school else 'college / institute'}",
                "education",
                *_education(level, "institution"),
                clean=_clean_text(150),
            )
        )
        fields.append(
            _f(
                f"edu_{level}_board_university",
                f"{level_label} - {'board' if school else 'university'}",
                "education",
                *_education(level, "board_university"),
                clean=_clean_text(150),
                requires=first,
                in_master_form=False,
            )
        )
        fields.append(
            _f(
                f"edu_{level}_year",
                f"{level_label} - year of passing",
                "education",
                *_education(level, "year_of_passing"),
                type="number",
                clean=_clean_year,
                validation={"min": 1950, "max": 2100},
                requires=first,
            )
        )
        fields.append(
            _f(
                f"edu_{level}_score",
                f"{level_label} - marks / grade",
                "education",
                *_education(level, "score"),
                clean=_clean_text(40),
                help="Percentage, CGPA or grade",
                requires=first,
                in_master_form=level in ("10th", "12th", "ug"),
            )
        )
    # experience: previous jobs, oldest row first (last salary is never asked: no salary on a form)
    for n in range(1, JOB_SLOTS + 1):
        company = f"job{n}_company"
        fields += [
            _f(
                company,
                f"Previous job {n} - company",
                "experience",
                *_job(n, "company"),
                clean=_clean_text(150),
                requires=f"job{n - 1}_company" if n > 1 else None,
            ),
            _f(
                f"job{n}_designation",
                f"Previous job {n} - designation",
                "experience",
                *_job(n, "designation"),
                clean=_clean_text(100),
                requires=company,
            ),
            _f(
                f"job{n}_from_date",
                f"Previous job {n} - from",
                "experience",
                *_job(n, "from_date"),
                type="date",
                clean=_clean_date,
                requires=company,
            ),
            _f(
                f"job{n}_to_date",
                f"Previous job {n} - to",
                "experience",
                *_job(n, "to_date"),
                type="date",
                clean=_clean_date,
                requires=company,
            ),
            _f(
                f"job{n}_reason_for_leaving",
                f"Previous job {n} - reason for leaving",
                "experience",
                *_job(n, "reason_for_leaving"),
                clean=_clean_text(200),
                requires=company,
                in_master_form=False,
            ),
        ]
    fields += [
        # bank
        _f("bank_name", "Bank name", "bank", column="bank_name", clean=_clean_text(100)),
        _f(
            "bank_account",
            "Bank account number",
            "bank",
            column="bank_account",
            sensitive=True,
            clean=_clean_bank_account,
            validation={"regex": r"^[0-9A-Za-z\s-]{6,24}$", "regexMessage": "Enter the account number."},
        ),
        _f(
            "bank_ifsc",
            "IFSC code",
            "bank",
            column="bank_ifsc",
            clean=_clean_ifsc,
            validation={"regex": r"^[A-Za-z]{4}0[A-Za-z0-9]{6}$", "regexMessage": "Enter the 11-character IFSC code."},
        ),
        # government ids
        _f(
            "aadhaar_number",
            "Aadhaar number",
            "government_ids",
            read=_aadhaar_read,
            write=_aadhaar_write,
            sensitive=True,
            clean=_clean_digits((12,), "Aadhaar number"),
            validation={"regex": r"^(\d[\s-]?){11}\d$", "regexMessage": "Enter the 12-digit Aadhaar number."},
        ),
        _f(
            "pan_number",
            "PAN",
            "government_ids",
            read=_pan_read,
            write=_pan_write,
            sensitive=True,
            clean=_clean_pan,
            validation={"regex": r"^[A-Za-z]{5}\d{4}[A-Za-z]$", "regexMessage": "Enter the 10-character PAN."},
        ),
        _f(
            "uan_number",
            "UAN",
            "government_ids",
            column="uan_number",
            sensitive=True,
            clean=_clean_digits((12,), "UAN"),
            validation={"regex": r"^\d{12}$", "regexMessage": "Enter the 12-digit UAN."},
        ),
        _f(
            "esi_number",
            "ESI number",
            "government_ids",
            column="esi_number",
            sensitive=True,
            clean=_clean_digits(tuple(range(10, 18)), "ESI number"),
        ),
        _f("pf_number", "PF number", "government_ids", column="pf_number", sensitive=True, clean=_clean_pf),
    ]
    # employment: HR only (shown on a form for the employee to see, never collected or written)
    ro = {"employee_editable": False, "writable": False}
    fields += [
        _f("employee_code", "Employee code", "employment", read=lambda emp: emp.employee_code, **ro),
        _f("employment_type", "Employment type", "employment", read=_employment_type_read, **ro),
        _f("department", "Department", "employment", read=_related("department", "name"), **ro),
        _f("designation", "Designation", "employment", read=_related("designation", "title"), **ro),
        _f("branch", "Branch", "employment", read=_related("branch", "name"), **ro),
        _f("join_date", "Join date", "employment", read=lambda emp: emp.join_date or None, **ro),
        _f("reporting_manager", "Reporting manager", "employment", read=_manager_read, **ro),
        _f("workstation", "Workstation", "employment", read=lambda emp: emp.workstation or None, **ro),
        _f("zone", "Zone", "employment", read=lambda emp: emp.zone or None, **ro),
        _f("staff_tier", "Tier", "employment", read=lambda emp: emp.staff_tier or None, **ro),
    ]
    return tuple(replace(f, profile=_profile_place(f)) for f in fields)


# The Employee Profile's (section, field) of what each catalog key writes (employee_profile.SECTIONS / FIELD_LABELS).
_PROFILE_FIELD = {
    "first_name": ("personal", "firstName"),
    "last_name": ("personal", "lastName"),
    "gender": ("personal", "gender"),
    "date_of_birth": ("personal", "dateOfBirth"),
    "blood_group": ("personal", "bloodGroup"),
    "nationality": ("personal", "nationality"),
    "photo": ("personal", "photoUrl"),
    "father_name": ("personal", "fatherName"),
    "mother_name": ("personal", "motherName"),
    "phone": ("contact", "phone"),
    "email": ("contact", "email"),
    "address": ("contact", "address"),
    "emergency_name": ("emergency", "emergencyContact"),
    "emergency_relation": ("emergency", "emergencyContact"),
    "emergency_phone": ("emergency", "emergencyContact"),
    "bank_name": ("bank", "bankName"),
    "bank_account": ("bank", "bankAccount"),
    "bank_ifsc": ("bank", "bankIfsc"),
    "aadhaar_number": ("governmentIds", "idProof"),
    "pan_number": ("governmentIds", "idProof"),
    "uan_number": ("statutory", "uanNumber"),
    "esi_number": ("statutory", "esiNumber"),
    "pf_number": ("statutory", "pfNumber"),
}


def _profile_place(f: Field) -> tuple[str, str]:
    if f.key in _PROFILE_FIELD:
        return _PROFILE_FIELD[f.key]
    if f.section in ("family", "education", "experience", "employment"):
        return (f.section, f.section)
    return ("other", f.key)


FIELDS: tuple[Field, ...] = _build()
CATALOG: dict[str, Field] = {f.key: f for f in FIELDS}


def register(new_field: Field) -> None:
    """Add a field (another module's profile data, e.g. education / experience rows) to the catalog."""
    global FIELDS
    if new_field.key in CATALOG:
        raise ValueError(f"employee_fields: {new_field.key} is already in the catalog")
    CATALOG[new_field.key] = new_field
    FIELDS = (*FIELDS, new_field)


def get(key: str | None) -> Field | None:
    return CATALOG.get(key or "")


def catalog_json() -> dict:
    """GET /api/forms/field-catalog: {sections: [{key, label}], fields: [...]} (sections with no field left out)."""
    used = {f.section for f in FIELDS}
    return {
        "sections": [{"key": k, "label": label} for k, label in SECTIONS if k in used],
        "fields": [f.to_json() for f in sorted(FIELDS, key=_order)],
    }


def _order(f: Field) -> tuple[int, int]:
    keys = [k for k, _ in SECTIONS]
    return (keys.index(f.section) if f.section in keys else len(keys), list(CATALOG).index(f.key))


def editable_fields(*, master_form: bool = False) -> list[Field]:
    """The fields an employee may fill in, in catalog order (master_form: those of the default "Employee Master Data"
    form)."""
    return [
        f
        for f in sorted(FIELDS, key=_order)
        if f.employee_editable and f.writable and (f.in_master_form or not master_form)
    ]


def read(emp, key: str):
    f = get(key)
    if f is None:
        return None
    try:
        value = f.read(emp)
    except Exception:  # a broken related row must not take the whole form down
        return None
    if value is None or isinstance(value, bool):
        return value
    return str(value)


def profile_value(emp, key: str):
    """What the Employee Profile's history shows for the profile field this key writes: the whole stored text for the
    fields that hold several parts (ID proof: Aadhaar + PAN; the emergency contact), a marker for the photo, else the
    value itself."""
    f = get(key)
    if f is None:
        return None
    field_name = f.profile[1]
    if field_name == "idProof":
        return emp.id_proof or None
    if field_name == "emergencyContact":
        return emp.emergency_contact or None
    if field_name == "photoUrl":
        from .employee_photo import is_embedded, photo_digest

        photo = emp.photo_url or None
        return f"Photo {photo_digest(photo)[:8]}" if photo and is_embedded(photo) else photo
    return read(emp, key)


def clean(key: str, raw):
    """The value as it would be stored, or FieldValueError. A field with no cleaner keeps the plain text."""
    f = get(key)
    if f is None:
        raise FieldValueError("This question is not linked to a profile field any more.")
    if f.clean is None:
        return _text(raw)
    return f.clean(raw)


def same(key: str, a, b) -> bool:
    """Do two values say the same thing (after cleaning both; plain text compared without case and extra spaces)?"""
    if missing(a) and missing(b):
        return True
    if missing(a) or missing(b):
        return False
    try:
        return clean(key, a) == clean(key, b)
    except (FieldValueError, ValueError):
        return _text(a).lower() == _text(b).lower()


def write(emp, key: str, value) -> list[str]:
    """Write one value. Refuses an HR-only field and an empty value (a form never blanks the profile)."""
    f = get(key)
    if f is None or f.write is None or not f.writable:
        raise FieldValueError("This profile field cannot be changed from a form.")
    if missing(value):
        raise FieldValueError("An empty value is never written to the profile.")
    return f.write(emp, value)
