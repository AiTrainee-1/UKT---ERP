"""Files sent on a form: checked (PDF / JPG / PNG / WEBP, at most 5 MB, checked by content too), stored through the
default storage (Postgres FileBlob rows, never served from MEDIA_URL; pictures compressed by the storage on save), and
shown to HR through a signed short link (/api/forms/files/<value id>?exp=&sig=, valid LINK_SECONDS) or with an HR token.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import time

from django.conf import settings
from django.core.files.base import ContentFile

from ..image_compress import sniff
from .common import FormsError

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_TOTAL_BYTES = 25 * 1024 * 1024
DEFAULT_TYPES = ("pdf", "jpg", "jpeg", "png", "webp")
IMAGE_TYPES = ("jpg", "jpeg", "png", "webp")
LINK_SECONDS = 15 * 60
_MIME = {"pdf": "application/pdf", "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp"}
_SNIFFED_EXT = {"image/jpeg": ("jpg", "jpeg"), "image/png": ("png",), "image/webp": ("webp",)}


def _extension(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in (name or "") else ""


def read_upload(upload, accept=None, label: str = "File") -> tuple[bytes, str, str]:
    """(bytes, original name, content type) after the type and size checks, else FormsError (code invalid_file)."""
    allowed = tuple(accept or DEFAULT_TYPES)
    name = os.path.basename(getattr(upload, "name", "") or "file")[:150]
    ext = _extension(name)
    if ext not in allowed:
        kinds = ", ".join(sorted({x.upper() for x in allowed if x != "jpeg"}))
        raise FormsError(f"{label}: only {kinds} files are accepted.", "invalid_file")
    size = getattr(upload, "size", None)
    if size is not None and size > MAX_FILE_BYTES:
        raise FormsError(f"{label} is too large ({size / 1024 / 1024:.1f} MB): the limit is 5 MB.", "invalid_file")
    data = upload.read()
    if len(data) > MAX_FILE_BYTES:
        raise FormsError(f"{label} is too large: the limit is 5 MB.", "invalid_file")
    if not data:
        raise FormsError(f"{label} is empty.", "invalid_file")
    if ext == "pdf":
        if not data.startswith(b"%PDF"):
            raise FormsError(f"{label} is not a PDF file.", "invalid_file")
    elif ext not in _SNIFFED_EXT.get(sniff(data) or "", ()):
        raise FormsError(f"{label} is not a {ext.upper()} picture.", "invalid_file")
    return data, name, _MIME[ext]


def store(value_row, data: bytes, name: str, content_type: str) -> None:
    """Put the file on a FormSubmissionValue (unsaved row fields: file, file_name, file_content_type, file_size)."""
    value_row.file.save(name, ContentFile(data), save=False)
    value_row.file_name = name
    value_row.file_content_type = content_type
    value_row.file_size = len(data)


def data_url(value_row) -> str:
    """The stored picture as a data: URL (an uploaded photo applied to the profile)."""
    with value_row.file.open("rb") as f:
        raw = f.read()
    mime = sniff(raw) or value_row.file_content_type or "image/jpeg"
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


# ─────────────────────────── the signed link ───────────────────────────


def _signature(value_id: int, expires: int) -> str:
    key = str(settings.SECRET_KEY or "forms").encode("utf-8")
    return hmac.new(key, f"forms-file:{value_id}:{expires}".encode(), hashlib.sha256).hexdigest()[:40]


def signed_path(value_id: int, seconds: int = LINK_SECONDS) -> str:
    expires = int(time.time()) + seconds
    return f"/api/forms/files/{value_id}?exp={expires}&sig={_signature(value_id, expires)}"


def signed_url(value_id: int) -> str:
    from ..employee_photo import _api_origin

    return f"{_api_origin()}{signed_path(value_id)}"


def signature_ok(value_id: int, exp, sig) -> bool:
    try:
        expires = int(exp)
    except (TypeError, ValueError):
        return False
    if expires < int(time.time()):
        return False
    return hmac.compare_digest(_signature(value_id, expires), str(sig or ""))
