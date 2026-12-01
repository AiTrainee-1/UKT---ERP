"""The employee's side of a form, with no login: /f/<token> (frontend) -> /api/public/forms/<token>/...

    info(token)                  {title, description, open, closedMessage, company ...}: nothing personal
    identify(token, data, req)   employee code + date of birth (as on the profile) -> a short-lived session and the
                                 questions for THIS employee (per the form's mode)
    submit(token, req)           the answers (multipart: `values` JSON {fieldId: value}, `confirmed` JSON [fieldId],
                                 files as file_<fieldId>; the session in X-Form-Session or the `session` field)

Safeguards (owner 2026-12-01): every identity check is logged (FormAccessAttempt); CODE_MAX_FAILURES wrong tries for one
employee code on one form, or IP_MAX_FAILURES from one address, lock it for LOCK_MINUTES (even the right date of birth
is refused meanwhile); the reply to a wrong try never says whether the code exists; the session is a signed token for
that employee and that form, valid SESSION_MINUTES, and stops when HR regenerates the link. Sensitive values reach the
employee masked (last 4); salary is never on a form (employee_fields has no salary field).
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import timedelta

from django.core import signing
from django.db import connection, transaction
from rest_framework.throttling import BaseThrottle

from .. import employee_fields as catalog
from . import definitions, files
from .common import DECIDABLE, FormsError, as_bool, as_ids, data_of, employee_name, employee_ref, iso, now

SESSION_MINUTES = 30
SESSION_HEADER = "X-Form-Session"
SESSION_SALT = "api.forms.public.session"
LOCK_MINUTES = 15
CODE_MAX_FAILURES = 5
# one address: a whole shop floor (and mobile networks' shared addresses) can sit behind one, so it gets more room
IP_MAX_FAILURES = 30
ATTEMPT_RETENTION_DAYS = 30
NO_MATCH = "The employee code and date of birth do not match our records."
COMPLETE_MESSAGE = "Your details are complete, thank you."
PENDING_MESSAGE = "Your details are with HR for review. You can send changes again after HR has checked them."
TEXT_LIMIT, LONG_TEXT_LIMIT = 500, 4000


# ─────────────────────────── the form behind a link ───────────────────────────


def form_for(token: str):
    from ..models import FormDefinition

    token = str(token or "").strip()
    form = FormDefinition.objects.filter(token=token).first() if 8 <= len(token) <= 100 else None
    if form is None:
        raise FormsError("This link is not valid. Please ask HR for the current link.", "not_found", 404)
    return form


def _require_open(form) -> None:
    if not definitions.is_open(form):
        raise FormsError(definitions.closed_message(form), "form_closed", 403)


def info(token: str) -> dict:
    from ..recruitment_plus.careers import company

    form = form_for(token)
    brand = company()
    if brand.get("logoUrl", "") and brand["logoUrl"].startswith("/"):
        from ..employee_photo import _api_origin

        brand["logoUrl"] = f"{_api_origin()}{brand['logoUrl']}"
    return {
        "title": form.title,
        "description": form.description,
        "open": definitions.is_open(form),
        "closedMessage": definitions.closed_message(form),
        "opensAt": iso(form.opens_at),
        "closesAt": iso(form.closes_at),
        "mode": form.mode,
        "company": brand,
        "sessionMinutes": SESSION_MINUTES,
    }


# ─────────────────────────── who is asking ───────────────────────────


def client_ip(request) -> str:
    """The client address the way the throttles see it (REST_FRAMEWORK NUM_PROXIES: the last X-Forwarded-For hop)."""
    try:
        return (BaseThrottle().get_ident(request) or "")[:64]
    except Exception:
        return (request.META.get("REMOTE_ADDR") or "")[:64]


def _code(raw) -> str:
    return re.sub(r"\s+", "", str(raw or ""))[:40]


def _failures(qs) -> tuple[int, object]:
    """(wrong tries in the lock window, the oldest of them)."""
    rows = list(qs.order_by("created_at").values_list("created_at", flat=True))
    return len(rows), (rows[0] if rows else None)


def _locked_for(form, code: str, ip: str) -> int:
    """Seconds left on a lock of this code on this form or of this address, 0 when neither is locked."""
    from ..models import FormAccessAttempt

    since = now() - timedelta(minutes=LOCK_MINUTES)
    wrong = FormAccessAttempt.objects.filter(success=False, outcome="wrong", created_at__gte=since)
    waits = []
    n, oldest = _failures(wrong.filter(form=form, employee_code=code))
    if n >= CODE_MAX_FAILURES:
        waits.append(oldest)
    if ip:
        n, oldest = _failures(wrong.filter(ip_address=ip))
        if n >= IP_MAX_FAILURES:
            waits.append(oldest)
    if not waits:
        return 0
    until = max(waits) + timedelta(minutes=LOCK_MINUTES)
    return max(1, int((until - now()).total_seconds()) + 1)


def _log(form, code: str, request, *, outcome: str, employee=None) -> None:
    from ..models import FormAccessAttempt

    FormAccessAttempt.objects.create(
        form=form,
        employee_code=code,
        employee=employee,
        ip_address=client_ip(request),
        success=outcome in ("ok", "not_in_audience"),
        outcome=outcome,
        user_agent=str(request.META.get("HTTP_USER_AGENT") or "")[:300],
    )


def _prune() -> None:
    from ..models import FormAccessAttempt

    FormAccessAttempt.objects.filter(created_at__lt=now() - timedelta(days=ATTEMPT_RETENTION_DAYS)).delete()


# ─────────────────────────── the session ───────────────────────────


def _link_mark(form) -> str:
    return hashlib.sha256(form.token.encode("utf-8")).hexdigest()[:16]


def issue_session(form, emp) -> tuple[str, object]:
    raw = signing.dumps({"f": form.id, "e": emp.id, "t": _link_mark(form)}, salt=SESSION_SALT, compress=False)
    return raw, now() + timedelta(minutes=SESSION_MINUTES)


def session_employee(form, request):
    """The employee the request's session belongs to: 401 session_required / session_expired."""
    from ..models import Employee

    raw = (request.headers.get(SESSION_HEADER) or "").strip()
    if not raw and hasattr(request, "data") and hasattr(request.data, "get"):
        raw = str(request.data.get("session") or "").strip()
    if not raw or len(raw) > 500:
        raise FormsError("Please enter your employee code and date of birth first.", "session_required", 401)
    try:
        payload = signing.loads(raw, salt=SESSION_SALT, max_age=SESSION_MINUTES * 60)
    except signing.SignatureExpired:
        raise FormsError("Your session has ended. Please enter your details again.", "session_expired", 401)
    except signing.BadSignature:
        raise FormsError("Please enter your employee code and date of birth first.", "session_required", 401)
    if payload.get("f") != form.id or payload.get("t") != _link_mark(form):
        raise FormsError("Your session has ended. Please enter your details again.", "session_expired", 401)
    emp = Employee.objects.select_related("department", "designation", "branch").filter(pk=payload.get("e")).first()
    if emp is None:
        raise FormsError("Your session has ended. Please enter your details again.", "session_expired", 401)
    return emp


# ─────────────────────────── identify ───────────────────────────


def identify(token: str, request) -> dict:
    from ..models import Employee

    form = form_for(token)
    data = data_of(request)
    code = _code(data.get("employeeCode") or data.get("code"))
    raw_dob = data.get("dateOfBirth") or data.get("dob")
    if not definitions.is_open(form):
        if code:
            _log(form, code, request, outcome="closed")
        _require_open(form)
    if not code or not raw_dob:
        raise FormsError("Enter your employee code and date of birth.", "invalid")
    ip = client_ip(request)
    _prune()
    wait = _locked_for(form, code, ip)
    if wait:
        _log(form, code, request, outcome="locked")
        minutes = max(1, (wait + 59) // 60)
        raise FormsError(
            f"Too many wrong tries. Please wait {minutes} minute{'s' if minutes != 1 else ''} and try again.",
            "locked",
            429,
            retryAfterSeconds=wait,
        )
    try:
        dob = catalog.parse_date(raw_dob)
    except catalog.FieldValueError:
        dob = None
    emp = (
        Employee.objects.select_related("department", "designation", "branch")
        .filter(employee_code__iexact=code)
        .order_by("id")
        .first()
    )
    if emp is None or dob is None or emp.date_of_birth is None or emp.date_of_birth != dob:
        _log(form, code, request, outcome="wrong")
        since = now() - timedelta(minutes=LOCK_MINUTES)
        from ..models import FormAccessAttempt

        used = FormAccessAttempt.objects.filter(
            form=form, employee_code=code, success=False, outcome="wrong", created_at__gte=since
        ).count()
        raise FormsError(NO_MATCH, "no_match", 400, attemptsLeft=max(0, CODE_MAX_FAILURES - used))
    if not definitions.in_audience(form, emp):
        _log(form, code, request, outcome="not_in_audience", employee=emp)
        raise FormsError(
            "This form is not meant for you. Please contact HR if you think it should be.", "not_in_audience", 403
        )
    _log(form, code, request, outcome="ok", employee=emp)
    session, expires = issue_session(form, emp)
    return {"session": session, "expiresAt": iso(expires), **employee_view(form, emp)}


def _latest(form, emp):
    from ..models import FormSubmission

    return (
        FormSubmission.objects.filter(form=form, employee=emp, superseded_at__isnull=True)
        .prefetch_related("values")
        .order_by("-id")
        .first()
    )


def may_submit(form, latest) -> tuple[bool, str]:
    """Whether the employee may send now. The last answers still with HR (waiting for a decision, or approved and not
    applied yet) block a re-send unless the form allows it; a correction request, a finished review and answers that
    only confirmed the record never do."""
    if latest is None:
        return True, ""
    with_hr = latest.status in ("pending", "approved", "partially_approved") and any(
        v.change_kind in DECIDABLE and v.applied_at is None and v.decision != "rejected" for v in latest.values.all()
    )
    if with_hr and not form.allow_resubmit_while_pending:
        return False, PENDING_MESSAGE
    if latest.status == "correction_requested":
        return True, "HR has asked you to correct some details" + (
            f": {latest.correction_remark}" if latest.correction_remark else "."
        )
    return True, ""


def _display(value, spec=None) -> str | None:
    """A value as the employee / HR reads it (masked when the catalog says sensitive)."""
    if value is None:
        return None
    if isinstance(value, bool):
        text = "Yes" if value else "No"
    elif isinstance(value, (list, tuple)):
        text = ", ".join(str(v) for v in value if v not in (None, ""))
    else:
        text = str(value)
    if text == "":
        return None
    if spec is not None and spec.sensitive:
        return catalog.mask(text)
    return text


def visible_fields(form, emp, latest) -> list:
    """The questions this employee answers now, in form order: (field, spec, existing raw value)."""
    fields = list(form.fields.select_related("section").order_by("section__order", "section_id", "order", "id"))
    correction_ids = None
    if latest is not None and latest.status == "correction_requested":
        correction_ids = set(latest.correction_field_ids or [])
    out = []
    for f in fields:
        spec = catalog.get(f.mapping) if f.mapping else None
        if f.mapping and spec is None:
            continue  # linked to a profile field that no longer exists
        existing = catalog.read(emp, f.mapping) if spec is not None else None
        read_only = spec is not None and not (spec.employee_editable and spec.writable)
        if correction_ids:
            if f.id not in correction_ids or read_only:
                continue
        elif form.mode == "missing_only" and spec is not None:
            if read_only or not catalog.missing(existing):
                continue
        out.append((f, spec, existing))
    return out


def employee_view(form, emp) -> dict:
    latest = _latest(form, emp)
    can_submit, message = may_submit(form, latest)
    previous = previous_json(latest) if latest is not None else None
    remarks = previous["fieldRemarks"] if previous else {}
    earlier = {}
    if latest is not None and latest.status == "correction_requested":
        earlier = {v.field_id: v for v in latest.values.all() if v.field_id}
    fields, sections = [], []
    for f, spec, existing in visible_fields(form, emp, latest):
        read_only = spec is not None and not (spec.employee_editable and spec.writable)
        section = f.section
        if section is not None and section.id not in [s["id"] for s in sections]:
            sections.append({"id": section.id, "title": section.title, "description": section.description})
        before = earlier.get(f.id)
        previous_value = None
        if before is not None and not (spec is not None and spec.sensitive) and f.type != "file":
            previous_value = before.new_value
        fields.append(
            {
                "id": f.id,
                "label": f.label,
                "help": f.help,
                "type": f.type,
                "options": list(f.options or []),
                "required": bool(f.required and not read_only),
                "validation": dict(f.validation or {}),
                "mapping": f.mapping or None,
                "mapped": spec is not None,
                "sensitive": bool(spec and spec.sensitive),
                "readOnly": read_only,
                "verify": form.mode == "verify_existing" and spec is not None and not read_only,
                "existing": _display(existing, spec),
                "hasExisting": spec is not None and not catalog.missing(existing),
                "previousValue": previous_value,
                "section": section.title if section is not None else "",
                "sectionId": section.id if section is not None else None,
                "sectionDescription": section.description if section is not None else "",
                "correctionRemark": remarks.get(str(f.id), ""),
            }
        )
    complete = form.mode == "missing_only" and not fields and (latest is None or latest.status != "pending")
    if complete:
        can_submit, message = False, COMPLETE_MESSAGE
    elif not fields and can_submit:
        can_submit, message = False, "There is nothing for you to fill in on this form."
    return {
        "employee": employee_ref(emp, photo=True),
        "mode": form.mode,
        "form": {"id": form.id, "title": form.title, "description": form.description},
        "fields": fields,
        "sections": sections,
        "previous": previous,
        "canSubmit": can_submit,
        "complete": complete,
        "message": message,
    }


def previous_json(sub) -> dict:
    values = list(sub.values.all())
    field_remarks: dict[str, str] = {}
    for v in values:
        if v.field_id and v.decision == "rejected" and v.remark:
            field_remarks[str(v.field_id)] = v.remark
    if sub.status == "correction_requested":
        for fid in sub.correction_field_ids or []:
            field_remarks[str(fid)] = sub.correction_remark or field_remarks.get(str(fid), "")
    return {
        "id": sub.id,
        "status": sub.status,
        "version": sub.version,
        "submittedAt": iso(sub.submitted_at),
        "remark": sub.correction_remark if sub.status == "correction_requested" else sub.remark,
        "correctionRemark": sub.correction_remark,
        "correctionFieldIds": list(sub.correction_field_ids or []),
        "fieldRemarks": field_remarks,
        "decisions": [
            {"fieldId": v.field_id, "label": v.field_label, "decision": v.decision, "remark": v.remark}
            for v in values
            if v.change_kind != "same"
        ],
    }


# ─────────────────────────── submit ───────────────────────────


def _json_arg(data, key):
    raw = data.get(key) if hasattr(data, "get") else None
    if isinstance(raw, str):
        try:
            return json.loads(raw) if raw.strip() else None
        except ValueError:
            raise FormsError(f"{key} is not valid JSON.", "invalid")
    return raw


def _answers(request) -> tuple[dict, set[int], dict]:
    """({fieldId: raw value}, {confirmed field ids}, {fieldId: upload}) from JSON or multipart."""
    data = data_of(request)
    values = _json_arg(data, "values")
    if values is None:
        values = {}
    if isinstance(values, list):  # [{fieldId, value}]
        values = {str(v.get("fieldId") or v.get("id")): v.get("value") for v in values if isinstance(v, dict)}
    if not isinstance(values, dict):
        raise FormsError("values must be an object keyed by question id.", "invalid")
    values = {str(k): v for k, v in values.items()}
    # flat multipart keys: field_<id> / fields[<id>] / values[<id>]
    if hasattr(data, "keys"):
        for key in data.keys():
            m = re.fullmatch(r"(?:field_|fields\[|values\[)(\d+)\]?", str(key))
            if m and m.group(1) not in values:
                items = data.getlist(key) if hasattr(data, "getlist") else [data.get(key)]
                values[m.group(1)] = items if len(items) > 1 else items[0]
    confirmed = set(as_ids(_json_arg(data, "confirmed") or []))
    uploads = {}
    for key, upload in getattr(request, "FILES", {}).items():
        m = re.fullmatch(r"(?:file_|files\[|file\[)?(\d+)\]?", str(key))
        if m:
            uploads[m.group(1)] = upload
    return values, confirmed, uploads


def _empty(value) -> bool:
    if value is None:
        return True
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, (list, tuple, dict)):
        return not value
    return False


def _check_type(f, raw):
    """The answer in its stored shape for the question type, else FormsError(message)."""
    v = f.validation or {}
    kind = f.type
    if kind in ("text", "textarea", "phone", "email"):
        if isinstance(raw, (list, dict)):
            raise FormsError("Enter text.", "invalid")
        s = str(raw).strip()
        limit = int(v.get("maxLength") or (LONG_TEXT_LIMIT if kind == "textarea" else TEXT_LIMIT))
        if len(s) > limit:
            raise FormsError(f"Keep it under {limit} characters.", "invalid")
        if v.get("minLength") and len(s) < int(v["minLength"]):
            raise FormsError(f"Enter at least {int(v['minLength'])} characters.", "invalid")
        if kind == "phone":
            try:
                s = catalog.clean_phone(s)
            except catalog.FieldValueError as exc:
                raise FormsError(str(exc), "invalid")
        if kind == "email" and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[A-Za-z]{2,}", s):
            raise FormsError("Enter a valid email address.", "invalid")
        if v.get("regex") and not f.mapping:
            try:
                ok = re.fullmatch(v["regex"], s) is not None
            except re.error:
                ok = True
            if not ok:
                raise FormsError(v.get("regexMessage") or "This does not look right.", "invalid")
        return s
    if kind == "number":
        try:
            n = float(str(raw).strip())
        except ValueError:
            raise FormsError("Enter a number.", "invalid")
        if v.get("min") is not None and n < float(v["min"]):
            raise FormsError(f"The smallest allowed is {v['min']}.", "invalid")
        if v.get("max") is not None and n > float(v["max"]):
            raise FormsError(f"The largest allowed is {v['max']}.", "invalid")
        return int(n) if n.is_integer() else n
    if kind == "date":
        try:
            return catalog.parse_date(raw).isoformat()
        except catalog.FieldValueError as exc:
            raise FormsError(str(exc), "invalid")
    if kind == "dropdown":
        s = str(raw).strip().lower()
        for option in f.options or []:
            if str(option).lower() == s:
                return option
        raise FormsError("Pick one of the options.", "invalid")
    if kind == "multi_checkbox":
        items = raw
        if isinstance(raw, str):
            try:
                items = json.loads(raw) if raw.strip().startswith("[") else raw.split(",")
            except ValueError:
                items = raw.split(",")
        if not isinstance(items, (list, tuple)):
            items = [items]
        options = {str(o).lower(): o for o in f.options or []}
        out = []
        for item in items:
            key = str(item).strip().lower()
            if not key:
                continue
            if key not in options:
                raise FormsError("Pick from the options shown.", "invalid")
            if options[key] not in out:
                out.append(options[key])
        return out
    if kind == "checkbox":
        return as_bool(raw)
    return str(raw)


def submit(token: str, request) -> dict:
    form = form_for(token)
    _require_open(form)
    emp = session_employee(form, request)
    if not definitions.in_audience(form, emp):
        raise FormsError("This form is not meant for you.", "not_in_audience", 403)
    values, confirmed, uploads = _answers(request)
    total = sum(getattr(u, "size", 0) or 0 for u in uploads.values())
    if total > files.MAX_TOTAL_BYTES:
        raise FormsError("The files together are too large (at most 25 MB in one form).", "invalid_file")
    with transaction.atomic():
        if connection.vendor == "postgresql":
            with connection.cursor() as cursor:  # one submit at a time per employee and form
                cursor.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"forms:{form.id}:{emp.id}"])
        latest = _latest(form, emp)
        can, message = may_submit(form, latest)
        if not can:
            raise FormsError(message, "already_pending", 409)
        return _save_submission(form, emp, latest, values, confirmed, uploads, request)


def _save_submission(form, emp, latest, values: dict, confirmed: set[int], uploads: dict, request) -> dict:
    from ..models import FormSubmission, FormSubmissionValue

    from .review import recompute_status

    errors: dict[str, str] = {}
    rows: list[tuple[FormSubmissionValue, tuple | None]] = []
    answered_keys: set[str] = set()
    pending_requires: list[tuple] = []
    visible = visible_fields(form, emp, latest)
    if not visible:
        raise FormsError(COMPLETE_MESSAGE if form.mode == "missing_only" else "Nothing to fill in.", "nothing_to_send")
    for order, (f, spec, existing) in enumerate(visible):
        fid = str(f.id)
        read_only = spec is not None and not (spec.employee_editable and spec.writable)
        if read_only:
            continue
        has_existing = spec is not None and not catalog.missing(existing)
        section = f.section.title if f.section_id else ""
        base = {
            "field": f,
            "field_label": f.label,
            "field_type": f.type,
            "field_mapping": f.mapping or None,
            "section_title": section,
            "order": order,
            "existing_value": (catalog.mask(existing) if spec.sensitive else existing)
            if spec is not None and has_existing
            else None,
        }
        upload = uploads.get(fid)
        raw = values.get(fid)
        if f.type == "file":
            if upload is None:
                if f.required and not has_existing:
                    errors[fid] = "Please attach the file."
                continue
            accept = (f.validation or {}).get("accept") or (files.IMAGE_TYPES if f.mapping == "photo" else None)
            try:
                data, name, content_type = files.read_upload(upload, accept, f.label)
            except FormsError as exc:
                errors[fid] = exc.message
                continue
            row = FormSubmissionValue(
                **base,
                new_value=name,
                change_kind=("modified" if has_existing else "added") if spec is not None else "custom",
            )
            rows.append((row, (data, name, content_type)))
            continue
        if _empty(raw):
            if f.id in confirmed and spec is not None and has_existing:
                rows.append(
                    (FormSubmissionValue(**base, new_value=None, change_kind="same", decision="approved"), None)
                )
            elif f.required and not (has_existing and form.mode != "missing_only"):
                errors[fid] = "This is required."
            continue
        try:
            value = _check_type(f, raw)
            if f.type == "checkbox" and f.required and value is not True:
                raise FormsError("Please tick this box.", "invalid")
            if spec is not None:
                value = catalog.clean(f.mapping, value)
        except FormsError as exc:
            errors[fid] = exc.message
            continue
        except catalog.FieldValueError as exc:
            errors[fid] = str(exc)
            continue
        if _empty(value):
            if f.required and not has_existing:
                errors[fid] = "This is required."
            continue
        if spec is None:
            kind = "custom"
        elif not has_existing:
            kind = "added"
        elif catalog.same(f.mapping, existing, value):
            kind = "same"
        else:
            kind = "modified"
        row = FormSubmissionValue(**base, new_value=value, change_kind=kind)
        if kind == "same":
            row.decision = "approved"
        rows.append((row, None))
        if spec is not None and kind in ("added", "modified"):
            answered_keys.add(f.mapping)
            if spec.requires:
                pending_requires.append((fid, spec))
    for fid, spec in pending_requires:
        needed = catalog.get(spec.requires)
        if needed is None or spec.requires in answered_keys:
            continue
        if catalog.missing(catalog.read(emp, spec.requires)):
            errors[fid] = f"Please fill in {needed.label} too."
    if errors:
        raise FormsError("Please check the highlighted answers.", "invalid", 400, errors=errors)
    if not rows:
        raise FormsError("Nothing to send: answer at least one question.", "empty")

    carried = []
    if latest is not None and latest.status == "correction_requested":
        asked = set(latest.correction_field_ids or [])
        sent = {row.field_id for row, _ in rows}
        for v in latest.values.all():
            if v.field_id in sent:
                continue  # answered again: the new answer replaces it
            if v.applied_at or (asked and v.field_id not in asked):
                carried.append(v)
    at = now()
    version = (latest.version + 1) if latest is not None else 1
    action = (
        "submitted" if latest is None else "corrected" if latest.status == "correction_requested" else "resubmitted"
    )
    sub = FormSubmission.objects.create(
        form=form,
        employee=emp,
        status="pending",
        version=version,
        previous=latest,
        mode=form.mode,
        ip_address=client_ip(request),
        history=[
            {
                "at": iso(at),
                "by": employee_name(emp),
                "action": action,
                "detail": f"Version {version}: {len(rows)} answer{'s' if len(rows) != 1 else ''}",
            }
        ],
    )
    for row, upload in rows:
        row.submission = sub
        if upload is not None:
            files.store(row, *upload)
        row.save()
    for v in carried:
        FormSubmissionValue.objects.create(
            submission=sub,
            field_id=v.field_id,
            field_label=v.field_label,
            field_type=v.field_type,
            field_mapping=v.field_mapping,
            section_title=v.section_title,
            order=v.order,
            existing_value=v.existing_value,
            new_value=v.new_value,
            change_kind=v.change_kind,
            file=v.file.name if v.file else "",
            file_name=v.file_name,
            file_content_type=v.file_content_type,
            file_size=v.file_size,
            decision=v.decision,
            remark=v.remark,
            decided_by=v.decided_by,
            decided_at=v.decided_at,
            applied_at=v.applied_at,
            applied_by=v.applied_by,
            applied_old_value=v.applied_old_value,
        )
    if latest is not None:
        latest.superseded_at = at
        latest.history = [
            *(latest.history or []),
            {
                "at": iso(at),
                "by": employee_name(emp),
                "action": "superseded",
                "detail": f"Replaced by version {version}",
            },
        ]
        latest.save(update_fields=["superseded_at", "history"])
    recompute_status(sub)
    sub.save(update_fields=["status"])
    return {
        "submissionId": sub.id,
        "version": sub.version,
        "status": sub.status,
        "message": "Thank you. HR will check your details; your profile changes only after HR approves them.",
    }
