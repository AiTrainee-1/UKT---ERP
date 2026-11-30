"""The public sides of Staff Offboarding (no login: the e-mailed expiring link plus the session of the one-time code,
header X-Portal-Session from POST /api/portal/<purpose>/<token>/verify). Every answer is Cache-Control: no-store,
noindex, no referrer (hr_automation.views._public); a per-address-and-link request budget applies.

    /api/portal/offboarding/<token>/...        the employee's exit portal (works after the separation)
    /api/portal/exit-clearance/<token>/...     a department's clearance (also /api/portal/exit_clearance/...)
    /api/portal/settlement-review/<token>/...  an external settlement reviewer (also /api/portal/settlement_review/...)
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
from . import constants as C
from . import portal_service


def _data(request: Request):
    return request.data if hasattr(request.data, "get") else {}


def _link(request: Request, token: str, purpose: str, bucket: str = "data"):
    portal.throttle(request, token, bucket)
    link = portal.link_for(token, purpose)
    portal.session_for(request, link)  # the code is always asked (no setting turns it off for these portals)
    return link


def _open(request: Request, token: str, bucket: str = "data"):
    return portal_service.resignation_for(_link(request, token, C.PORTAL_PURPOSE, bucket))


def _state(r, **extra) -> Response:
    r.refresh_from_db()
    return Response({**portal_service.state(r), **extra})


# ─────────────────────────── the employee's exit portal ───────────────────────────


@api_view(["GET"])
@_public
def state_view(request: Request, token: str) -> Response:
    return _state(_open(request, token))


@api_view(["PUT", "POST"])
@_public
def handover_view(request: Request, token: str) -> Response:
    r = _open(request, token)
    portal_service.save_handover(r, _data(request))
    return _state(r)


@api_view(["POST"])
@_public
def interview_view(request: Request, token: str) -> Response:
    r = _open(request, token)
    portal_service.submit_interview(r, _data(request))
    return _state(r)


@api_view(["PUT", "POST"])
@_public
def contact_view(request: Request, token: str) -> Response:
    bucket = "otp" if "personalEmail" in _data(request) else "data"
    r = _open(request, token, bucket)
    result = portal_service.save_contact(r, _data(request), request)
    return _state(r, contactResult=result)


@api_view(["POST"])
@_public
def query_view(request: Request, token: str) -> Response:
    r = _open(request, token, "otp")
    result = portal_service.send_query(r, _data(request), request)
    return _state(r, queryResult=result)


@api_view(["POST"])
@_public
def withdrawal_view(request: Request, token: str) -> Response:
    r = _open(request, token)
    portal_service.request_withdrawal(r, _data(request))
    return _state(r)


@api_view(["GET"])
@_public
def document_pdf_view(request: Request, token: str, letter_id: int):
    r = _open(request, token)
    letter = portal_service.document_for(r, letter_id)
    return FileResponse(
        letter.pdf.open("rb"),
        as_attachment=request.query_params.get("download") in ("1", "true"),
        filename=letter_filename(letter),
        content_type="application/pdf",
    )


# ─────────────────────────── a department's clearance ───────────────────────────


@api_view(["GET"])
@_public
def clearance_state_view(request: Request, token: str) -> Response:
    task = portal_service.task_for(_link(request, token, C.CLEARANCE_PURPOSE))
    return Response(portal_service.clearance_state(task))


@api_view(["POST"])
@parser_classes([MultiPartParser, FormParser, JSONParser])
@_public
def clearance_decide_view(request: Request, token: str) -> Response:
    task = portal_service.task_for(_link(request, token, C.CLEARANCE_PURPOSE, "upload"))
    task = portal_service.decide_clearance(task, _data(request), request.FILES.get("file"))
    return Response(portal_service.clearance_state(task))


# ─────────────────────────── an external settlement reviewer ───────────────────────────


@api_view(["GET"])
@_public
def review_state_view(request: Request, token: str) -> Response:
    link = _link(request, token, C.REVIEW_PURPOSE)
    s = portal_service.settlement_for(link)
    return Response(portal_service.review_state(s, link))


@api_view(["POST"])
@_public
def review_decide_view(request: Request, token: str) -> Response:
    link = _link(request, token, C.REVIEW_PURPOSE)
    s = portal_service.settlement_for(link)
    s = portal_service.review_decide(s, link, _data(request))
    return Response(portal_service.review_state(s, link))
