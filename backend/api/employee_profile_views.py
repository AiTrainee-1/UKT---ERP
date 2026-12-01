"""HTTP side of the Employee Profile redesign + Documents (owner brief 2026-12-01). The rules live in employee_profile.py
(sections, rights, audit) and employee_documents.py (documents, versions, share links); urls_employee_profile.py routes.

HR (require_hr; the permission middleware gates every path under /api/employees/ by the Employees section, the views check
the employees.profile.* keys):

    GET    /api/employees/<id>/profile
    PATCH  /api/employees/<id>/profile/<section>                   (PUT accepted too)
    GET    /api/employees/<id>/profile/history?page=&pageSize=&section=
    GET    /api/employees/<id>/documents
    POST   /api/employees/<id>/documents                           multipart: file, category?
    GET    /api/employees/<id>/documents/<key>/file?download=1&version=N
    POST   /api/employees/<id>/documents/<key>/replace             multipart: file
    GET    /api/employees/<id>/documents/<key>/history
    POST   /api/employees/<id>/documents/<key>/share               {days} -> {id, url, expiresAt, ...}
    DELETE /api/employees/<id>/documents/<key>/shares/<shareId>    (also /api/employees/<id>/documents/shares/<shareId>)

Public (no login: the link's token is the key; throttled per address; every open logged):

    GET    /api/shared-docs/<token>                                the file; 404 unknown, 410 expired / revoked / gone
"""

from __future__ import annotations

from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from . import employee_documents as documents
from . import employee_profile as profile
from .auth import require_hr


def _refusal(exc: profile.Refusal) -> Response:
    return Response(exc.body, status=exc.status)


def _employee(request: Request, pk: int):
    emp = profile.scoped_employee(request, pk)
    if emp is None:
        raise profile.Refusal(404, {"error": "Employee not found", "code": "not_found"})
    return emp


def _int(value, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


@api_view(["GET"])
@require_hr
def employee_profile(request: Request, pk: int) -> Response:
    try:
        return Response(profile.build_profile(request, _employee(request, pk)))
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["PATCH", "PUT"])
@require_hr
def employee_profile_section(request: Request, pk: int, section: str) -> Response:
    name = profile.section_name(section)
    if name is None:
        return Response({"error": f"Unknown section '{section}'.", "code": "unknown_section"}, status=404)
    try:
        return Response(profile.update_section(request, pk, name, request.data))
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["GET"])
@require_hr
def employee_profile_history(request: Request, pk: int) -> Response:
    p = request.query_params
    section = p.get("section") or None
    if section is not None and section != "documents":
        section = profile.section_name(section)
        if section is None:
            return Response({"error": "Unknown section.", "code": "unknown_section"}, status=400)
    try:
        _employee(request, pk)
        return Response(
            profile.history(
                request, pk, page=_int(p.get("page"), 1), page_size=_int(p.get("pageSize"), 25), section=section
            )
        )
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser, FormParser, JSONParser])
@require_hr
def employee_documents_view(request: Request, pk: int) -> Response:
    try:
        emp = _employee(request, pk)
        if request.method == "POST":
            return Response(documents.upload(request, emp), status=201)
        return Response(documents.documents_json(request, emp))
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["GET"])
@require_hr
def employee_document_file(request: Request, pk: int, key: str):
    try:
        emp = _employee(request, pk)
        return documents.serve(
            request,
            emp,
            key,
            download=request.query_params.get("download") in ("1", "true"),
            version=_int(request.query_params.get("version"), 0) or None,
        )
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["POST"])
@parser_classes([MultiPartParser, FormParser])
@require_hr
def employee_document_replace(request: Request, pk: int, key: str) -> Response:
    try:
        return Response(documents.replace(request, _employee(request, pk), key))
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["GET"])
@require_hr
def employee_document_history(request: Request, pk: int, key: str) -> Response:
    try:
        return Response(documents.history_json(request, _employee(request, pk), key))
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["POST"])
@require_hr
def employee_document_share(request: Request, pk: int, key: str) -> Response:
    try:
        return Response(documents.create_share(request, _employee(request, pk), key, request.data), status=201)
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["DELETE"])
@require_hr
def employee_document_share_revoke(request: Request, pk: int, share_id: int, key: str | None = None) -> Response:
    try:
        return Response(documents.revoke_share(request, _employee(request, pk), share_id, key))
    except profile.Refusal as exc:
        return _refusal(exc)


@api_view(["GET"])
def shared_document(request: Request, token: str):
    try:
        return documents.open_shared(request, token)
    except profile.Refusal as exc:
        response = _refusal(exc)
        response["Cache-Control"] = "no-store"
        response["X-Robots-Tag"] = "noindex, nofollow"
        if exc.status == 429:
            response["Retry-After"] = "60"
        return response
