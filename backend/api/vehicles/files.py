"""The module's files: vehicle and driver photos, service invoices. Stored through the default storage (HybridFileStorage:
Postgres FileBlob rows), never served from MEDIA_URL.

Photos are compressed like every face in the HRMS (image_compress PHOTO profile: 800 px, JPEG) before they are stored, and
reach the portal as a signed link an <img> can load without a login token, the same way employee photos do
(employee_photo.py): /api/vehicles/<id>/photo?v=<digest>&s=<signature>. v is the first 16 hex characters of the md5 of the
stored file's name (a new photo is a new name, so a new link, and the old link stops working); s is an HMAC of the kind,
the id and v under SECRET_KEY. Without v and s the endpoint needs an HR token (and the vehicle in the login's unit).
Invoices are served to an HR token only (the page fetches them with its token).
"""

from __future__ import annotations

import hashlib
import hmac
import os

from django.conf import settings
from django.core.exceptions import DisallowedHost
from django.core.files.base import ContentFile
from django.http import FileResponse, HttpResponse

from ..image_compress import PHOTO, compress_bytes, matching_filename, sniff, with_extension
from ..request_context import current_request
from . import constants as C
from .records import VehicleError

DIGEST_LENGTH = 16
SIGNATURE_LENGTH = 32
LINK_CACHE_CONTROL = "private, max-age=31536000, immutable"

_MIME = {
    "pdf": "application/pdf",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
}


def _extension(name: str) -> str:
    return name.rsplit(".", 1)[-1].lower() if "." in (name or "") else ""


def read_upload(upload, allowed: tuple[str, ...], label: str) -> tuple[bytes, str]:
    """(bytes, original name) of an uploaded file after the type and size checks."""
    name = os.path.basename(getattr(upload, "name", "") or "file")
    ext = _extension(name)
    if ext not in allowed:
        kinds = ", ".join(x.upper() for x in allowed if x != "jpeg")
        raise VehicleError(f"{label}: '.{ext or '?'}' files are not accepted - only {kinds}.", "invalid_file")
    size = getattr(upload, "size", None)
    if size is not None and size > C.MAX_UPLOAD_BYTES:
        raise VehicleError(f"{label} is too large ({size / 1024 / 1024:.1f} MB) - the limit is 10 MB.", "invalid_file")
    data = upload.read()
    if len(data) > C.MAX_UPLOAD_BYTES:
        raise VehicleError(f"{label} is too large - the limit is 10 MB.", "invalid_file")
    if not data:
        raise VehicleError(f"{label} is empty.", "invalid_file")
    if ext != "pdf" and sniff(data) is None:
        raise VehicleError(f"{label} is not a picture this system can read.", "invalid_file")
    if ext == "pdf" and not data.startswith(b"%PDF"):
        raise VehicleError(f"{label} is not a PDF file.", "invalid_file")
    return data, name


def save_photo(instance, upload, label: str = "Photo") -> None:
    """Store an uploaded photo on instance.photo (compressed to the PHOTO profile), unsaved."""
    data, name = read_upload(upload, C.PHOTO_EXTENSIONS, label)
    result = compress_bytes(data, PHOTO)
    stored_name = with_extension(name, result.mime) if result.changed else name
    if instance.photo:
        instance.photo.delete(save=False)
    instance.photo.save(stored_name, ContentFile(result.data), save=False)
    instance.photo_name = matching_filename(name, instance.photo.name)


def remove_photo(instance) -> None:
    if instance.photo:
        instance.photo.delete(save=False)
    instance.photo = ""
    instance.photo_name = ""


def save_invoice(record, upload) -> None:
    data, name = read_upload(upload, C.INVOICE_EXTENSIONS, "Invoice")
    if record.invoice:
        record.invoice.delete(save=False)
    record.invoice.save(name, ContentFile(data), save=False)
    record.invoice_name = matching_filename(name, record.invoice.name)
    record.invoice_content_type = _MIME.get(_extension(record.invoice.name), "application/octet-stream")


# ─────────────────────────── signed photo links ───────────────────────────


def _digest(stored_name: str) -> str:
    return hashlib.md5(stored_name.encode("utf-8"), usedforsecurity=False).hexdigest()[:DIGEST_LENGTH]


def _signature(kind: str, pk, digest: str) -> str:
    message = f"vehicle-module-{kind}-photo:{pk}:{digest}".encode()
    return hmac.new(settings.SECRET_KEY.encode(), message, hashlib.sha256).hexdigest()[:SIGNATURE_LENGTH]


def _origin() -> str:
    request = current_request()
    if request is not None:
        try:
            return request.build_absolute_uri("/").rstrip("/")
        except (DisallowedHost, KeyError):
            pass
    return (getattr(settings, "BACKEND_PUBLIC_URL", "") or "").rstrip("/")


def photo_url(kind: str, instance) -> str | None:
    """The signed link of a vehicle's ("vehicle") or a driver's ("driver") photo, or None when there is none."""
    if not instance or not instance.photo:
        return None
    digest = _digest(instance.photo.name)
    path = "vehicles" if kind == "vehicle" else "vehicles/drivers"
    return f"{_origin()}/api/{path}/{instance.pk}/photo?v={digest}&s={_signature(kind, instance.pk, digest)}"


def link_is_valid(kind: str, instance, version, signature) -> bool:
    if not instance or not instance.photo:
        return False
    if not (isinstance(version, str) and isinstance(signature, str) and signature.isascii()):
        return False
    if _digest(instance.photo.name) != version:
        return False
    return hmac.compare_digest(_signature(kind, instance.pk, version), signature)


def photo_response(instance, cache_control: str) -> HttpResponse:
    with instance.photo.open("rb") as f:
        data = f.read()
    response = HttpResponse(data, content_type=sniff(data) or "application/octet-stream")
    response["Cache-Control"] = cache_control
    return response


def invoice_response(record, download: bool) -> FileResponse:
    response = FileResponse(
        record.invoice.open("rb"),
        as_attachment=download,
        filename=record.invoice_name or os.path.basename(record.invoice.name),
        content_type=record.invoice_content_type or "application/octet-stream",
    )
    response["Cache-Control"] = "private, no-store"
    return response
