"""Letters: HR-editable templates, the PDF, and every letter issued from them.

Body format (plain text, so HR can write it in a textarea):

    blank line            a new paragraph (a single line break stays a line break)
    # Heading             a heading
    - item                a bullet
    **bold**              bold
    {{variable}}          a value from the record (variables.py); unknown or empty = nothing
    [[signature]]         the signature block (added at the end when the body has none)
    [[table:Label={{variable}};Label 2=text]]
                          a two-column details table; a row whose value is empty is left out

A line whose variables are all empty is left out (email_service's rule), so an optional detail simply vanishes.

    render_text(template_or_body, values)          the body with the values in (markup kept): what an issued letter stores
    build_pdf(title, body, values, ref_no, *, doc_type)
                                                   the letter on the company letterhead (document_pdf: premium page,
                                                   company header, ref no + date, title, body, signature)
    issue(template, *, module, ref_type, ref_id, values, employee=None, issued_by)
                                                   -> IssuedLetter: ref no UKT/HR/<prefix>/<year>/<0001>, PDF stored, an
                                                   earlier unrevoked letter of the same template and record superseded
    acknowledge(letter, accepted, name, ip, remark="")   revoke(letter, reason)
    ensure_defaults()                              the default templates, created once (letter_defaults.py)
"""

from __future__ import annotations

import html as html_lib
import io
import re

from django.db import transaction
from django.utils import timezone

from . import activity, variables
from .errors import HrAutomationError

PLACEHOLDER = variables.PLACEHOLDER
_TABLE = re.compile(r"^\[\[\s*table\s*:(.*)\]\]$", re.IGNORECASE)
_SIGNATURE = re.compile(r"^\[\[\s*signature\s*\]\]$", re.IGNORECASE)
_BOLD = re.compile(r"\*\*(.+?)\*\*")
KEY_RE = re.compile(r"^[a-z][a-z0-9_]{1,59}$")
PREFIX_RE = re.compile(r"^[A-Z0-9]{2,8}$")
MODULES = ("onboarding", "offboarding", "recruitment", "other")
NAME_MAX, TITLE_MAX, DESCRIPTION_MAX, BODY_MAX = 120, 120, 500, 20000
REF_ORG = "UKT/HR"


# ─────────────────────────── rendering ───────────────────────────


def _fill_line(raw: str, values: dict) -> str | None:
    """The line with its {{variables}} filled, or None when it has variables and every one is empty (left out)."""
    names = PLACEHOLDER.findall(raw)
    if names and all(not str(values.get(n, "") or "").strip() for n in names):
        return None
    return PLACEHOLDER.sub(lambda m: str(values.get(m.group(1), "") or ""), raw)


def render_text(template_or_body, values: dict) -> str:
    """The body (a LetterTemplate or its text) with the values in. The format markup stays."""
    body = getattr(template_or_body, "body", template_or_body)
    values = values or {}
    out = []
    for raw in str(body or "").replace("\r\n", "\n").split("\n"):
        filled = _fill_line(raw, values)
        if filled is not None:
            out.append(filled.rstrip())
    return "\n".join(out).strip()


def render_title(title: str, values: dict) -> str:
    return re.sub(r"\s+", " ", variables.render(title, values or {})).strip()


def parse_blocks(text: str) -> list[tuple]:
    """Filled text -> [("heading", text) | ("para", [lines]) | ("bullets", [items]) | ("table", [(label, value)]) |
    ("signature",)]."""
    blocks: list[tuple] = []
    para: list[str] = []
    bullets: list[str] = []

    def flush():
        nonlocal para, bullets
        if para:
            blocks.append(("para", para))
            para = []
        if bullets:
            blocks.append(("bullets", bullets))
            bullets = []

    for line in str(text or "").replace("\r\n", "\n").split("\n"):
        stripped = line.strip()
        if not stripped:
            flush()
            continue
        if _SIGNATURE.match(stripped):
            flush()
            blocks.append(("signature",))
            continue
        table = _TABLE.match(stripped)
        if table:
            flush()
            rows = []
            for part in table.group(1).split(";"):
                label, eq, value = part.partition("=")
                if eq and label.strip() and value.strip():
                    rows.append((label.strip(), value.strip()))
            if rows:
                blocks.append(("table", rows))
            continue
        if stripped.startswith("# "):
            flush()
            blocks.append(("heading", stripped[2:].strip()))
            continue
        if stripped.startswith("- "):
            if para:
                blocks.append(("para", para))
                para = []
            bullets.append(stripped[2:].strip())
            continue
        if bullets:
            blocks.append(("bullets", bullets))
            bullets = []
        para.append(stripped)
    flush()
    return blocks


def _markup(text: str) -> str:
    """Plain text -> reportlab's paragraph markup: escaped, **bold** -> <b>, ₹ only where the font has it."""
    from ..document_pdf import RUPEE_FONT_OK

    if not RUPEE_FONT_OK:
        text = text.replace("₹", "Rs. ")
    return _BOLD.sub(r"<b>\1</b>", html_lib.escape(text, quote=False))


def doc_type_for(module: str, key: str = "") -> str:
    """Which Settings -> Documents theme (colours, heading style, watermark) a letter uses."""
    if key in ("resignation_acknowledgement", "resignation_acceptance", "lwd_confirmation"):
        return "resignation_letter"
    if module == "offboarding":
        return "experience_letter"
    return "offer_letter"


def build_pdf(title: str, body: str, values: dict, ref_no: str, *, doc_type: str = "offer_letter", issued_on=None):
    """The letter as PDF bytes: the company letterhead (Settings -> Company / Documents), the reference number and date,
    the title, the body in its format, and the signature block."""
    from reportlab.lib import colors
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, Spacer, Table, TableStyle

    from ..clock import ist_today
    from ..document_pdf import (
        FONT_BODY_BOLD,
        PremiumPageDecorator,
        _hex,
        company_header,
        fmt_date,
        new_premium_document,
        signature_block,
        styles_for,
        title_block,
    )
    from ..models import CompanyDocumentSettings, PayrollSettings

    values = values or {}
    ps = PayrollSettings.get()
    ds = CompanyDocumentSettings.get(doc_type)
    primary = _hex(ds.primary_color, "#0E4B3A")
    st = styles_for(ds.heading_style, primary)
    heading_style = ParagraphStyle(
        "LetterHeading",
        parent=st["body"],
        fontName=FONT_BODY_BOLD,
        fontSize=11,
        leading=15,
        textColor=primary,
        spaceBefore=4,
        spaceAfter=2,
    )
    bullet_style = ParagraphStyle("LetterBullet", parent=st["body"], leftIndent=14, bulletIndent=4)
    right = ParagraphStyle("LetterRight", parent=st["body"], alignment=2)
    company = ps.company_name or "UK Textiles"

    buffer = io.BytesIO()
    decorator = PremiumPageDecorator(
        ds, ps, footer_note=f"This is a system-generated letter from the {company} HR Portal. Ref: {ref_no}"
    )
    doc = new_premium_document(buffer, decorator)
    story: list = []
    company_header(story, ps, ds, st)
    meta = Table(
        [
            [
                Paragraph(f"<b>Ref:</b> {_markup(ref_no)}", st["body"]),
                Paragraph(f"<b>Date:</b> {fmt_date(issued_on or ist_today())}", right),
            ]
        ],
        colWidths=[11 * cm, 7 * cm],
    )
    meta.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0)]))
    story.append(meta)
    title = render_title(title, values)
    if title:
        title_block(story, _markup(title), st, decorator.accent)
    else:
        story.append(Spacer(1, 0.4 * cm))

    signed = False
    for block in parse_blocks(render_text(body, values)):
        kind = block[0]
        if kind == "heading":
            story.append(Paragraph(_markup(block[1]), heading_style))
        elif kind == "para":
            story.append(Paragraph("<br/>".join(_markup(line) for line in block[1]), st["body"]))
            story.append(Spacer(1, 0.22 * cm))
        elif kind == "bullets":
            for item in block[1]:
                story.append(Paragraph(_markup(item), bullet_style, bulletText="•"))
            story.append(Spacer(1, 0.22 * cm))
        elif kind == "table":
            rows = [
                [
                    Paragraph(f"<b>{_markup(label)}</b>", st["body"]),
                    Paragraph(_markup(value), st["body"]),
                ]
                for label, value in block[1]
            ]
            table = Table(rows, colWidths=[6.2 * cm, 11.8 * cm])
            table.setStyle(
                TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f3f7f5")),
                        ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor("#c9d6d0")),
                        ("INNERGRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#dbe5e0")),
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("TOPPADDING", (0, 0), (-1, -1), 4),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                    ]
                )
            )
            story.append(Spacer(1, 0.1 * cm))
            story.append(table)
            story.append(Spacer(1, 0.3 * cm))
        elif kind == "signature" and not signed:
            story.append(Spacer(1, 0.3 * cm))
            signature_block(story, ps, st)
            signed = True
    if not signed:
        story.append(Spacer(1, 0.4 * cm))
        signature_block(story, ps, st)
    doc.build(story)
    return buffer.getvalue()


# ─────────────────────────── issuing ───────────────────────────


def ref_key(template, year: int) -> str:
    return f"{REF_ORG}/{template.ref_prefix or 'LTR'}/{year}"


def issue(template, *, module, ref_type, ref_id, values, employee=None, issued_by):
    """Issue a letter from the template for a record: the next reference number, the text and the PDF, stored. An earlier
    unrevoked letter of the same template for the same record is superseded by this one."""
    from django.core.files.base import ContentFile

    from ..clock import ist_today
    from ..models import IssuedLetter
    from .refs import next_ref

    if not template.is_active:
        raise HrAutomationError("This letter template is switched off. Switch it on to issue letters.", "inactive", 409)
    values = dict(values or {})
    today = ist_today()
    with transaction.atomic():
        key = ref_key(template, today.year)
        ref_no = f"{key}/{next_ref(key):04d}"
        title = render_title(template.title or template.name, values)
        pdf = build_pdf(
            template.title or template.name,
            template.body,
            values,
            ref_no,
            doc_type=doc_type_for(template.module, template.key),
            issued_on=today,
        )
        letter = IssuedLetter.objects.create(
            template=template,
            template_version=template.version,
            module=module or template.module,
            ref_type=ref_type or "",
            ref_id=ref_id,
            employee=employee,
            ref_no=ref_no,
            title=title,
            rendered_body=render_text(template.body, values),
            issued_by=issued_by or "",
            requires_ack=template.requires_ack,
            ack_status=IssuedLetter.ACK_PENDING if template.requires_ack else IssuedLetter.ACK_NOT_REQUIRED,
        )
        safe = re.sub(r"[^A-Za-z0-9]+", "-", ref_no).strip("-")
        letter.pdf.save(f"{template.key}_{safe}.pdf", ContentFile(pdf), save=True)
        superseded = list(
            IssuedLetter.objects.filter(
                template=template,
                ref_type=ref_type or "",
                ref_id=ref_id,
                revoked_at__isnull=True,
                superseded_by__isnull=True,
            )
            .exclude(pk=letter.pk)
            .values_list("ref_no", flat=True)
        )
        if superseded:
            IssuedLetter.objects.filter(ref_no__in=superseded).update(superseded_by=letter)
    activity.log(
        letter.module,
        letter.ref_type,
        letter.ref_id,
        "letter_issued",
        f"{title or template.name} issued ({ref_no})",
        actor_type="hr" if issued_by else "system",
        actor_name=issued_by or "",
        detail=("Supersedes " + ", ".join(superseded)) if superseded else "",
        data={"letterId": letter.pk, "refNo": ref_no, "templateKey": template.key, "version": template.version},
    )
    return letter


def acknowledge(letter, accepted: bool, name: str, ip: str, remark: str = ""):
    """The person accepts or declines a letter that needs it (policy handbook, confidentiality agreement ...)."""
    from ..models import IssuedLetter

    if not letter.requires_ack:
        raise HrAutomationError("This letter does not need an acknowledgement.", "not_required", 409)
    if letter.revoked_at is not None:
        raise HrAutomationError("This letter was withdrawn by HR.", "revoked", 409)
    if letter.superseded_by_id:
        raise HrAutomationError("This letter was replaced by a newer one.", "superseded", 409)
    if letter.ack_status != IssuedLetter.ACK_PENDING:
        raise HrAutomationError("This letter was already answered.", "already_acknowledged", 409)
    name = str(name or "").strip()
    if not name:
        raise HrAutomationError("Type your full name to answer.", "name", field="name")
    letter.ack_status = IssuedLetter.ACK_ACCEPTED if accepted else IssuedLetter.ACK_DECLINED
    letter.acknowledged_at = timezone.now()
    letter.ack_name = name[:200]
    letter.ack_ip = str(ip or "")[:64]
    letter.ack_remark = str(remark or "").strip()[:2000]
    letter.save(update_fields=["ack_status", "acknowledged_at", "ack_name", "ack_ip", "ack_remark"])
    activity.log(
        letter.module,
        letter.ref_type,
        letter.ref_id,
        "letter_accepted" if accepted else "letter_declined",
        f"{letter.title} {'accepted' if accepted else 'declined'} by {letter.ack_name}",
        actor_type="candidate" if letter.module == "onboarding" else "employee",
        actor_name=letter.ack_name,
        detail=letter.ack_remark,
        data={"letterId": letter.pk, "refNo": letter.ref_no},
    )
    return letter


def revoke(letter, reason: str, by: str = ""):
    """HR withdraws a letter (a reason is required). It stays in the history, marked revoked."""
    reason = str(reason or "").strip()
    if not reason:
        raise HrAutomationError("Give a reason for revoking the letter.", "reason", field="reason")
    if letter.revoked_at is not None:
        raise HrAutomationError("This letter was already revoked.", "revoked", 409)
    letter.revoked_at = timezone.now()
    letter.revoked_reason = reason[:2000]
    letter.save(update_fields=["revoked_at", "revoked_reason"])
    activity.log(
        letter.module,
        letter.ref_type,
        letter.ref_id,
        "letter_revoked",
        f"{letter.title} revoked ({letter.ref_no})",
        actor_type="hr" if by else "system",
        actor_name=by,
        detail=reason,
        data={"letterId": letter.pk, "refNo": letter.ref_no},
    )
    return letter


# ─────────────────────────── templates ───────────────────────────


def ensure_defaults() -> int:
    """Create the default templates that were never created (letter_defaults.py). A default HR deleted stays deleted
    (HrAutomationSettings.seeded_letters remembers it). Returns how many were created."""
    from ..models import HrAutomationSettings, LetterTemplate, LetterTemplateVersion
    from .letter_defaults import all_defaults

    row = HrAutomationSettings.get()
    seeded = set(row.seeded_letters or [])
    pending = [d for d in all_defaults() if f"{d['module']}:{d['key']}" not in seeded]
    if not pending:
        return 0
    created = 0
    with transaction.atomic():
        for d in pending:
            tpl, made = LetterTemplate.objects.get_or_create(
                module=d["module"],
                key=d["key"],
                defaults={**{k: v for k, v in d.items() if k not in ("module", "key")}, "updated_by": "System"},
            )
            if made:
                LetterTemplateVersion.objects.create(
                    template=tpl, version=1, title=tpl.title, body=tpl.body, saved_by="System"
                )
                created += 1
            seeded.add(f"{d['module']}:{d['key']}")
        HrAutomationSettings.objects.filter(pk=row.pk).update(seeded_letters=sorted(seeded))
    return created


def _text(data, key: str, limit: int, *, required: bool, label: str) -> str:
    value = str(data.get(key) or "").replace("\r\n", "\n").strip()
    if required and not value:
        raise HrAutomationError(f"{label} is required.", key, field=key)
    if len(value) > limit:
        raise HrAutomationError(f"{label} must be at most {limit} characters.", key, field=key)
    return value


def _flag(data, key: str) -> bool:
    value = data.get(key)
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


def create_template(data, by: str):
    from ..models import LetterTemplate, LetterTemplateVersion

    module = str(data.get("module") or "").strip()
    if module not in MODULES:
        raise HrAutomationError("Choose the module the letter belongs to.", "module", field="module")
    key = str(data.get("key") or "").strip().lower()
    if not KEY_RE.match(key):
        raise HrAutomationError(
            "The key must start with a letter and use only small letters, digits and _ (2-60 characters).",
            "key",
            field="key",
        )
    if LetterTemplate.objects.filter(module=module, key=key).exists():
        raise HrAutomationError("A letter template with this key already exists in this module.", "duplicate", 409)
    prefix = str(data.get("refPrefix") or "LTR").strip().upper()
    if not PREFIX_RE.match(prefix):
        raise HrAutomationError("The reference prefix must be 2-8 capital letters or digits.", "refPrefix")
    with transaction.atomic():
        tpl = LetterTemplate.objects.create(
            module=module,
            key=key,
            name=_text(data, "name", NAME_MAX, required=True, label="The name"),
            title=_text(data, "title", TITLE_MAX, required=True, label="The title"),
            body=_text(data, "body", BODY_MAX, required=True, label="The letter text"),
            description=_text(data, "description", DESCRIPTION_MAX, required=False, label="The description"),
            ref_prefix=prefix,
            requires_ack=_flag(data, "requiresAck"),
            salary_related=_flag(data, "salaryRelated"),
            is_active=_flag(data, "isActive") if "isActive" in data else True,
            version=1,
            updated_by=by,
        )
        LetterTemplateVersion.objects.create(template=tpl, version=1, title=tpl.title, body=tpl.body, saved_by=by)
    return tpl


def update_template(tpl, data, by: str):
    """Save HR's changes. A changed title or text is a new version (kept in the history); the key and module never
    change."""
    from ..models import LetterTemplate, LetterTemplateVersion

    fields = {}
    for key, attr, limit, label in (
        ("name", "name", NAME_MAX, "The name"),
        ("title", "title", TITLE_MAX, "The title"),
        ("body", "body", BODY_MAX, "The letter text"),
        ("description", "description", DESCRIPTION_MAX, "The description"),
    ):
        if key in data:
            fields[attr] = _text(data, key, limit, required=key != "description", label=label)
    if "refPrefix" in data:
        prefix = str(data.get("refPrefix") or "").strip().upper()
        if not PREFIX_RE.match(prefix):
            raise HrAutomationError("The reference prefix must be 2-8 capital letters or digits.", "refPrefix")
        fields["ref_prefix"] = prefix
    for key, attr in (("requiresAck", "requires_ack"), ("salaryRelated", "salary_related"), ("isActive", "is_active")):
        if key in data:
            fields[attr] = _flag(data, key)
    with transaction.atomic():
        tpl = LetterTemplate.objects.select_for_update().get(pk=tpl.pk)
        new_version = ("title" in fields and fields["title"] != tpl.title) or (
            "body" in fields and fields["body"] != tpl.body
        )
        for attr, value in fields.items():
            setattr(tpl, attr, value)
        if new_version:
            tpl.version += 1
            LetterTemplateVersion.objects.create(
                template=tpl, version=tpl.version, title=tpl.title, body=tpl.body, saved_by=by
            )
        tpl.updated_by = by
        tpl.save()
    return tpl


def delete_template(tpl) -> None:
    """Only a template that never issued a letter can be deleted (409 in_use: deactivate it instead)."""
    if tpl.issued.exists():
        raise HrAutomationError(
            "Letters were already issued from this template, so it can't be deleted. Switch it off instead.",
            "in_use",
            409,
        )
    tpl.delete()


# ─────────────────────────── JSON ───────────────────────────


def template_json(t, *, body: bool = False) -> dict:
    out = {
        "id": t.id,
        "module": t.module,
        "key": t.key,
        "name": t.name,
        "description": t.description,
        "title": t.title,
        "refPrefix": t.ref_prefix,
        "requiresAck": t.requires_ack,
        "salaryRelated": t.salary_related,
        "isActive": t.is_active,
        "version": t.version,
        "updatedBy": t.updated_by or None,
        "updatedAt": t.updated_at.isoformat() if t.updated_at else None,
    }
    if body:
        out["body"] = t.body
        out["createdAt"] = t.created_at.isoformat() if t.created_at else None
        out["variablesUsed"] = variables.used(f"{t.title}\n{t.body}")
    return out


def version_json(v) -> dict:
    return {
        "version": v.version,
        "title": v.title,
        "body": v.body,
        "savedBy": v.saved_by,
        "savedAt": v.saved_at.isoformat() if v.saved_at else None,
    }


def letter_json(letter) -> dict:
    return {
        "id": letter.id,
        "refNo": letter.ref_no,
        "title": letter.title,
        "templateId": letter.template_id,
        "templateKey": letter.template.key if letter.template_id else None,
        "templateName": letter.template.name if letter.template_id else None,
        "version": letter.template_version,
        "module": letter.module,
        "refType": letter.ref_type,
        "refId": letter.ref_id,
        "employeeId": letter.employee_id,
        "issuedBy": letter.issued_by,
        "issuedAt": letter.issued_at.isoformat() if letter.issued_at else None,
        "requiresAck": letter.requires_ack,
        "ackStatus": letter.ack_status,
        "acknowledgedAt": letter.acknowledged_at.isoformat() if letter.acknowledged_at else None,
        "ackName": letter.ack_name or None,
        "ackRemark": letter.ack_remark or None,
        "revokedAt": letter.revoked_at.isoformat() if letter.revoked_at else None,
        "revokedReason": letter.revoked_reason or None,
        "supersededById": letter.superseded_by_id,
        "sentLogId": letter.sent_log_id,
        "hasPdf": bool(letter.pdf),
    }
