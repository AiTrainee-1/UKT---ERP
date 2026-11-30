"""The candidate's side: what the onboarding portal shows (state), auto-save of a step, document uploads, submit /
resubmit, the company letters and their acknowledgement, the language.

Editable: before the first submit everything; while corrections are open only the items HR sent back; otherwise nothing
(read-only). A verified section or document is never editable. Sensitive numbers are shown in full only while their step
is editable, masked otherwise.
"""

from __future__ import annotations

import io
import os

from django.core.files.base import ContentFile
from django.db import transaction
from django.utils import timezone

from ..hr_automation import activity, letters
from ..hr_automation.errors import HrAutomationError
from ..image_compress import JPEG, PNG, sniff
from ..unit_labels import unit_label
from . import automation, crypto, records, services
from . import constants as C

MAX_FILE_BYTES = 10 * 1024 * 1024
ALLOWED_EXTENSIONS = (".pdf", ".jpg", ".jpeg", ".png", ".heic", ".heif")
MAX_ROWS = 10
TEXT = 200
ADDRESS = 300


def now():
    return timezone.now()


def candidate_for(link):
    from ..models import OnboardingCandidate

    c = None
    if link.ref_type == C.REF_TYPE:
        c = (
            OnboardingCandidate.objects.select_related("branch", "department", "designation")
            .filter(pk=link.ref_id)
            .first()
        )
    if c is None or c.status in C.CLOSED:
        raise HrAutomationError("This onboarding is closed. Please contact HR.", "link_revoked", 410)
    return c


def touch_opened(c) -> None:
    """The first visit after the code: first_opened_at and, before any saving, "Portal accessed"."""
    from ..models import OnboardingCandidate

    if c.first_opened_at is None:
        c.first_opened_at = now()
        OnboardingCandidate.objects.filter(pk=c.pk).update(first_opened_at=c.first_opened_at)
    if c.status in ("registered", "invitation_sent"):
        services.set_status(c, "portal_accessed", by=records.full_name(c) or "Candidate", actor_type="candidate")


def _started(c) -> None:
    if c.status in ("registered", "invitation_sent", "portal_accessed"):
        services.set_status(c, "in_progress", by=records.full_name(c) or "Candidate", actor_type="candidate")


# ─────────────────────────── the state ───────────────────────────


def _address(p, prefix) -> dict:
    return {
        "line1": getattr(p, f"{prefix}_line1"),
        "line2": getattr(p, f"{prefix}_line2"),
        "city": getattr(p, f"{prefix}_city"),
        "district": getattr(p, f"{prefix}_district"),
        "state": getattr(p, f"{prefix}_state"),
        "pincode": getattr(p, f"{prefix}_pincode"),
    }


def _plain_or_masked(cipher, show: bool) -> str:
    if show:
        return crypto.decrypt(cipher) or ""
    return crypto.masked(cipher) if cipher else ""


def personal_json(p) -> dict:
    return {
        "fullName": p.full_name,
        "dateOfBirth": records.iso(p.date_of_birth),
        "gender": p.gender,
        "maritalStatus": p.marital_status,
        "bloodGroup": p.blood_group,
        "fatherOrSpouseName": p.father_or_spouse_name,
        "nationality": p.nationality,
        "personalEmail": p.personal_email,
        "mobile": p.mobile,
        "alternateMobile": p.alternate_mobile,
        "currentAddress": _address(p, "current"),
        "permanentSame": p.permanent_same,
        "permanentAddress": _address(p, "permanent"),
    }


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
        "fromDate": records.iso(x.from_date),
        "toDate": records.iso(x.to_date),
        "lastSalary": float(x.last_salary) if x.last_salary is not None else None,
        "reasonForLeaving": x.reason_for_leaving,
    }


def file_json(doc) -> dict | None:
    if not doc.file:
        return None
    return {
        "name": doc.original_filename,
        "size": doc.size,
        "contentType": doc.content_type,
        "uploadedAt": records.iso(doc.uploaded_at),
        "version": doc.version,
    }


def _step_status(section, missing_here, has_data) -> str:
    if section is not None and section.status in ("verified", "correction", "submitted"):
        return section.status
    if not missing_here and has_data:
        return "complete"
    if has_data or (section is not None and section.status == "in_progress"):
        return "in_progress"
    return "not_started"


def state(c) -> dict:
    records.ensure_rows(c)
    s = records.settings_row()
    p = c.personal
    bank = c.bank
    secs = records.sections_by_key(c)
    items = records.open_items(c)
    missing, _total = records.completion(c)
    missing_by_step: dict[str, list] = {}
    for m in missing:
        missing_by_step.setdefault(m["step"], []).append(m)
    docs = [d for d in records.current_documents(c) if records.applicable(d)]
    education = list(c.education.all())
    experience = list(c.experience.all())
    editable = {key: records.section_editable(c, secs.get(key), items) for key in C.SECTION_KEYS}
    doc_editable = {d.pk: records.document_editable(c, d, items) for d in docs}
    submitted = c.submitted_at is not None
    correcting = c.status == "correction_required"
    can_submit = (c.status in C.PRE_SUBMIT or correcting) and not missing

    has_data = {
        "personal": bool(p.full_name or p.date_of_birth or p.gender),
        "contact": bool(p.current_line1 or p.current_city),
        "emergency": bool(p.emergency_name or p.emergency_phone),
        "education": bool(education),
        "experience": bool(experience),
        "bank": bool(bank.account_number or bank.bank_name),
        "statutory": bool(p.aadhaar_number or p.pan_number or p.uan_number),
    }
    steps = []
    for key, label, section_key in C.STEPS:
        if key == "experience" and c.experience_type != "experienced":
            continue
        if section_key:
            steps.append(
                {
                    "key": key,
                    "label": label,
                    "section": section_key,
                    "status": _step_status(secs.get(section_key), missing_by_step.get(key), has_data[key]),
                    "editable": editable[section_key],
                    "remark": getattr(secs.get(section_key), "remark", "") or "",
                }
            )
        elif key == "documents":
            if (
                docs
                and all(d.status in ("verified", "waived") for d in docs if d.requirement == "mandatory")
                and not [d for d in docs if d.status in ("uploaded", "correction")]
            ):
                status = "verified" if submitted else "complete"
            elif any(d.status == "correction" for d in docs):
                status = "correction"
            elif not missing_by_step.get("documents"):
                status = "submitted" if submitted else "complete"
            elif any(d.file for d in docs):
                status = "in_progress"
            else:
                status = "not_started"
            steps.append(
                {
                    "key": key,
                    "label": label,
                    "section": None,
                    "status": status,
                    "editable": any(doc_editable.values()),
                    "remark": "",
                }  # fmt: skip
            )
        else:
            steps.append(
                {
                    "key": key,
                    "label": label,
                    "section": None,
                    "status": "submitted"
                    if submitted and not correcting
                    else ("ready" if can_submit else "not_started"),
                    "editable": can_submit,
                    "remark": "",
                }
            )
    issued = records.active_letters(c)
    if issued:
        pending = any(x.requires_ack and x.ack_status == "pending" for x in issued)
        steps.append({"key": "letters", "label": "Company documents", "section": None,
                      "status": "pending" if pending else "complete", "editable": pending, "remark": ""})  # fmt: skip
    corr = records.open_correction(c) if correcting else None
    contact = automation.hr_contact()
    statutory_show = editable["statutory"]
    bank_show = editable["bank"]
    return {
        "candidate": {
            "name": records.full_name(c),
            "firstName": c.first_name,
            "refNo": c.ref_no,
            "designation": c.designation.title if c.designation_id and c.designation else "",
            "department": c.department.name if c.department_id and c.department else "",
            "unit": (unit_label(c.branch) or "") if c.branch_id else "",
            "expectedJoiningDate": records.iso(c.expected_joining_date),
            "deadline": records.iso(c.submission_deadline),
            "language": c.language,
            "experienceType": c.experience_type,
            "status": c.status,
            "statusLabel": C.STATUS_LABEL.get(c.status, c.status),
        },
        "steps": steps,
        "personal": personal_json(p),
        "emergency": {"name": p.emergency_name, "relation": p.emergency_relation, "phone": p.emergency_phone},
        "education": [education_json(e) for e in education],
        "experience": [experience_json(x) for x in experience] if c.experience_type == "experienced" else [],
        "bank": {
            "accountHolder": bank.account_holder,
            "bankName": bank.bank_name,
            "branchName": bank.branch_name,
            "accountNumber": _plain_or_masked(bank.account_number, bank_show),
            "ifsc": bank.ifsc,
            "masked": not bank_show,
        },
        "statutory": {
            "aadhaarNumber": _plain_or_masked(p.aadhaar_number, statutory_show),
            "panNumber": _plain_or_masked(p.pan_number, statutory_show),
            "uanNumber": p.uan_number,
            "esiNumber": p.esi_number,
            "previousPf": p.previous_pf,
            "masked": not statutory_show,
        },
        "sections": [
            {
                "key": k,
                "status": getattr(secs.get(k), "status", "not_started"),
                "editable": editable[k],
                "remark": getattr(secs.get(k), "remark", "") or "",
            }
            for k in C.SECTION_KEYS
            if records.section_applicable(c, k)
        ],  # fmt: skip
        "documents": [
            {
                "key": d.doc_type,
                "label": d.label,
                "helpText": d.help_text,
                "requirement": d.requirement,
                "status": d.status,
                "remark": d.remark if d.status in ("correction", "missing") or d.requested_extra else "",
                "editable": doc_editable[d.pk],
                "requestedExtra": d.requested_extra,
                "isPhoto": d.doc_type == C.PHOTO_KEY,
                "file": file_json(d),
            }
            for d in docs
        ],
        "letters": [
            {
                "id": x.id,
                "title": x.title,
                "refNo": x.ref_no,
                "requiresAck": x.requires_ack,
                "ackStatus": x.ack_status,
                "issuedAt": records.iso(x.issued_at),
                "acknowledgedAt": records.iso(x.acknowledged_at),
            }
            for x in issued
        ],
        "corrections": [
            {"kind": i.get("kind"), "key": i.get("key"), "label": i.get("label"), "reason": i.get("reason") or ""}
            for i in (corr.items if corr else [])
        ],
        "correctionDeadline": records.iso(corr.deadline) if corr else None,
        "correctionMessage": (corr.message or "") if corr else "",
        "missing": missing,
        "canSubmit": can_submit,
        "submitted": submitted,
        "readOnly": not any(editable.values()) and not any(doc_editable.values()),
        "progressPercent": records.profile_percent(c),
        "hrContact": contact,
        "languages": list(s.languages or ["en"]),
        "otpRequired": bool(s.require_otp),
    }


# ─────────────────────────── auto-save ───────────────────────────


class _Errors(dict):
    def bad(self, field, message):
        self[field] = message


def _s(value, limit=TEXT) -> str:
    return str(value if value is not None else "").replace("\r\n", "\n").strip()[:limit]


def _choice(errors, field, value, allowed, label):
    value = _s(value)
    if value and value not in allowed:
        errors.bad(field, f"Choose a {label} from the list.")
        return None
    return value


def _apply_personal(p, data, errors: _Errors, c) -> list[str]:
    fields = []

    def setf(attr, value):
        setattr(p, attr, value)
        fields.append(attr)

    if "fullName" in data:
        setf("full_name", _s(data["fullName"]))
    if "dateOfBirth" in data:
        try:
            dob = records.parse_date(data["dateOfBirth"])
        except ValueError:
            errors.bad("dateOfBirth", "Enter the date of birth as a date.")
        else:
            today = timezone.localdate()
            if dob is not None and not (today.replace(year=today.year - 100) <= dob < today):
                errors.bad("dateOfBirth", "Check the date of birth.")
            else:
                setf("date_of_birth", dob)
    for key, attr, allowed, label in (
        ("gender", "gender", C.GENDERS, "gender"),
        ("maritalStatus", "marital_status", C.MARITAL_STATUSES, "marital status"),
        ("bloodGroup", "blood_group", C.BLOOD_GROUPS, "blood group"),
    ):
        if key in data:
            value = _choice(errors, key, data[key], allowed, label)
            if value is not None:
                setf(attr, value)
    for key, attr in (("fatherOrSpouseName", "father_or_spouse_name"), ("nationality", "nationality")):
        if key in data:
            setf(attr, _s(data[key]))
    if "personalEmail" in data:
        value = _s(data["personalEmail"])
        if value and not records.valid_email(value):
            errors.bad("personalEmail", "Enter a valid email address.")
        else:
            setf("personal_email", value)
    for key, attr in (("mobile", "mobile"), ("alternateMobile", "alternate_mobile")):
        if key in data:
            value = records.phone10(data[key]) if _s(data[key]) else ""
            if value and not records.PHONE_RE.match(value):
                errors.bad(key, "Enter a 10-digit mobile number.")
            else:
                setf(attr, value)
    for key, prefix in (("currentAddress", "current"), ("permanentAddress", "permanent")):
        if isinstance(data.get(key), dict):
            address = data[key]
            for part in ("line1", "line2", "city", "district", "state", "pincode"):
                if part not in address:
                    continue
                value = _s(address[part], ADDRESS)
                if part == "pincode" and value and not records.PINCODE_RE.match(value):
                    errors.bad(f"{key}.pincode", "The pincode has 6 digits.")
                    continue
                setf(f"{prefix}_{part}", value)
    if "permanentSame" in data:
        setf("permanent_same", bool(data["permanentSame"]))
    return fields


def _apply_emergency(p, data, errors) -> list[str]:
    fields = []
    for key, attr in (("name", "emergency_name"), ("relation", "emergency_relation")):
        if key in data:
            setattr(p, attr, _s(data[key]))
            fields.append(attr)
    if "phone" in data:
        value = records.phone10(data["phone"]) if _s(data["phone"]) else ""
        if value and not records.PHONE_RE.match(value):
            errors.bad("phone", "Enter a 10-digit mobile number.")
        else:
            p.emergency_phone = value
            fields.append("emergency_phone")
    return fields


def _apply_statutory(p, data, errors, c) -> list[str]:
    fields = []
    if "aadhaarNumber" in data:
        value = records.digits(data["aadhaarNumber"])
        if value and not records.AADHAAR_RE.match(value):
            errors.bad("aadhaarNumber", "The Aadhaar number has 12 digits.")
        else:
            p.aadhaar_number = crypto.encrypt(value)
            fields.append("aadhaar_number")
            if value and c.former_employee_id is None:
                former, match = services.find_former_employee(aadhaar=value)
                if former is not None:
                    from ..models import OnboardingCandidate

                    OnboardingCandidate.objects.filter(pk=c.pk).update(
                        former_employee=former, former_employee_match=match
                    )
                    activity.log(C.MODULE, C.REF_TYPE, c.pk, "rejoining_detected",
                                 f"Possible rejoining: {former.employee_code} ({match})", actor_type="system",
                                 data={"employeeId": former.pk, "match": match})  # fmt: skip
    if "panNumber" in data:
        value = _s(data["panNumber"]).upper().replace(" ", "")
        if value and not records.PAN_RE.match(value):
            errors.bad("panNumber", "The PAN looks like ABCDE1234F.")
        else:
            p.pan_number = crypto.encrypt(value)
            fields.append("pan_number")
    if "uanNumber" in data:
        value = records.digits(data["uanNumber"])
        if value and not records.UAN_RE.match(value):
            errors.bad("uanNumber", "The UAN has 12 digits.")
        else:
            p.uan_number = value
            fields.append("uan_number")
    if "esiNumber" in data:
        value = records.digits(data["esiNumber"])
        if value and not records.ESI_RE.match(value):
            errors.bad("esiNumber", "The ESI number has 10 or 17 digits.")
        else:
            p.esi_number = value
            fields.append("esi_number")
    if "previousPf" in data:
        p.previous_pf = bool(data["previousPf"])
        fields.append("previous_pf")
    return fields


def _apply_bank(bank, data, errors) -> list[str]:
    fields = []
    for key, attr in (("accountHolder", "account_holder"), ("bankName", "bank_name"), ("branchName", "branch_name")):
        if key in data:
            setattr(bank, attr, _s(data[key]))
            fields.append(attr)
    if "accountNumber" in data:
        value = records.digits(data["accountNumber"]) if _s(data["accountNumber"]) else ""
        if _s(data["accountNumber"]) and not records.ACCOUNT_RE.match(value):
            errors.bad("accountNumber", "The account number has 6 to 20 digits.")
        else:
            bank.account_number = crypto.encrypt(value)
            fields.append("account_number")
    if "ifsc" in data:
        value = _s(data["ifsc"]).upper().replace(" ", "")
        if value and not records.IFSC_RE.match(value):
            errors.bad("ifsc", "The IFSC looks like SBIN0001234.")
        else:
            bank.ifsc = value
            fields.append("ifsc")
    return fields


def _replace_education(c, rows, errors) -> None:
    from ..models import OnboardingEducation

    year_now = timezone.localdate().year
    clean = []
    for i, raw in enumerate(rows[:MAX_ROWS]):
        raw = raw or {}
        level = _s(raw.get("level")) or "other"
        if level not in C.EDUCATION_LEVELS:
            errors.bad(f"items.{i}.level", "Choose the level from the list.")
            level = "other"
        year = raw.get("yearOfPassing")
        try:
            year = int(year) if year not in (None, "") else None
        except (TypeError, ValueError):
            year = None
            errors.bad(f"items.{i}.yearOfPassing", "Enter the year, like 2022.")
        if year is not None and not 1950 <= year <= year_now + 1:
            errors.bad(f"items.{i}.yearOfPassing", "Check the year.")
            year = None
        clean.append(
            OnboardingEducation(
                candidate=c,
                level=level,
                course=_s(raw.get("course")),
                institution=_s(raw.get("institution")),
                board_university=_s(raw.get("boardUniversity")),
                year_of_passing=year,
                score=_s(raw.get("score"), 40),
                sort=i,
            )
        )
    c.education.all().delete()
    OnboardingEducation.objects.bulk_create(clean)


def _replace_experience(c, rows, errors) -> None:
    from ..models import OnboardingExperience

    clean = []
    for i, raw in enumerate(rows[:MAX_ROWS]):
        raw = raw or {}
        dates = {}
        for key in ("fromDate", "toDate"):
            try:
                dates[key] = records.parse_date(raw.get(key))
            except ValueError:
                dates[key] = None
                errors.bad(f"items.{i}.{key}", "Enter a date.")
        if dates["fromDate"] and dates["toDate"] and dates["toDate"] < dates["fromDate"]:
            errors.bad(f"items.{i}.toDate", "The end date is before the start date.")
        try:
            salary = records.money(raw.get("lastSalary"))
        except ValueError:
            salary = None
            errors.bad(f"items.{i}.lastSalary", "Enter an amount.")
        if salary is not None and not 0 <= salary < 100000000:
            salary = None
            errors.bad(f"items.{i}.lastSalary", "Check the amount.")
        clean.append(
            OnboardingExperience(
                candidate=c,
                company=_s(raw.get("company")),
                designation=_s(raw.get("designation")),
                from_date=dates["fromDate"],
                to_date=dates["toDate"],
                last_salary=salary,
                reason_for_leaving=_s(raw.get("reasonForLeaving"), 500),
                sort=i,
            )
        )
    c.experience.all().delete()
    OnboardingExperience.objects.bulk_create(clean)


PERSONAL_STEPS = ("personal", "contact")


def save_section(c, key, data) -> dict:
    """Auto-save one step. Valid fields are saved; a badly formed one is left as it was and named in `errors`. 423
    `locked` when the step is not editable now."""
    if key not in C.STEP_SECTION:
        raise HrAutomationError("Unknown step.", "not_found", 404)
    section_key = C.STEP_SECTION[key]
    records.ensure_rows(c)
    secs = records.sections_by_key(c)
    section = secs.get(section_key)
    if not records.section_applicable(c, section_key):
        raise HrAutomationError("This step is not needed for you.", "not_applicable", 404)
    if not records.section_editable(c, section, records.open_items(c)):
        raise HrAutomationError("This part is locked: it was submitted or verified.", "locked", 423)
    data = data if hasattr(data, "get") else {}
    errors = _Errors()
    with transaction.atomic():
        p = c.personal
        if key in PERSONAL_STEPS:
            fields = _apply_personal(p, data, errors, c)
            if fields:
                p.save(update_fields=[*fields, "updated_at"])
        elif key == "emergency":
            fields = _apply_emergency(p, data, errors)
            if fields:
                p.save(update_fields=[*fields, "updated_at"])
        elif key == "statutory":
            fields = _apply_statutory(p, data, errors, c)
            if fields:
                p.save(update_fields=[*fields, "updated_at"])
        elif key == "bank":
            fields = _apply_bank(c.bank, data, errors)
            if fields:
                c.bank.save(update_fields=[*fields, "updated_at"])
        elif key == "education":
            if not isinstance(data.get("items"), list):
                raise HrAutomationError("Send the qualifications as items: [...].", "items", field="items")
            _replace_education(c, data["items"], errors)
        elif key == "experience":
            if not isinstance(data.get("items"), list):
                raise HrAutomationError("Send the previous jobs as items: [...].", "items", field="items")
            _replace_experience(c, data["items"], errors)
        if section.status in ("not_started", "correction"):
            section.status = "in_progress"
            section.save(update_fields=["status", "updated_at"])
        _started(c)
    return {"savedAt": now().isoformat(), "errors": dict(errors)}


# ─────────────────────────── documents ───────────────────────────


def _document(c, key):
    doc = c.documents.filter(superseded=False, doc_type=key).first()
    if doc is None or not records.applicable(doc):
        raise HrAutomationError("Unknown document.", "not_found", 404)
    return doc


def _heic_to_jpeg(data: bytes) -> bytes:
    try:
        import pillow_heif  # noqa: F401
        from PIL import Image

        pillow_heif.register_heif_opener()
        with Image.open(io.BytesIO(data)) as img:
            out = io.BytesIO()
            img.convert("RGB").save(out, format="JPEG", quality=85)
            return out.getvalue()
    except ImportError:
        raise HrAutomationError(
            "HEIC photos can't be read here. Please choose 'Most compatible' (JPG) in your camera settings, or upload a "
            "JPG, PNG or PDF.",
            "file_type",
        )
    except Exception:
        raise HrAutomationError("This photo could not be read. Please upload a JPG, PNG or PDF.", "file_type")


def _checked_file(doc, upload) -> tuple[str, bytes]:
    if upload is None:
        raise HrAutomationError("Choose a file to upload.", "file", field="file")
    name = os.path.basename(str(getattr(upload, "name", "") or "document").replace("\\", "/")).strip() or "document"
    if (getattr(upload, "size", 0) or 0) > MAX_FILE_BYTES:
        raise HrAutomationError("The file is larger than 10 MB.", "file_too_large", field="file")
    ext = os.path.splitext(name)[1].lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HrAutomationError("Upload a PDF, JPG, PNG or HEIC file.", "file_type", field="file")
    data = upload.read()
    if not data:
        raise HrAutomationError("The file is empty.", "file", field="file")
    if len(data) > MAX_FILE_BYTES:
        raise HrAutomationError("The file is larger than 10 MB.", "file_too_large", field="file")
    if ext in (".heic", ".heif"):
        data = _heic_to_jpeg(data)
        name = os.path.splitext(name)[0] + ".jpg"
        ext = ".jpg"
    kind = "pdf" if data[:5] == b"%PDF-" else ("image" if sniff(data) in (JPEG, PNG) else None)
    if kind is None or (kind == "pdf") != (ext == ".pdf"):
        raise HrAutomationError("This file is not a real PDF, JPG or PNG.", "file_type", field="file")
    if doc.doc_type == C.PHOTO_KEY and kind != "image":
        raise HrAutomationError("The photograph must be a JPG or PNG picture.", "file_type", field="file")
    return name, data


def _content_type(stored_name: str) -> str:
    ext = os.path.splitext(stored_name or "")[1].lower()
    return {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}.get(
        ext, "application/octet-stream"
    )


def upload_document(c, key, upload) -> dict:
    """A new upload for a document: the earlier file (if any) is kept as a superseded version."""
    from ..models import OnboardingDocument

    doc = _document(c, key)
    if not records.document_editable(c, doc, records.open_items(c)):
        raise HrAutomationError("This document is locked: it was submitted or verified.", "locked", 423)
    name, data = _checked_file(doc, upload)
    with transaction.atomic():
        if doc.file:
            OnboardingDocument.objects.filter(pk=doc.pk).update(superseded=True)
            doc = OnboardingDocument.objects.create(
                candidate=c,
                doc_type=doc.doc_type,
                label=doc.label,
                help_text=doc.help_text,
                requirement=doc.requirement,
                requested_extra=doc.requested_extra,
                version=doc.version + 1,
                sort=doc.sort,
            )
        doc.file.save(name, ContentFile(data), save=False)
        doc.original_filename = name[:200]
        doc.content_type = _content_type(doc.file.name)
        doc.size = doc.file.size
        doc.uploaded_at = now()
        doc.status = "uploaded"
        doc.remark = ""
        doc.save()
        _started(c)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "document_uploaded", f"{doc.label} uploaded (version {doc.version})",
                 actor_type="candidate", actor_name=records.full_name(c))  # fmt: skip
    return {"savedAt": now().isoformat(), "errors": {}}


def delete_document(c, key) -> dict:
    doc = _document(c, key)
    items = records.open_items(c)
    if not records.document_editable(c, doc, items) or doc.status != "uploaded" or not doc.file:
        raise HrAutomationError("Only your own upload that HR has not verified can be removed.", "locked", 423)
    with transaction.atomic():
        doc.file.delete(save=False)
        doc.file = ""
        doc.original_filename, doc.content_type, doc.size, doc.uploaded_at = "", "", 0, None
        previous = c.documents.filter(superseded=True, doc_type=doc.doc_type).order_by("-version", "-id").first()
        doc.status = "correction" if doc.doc_type in items[1] else "missing"
        doc.remark = previous.remark if previous is not None and doc.status == "correction" else ""
        doc.save()
    return {"savedAt": now().isoformat(), "errors": {}}


def document_file(c, key):
    doc = _document(c, key)
    if not doc.file:
        raise HrAutomationError("Nothing uploaded yet.", "not_found", 404)
    return doc


# ─────────────────────────── submit ───────────────────────────


def submit(c):
    from ..models import OnboardingCandidate

    with transaction.atomic():
        c = OnboardingCandidate.objects.select_for_update().get(pk=c.pk)
        if c.status not in C.PRE_SUBMIT and c.status != "correction_required":
            raise HrAutomationError("Your details were already submitted.", "already_submitted", 409)
        missing, _total = records.completion(c)
        if missing:
            raise HrAutomationError("Some required details are missing.", "incomplete", 400, missing=missing)
        resubmit = c.status == "correction_required"
        t = now()
        c.submitted_at = t
        c.submission_count = (c.submission_count or 0) + 1
        c.overdue = False
        c.save(update_fields=["submitted_at", "submission_count", "overdue", "updated_at"])
        for section in c.sections.exclude(status="verified"):
            if records.section_applicable(c, section.key):
                section.status = "submitted"
                section.save(update_fields=["status", "updated_at"])
        correction = records.open_correction(c) if resubmit else None
        if correction is not None:
            correction.resolved_at = t
            correction.save(update_fields=["resolved_at"])
        name = records.full_name(c) or "Candidate"
        services.set_status(c, "resubmitted" if resubmit else "submitted", by=name, actor_type="candidate")
        automation.on_submitted(c, resubmitted=resubmit, correction=correction)
    activity.log(C.MODULE, C.REF_TYPE, c.pk, "submitted", "Corrections resubmitted" if resubmit else "Form submitted",
                 actor_type="candidate", actor_name=name)  # fmt: skip
    return c


# ─────────────────────────── letters, language ───────────────────────────


def letter_for(c, letter_id):
    from ..models import IssuedLetter

    letter = IssuedLetter.objects.filter(
        pk=letter_id, module=C.MODULE, ref_type=C.REF_TYPE, ref_id=c.pk, revoked_at__isnull=True
    ).first()
    if letter is None or not letter.pdf:
        raise HrAutomationError("Letter not found.", "not_found", 404)
    return letter


def acknowledge(c, letter_id, data, ip: str):
    letter = letter_for(c, letter_id)
    accepted = data.get("accepted")
    if not isinstance(accepted, bool):
        raise HrAutomationError("Say whether you accept the document.", "accepted", field="accepted")
    letters.acknowledge(letter, accepted, data.get("name"), ip, data.get("remark") or "")
    c.refresh_from_db()
    services.refresh(c)
    return c


def set_language(c, data):
    from ..models import OnboardingCandidate

    language = str(data.get("language") or "").strip()
    if language not in (records.settings_row().languages or ["en"]):
        raise HrAutomationError("This language is not offered.", "language", field="language")
    OnboardingCandidate.objects.filter(pk=c.pk).update(language=language)
    c.language = language
    return c
