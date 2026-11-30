"""/api/portal/onboarding/<token>/... - the candidate's onboarding portal (public: the e-mailed expiring link plus, when
Settings -> Onboarding asks for it (default), the session of the one-time code: header X-Portal-Session from
POST /api/portal/onboarding/<token>/verify). Every answer is Cache-Control: no-store, noindex, no referrer
(hr_automation.views._public); a per-address-and-link request budget applies (portal.throttle "data" / "upload").
"""

from __future__ import annotations

from django.http import FileResponse
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from ..hr_automation import portal
from ..hr_automation.mail import letter_filename
from ..hr_automation.views import _public
from ..image_compress import matching_filename
from . import constants as C
from . import portal_service


def _open(request: Request, token: str, bucket: str = "data"):
    portal.throttle(request, token, bucket)
    link = portal.link_for(token, C.PORTAL_PURPOSE)
    if portal.otp_required(C.PORTAL_PURPOSE):
        portal.session_for(request, link)
    return portal_service.candidate_for(link)


def _data(request: Request):
    return request.data if hasattr(request.data, "get") else {}


def _state(c, **extra) -> Response:
    c.refresh_from_db()
    return Response({**portal_service.state(c), **extra})


@api_view(["GET"])
@_public
def state_view(request: Request, token: str) -> Response:
    c = _open(request, token)
    portal_service.touch_opened(c)
    return _state(c)


@api_view(["PUT"])
@_public
def section_view(request: Request, token: str, key: str) -> Response:
    c = _open(request, token)
    saved = portal_service.save_section(c, key, _data(request))
    return _state(c, **saved)


@api_view(["POST", "DELETE"])
@parser_classes([MultiPartParser, FormParser, JSONParser])
@_public
def document_view(request: Request, token: str, key: str) -> Response:
    if request.method == "DELETE":
        c = _open(request, token)
        saved = portal_service.delete_document(c, key)
    else:
        c = _open(request, token, "upload")
        saved = portal_service.upload_document(c, key, request.FILES.get("file"))
    return _state(c, **saved)


@api_view(["GET"])
@_public
def document_file_view(request: Request, token: str, key: str):
    c = _open(request, token)
    doc = portal_service.document_file(c, key)
    return FileResponse(
        doc.file.open("rb"),
        as_attachment=False,
        filename=matching_filename(doc.original_filename, doc.file.name) or doc.label,
        content_type=doc.content_type or "application/octet-stream",
    )


@api_view(["POST"])
@_public
def submit_view(request: Request, token: str) -> Response:
    c = _open(request, token)
    c = portal_service.submit(c)
    return _state(c)


@api_view(["GET"])
@_public
def letter_pdf_view(request: Request, token: str, letter_id: int):
    c = _open(request, token)
    letter = portal_service.letter_for(c, letter_id)
    return FileResponse(
        letter.pdf.open("rb"),
        as_attachment=request.query_params.get("download") in ("1", "true"),
        filename=letter_filename(letter),
        content_type="application/pdf",
    )


@api_view(["POST"])
@_public
def letter_ack_view(request: Request, token: str, letter_id: int) -> Response:
    c = _open(request, token)
    c = portal_service.acknowledge(c, letter_id, _data(request), portal.client_ip(request))
    return _state(c)


@api_view(["PUT"])
@_public
def language_view(request: Request, token: str) -> Response:
    c = _open(request, token)
    c = portal_service.set_language(c, _data(request))
    return _state(c)
