"""HR-written emails: preview, compose and send, resend.

Everything goes through email_service.send_email (Gmail Control's switches, the dev-machine guard, the daily limit, one
EmailMessageLog per attempt), as the Gmail Control type `hr_manual_email`: the subject and wording are HR's own, rendered
with the record's {{variables}} (variables.py). Every hand-written email keeps its HTML, every To / Cc / Bcc address and
its files (EmailAttachment), so the log shows exactly what went out and Resend sends the same email again.
"""

from __future__ import annotations

import os
import re

from .. import email_catalog, email_service
from . import activity, variables
from .errors import HrAutomationError

HR_MODULES = ("onboarding", "offboarding", "recruitment", "other")

MAX_FILES = 10
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_RECIPIENTS = 50
SUBJECT_MAX = 200
BODY_MAX = 20000
HEADING_MAX = 120
# what may be attached, and the type it is sent as (the browser's own claim is never trusted)
ALLOWED_FILES = {
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".txt": "text/plain",
    ".csv": "text/csv",
}
MANUAL_TYPE = "hr_manual_email"

_SPLIT = re.compile(r"[,;\s]+")


# ─────────────────────────── addresses, account, files ───────────────────────────


def parse_addresses(value) -> list[str]:
    """A comma / semicolon / space separated string, or a list of such strings -> the addresses, once each (case-blind),
    in order."""
    if value is None:
        return []
    parts = value if isinstance(value, (list, tuple)) else [value]
    out: list[str] = []
    seen: set[str] = set()
    for part in parts:
        for address in _SPLIT.split(str(part or "")):
            address = address.strip()
            if address and address.lower() not in seen:
                seen.add(address.lower())
                out.append(address)
    return out


def clean_addresses(value, field: str, *, required: bool = False) -> list[str]:
    """parse_addresses, refusing an address that is not one (400 `invalid_email`) or none when one is needed."""
    addresses = parse_addresses(value)
    bad = [a for a in addresses if not email_service._ADDRESS.fullmatch(a)]
    if bad:
        raise HrAutomationError(f"'{bad[0]}' is not a valid email address.", "invalid_email", field=field)
    if required and not addresses:
        raise HrAutomationError("Add at least one recipient.", "no_recipient", field=field)
    return addresses


def join_addresses(addresses) -> str:
    return ", ".join(addresses or [])


def smtp_account(request=None, employee=None):
    """The Gmail / SMTP account to send from: the employee's branch account when the email is about an employee, else the
    HR user's (settings_for), else the company's."""
    from ..models import PayrollSettings
    from ..user_settings import settings_for, settings_for_employee

    if employee is not None:
        return settings_for_employee(employee)
    if request is not None:
        return settings_for(request)
    return PayrollSettings.get()


def hr_user_id(request) -> int | None:
    user_id = (getattr(request, "jwt_user", None) or {}).get("hrUserId") if request is not None else None
    return user_id if isinstance(user_id, int) else None


def hr_name(request) -> str:
    from ..auth import get_hr_display_name

    return get_hr_display_name(request) if request is not None else "System"


def default_cc() -> list[str]:
    """Settings -> Automation's default Cc, added to every hr-automation email (bad entries ignored)."""
    from ..models import HrAutomationSettings

    return [a for a in parse_addresses(HrAutomationSettings.get().default_cc) if email_service._ADDRESS.fullmatch(a)]


def upload_files(uploads) -> list[tuple[str, bytes, str]]:
    """Uploaded files (Django UploadedFile, or (name, bytes[, mime]) tuples) -> (filename, bytes, mime), refusing more than
    MAX_FILES, a file over MAX_FILE_BYTES, an empty file or a type not in ALLOWED_FILES (400 `file`)."""
    uploads = list(uploads or [])
    if len(uploads) > MAX_FILES:
        raise HrAutomationError(f"Attach at most {MAX_FILES} files.", "file")
    files = []
    for upload in uploads:
        if isinstance(upload, (list, tuple)):
            name, content = str(upload[0] or ""), bytes(upload[1] or b"")
        else:
            name = str(getattr(upload, "name", "") or "")
            if (getattr(upload, "size", 0) or 0) > MAX_FILE_BYTES:
                raise HrAutomationError(f"'{name}' is larger than 10 MB.", "file", filename=name)
            content = upload.read()
        name = os.path.basename(name.replace("\\", "/")).strip() or "attachment"
        ext = os.path.splitext(name)[1].lower()
        if ext not in ALLOWED_FILES:
            raise HrAutomationError(
                f"'{name}' can't be attached. Allowed: PDF, Word, Excel, JPG, PNG, TXT and CSV files.",
                "file",
                filename=name,
            )
        if len(content) > MAX_FILE_BYTES:
            raise HrAutomationError(f"'{name}' is larger than 10 MB.", "file", filename=name)
        if not content:
            raise HrAutomationError(f"'{name}' is empty.", "file", filename=name)
        files.append((name, content, ALLOWED_FILES[ext]))
    return files


def letter_files(letter_ids, *, ref_type: str = "", ref_id=None, employee=None):
    """The issued letters to attach -> (letters, [(filename, pdf bytes, "application/pdf")]). A letter must belong to the
    record (same ref, or the same employee), must not be revoked, and must have its PDF (400 `letter`)."""
    from ..models import IssuedLetter

    ids = []
    for raw in letter_ids or []:
        for part in str(raw).split(","):
            part = part.strip()
            if part:
                try:
                    ids.append(int(part))
                except ValueError:
                    raise HrAutomationError("Letter ids must be numbers.", "letter")
    if not ids:
        return [], []
    letters = list(IssuedLetter.objects.filter(pk__in=ids).order_by("id"))
    if len(letters) != len(set(ids)):
        raise HrAutomationError("A chosen letter was not found.", "letter")
    files = []
    for letter in letters:
        belongs = (ref_type and letter.ref_type == ref_type and letter.ref_id == ref_id) or (
            employee is not None and letter.employee_id == employee.pk
        )
        if not belongs:
            raise HrAutomationError(f"Letter {letter.ref_no} is not one of this record's letters.", "letter")
        if letter.revoked_at is not None:
            raise HrAutomationError(f"Letter {letter.ref_no} was revoked, so it can't be sent.", "letter_revoked")
        if not letter.pdf:
            raise HrAutomationError(f"Letter {letter.ref_no} has no PDF.", "letter")
        with letter.pdf.open("rb") as f:
            files.append((letter_filename(letter), f.read(), "application/pdf"))
    return letters, files


def letter_filename(letter) -> str:
    title = re.sub(r"[^A-Za-z0-9]+", "_", letter.title or "Letter").strip("_") or "Letter"
    ref = re.sub(r"[^A-Za-z0-9]+", "-", letter.ref_no or "").strip("-")
    return f"{title}_{ref}.pdf" if ref else f"{title}.pdf"


# ─────────────────────────── preview / compose ───────────────────────────


def _clean_text(value, field: str, limit: int, *, required: bool) -> str:
    text = str(value or "").replace("\r\n", "\n").strip()
    if required and not text:
        raise HrAutomationError(f"The {field} is empty.", f"no_{field}", field=field)
    if len(text) > limit:
        raise HrAutomationError(f"The {field} must be at most {limit} characters.", field, field=field)
    return text


def values_for(module: str, ref_type: str, ref_id, employee=None, *, include_salary: bool = True) -> dict[str, str]:
    """The record's {{variables}}; sample values when there is no record (a preview from Settings). Without
    `include_salary` the salary figures are blank (variables.salary_visible decides it for an HR request)."""
    if ref_type and ref_id is not None:
        values = variables.context(module, ref_type, ref_id, employee=employee)
    elif employee is not None:
        values = variables.context(module, "employee", employee.pk)
    else:
        values = variables.sample_values(module, ref_type)
    return values if include_salary else variables.without_salary(values)


def _render(module, ref_type, ref_id, subject, body, heading, employee, company, include_salary=True):
    values = values_for(module, ref_type, ref_id, employee, include_salary=include_salary)
    company = company or values.get("company_name") or "UKTextiles"
    params = {**values, "heading": variables.render(heading, values).strip() or company}
    rendered = email_service.render_email(MANUAL_TYPE, params, subject=subject, body=body, company=company)
    return values, params, rendered


def preview(
    *, module, ref_type, ref_id, subject, body, heading="", employee=None, company="", include_salary=True
) -> dict:
    """{subject, text, html, variablesUsed, unknownVariables}: the email as it would go, nothing sent or stored."""
    subject = _clean_text(subject, "subject", SUBJECT_MAX, required=False)
    body = _clean_text(body, "message", BODY_MAX, required=False)
    heading = _clean_text(heading, "heading", HEADING_MAX, required=False)
    values, _params, (r_subject, text, html) = _render(
        module, ref_type, ref_id, subject, body, heading, employee, company, include_salary
    )
    known = set(values) | variables.known_names(module, ref_type)
    names = variables.used(f"{subject}\n{body}\n{heading}")
    return {
        "subject": r_subject,
        "text": text,
        "html": html,
        "variablesUsed": [n for n in names if n in known],
        "unknownVariables": [n for n in names if n not in known],
    }


def compose_send(
    *,
    request,
    to,
    cc=(),
    bcc=(),
    subject,
    body,
    module,
    ref_type="",
    ref_id=None,
    employee=None,
    letter_ids=(),
    uploads=(),
    heading="",
):
    """Send an HR-written email about a record and return its EmailMessageLog (sent, failed or blocked: a refused one is
    still logged, with what HR wrote and the files, so it can be resent). Raises HrAutomationError (400) for a request
    that can't be sent as written: no or bad address, empty subject / message, a file or letter that can't be attached."""
    module = module if module in HR_MODULES else "other"
    to_list = clean_addresses(to, "to", required=True)
    cc_list = clean_addresses(cc, "cc")
    bcc_list = clean_addresses(bcc, "bcc")
    for address in default_cc():
        if address.lower() not in {a.lower() for a in to_list + cc_list + bcc_list}:
            cc_list.append(address)
    if len(to_list) + len(cc_list) + len(bcc_list) > MAX_RECIPIENTS:
        raise HrAutomationError(f"Send to at most {MAX_RECIPIENTS} addresses at once.", "too_many_recipients")
    subject = _clean_text(subject, "subject", SUBJECT_MAX, required=True)
    body = _clean_text(body, "message", BODY_MAX, required=True)
    heading = _clean_text(heading, "heading", HEADING_MAX, required=False)
    files = upload_files(uploads)
    letters, letter_pdfs = letter_files(letter_ids, ref_type=ref_type, ref_id=ref_id, employee=employee)
    if len(files) + len(letter_pdfs) > MAX_FILES:
        raise HrAutomationError(f"Attach at most {MAX_FILES} files (letters included).", "file")

    ps = smtp_account(request, employee)
    values, params, _rendered = _render(
        module,
        ref_type,
        ref_id,
        subject,
        body,
        heading,
        employee,
        email_service.company_name(ps),
        variables.salary_visible(request),
    )
    recipient = (
        variables.employee_values(employee)["employee_name"]
        if employee is not None
        else values.get("employee_name") or values.get("candidate_name") or ""
    )
    log = email_service.send_email(
        MANUAL_TYPE,
        to_email=to_list[0],
        extra_to=to_list[1:],
        cc=cc_list,
        bcc=bcc_list,
        params=params,
        ps=ps,
        recipient_name=recipient,
        employee=employee,
        attachments=files + letter_pdfs,
        related_module=module,
        ref_id=ref_id,
        ref_type=ref_type,
        sent_by_id=hr_user_id(request),
        subject=subject,
        body=body,
        manual=True,
        keep_attachments=True,
    )
    if log.status == email_service.EMAIL_SENT and letters:
        from ..models import IssuedLetter

        IssuedLetter.objects.filter(pk__in=[letter.pk for letter in letters]).update(sent_log=log)
    _record(request, log, module, ref_type, ref_id, to_list, "email_compose", letters=letters)
    return log


# ─────────────────────────── resend ───────────────────────────


def html_from_text(text: str, company: str) -> str:
    """The house email layout around plain text (a row from before the HTML was kept)."""
    spec = email_catalog.get(MANUAL_TYPE)
    paragraphs = [p.split("\n") for p in re.split(r"\n\s*\n", (text or "").replace("\r\n", "\n").strip()) if p.strip()]
    return email_service._html(paragraphs, [], spec, company, company)


def resend(log, *, request, to=None, cc=None):
    """Send a logged email again, exactly as it was (stored subject, HTML, text and files), as a new row linked to it
    (resend_of). `to` / `cc` replace its addresses when given; Bcc stays. Raises HrAutomationError (409) when there is
    nothing to resend, or its files were not kept."""
    to_list = clean_addresses(to, "to") if to not in (None, "", []) else []
    if not to_list:
        to_list = parse_addresses(log.to_emails) or parse_addresses(log.recipient_email)
    if not to_list:
        raise HrAutomationError("This email has no recipient to send it to again.", "no_recipient")
    cc_list = clean_addresses(cc, "cc") if cc is not None else parse_addresses(log.cc_emails)
    bcc_list = parse_addresses(log.bcc_emails)
    if len(to_list) + len(cc_list) + len(bcc_list) > MAX_RECIPIENTS:
        raise HrAutomationError(f"Send to at most {MAX_RECIPIENTS} addresses at once.", "too_many_recipients")
    if not (log.subject or log.message_text or log.message_html):
        raise HrAutomationError(
            "This email was refused before it was written out, so there is nothing to resend. Send it again from its "
            "page.",
            "nothing_to_resend",
            409,
        )
    kept = list(log.attachments.all())
    if log.attachment_name and not kept:
        raise HrAutomationError(
            "This email's attachments were not kept, so it can't be resent as it was. Send it again from its page.",
            "attachments_not_kept",
            409,
        )
    files = []
    for a in kept:
        with a.file.open("rb") as f:
            files.append((a.filename, f.read(), a.content_type or "application/octet-stream"))

    employee = log.employee
    ps = smtp_account(request, employee)
    company = email_service.company_name(ps)
    html = log.message_html or html_from_text(log.message_text, company)
    new = email_service.send_email(
        log.email_type if email_catalog.get(log.email_type) else MANUAL_TYPE,
        to_email=to_list[0],
        extra_to=to_list[1:],
        cc=cc_list,
        bcc=bcc_list,
        params={},
        ps=ps,
        recipient_name=log.recipient_name,
        employee=employee,
        attachments=files,
        related_module=log.related_module,
        ref_id=log.ref_id,
        ref_type=log.ref_type,
        sent_by_id=hr_user_id(request),
        manual=True,
        keep_attachments=True,
        resend_of=log,
        prepared=(log.subject, log.message_text, html),
    )
    module = log.related_module if log.related_module in HR_MODULES else email_catalog.module_of(log.email_type)
    _record(request, new, module, log.ref_type, log.ref_id, to_list, "email_resend", original=log)
    return new


# ─────────────────────────── the record of a send ───────────────────────────

_EVENT = {
    email_service.EMAIL_SENT: ("email_sent", "Email sent", "Email resent"),
    email_service.EMAIL_FAILED: ("email_failed", "Email failed", "Resend failed"),
    email_service.EMAIL_BLOCKED: ("email_blocked", "Email not sent", "Resend not sent"),
}


def _record(request, log, module, ref_type, ref_id, to_list, audit_action, *, letters=(), original=None) -> None:
    from ..audit_utils import log_action

    event, word, resent = _EVENT.get(log.status, _EVENT[email_service.EMAIL_FAILED])
    if original is not None:
        word = resent
    who = join_addresses(to_list)
    detail = log.error_message or ""
    if letters:
        detail = (detail + "\n" if detail else "") + "Letters: " + ", ".join(letter.ref_no for letter in letters)
    if ref_type:
        activity.log(
            module,
            ref_type,
            ref_id,
            event,
            f"{word} to {who}: {log.subject}".strip(": "),
            actor_type="hr",
            actor_name=hr_name(request),
            detail=detail,
            data={"logId": log.pk, "status": log.status, "resendOf": original.pk if original is not None else None},
        )
    log_action(
        request,
        audit_action,
        "hr_automation",
        record_id=log.pk,
        description=f"{email_catalog.MODULES.get(module, module)}: email to {who} - {log.subject} ({log.status})",
        new_values={"to": to_list, "status": log.status, "refType": ref_type, "refId": ref_id},
    )
