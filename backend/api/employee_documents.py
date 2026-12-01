"""Employee Profile -> Documents (owner brief 2026-12-01): every document the HRMS already keeps for one employee, in four
categories, with versions, a view log and time-limited share links. Nothing is copied: each item is read from (and
served out of) the table and stored file that own it.

    Onboarding          Staff Onboarding letters (offer, salary structure, appointment, handbook, confidentiality,
                        joining report, welcome: IssuedLetter module "onboarding"), the candidate's uploads that were not
                        copied to the employee's documents at the insert (OnboardingDocument), uploaded offer letters
                        (EmployeeDocument offer_letter), and the on-demand Offer Letter generator.
    Employment          other company letters (IssuedLetter of any other module) and uploaded staff letters
                        (EmployeeDocument staff_letter). Promotions and increments store no letter.
    Employee documents  identity proofs, certificates, bank passbook, production documents (EmployeeDocument), the
                        verified onboarding uploads among them (copied there at the insert).
    Resignation & Exit  offboarding letters (acknowledgement, acceptance, LWD, no dues, relieving, experience / service
                        certificates, F&F statement, farewell), the resignation evidence, clearance files, uploaded
                        resignation letters, and the on-demand Experience Letter generator.

Keys: emp-<id> (EmployeeDocument), letter-<id> (IssuedLetter), onb-<id> (OnboardingDocument), resignation-<id>
(ResignationRequest.evidence), clearance-<id> (ExitClearanceTask.file), generated-offer / generated-experience.

Only an EmployeeDocument can be replaced from here (the old file is kept as an EmployeeDocumentVersion); letters and
onboarding / exit uploads get new versions through their own module. Rights: see employee_profile.Access.
"""

from __future__ import annotations

import hashlib
import mimetypes
import os
import secrets
from datetime import timedelta

from django.core.files.base import ContentFile
from django.db import transaction
from django.db.models import Count, F, Q
from django.utils import timezone

from .employee_profile import Access, Refusal, _iso, _refuse, record_change

CATEGORIES = (
    ("onboarding", "Onboarding"),
    ("employment", "Employment"),
    ("employee", "Employee documents"),
    ("exit", "Resignation & Exit"),
)
CATEGORY_LABELS = dict(CATEGORIES)
# EmployeeDocument categories outside "Employee documents"
EMPLOYEE_DOC_CATEGORY = {"offer_letter": "onboarding", "staff_letter": "employment", "resignation_letter": "exit"}

ALLOWED_EXTENSIONS = ("pdf", "jpg", "jpeg", "png", "webp", "docx")
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
SHARE_DEFAULT_DAYS = 7
SHARE_MAX_DAYS = 30
PUBLIC_BUDGET = (60, 60)  # shared-link opens per client address per minute


def _signature_ok(ext: str, head: bytes) -> bool:
    """The first bytes match the extension (a renamed file is refused)."""
    if ext == "pdf":
        return head.startswith(b"%PDF")
    if ext in ("jpg", "jpeg"):
        return head.startswith(b"\xff\xd8\xff")
    if ext == "png":
        return head.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == "webp":
        return head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    if ext == "docx":
        return head.startswith(b"PK\x03\x04")
    return False


def token_hash(token: str) -> str:
    return hashlib.sha256(str(token or "").encode("utf-8")).hexdigest()


def _hr_name(request) -> str:
    from .auth import get_hr_display_name

    return get_hr_display_name(request)


def _hr_user_id(request):
    value = (getattr(request, "jwt_user", None) or {}).get("hrUserId")
    return value if isinstance(value, int) else None


def _client_ip(request) -> str:
    from .hr_automation.portal import client_ip

    return client_ip(request)


# ───────────────────────────── items ─────────────────────────────


class Item:
    """One document as the profile lists it; `field` is the FieldFile it is served from (None for a generator)."""

    def __init__(self, **kw):
        self.key = kw["key"]
        self.source = kw["source"]
        self.source_id = kw.get("source_id")
        self.title = kw.get("title") or "Document"
        self.file_name = kw.get("file_name") or ""
        self.category = kw["category"]
        self.doc_type = kw.get("doc_type")
        self.doc_type_label = kw.get("doc_type_label")
        self.field = kw.get("field")
        self.uploaded_at = kw.get("uploaded_at")
        self.issued_at = kw.get("issued_at")
        self.by = kw.get("by") or None
        self.version = kw.get("version")
        self.status = kw.get("status") or "current"
        self.legacy_path = kw.get("legacy_path")
        self.salary_related = bool(kw.get("salary_related"))
        self.generated = bool(kw.get("generated"))
        self.replaceable = bool(kw.get("replaceable"))
        self.versions = kw.get("versions") or []  # older versions: [{version, key?, field, file_name, at, by}]
        self.note = kw.get("note")
        self.content_type = kw.get("content_type") or ""
        self.preview_url = kw.get("preview_url")
        self.download_url = kw.get("download_url")
        self.employee_id = kw["employee_id"]

    @property
    def stored(self) -> bool:
        return self.field is not None and bool(self.field)


def _employee_doc_items(emp) -> list[Item]:
    from .models import EmployeeDocument, EmployeeDocumentVersion

    labels = dict(EmployeeDocument.CATEGORY_CHOICES)
    docs = list(EmployeeDocument.objects.filter(employee=emp))
    old = {}
    for v in EmployeeDocumentVersion.objects.filter(employee=emp, doc_key__in=[f"emp-{d.id}" for d in docs]):
        old.setdefault(v.doc_key, []).append(v)
    out = []
    for d in docs:
        key = f"emp-{d.id}"
        versions = sorted(old.get(key, []), key=lambda v: v.version)
        out.append(
            Item(
                key=key,
                source="employee_document",
                source_id=d.id,
                employee_id=emp.id,
                title=labels.get(d.category, d.category),
                file_name=_matching(d.original_filename, d.file.name),
                category=EMPLOYEE_DOC_CATEGORY.get(d.category, "employee"),
                doc_type=d.category,
                doc_type_label=labels.get(d.category, d.category),
                field=d.file,
                uploaded_at=d.uploaded_at,
                by=d.uploaded_by,
                version=len(versions) + 1,
                legacy_path=f"employee-documents/{d.id}/file",
                replaceable=True,
                versions=[
                    {
                        "version": v.version,
                        "field": v.file,
                        "file_name": _matching(v.original_filename, v.file.name),
                        "at": v.uploaded_at,
                        "by": v.uploaded_by,
                        "replaced_at": v.replaced_at,
                        "replaced_by": v.replaced_by,
                    }
                    for v in versions
                ],
            )
        )
    return out


def _matching(original: str, stored: str) -> str:
    from .image_compress import matching_filename

    return matching_filename(original or "", stored or "") or original or os.path.basename(stored or "") or "document"


def _letter_category(letter) -> str:
    if letter.module == "onboarding":
        return "onboarding"
    if letter.module == "offboarding":
        return "exit"
    return "employment"


def _letter_path(letter) -> str:
    if letter.module == "onboarding" and letter.ref_type == "onboarding_candidate" and letter.ref_id:
        return f"onboarding/candidates/{letter.ref_id}/letters"
    if letter.module == "offboarding" and letter.ref_type == "resignation" and letter.ref_id:
        return f"offboarding/requests/{letter.ref_id}/letters/{letter.id}/pdf"
    return f"hr-automation/letters/{letter.id}/pdf"


def _letters(emp, candidate_ids, resignation_ids):
    from .models import IssuedLetter

    q = Q(employee=emp)
    if candidate_ids:
        q |= Q(module="onboarding", ref_type="onboarding_candidate", ref_id__in=candidate_ids)
    if resignation_ids:
        q |= Q(module="offboarding", ref_type="resignation", ref_id__in=resignation_ids)
    return list(IssuedLetter.objects.select_related("template").filter(q).order_by("issued_at", "id"))


def _letter_item(letter, emp, chain: list) -> Item:
    from .hr_automation.mail import letter_filename
    from .hr_automation.views import _uses_salary

    status = "revoked" if letter.revoked_at else ("superseded" if letter.superseded_by_id else "current")
    return Item(
        key=f"letter-{letter.id}",
        source="letter",
        source_id=letter.id,
        employee_id=emp.id,
        title=letter.title or (letter.template.name if letter.template_id else "Letter"),
        file_name=letter_filename(letter),
        category=_letter_category(letter),
        doc_type=letter.template.key if letter.template_id else None,
        doc_type_label=letter.template.name if letter.template_id else None,
        field=letter.pdf if letter.pdf else None,
        issued_at=letter.issued_at,
        by=letter.issued_by,
        version=len(chain) + 1,
        status=status,
        legacy_path=_letter_path(letter),
        salary_related=_uses_salary(letter.template),
        content_type="application/pdf",
        note=f"Ref {letter.ref_no}" + (f" - revoked: {letter.revoked_reason}" if letter.revoked_at else ""),
        versions=[
            {
                "version": i + 1,
                "key": f"letter-{old.id}",
                "field": old.pdf if old.pdf else None,
                "file_name": letter_filename(old),
                "at": old.issued_at,
                "by": old.issued_by,
            }
            for i, old in enumerate(chain)
        ],
    )


def _letter_items(emp, candidate_ids, resignation_ids, *, include_superseded=False) -> list[Item]:
    letters = _letters(emp, candidate_ids, resignation_ids)
    by_id = {letter.id: letter for letter in letters}
    previous: dict[int, list] = {}
    for letter in letters:
        if letter.superseded_by_id in by_id:
            previous.setdefault(letter.superseded_by_id, []).append(letter)

    def chain(letter) -> list:
        out, todo, seen = [], list(previous.get(letter.id, [])), {letter.id}
        while todo:
            older = todo.pop()
            if older.id in seen:
                continue
            seen.add(older.id)
            out.append(older)
            todo.extend(previous.get(older.id, []))
        return sorted(out, key=lambda x: (x.issued_at, x.id))

    items = []
    for letter in letters:
        superseded = letter.superseded_by_id is not None and letter.superseded_by_id in by_id
        if superseded and not include_superseded:
            continue
        items.append(_letter_item(letter, emp, chain(letter)))
    return items


def _onboarding_items(emp, candidates, *, include_superseded=False) -> list[Item]:
    """The candidate's uploads that the insert did NOT copy to EmployeeDocument (it copies the verified ones, the photo
    becomes the employee photo): those are listed under Employee documents already."""
    from .models import OnboardingDocument
    from .onboarding.constants import PHOTO_KEY

    if not candidates:
        return []
    inserted = {c.id for c in candidates if c.status == "inserted"}
    rows = list(
        OnboardingDocument.objects.filter(candidate__in=candidates)
        .exclude(file="")
        .order_by("doc_type", "version", "id")
    )
    olders: dict[tuple, list] = {}
    for d in rows:
        if d.superseded:
            olders.setdefault((d.candidate_id, d.doc_type), []).append(d)
    items = []
    for d in rows:
        if d.superseded and not include_superseded:
            continue
        copied = d.candidate_id in inserted and d.status == "verified" and d.doc_type != PHOTO_KEY and not d.superseded
        if copied and not include_superseded:
            continue
        chain = [o for o in olders.get((d.candidate_id, d.doc_type), []) if o.version < d.version]
        items.append(
            Item(
                key=f"onb-{d.id}",
                source="onboarding_document",
                source_id=d.id,
                employee_id=emp.id,
                title=d.label or d.doc_type,
                file_name=_matching(d.original_filename, d.file.name),
                category="onboarding",
                doc_type=d.doc_type,
                doc_type_label=d.label,
                field=d.file,
                uploaded_at=d.uploaded_at,
                by="Candidate (onboarding portal)",
                version=d.version,
                status="superseded" if d.superseded else d.status,
                legacy_path=f"onboarding/candidates/{d.candidate_id}/documents/{d.id}/file",
                content_type=d.content_type,
                note=d.remark or None,
                versions=[
                    {
                        "version": o.version,
                        "key": f"onb-{o.id}",
                        "field": o.file,
                        "file_name": _matching(o.original_filename, o.file.name),
                        "at": o.uploaded_at,
                        "by": "Candidate (onboarding portal)",
                    }
                    for o in sorted(chain, key=lambda x: x.version)
                ],
            )
        )
    return items


def _exit_items(emp, resignations) -> list[Item]:
    from .models import ExitClearanceTask

    items = []
    for r in resignations:
        if r.evidence:
            items.append(
                Item(
                    key=f"resignation-{r.id}",
                    source="resignation_evidence",
                    source_id=r.id,
                    employee_id=emp.id,
                    title="Resignation letter / evidence",
                    file_name=r.evidence_name or os.path.basename(r.evidence.name),
                    category="exit",
                    doc_type="resignation_evidence",
                    doc_type_label="Resignation evidence",
                    field=r.evidence,
                    uploaded_at=r.created_at,
                    by=r.registered_by or None,
                    version=1,
                    legacy_path=f"offboarding/requests/{r.id}/evidence",
                    note=r.ref_no,
                )
            )
    for t in ExitClearanceTask.objects.filter(resignation__in=resignations).exclude(file="").order_by("sort", "id"):
        items.append(
            Item(
                key=f"clearance-{t.id}",
                source="clearance_file",
                source_id=t.id,
                employee_id=emp.id,
                title=f"Clearance - {t.label}",
                file_name=t.file_name or os.path.basename(t.file.name),
                category="exit",
                doc_type=t.dept_key,
                doc_type_label=t.label,
                field=t.file,
                uploaded_at=t.decided_at or t.updated_at,
                by=t.decided_by_name or None,
                version=1,
                status=t.status,
                legacy_path=f"offboarding/requests/{t.resignation_id}/clearance/{t.id}/file",
            )
        )
    return items


def _generated_items(emp) -> list[Item]:
    """The two on-demand letters the old profile page offered (company_documents_views.py): made from the current record
    each time, never stored - no versions, no share link."""
    base = f"/api/employees/{emp.id}"
    return [
        Item(
            key="generated-offer",
            source="generated",
            employee_id=emp.id,
            title="Offer letter (generated)",
            file_name=f"Offer_Letter_{emp.employee_code}.pdf",
            category="onboarding",
            doc_type="offer_letter",
            doc_type_label="Offer letter",
            generated=True,
            content_type="application/pdf",
            legacy_path=f"employees/{emp.id}/offer-letter/pdf",
            preview_url=f"{base}/offer-letter/pdf?preview=1",
            download_url=f"{base}/offer-letter/pdf",
            note="Generated from the current designation, department and salary when opened.",
        ),
        Item(
            key="generated-experience",
            source="generated",
            employee_id=emp.id,
            title="Experience letter (generated)",
            file_name=f"Experience_Letter_{emp.employee_code}.pdf",
            category="exit",
            doc_type="experience_letter",
            doc_type_label="Experience letter",
            generated=True,
            content_type="application/pdf",
            legacy_path=f"employees/{emp.id}/experience-letter/pdf",
            preview_url=f"{base}/experience-letter/pdf?preview=1",
            download_url=f"{base}/experience-letter/pdf",
            note="Generated when opened; add ?lastWorkingDate=YYYY-MM-DD for the last working day.",
        ),
    ]


def _context(emp):
    from .models import OnboardingCandidate, ResignationRequest

    candidates = list(OnboardingCandidate.objects.filter(employee=emp))
    resignations = list(ResignationRequest.objects.filter(employee=emp))
    return candidates, resignations


def collect(emp, *, include_superseded: bool = False) -> list[Item]:
    candidates, resignations = _context(emp)
    items = _employee_doc_items(emp)
    items += _letter_items(
        emp, [c.id for c in candidates], [r.id for r in resignations], include_superseded=include_superseded
    )
    items += _onboarding_items(emp, candidates, include_superseded=include_superseded)
    items += _exit_items(emp, resignations)
    items += _generated_items(emp)
    return items


def resolve(emp, key: str) -> Item | None:
    """Any document key of this employee, superseded letters / onboarding uploads included (their versions)."""
    key = str(key or "")
    for item in collect(emp, include_superseded=key.startswith(("letter-", "onb-"))):
        if item.key == key:
            return item
    return None


def visible(item: Item, access: Access) -> bool:
    if not access.item_visible(item.legacy_path):
        return False
    if item.salary_related and not access.salary_visible():
        return False
    return True


# ───────────────────────────── JSON ─────────────────────────────


def _blob_info(names) -> dict:
    from .models import FileBlob

    names = [n for n in names if n]
    if not names:
        return {}
    return {
        name: (size, content_type)
        for name, size, content_type in FileBlob.objects.filter(name__in=names).values_list(
            "name", "size", "content_type"
        )
    }


def _counts(emp) -> tuple[dict, dict]:
    from .models import DocumentAccessLog, DocumentShareLink

    events = dict(
        DocumentAccessLog.objects.filter(employee=emp)
        .values("doc_key")
        .annotate(n=Count("id"))
        .values_list("doc_key", "n")
    )
    now = timezone.now()
    active = dict(
        DocumentShareLink.objects.filter(employee=emp, revoked_at__isnull=True, expires_at__gt=now)
        .values("doc_key")
        .annotate(n=Count("id"))
        .values_list("doc_key", "n")
    )
    return events, active


def file_url(emp_id: int, key: str, *, download: bool = False, version: int | None = None) -> str:
    url = f"/api/employees/{emp_id}/documents/{key}/file"
    params = []
    if download:
        params.append("download=1")
    if version is not None:
        params.append(f"version={version}")
    return url + ("?" + "&".join(params) if params else "")


def item_json(item: Item, access: Access, blobs: dict, events: dict, active: dict) -> dict:
    name = item.field.name if item.stored else None
    size, blob_type = blobs.get(name, (None, None)) if name else (None, None)
    file_type = item.content_type or blob_type or (mimetypes.guess_type(item.file_name)[0] if item.file_name else None)
    can_edit = access.documents_edit(item.employee_id)
    shareable = item.stored and not item.generated and item.status not in ("revoked",)
    return {
        "key": item.key,
        "source": item.source,
        "sourceId": item.source_id,
        "title": item.title,
        "fileName": item.file_name,
        "category": item.category,
        "categoryLabel": CATEGORY_LABELS[item.category],
        "docType": item.doc_type,
        "docTypeLabel": item.doc_type_label,
        "fileType": file_type,
        "extension": os.path.splitext(item.file_name or "")[1].lstrip(".").lower() or None,
        "size": size,
        "uploadedAt": _iso(item.uploaded_at),
        "issuedAt": _iso(item.issued_at),
        "date": _iso(item.issued_at or item.uploaded_at),
        "by": item.by,
        "version": item.version,
        "status": item.status,
        "generated": item.generated,
        "salaryRelated": item.salary_related,
        "note": item.note,
        "previewUrl": item.preview_url or (file_url(item.employee_id, item.key) if item.stored else None),
        "downloadUrl": item.download_url
        or (file_url(item.employee_id, item.key, download=True) if item.stored else None),
        "canReplace": bool(item.replaceable and can_edit),
        "canShare": bool(shareable and can_edit),
        "historyCount": len(item.versions) + events.get(item.key, 0),
        "activeShares": active.get(item.key, 0),
    }


def upload_categories() -> list[dict]:
    from .models import EmployeeDocument

    return [{"value": v, "label": label} for v, label in EmployeeDocument.CATEGORY_CHOICES]


def documents_json(request, emp) -> dict:
    access = Access(request)
    if not access.documents_view():
        _refuse("You can't view this employee's documents.", 403, code="documents_hidden")
    items = collect(emp)
    shown = [i for i in items if visible(i, access)]
    blobs = _blob_info([i.field.name for i in shown if i.stored])
    events, active = _counts(emp)
    rows = [item_json(i, access, blobs, events, active) for i in shown]
    rows.sort(key=lambda r: r["date"] or "", reverse=True)
    categories = [
        {"key": key, "label": label, "count": len(group), "items": group}
        for key, label in CATEGORIES
        for group in [[r for r in rows if r["category"] == key]]
    ]
    can_edit = access.documents_edit(emp.id)
    return {
        "employeeId": emp.id,
        "categories": categories,
        "total": len(rows),
        "hiddenCount": len(items) - len(shown),
        "permissions": {"canView": True, "canUpload": can_edit, "canShare": can_edit},
        "uploadCategories": upload_categories(),
        "limits": {"maxBytes": MAX_UPLOAD_BYTES, "extensions": list(ALLOWED_EXTENSIONS)},
        "shareDays": {"default": SHARE_DEFAULT_DAYS, "min": 1, "max": SHARE_MAX_DAYS},
    }


# ───────────────────────────── log ─────────────────────────────


def log_access(request, emp, key: str, action: str, *, share=None, actor_type="hr", detail: str = "") -> None:
    from .models import DocumentAccessLog

    try:
        DocumentAccessLog.objects.create(
            employee=emp,
            doc_key=key,
            action=action,
            share=share,
            actor_type=actor_type,
            actor_name=_hr_name(request) if actor_type == "hr" else "Shared link",
            hr_user_id=_hr_user_id(request) if actor_type == "hr" else None,
            ip=_client_ip(request),
            user_agent=(request.META.get("HTTP_USER_AGENT") or "")[:300],
            detail=detail[:500],
        )
    except Exception:  # the log never fails a download
        pass


def _audit(request, emp, label: str, text: str, *, action: str = "update") -> None:
    record_change(
        request, emp, "documents", [{"field": "document", "label": label, "old": None, "new": text}], action=action
    )


# ───────────────────────────── files ─────────────────────────────


def opened(item: Item, version: int | None = None):
    """(FieldFile, file name) of the item, or of one of its older versions."""
    if version is None or version == item.version:
        return (item.field, item.file_name) if item.stored else (None, None)
    for v in item.versions:
        if v["version"] == version and v.get("field"):
            return v["field"], v["file_name"]
    return None, None


def file_response(field, file_name: str, *, download: bool, content_type: str | None = None):
    from django.http import FileResponse

    response = FileResponse(
        field.open("rb"),
        as_attachment=download,
        filename=file_name or os.path.basename(field.name),
        content_type=content_type or mimetypes.guess_type(file_name or field.name)[0] or "application/octet-stream",
    )
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


def serve(request, emp, key: str, *, download: bool, version: int | None):
    access = Access(request)
    item = resolve(emp, key)
    if item is None or not visible(item, access):
        _refuse("Document not found.", 404, code="not_found")
    if item.generated:
        _refuse("This letter is generated on demand: open its own link.", 400, code="generated")
    field, name = opened(item, version)
    if field is None:
        _refuse("This version has no file.", 404, code="not_found")
    current = version is None or version == item.version
    try:
        response = file_response(
            field, name, download=download, content_type=(item.content_type or None) if current else None
        )
    except (FileNotFoundError, OSError):
        _refuse("The stored file is missing.", 404, code="file_missing")
    log_access(request, emp, key, "download" if download else "view", detail=f"version {version or item.version}")
    return response


# ───────────────────────────── upload / replace ─────────────────────────────


def _checked_file(upload) -> tuple[bytes, str]:
    if upload is None:
        _refuse("No file uploaded. Send it as multipart/form-data with key 'file'.", code="no_file")
    name = os.path.basename(str(upload.name or "document"))[:200]
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in ALLOWED_EXTENSIONS:
        _refuse(
            f"Unsupported file type '.{ext}' - PDF, JPG, PNG, WEBP or DOCX only.",
            code="file_type",
            allowed=list(ALLOWED_EXTENSIONS),
        )
    if upload.size > MAX_UPLOAD_BYTES:
        _refuse(f"File is too large ({upload.size / 1024 / 1024:.1f}MB) - the limit is 10MB.", code="file_size")
    content = upload.read()
    if not content:
        _refuse("The file is empty.", code="file_empty")
    if not _signature_ok(ext, content[:16]):
        _refuse(f"The file is not really a .{ext} file.", code="file_type")
    return content, name


def upload(request, emp) -> dict:
    from .models import EmployeeDocument

    access = Access(request)
    if not access.documents_edit(emp.id):
        _refuse("You can't upload documents for this employee.", 403, code="documents_not_editable")
    content, name = _checked_file(request.FILES.get("file"))
    valid = {v for v, _ in EmployeeDocument.CATEGORY_CHOICES}
    # (docType: the same field under the name the profile page sends)
    category = str(request.data.get("category") or request.data.get("docType") or "").strip()
    if not category:
        category = (
            EmployeeDocument.CATEGORY_PRODUCTION_DOCS
            if emp.employment_type == "production"
            else EmployeeDocument.CATEGORY_STAFF_LETTER
        )
    if category not in valid:
        _refuse("Invalid 'category'.", code="category", categories=sorted(valid))
    with transaction.atomic():
        doc = EmployeeDocument(employee=emp, category=category, original_filename=name, uploaded_by=_hr_name(request))
        doc.file.save(name, ContentFile(content), save=False)
        doc.save()
        key = f"emp-{doc.id}"
        log_access(request, emp, key, "upload", detail=name)
        _audit(request, emp, "Document uploaded", f"{doc.get_category_display()}: {name}", action="create")
    return _one(request, emp, key)


def replace(request, emp, key: str) -> dict:
    from .models import EmployeeDocument, EmployeeDocumentVersion

    access = Access(request)
    if not access.documents_edit(emp.id):
        _refuse("You can't replace documents for this employee.", 403, code="documents_not_editable")
    item = resolve(emp, key)
    if item is None or not visible(item, access):
        _refuse("Document not found.", 404, code="not_found")
    if not item.replaceable:
        _refuse(
            "This document is kept by its own module (a company letter or an onboarding / exit upload): issue a new "
            "version there.",
            409,
            code="not_replaceable",
        )
    content, name = _checked_file(request.FILES.get("file"))
    with transaction.atomic():
        doc = EmployeeDocument.objects.select_for_update().filter(pk=item.source_id, employee=emp).first()
        if doc is None:
            _refuse("Document not found.", 404, code="not_found")
        number = EmployeeDocumentVersion.objects.filter(doc_key=key).count() + 1
        old = EmployeeDocumentVersion(
            employee=emp,
            document=doc,
            doc_key=key,
            version=number,
            original_filename=doc.original_filename,
            uploaded_by=doc.uploaded_by or "",
            uploaded_at=doc.uploaded_at,
            replaced_by=_hr_name(request),
        )
        old.file.name = doc.file.name  # the same stored file: nothing is copied
        old.save()
        doc.file.save(name, ContentFile(content), save=False)
        doc.original_filename = name
        doc.uploaded_by = _hr_name(request)
        doc.save()
        EmployeeDocument.objects.filter(pk=doc.pk).update(uploaded_at=timezone.now())
        note = str(request.data.get("note") or "").strip()[:300]
        log_access(
            request, emp, key, "replace", detail=f"version {number + 1}: {name}" + (f" - {note}" if note else "")
        )
        _audit(request, emp, "Document replaced", f"{doc.get_category_display()}: {name} (version {number + 1})")
    return _one(request, emp, key)


def _one(request, emp, key: str) -> dict:
    access = Access(request)
    item = resolve(emp, key)
    blobs = _blob_info([item.field.name] if item.stored else [])
    events, active = _counts(emp)
    return item_json(item, access, blobs, events, active)


# ───────────────────────────── history ─────────────────────────────


def _share_json(link, now=None) -> dict:
    now = now or timezone.now()
    status = "revoked" if link.revoked_at else ("expired" if link.expires_at <= now else "active")
    return {
        "id": link.id,
        "status": status,
        "days": link.days,
        "createdBy": link.created_by or None,
        "createdAt": _iso(link.created_at),
        "expiresAt": _iso(link.expires_at),
        "revokedAt": _iso(link.revoked_at),
        "revokedBy": link.revoked_by or None,
        "openCount": link.open_count,
        "lastOpenedAt": _iso(link.last_opened_at),
    }


def history_json(request, emp, key: str) -> dict:
    from .models import DocumentAccessLog, DocumentShareLink

    access = Access(request)
    item = resolve(emp, key)
    if item is None or not visible(item, access):
        _refuse("Document not found.", 404, code="not_found")
    blobs = _blob_info(
        [v["field"].name for v in item.versions if v.get("field")] + ([item.field.name] if item.stored else [])
    )
    versions = []
    for v in item.versions:
        name = v["field"].name if v.get("field") else None
        versions.append(
            {
                "version": v["version"],
                "current": False,
                "key": v.get("key") or item.key,
                "fileName": v["file_name"],
                "size": blobs.get(name, (None, None))[0] if name else None,
                "uploadedAt": _iso(v.get("at")),
                "by": v.get("by"),
                "replacedAt": _iso(v.get("replaced_at")),
                "replacedBy": v.get("replaced_by"),
                "fileUrl": (
                    file_url(emp.id, v["key"]) if v.get("key") else file_url(emp.id, item.key, version=v["version"])
                )
                if name
                else None,
            }
        )
    if not item.generated:
        versions.append(
            {
                "version": item.version,
                "current": True,
                "key": item.key,
                "fileName": item.file_name,
                "size": blobs.get(item.field.name, (None, None))[0] if item.stored else None,
                "uploadedAt": _iso(item.uploaded_at or item.issued_at),
                "by": item.by,
                "replacedAt": None,
                "replacedBy": None,
                "fileUrl": file_url(emp.id, item.key) if item.stored else None,
            }
        )
    versions.sort(key=lambda v: v["version"] or 0, reverse=True)
    events = [
        {
            "id": e.id,
            "action": e.action,
            "by": e.actor_name or None,
            "actorType": e.actor_type,
            "at": _iso(e.created_at),
            "ip": e.ip or None,
            "detail": e.detail or None,
            "shareId": e.share_id,
        }
        for e in DocumentAccessLog.objects.filter(employee=emp, doc_key=key).order_by("-created_at", "-id")[:200]
    ]
    now = timezone.now()
    shares = [_share_json(s, now) for s in DocumentShareLink.objects.filter(employee=emp, doc_key=key)]
    return {
        "key": item.key,
        "title": item.title,
        "fileName": item.file_name,
        "versions": versions,
        "views": [e for e in events if e["action"] in ("view", "download", "shared_open")],
        "shares": shares,
        "events": events,
    }


# ───────────────────────────── share links ─────────────────────────────


def _days(raw) -> int:
    if raw in (None, ""):
        return SHARE_DEFAULT_DAYS
    try:
        days = int(str(raw).strip())
    except (TypeError, ValueError):
        _refuse(f"Choose 1 to {SHARE_MAX_DAYS} days.", code="days")
    if not 1 <= days <= SHARE_MAX_DAYS:
        _refuse(f"Choose 1 to {SHARE_MAX_DAYS} days.", code="days")
    return days


def _origin(request) -> str:
    from django.conf import settings
    from django.core.exceptions import DisallowedHost

    try:
        return request.build_absolute_uri("/").rstrip("/")
    except (DisallowedHost, KeyError):
        return (getattr(settings, "BACKEND_PUBLIC_URL", "") or "").rstrip("/")


def create_share(request, emp, key: str, body) -> dict:
    from .models import DocumentShareLink

    access = Access(request)
    if not access.documents_edit(emp.id):
        _refuse("You can't share this employee's documents.", 403, code="documents_not_editable")
    item = resolve(emp, key)
    if item is None or not visible(item, access):
        _refuse("Document not found.", 404, code="not_found")
    if item.generated or not item.stored:
        _refuse("Only a stored document can be shared.", 409, code="not_shareable")
    if item.status == "revoked":
        _refuse("A revoked letter cannot be shared.", 409, code="not_shareable")
    days = _days((body or {}).get("days") if hasattr(body, "get") else None)
    token = secrets.token_urlsafe(32)
    with transaction.atomic():
        link = DocumentShareLink.objects.create(
            employee=emp,
            doc_key=key,
            title=item.file_name or item.title,
            token_hash=token_hash(token),
            days=days,
            created_by=_hr_name(request),
            hr_user_id=_hr_user_id(request),
            expires_at=timezone.now() + timedelta(days=days),
        )
        log_access(request, emp, key, "share", share=link, detail=f"{days} day(s)")
        _audit(request, emp, "Share link created", f"{item.title}: {item.file_name} for {days} day(s)", action="create")
    return {**_share_json(link), "url": f"{_origin(request)}/api/shared-docs/{token}", "key": key}


def revoke_share(request, emp, share_id: int, key: str | None = None) -> dict:
    from .models import DocumentShareLink

    access = Access(request)
    if not access.documents_edit(emp.id):
        _refuse("You can't revoke share links for this employee.", 403, code="documents_not_editable")
    qs = DocumentShareLink.objects.filter(pk=share_id, employee=emp)
    if key:
        qs = qs.filter(doc_key=key)
    with transaction.atomic():
        link = qs.select_for_update().first()
        if link is None:
            _refuse("Share link not found.", 404, code="not_found")
        if link.revoked_at is None:
            link.revoked_at = timezone.now()
            link.revoked_by = _hr_name(request)
            link.save(update_fields=["revoked_at", "revoked_by"])
            log_access(request, emp, link.doc_key, "share_revoked", share=link)
            _audit(request, emp, "Share link revoked", f"{link.title} (link #{link.id})")
    return _share_json(link)


def _throttled(request) -> bool:
    from django.core.cache import cache

    limit, window = PUBLIC_BUDGET
    key = f"shared-docs:{_client_ip(request)}"
    if cache.add(key, 1, timeout=window):
        return False
    try:
        return cache.incr(key) > limit
    except ValueError:
        cache.add(key, 1, timeout=window)
        return False


def open_shared(request, token: str):
    """The public side of a share link: the file, or 404 (unknown) / 410 (expired, revoked, gone) / 429."""
    from .models import DocumentShareLink

    if _throttled(request):
        raise Refusal(429, {"error": "Too many requests. Please wait a minute and try again.", "retryAfterSeconds": 60})
    link = DocumentShareLink.objects.select_related("employee").filter(token_hash=token_hash(token)).first()
    if link is None:
        _refuse("This link is not valid.", 404, code="not_found")
    now = timezone.now()
    if link.revoked_at or link.expires_at <= now:
        reason = "revoked" if link.revoked_at else "expired"
        log_access(
            request, link.employee, link.doc_key, "shared_refused", share=link, actor_type="public", detail=reason
        )
        _refuse("This link has expired.", 410, code="revoked" if link.revoked_at else "expired")
    item = resolve(link.employee, link.doc_key)
    if item is None or not item.stored or item.status == "revoked":
        log_access(
            request, link.employee, link.doc_key, "shared_refused", share=link, actor_type="public", detail="gone"
        )
        _refuse("This document is no longer available.", 410, code="gone")
    try:
        download = request.GET.get("download") in ("1", "true")
        response = file_response(item.field, item.file_name, download=download, content_type=item.content_type or None)
    except (FileNotFoundError, OSError):
        _refuse("This document is no longer available.", 410, code="gone")
    response["X-Robots-Tag"] = "noindex, nofollow"
    response["Referrer-Policy"] = "no-referrer"
    DocumentShareLink.objects.filter(pk=link.pk).update(open_count=F("open_count") + 1, last_opened_at=now)
    log_access(request, link.employee, link.doc_key, "shared_open", share=link, actor_type="public")
    return response
