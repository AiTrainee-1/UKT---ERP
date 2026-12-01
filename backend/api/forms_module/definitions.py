"""The forms HR builds: create / change / delete, the structure (sections + fields), open / close, the public link, the
audience, the figures, and the default "Employee Master Data" form (created on the first GET /api/forms).

Rules
- A field's `mapping` is an employee_fields key or null (a custom field kept only in the submission). A mapped field is
  asked as the catalog says (its type, and a dropdown's options); a catalog key is mapped at most once per form; an
  HR-only key (employment) is shown read-only and is never required.
- The audience is always ACTIVE employees: all of them, the ones matching {employmentType, branchIds, departmentIds}, or
  the ones picked by id.
- A form is open to employees when status = open, enabled, and now is inside [opensAt, closesAt).
- The default form cannot be deleted (close it instead); a form with submissions cannot be deleted either.
"""

from __future__ import annotations

import re
import secrets
from datetime import datetime, time

from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime

from .. import employee_fields as catalog
from ..audit_utils import log_action
from ..branch_scope import get_branch_scope
from .common import FormsError, as_bool, as_ids, data_of, hr_name, iso, now

AUDIT_MODULE = "forms"
TITLE_MAX, LABEL_MAX, HELP_MAX, TEXT_MAX = 200, 300, 1000, 4000
MAX_SECTIONS, MAX_FIELDS, MAX_OPTIONS = 50, 200, 100
MASTER_TITLE = "Employee Master Data"
MASTER_DESCRIPTION = (
    "Please check and complete your details. HR verifies every change before it reaches your record; nothing you send "
    "changes your profile until then."
)
NEEDS_OPTIONS = ("dropdown", "multi_checkbox")


def new_token() -> str:
    return secrets.token_urlsafe(18)


def public_path(form) -> str:
    return f"/f/{form.token}"


def public_url(form, request) -> str | None:
    if request is None:
        return None
    from ..settlement_automation.service import public_origin

    origin = public_origin(request)
    return f"{origin}{public_path(form)}" if origin else public_path(form)


# ─────────────────────────── open / closed ───────────────────────────


def is_open(form, at=None) -> bool:
    at = at or now()
    if not form.enabled or form.status != "open":
        return False
    if form.opens_at and at < form.opens_at:
        return False
    if form.closes_at and at >= form.closes_at:
        return False
    return True


def closed_message(form, at=None) -> str:
    """Why the form is not taking answers (empty while it is open). HR's own message wins."""
    at = at or now()
    if is_open(form, at):
        return ""
    if form.closed_message:
        return form.closed_message
    if form.status == "open" and form.enabled and form.opens_at and at < form.opens_at:
        when = timezone.localtime(form.opens_at).strftime("%d %b %Y, %I:%M %p")
        return f"This form opens on {when}."
    if form.status == "closed" or (form.closes_at and at >= form.closes_at):
        return "This form is closed. Please contact HR if you still need to send your details."
    return "This form is not open right now. Please contact HR."


# ─────────────────────────── the audience ───────────────────────────


def audience_json(form) -> dict:
    filters = form.audience_filters or {}
    return {
        "mode": form.audience_type,
        "type": form.audience_type,
        "employmentType": filters.get("employmentType") or "",
        "branchIds": list(filters.get("branchIds") or []),
        "departmentIds": list(filters.get("departmentIds") or []),
        "employeeIds": list(form.audience_employee_ids or []),
    }


def audience_queryset(form, request=None):
    """The active employees the form is for (held to the HR login's branch when a request is given)."""
    from ..models import Employee

    qs = Employee.objects.filter(status="active")
    if form.audience_type == "filters":
        f = form.audience_filters or {}
        if f.get("employmentType") in ("staff", "production"):
            qs = qs.filter(employment_type=f["employmentType"])
        if f.get("branchIds"):
            qs = qs.filter(branch_id__in=f["branchIds"])
        if f.get("departmentIds"):
            qs = qs.filter(department_id__in=f["departmentIds"])
    elif form.audience_type == "selected":
        qs = qs.filter(id__in=list(form.audience_employee_ids or []))
    scope = get_branch_scope(request) if request is not None else None
    if scope is not None:
        qs = qs.filter(branch_id=scope)
    return qs


def in_audience(form, emp) -> bool:
    return audience_queryset(form).filter(pk=emp.pk).exists()


def _clean_audience(raw) -> tuple[str, dict, list[int]]:
    raw = raw if isinstance(raw, dict) else {}
    mode = str(raw.get("mode") or raw.get("type") or "all").strip()
    mode = {"all_active": "all", "filter": "filters", "employees": "selected"}.get(mode, mode)
    if mode not in ("all", "filters", "selected"):
        raise FormsError(
            "Pick who the form is for: everyone, a group, or chosen employees.", "invalid", field="audience"
        )
    src = raw.get("filters") if isinstance(raw.get("filters"), dict) else raw
    employment_type = str(src.get("employmentType") or "").strip()
    if employment_type not in ("", "staff", "production"):
        raise FormsError("Employment type is staff or production.", "invalid", field="audience")
    filters = {
        "employmentType": employment_type,
        "branchIds": as_ids(src.get("branchIds")),
        "departmentIds": as_ids(src.get("departmentIds")),
    }
    employee_ids = as_ids(raw.get("employeeIds"))
    if mode == "selected":
        from ..models import Employee

        employee_ids = list(Employee.objects.filter(id__in=employee_ids).order_by("id").values_list("id", flat=True))
        if not employee_ids:
            raise FormsError("Pick at least one employee.", "invalid", field="audience")
    if mode != "filters":
        filters = {"employmentType": "", "branchIds": [], "departmentIds": []}
    if mode != "selected":
        employee_ids = []
    return mode, filters, employee_ids


# ─────────────────────────── JSON ───────────────────────────


def field_json(f) -> dict:
    spec = catalog.get(f.mapping)
    return {
        "id": f.id,
        "sectionId": f.section_id,
        "label": f.label,
        "help": f.help,
        "type": f.type,
        "options": list(f.options or []),
        "required": f.required,
        "order": f.order,
        "mapping": f.mapping or None,
        "validation": dict(f.validation or {}),
        # from the catalog (additive): masked for the employee / HR-only
        "sensitive": bool(spec and spec.sensitive),
        "readOnly": bool(spec and not (spec.employee_editable and spec.writable)),
    }


def structure_json(form) -> list[dict]:
    sections = list(form.sections.all().order_by("order", "id"))
    fields = list(form.fields.all().order_by("order", "id"))
    out = []
    for s in sections:
        out.append(
            {
                "id": s.id,
                "title": s.title,
                "description": s.description,
                "order": s.order,
                "fields": [field_json(f) for f in fields if f.section_id == s.id],
            }
        )
    loose = [field_json(f) for f in fields if f.section_id is None]
    if loose:
        out.append({"id": None, "title": "", "description": "", "order": len(out), "fields": loose})
    return out


def form_json(form, request=None, *, structure: bool = True, stats: dict | None = None) -> dict:
    sections = structure_json(form) if structure else None
    out = {
        "id": form.id,
        "title": form.title,
        "description": form.description,
        "kind": form.kind,
        "mode": form.mode,
        "status": form.status,
        "enabled": form.enabled,
        "open": is_open(form),
        "closedMessage": closed_message(form),
        "customClosedMessage": form.closed_message,
        "opensAt": iso(form.opens_at),
        "closesAt": iso(form.closes_at),
        "audience": audience_json(form),
        "allowResubmitWhilePending": form.allow_resubmit_while_pending,
        "token": form.token,
        "publicPath": public_path(form),
        "publicUrl": public_url(form, request),
        "linkRegeneratedAt": iso(form.link_regenerated_at),
        "sectionCount": len(sections) if sections is not None else form.sections.count(),
        "fieldCount": sum(len(s["fields"]) for s in sections) if sections is not None else form.fields.count(),
        "stats": stats,
        "createdAt": iso(form.created_at),
        "updatedAt": iso(form.updated_at),
        "createdBy": form.created_by or None,
        "updatedBy": form.updated_by or None,
    }
    if sections is not None:
        out["sections"] = sections
    return out


# ─────────────────────────── the figures ───────────────────────────

STAT_KEYS = {
    "pending": "pending",
    "approved": "approved",
    "rejected": "rejected",
    "partially_approved": "partiallyApproved",
    "correction_requested": "correctionRequested",
    "applied": "applied",
    "partially_applied": "partiallyApplied",
}


def stats(form, request=None) -> dict:
    from ..models import FormSubmission

    latest = FormSubmission.objects.filter(form=form, superseded_at__isnull=True)
    scope = get_branch_scope(request) if request is not None else None
    if scope is not None:
        latest = latest.filter(employee__branch_id=scope)
    by_status = dict(latest.values_list("status").annotate(n=Count("id")).values_list("status", "n"))
    audience = audience_queryset(form, request)
    answered = latest.values("employee_id")
    out = {"audience": audience.count(), "submitted": sum(by_status.values())}
    for status, key in STAT_KEYS.items():
        out[key] = by_status.get(status, 0)
    out["notResponded"] = audience.exclude(id__in=answered).count()
    return out


def not_responded_queryset(form, request, q: str = ""):
    from ..models import FormSubmission

    answered = FormSubmission.objects.filter(form=form, superseded_at__isnull=True).values("employee_id")
    qs = audience_queryset(form, request).exclude(id__in=answered)
    q = (q or "").strip()
    if q:
        qs = qs.filter(
            Q(employee_code__icontains=q)
            | Q(first_name__icontains=q)
            | Q(last_name__icontains=q)
            | Q(phone__icontains=q)
        )
    return qs.select_related("department", "designation", "branch").order_by("employee_code", "id")


# ─────────────────────────── reading the body ───────────────────────────


def _text(value, limit: int, label: str, *, required: bool = False) -> str:
    s = str(value or "").strip()
    if required and not s:
        raise FormsError(f"{label} is required.", "invalid")
    if len(s) > limit:
        raise FormsError(f"{label} is too long (at most {limit} characters).", "invalid")
    return s


def _when(value, label: str, *, end: bool = False):
    if value in (None, ""):
        return None
    from ..clock import FACTORY_TZ

    s = str(value).strip()
    try:
        d = parse_date(s) if len(s) == 10 else None
        dt = None if d is not None else parse_datetime(s)
    except ValueError:
        d = dt = None
    if d is not None:  # a date alone: the start (opens) or the end (closes) of that day in the factory's time
        dt = datetime.combine(d, time.max.replace(microsecond=0) if end else time.min)
    elif dt is None:
        raise FormsError(f"{label} is not a date.", "invalid")
    if timezone.is_naive(dt):
        dt = dt.replace(tzinfo=FACTORY_TZ)
    return dt


def _clean_options(raw) -> list[str]:
    if isinstance(raw, str):
        raw = re.split(r"\r?\n|,", raw)
    if not isinstance(raw, (list, tuple)):
        return []
    out: list[str] = []
    for item in raw:
        if isinstance(item, dict):
            item = item.get("label") or item.get("value")
        s = str(item if item is not None else "").strip()
        if s and s not in out:
            out.append(s[:200])
    return out[:MAX_OPTIONS]


def _num(value):
    if value in (None, ""):
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        raise FormsError("A minimum / maximum must be a number.", "invalid")
    return int(n) if n.is_integer() else n


def _clean_validation(raw) -> dict:
    raw = raw if isinstance(raw, dict) else {}
    out: dict = {}
    for key, aliases in (
        ("min", ("min",)),
        ("max", ("max",)),
        ("minLength", ("minLength", "min_length")),
        ("maxLength", ("maxLength", "max_length", "len")),
    ):
        value = next((raw[a] for a in aliases if raw.get(a) not in (None, "")), None)
        n = _num(value)
        if n is not None:
            out[key] = n
    regex = str(raw.get("regex") or raw.get("pattern") or "").strip()
    if regex:
        if len(regex) > 300:
            raise FormsError("The pattern is too long.", "invalid")
        try:
            re.compile(regex)
        except re.error:
            raise FormsError("The pattern is not a valid regular expression.", "invalid")
        out["regex"] = regex
        message = str(raw.get("regexMessage") or raw.get("message") or "").strip()
        if message:
            out["regexMessage"] = message[:200]
    if "accept" in raw and isinstance(raw["accept"], (list, tuple)):
        accept = [str(x).lower().lstrip(".") for x in raw["accept"] if str(x).lower().lstrip(".") in FILE_TYPES]
        if accept:
            out["accept"] = accept
    return out


FILE_TYPES = ("pdf", "jpg", "jpeg", "png", "webp")


def _clean_field(raw, index: int, mapped: set[str]) -> dict:
    from ..models import FormField

    raw = raw if isinstance(raw, dict) else {}
    label = _text(raw.get("label"), LABEL_MAX, "Question")
    mapping = str(raw.get("mapping") or raw.get("mappingKey") or "").strip() or None
    spec = catalog.get(mapping) if mapping else None
    if mapping and spec is None:
        raise FormsError(f"'{label or mapping}' is linked to an unknown profile field ({mapping}).", "invalid")
    if mapping:
        if mapping in mapped:
            raise FormsError(f"The profile field '{spec.label}' is used twice in this form.", "invalid")
        mapped.add(mapping)
    if not label:
        if spec is None:
            raise FormsError(f"Question {index + 1} has no text.", "invalid")
        label = spec.label
    kind = str(raw.get("type") or "text").strip()
    if spec is not None:
        kind = spec.type
    if kind not in FormField.TYPES:
        raise FormsError(f"'{label}': unknown question type {kind}.", "invalid")
    options = list(spec.choices) if spec is not None and spec.choices else _clean_options(raw.get("options"))
    if kind in NEEDS_OPTIONS and not options:
        raise FormsError(f"'{label}' needs at least one option.", "invalid")
    validation = _clean_validation(raw.get("validation"))
    if spec is not None and spec.validation:
        validation = {**spec.validation, **{k: v for k, v in validation.items() if k not in spec.validation}}
    read_only = spec is not None and not (spec.employee_editable and spec.writable)
    return {
        "id": raw.get("id"),
        "label": label,
        "help": _text(raw.get("help") or raw.get("helpText"), HELP_MAX, "Help text") or (spec.help if spec else ""),
        "type": kind,
        "options": options if kind in NEEDS_OPTIONS or (spec and spec.choices) else [],
        "required": False if read_only else as_bool(raw.get("required")),
        "mapping": mapping,
        "validation": validation,
    }


def _clean_sections(raw) -> list[dict]:
    if not isinstance(raw, (list, tuple)):
        raise FormsError("sections must be a list.", "invalid")
    if len(raw) > MAX_SECTIONS:
        raise FormsError(f"At most {MAX_SECTIONS} sections.", "invalid")
    mapped: set[str] = set()
    out, count = [], 0
    for i, s in enumerate(raw):
        s = s if isinstance(s, dict) else {}
        fields_raw = s.get("fields") or []
        if not isinstance(fields_raw, (list, tuple)):
            raise FormsError("A section's fields must be a list.", "invalid")
        fields = []
        for f in fields_raw:
            fields.append(_clean_field(f, count, mapped))
            count += 1
        out.append(
            {
                "id": s.get("id"),
                "title": _text(s.get("title"), TITLE_MAX, "Section title"),
                "description": _text(s.get("description"), HELP_MAX, "Section description"),
                "fields": fields,
            }
        )
    if count > MAX_FIELDS:
        raise FormsError(f"At most {MAX_FIELDS} questions in one form.", "invalid")
    return out


def _save_structure(form, sections: list[dict]) -> None:
    """Replace the form's sections and fields with `sections` (rows with a known id are kept and updated)."""
    from ..models import FormField, FormSection

    old_sections = {s.id: s for s in form.sections.all()}
    old_fields = {f.id: f for f in form.fields.all()}
    keep_sections, keep_fields = set(), set()
    for s_order, s in enumerate(sections):
        sid = _int(s.get("id"))
        section = old_sections.get(sid) if sid else None
        if section is None:
            section = FormSection(form=form)
        section.title, section.description, section.order = s["title"], s["description"], s_order
        section.save()
        keep_sections.add(section.id)
        for f_order, f in enumerate(s["fields"]):
            fid = _int(f.get("id"))
            row = old_fields.get(fid) if fid else None
            if row is None:
                row = FormField(form=form)
            row.section = section
            row.label, row.help, row.type = f["label"], f["help"], f["type"]
            row.options, row.required, row.order = f["options"], f["required"], f_order
            row.mapping, row.validation = f["mapping"], f["validation"]
            row.save()
            keep_fields.add(row.id)
    FormField.objects.filter(form=form).exclude(id__in=keep_fields).delete()
    FormSection.objects.filter(form=form).exclude(id__in=keep_sections).delete()


def _int(value):
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def _apply_settings(form, data: dict, *, creating: bool) -> None:
    from ..models import FormDefinition

    if creating or "title" in data:
        form.title = _text(data.get("title"), TITLE_MAX, "Title", required=True)
    if "description" in data:
        form.description = _text(data.get("description"), TEXT_MAX, "Description")
    if "mode" in data or "masterDataMode" in data:
        mode = str(data.get("mode") or data.get("masterDataMode") or "").strip()
        if mode not in FormDefinition.MODES:
            raise FormsError("Mode is missing_only, verify_existing or custom_fields.", "invalid", field="mode")
        form.mode = mode
    if "audience" in data:
        form.audience_type, form.audience_filters, form.audience_employee_ids = _clean_audience(data.get("audience"))
    if "allowResubmitWhilePending" in data:
        form.allow_resubmit_while_pending = as_bool(data.get("allowResubmitWhilePending"))
    if "enabled" in data:
        form.enabled = as_bool(data.get("enabled"), True)
    if "closedMessage" in data:
        form.closed_message = _text(data.get("closedMessage"), HELP_MAX, "Closed message")
    if "opensAt" in data:
        form.opens_at = _when(data.get("opensAt"), "Opens at")
    if "closesAt" in data:
        form.closes_at = _when(data.get("closesAt"), "Closes at", end=True)
    if form.opens_at and form.closes_at and form.closes_at <= form.opens_at:
        raise FormsError("The closing time must be after the opening time.", "invalid", field="closesAt")


# ─────────────────────────── create / change / delete ───────────────────────────


def get_form(pk: int):
    from ..models import FormDefinition

    form = FormDefinition.objects.filter(pk=pk).first()
    if form is None:
        raise FormsError("Form not found.", "not_found", 404)
    return form


def list_forms(request) -> list:
    from ..models import FormDefinition

    ensure_master_form(hr_name(request))
    return list(FormDefinition.objects.all().order_by("-kind", "-created_at", "-id"))


@transaction.atomic
def create_form(request) -> object:
    from ..models import FormDefinition

    data = data_of(request)
    by = hr_name(request)
    kind = str(data.get("kind") or FormDefinition.KIND_CUSTOM).strip()
    if kind not in FormDefinition.KINDS:
        raise FormsError("kind is master_data or custom.", "invalid", field="kind")
    if kind == FormDefinition.KIND_MASTER and FormDefinition.objects.filter(kind=kind).exists():
        raise FormsError("There is already an Employee Master Data form: change that one.", "master_exists", 409)
    form = FormDefinition(kind=kind, token=new_token(), created_by=by, updated_by=by, status="draft")
    form.mode = "missing_only" if kind == FormDefinition.KIND_MASTER else "custom_fields"
    _apply_settings(form, data, creating=True)
    sections = _clean_sections(data.get("sections") or [])
    form.save()
    _save_structure(form, sections)
    log_action(request, "create", AUDIT_MODULE, record_id=form.id, description=f"Created form '{form.title}'")
    return form


@transaction.atomic
def update_form(request, pk: int) -> object:
    from ..models import FormDefinition

    form = FormDefinition.objects.select_for_update().filter(pk=pk).first()
    if form is None:
        raise FormsError("Form not found.", "not_found", 404)
    data = data_of(request)
    before = {"title": form.title, "status": form.status, "mode": form.mode, "audience": audience_json(form)}
    _apply_settings(form, data, creating=False)
    if "status" in data:
        _set_status(form, data.get("status"))
    form.updated_by = hr_name(request)
    form.save()
    if "sections" in data:
        _save_structure(form, _clean_sections(data.get("sections")))
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=form.id,
        description=f"Changed form '{form.title}'",
        old_values=before,
        new_values={"title": form.title, "status": form.status, "mode": form.mode, "audience": audience_json(form)},
    )
    return form


@transaction.atomic
def delete_form(request, pk: int) -> None:
    from ..models import FormDefinition, FormSubmission

    form = FormDefinition.objects.select_for_update().filter(pk=pk).first()
    if form is None:
        raise FormsError("Form not found.", "not_found", 404)
    if form.kind == FormDefinition.KIND_MASTER:
        raise FormsError("The Employee Master Data form cannot be deleted. Close it instead.", "default_form", 409)
    if FormSubmission.objects.filter(form=form).exists():
        raise FormsError(
            "Employees have already sent this form, so it cannot be deleted. Close it instead.", "has_submissions", 409
        )
    title = form.title
    form.delete()
    log_action(request, "delete", AUDIT_MODULE, record_id=pk, description=f"Deleted form '{title}'")


def _set_status(form, raw) -> None:
    value = str(raw or "").strip().lower()
    value = {"close": "closed", "reopen": "open", "publish": "open"}.get(value, value)
    if value not in ("draft", "open", "closed"):
        raise FormsError("Status is open, closed or draft.", "invalid", field="status")
    if value == "open" and form.pk is not None and not form.fields.exists():
        raise FormsError("Add at least one question before opening the form.", "no_fields")
    form.status = value


@transaction.atomic
def change_status(request, pk: int) -> object:
    from ..models import FormDefinition

    form = FormDefinition.objects.select_for_update().filter(pk=pk).first()
    if form is None:
        raise FormsError("Form not found.", "not_found", 404)
    data = data_of(request)
    before = {"status": form.status, "enabled": form.enabled}
    raw = data.get("status") or data.get("action")
    if raw is None and "enabled" not in data:
        raise FormsError("Send status (open | close | draft) and / or enabled.", "invalid")
    if raw is not None:
        _set_status(form, raw)
    if "enabled" in data:
        form.enabled = as_bool(data.get("enabled"), True)
    form.updated_by = hr_name(request)
    form.save(update_fields=["status", "enabled", "updated_by", "updated_at"])
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=form.id,
        description=f"Form '{form.title}': {form.status}, {'enabled' if form.enabled else 'disabled'}",
        old_values=before,
        new_values={"status": form.status, "enabled": form.enabled},
    )
    return form


@transaction.atomic
def regenerate_link(request, pk: int) -> object:
    from ..models import FormDefinition

    form = FormDefinition.objects.select_for_update().filter(pk=pk).first()
    if form is None:
        raise FormsError("Form not found.", "not_found", 404)
    form.token = new_token()
    form.link_regenerated_at = now()
    form.updated_by = hr_name(request)
    form.save(update_fields=["token", "link_regenerated_at", "updated_by", "updated_at"])
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=form.id,
        description=f"New link for form '{form.title}' (the old link stopped working)",
    )
    return form


# ─────────────────────────── the default form ───────────────────────────


def ensure_master_form(by: str = "System"):
    """The default "Employee Master Data" form (draft, Missing data only): every field an employee may fill in, grouped
    by section. Created once; a race with another request is harmless (one master form: a unique constraint)."""
    from ..models import FormDefinition, FormField, FormSection

    found = FormDefinition.objects.filter(kind=FormDefinition.KIND_MASTER).first()
    if found is not None:
        return found
    try:
        with transaction.atomic():
            form = FormDefinition.objects.create(
                title=MASTER_TITLE,
                description=MASTER_DESCRIPTION,
                kind=FormDefinition.KIND_MASTER,
                mode="missing_only",
                status="draft",
                token=new_token(),
                created_by=by,
                updated_by=by,
            )
            fields = catalog.editable_fields(master_form=True)
            order = 0
            for key, label in catalog.SECTIONS:
                mine = [f for f in fields if f.section == key]
                if not mine:
                    continue
                section = FormSection.objects.create(form=form, title=label, order=order)
                order += 1
                FormField.objects.bulk_create(
                    FormField(
                        form=form,
                        section=section,
                        label=f.label,
                        help=f.help,
                        type=f.type,
                        options=list(f.choices),
                        required=False,
                        order=i,
                        mapping=f.key,
                        validation=dict(f.validation),
                    )
                    for i, f in enumerate(mine)
                )
            return form
    except IntegrityError:
        return FormDefinition.objects.filter(kind=FormDefinition.KIND_MASTER).first()
