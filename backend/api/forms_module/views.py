"""/api/forms/... (HR) and /api/public/forms/... (the employee's link, no login) of the Forms module.

HR views are @require_hr; the permission middleware maps the `forms` prefix to the key reports.forms (GET = View, the
rest = Edit). Deciding, asking for a correction and "Apply to profile" also need the approval right forms_verify
(hr_access.py). A branch login sees and acts on its own unit's employees only. Public views are throttled per address
(DEFAULT_THROTTLE_RATES forms_public) and carry their own identity check (public.py). Refusals: {error, code, ...}.
"""

from __future__ import annotations

from django.http import FileResponse
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from .. import employee_fields as catalog
from .. import hr_access
from ..auth import require_hr
from ..image_compress import sniff
from ..throttles import throttle
from . import definitions, files, public, review
from .common import FormsError, as_bool, guarded, page_of, paged, refusal


def _verifier(request):
    """403 approval_not_permitted unless the HR account may verify form submissions (forms_verify)."""
    return hr_access.approval_refusal(request, review.APPROVAL_KIND)


# ─────────────────────────── forms ───────────────────────────


@api_view(["GET", "POST"])
@require_hr
@guarded
def forms_view(request: Request) -> Response:
    if request.method == "POST":
        form = definitions.create_form(request)
        return Response(definitions.form_json(form, request), status=201)
    forms = definitions.list_forms(request)
    items = [definitions.form_json(f, request, structure=False, stats=definitions.stats(f, request)) for f in forms]
    return Response({"items": items, "total": len(items)})


@api_view(["GET"])
@require_hr
def field_catalog_view(request: Request) -> Response:
    return Response(catalog.catalog_json())


@api_view(["GET", "PATCH", "PUT", "DELETE"])
@require_hr
@guarded
def form_view(request: Request, pk: int) -> Response:
    if request.method == "DELETE":
        definitions.delete_form(request, pk)
        return Response(status=204)
    if request.method in ("PATCH", "PUT"):
        form = definitions.update_form(request, pk)
    else:
        form = definitions.get_form(pk)
    return Response(definitions.form_json(form, request, stats=definitions.stats(form, request)))


@api_view(["POST"])
@require_hr
@guarded
def form_status_view(request: Request, pk: int) -> Response:
    form = definitions.change_status(request, pk)
    return Response(definitions.form_json(form, request, stats=definitions.stats(form, request)))


@api_view(["POST"])
@require_hr
@guarded
def form_regenerate_link_view(request: Request, pk: int) -> Response:
    form = definitions.regenerate_link(request, pk)
    return Response(
        {
            "id": form.id,
            "token": form.token,
            "publicPath": definitions.public_path(form),
            "publicUrl": definitions.public_url(form, request),
            "linkRegeneratedAt": form.link_regenerated_at.isoformat() if form.link_regenerated_at else None,
        }
    )


@api_view(["GET"])
@require_hr
@guarded
def form_stats_view(request: Request, pk: int) -> Response:
    return Response(definitions.stats(definitions.get_form(pk), request))


@api_view(["GET"])
@require_hr
@guarded
def form_not_responded_view(request: Request, pk: int) -> Response:
    from .common import employee_ref

    form = definitions.get_form(pk)
    page, size = page_of(request)
    qs = definitions.not_responded_queryset(form, request, request.query_params.get("q") or "")
    return Response(paged(qs.defer("photo_url"), page, size, employee_ref))


@api_view(["GET"])
@require_hr
@guarded
def form_submissions_view(request: Request, pk: int) -> Response:
    form = definitions.get_form(pk)
    page, size = page_of(request)
    p = request.query_params
    qs = review.submissions_queryset(
        form,
        request,
        status=p.get("status") or "",
        q=p.get("q") or "",
        include_superseded=as_bool(p.get("includeSuperseded")),
    )
    return Response(paged(qs, page, size, review.row_json))


# ─────────────────────────── submissions ───────────────────────────


@api_view(["GET"])
@require_hr
@guarded
def submission_view(request: Request, sid: int) -> Response:
    return Response(review.detail_json(review.get_submission(request, sid), request))


@api_view(["POST"])
@require_hr
@guarded
def submission_decide_view(request: Request, sid: int) -> Response:
    refused = _verifier(request)
    if refused is not None:
        return refused
    sub = review.decide(request, sid)
    return Response(review.detail_json(review.get_submission(request, sub.id), request))


@api_view(["POST"])
@require_hr
@guarded
def submission_correction_view(request: Request, sid: int) -> Response:
    refused = _verifier(request)
    if refused is not None:
        return refused
    sub = review.request_correction(request, sid)
    return Response(review.detail_json(review.get_submission(request, sub.id), request))


@api_view(["POST"])
@require_hr
@guarded
def submission_apply_view(request: Request, sid: int) -> Response:
    refused = _verifier(request)
    if refused is not None:
        return refused
    data = request.data if hasattr(request.data, "get") else {}
    dry_run = as_bool(data.get("dryRun"), False) or as_bool(request.query_params.get("dryRun"), False)
    return Response(review.apply(request, sid, dry_run=dry_run))


@api_view(["GET"])
@require_hr
@guarded
def submission_file_link_view(request: Request, sid: int, field_id: int) -> Response:
    """{url}: a signed short link to the file the employee sent for this question (for an <a> / <img> with no token)."""
    sub = review.get_submission(request, sid)
    v = sub.values.filter(field_id=field_id).exclude(file="").first()
    if v is None:
        raise FormsError("File not found.", "not_found", 404)
    return Response({"url": files.signed_url(v.id), "fileName": v.file_name, "expiresInSeconds": files.LINK_SECONDS})


@api_view(["GET"])
def file_view(request: Request, vid: int):
    """The file itself: with ?exp=&sig= (the signed link, no token), else an HR token (Forms view)."""
    p = request.query_params
    if p.get("sig") is not None or p.get("exp") is not None:
        if not files.signature_ok(vid, p.get("exp"), p.get("sig")):
            return Response({"error": "This link has expired. Open the file again from the submission."}, status=404)
        return _stream(None, vid)
    return _file_with_token(request, vid)


@require_hr
def _file_with_token(request, vid):
    return _stream(request, vid)


def _stream(request, vid: int):
    try:
        v = review.file_value(request, vid)
    except FormsError as exc:
        return refusal(exc)
    handle = v.file.open("rb")
    head = handle.read(16)
    handle.seek(0)
    content_type = sniff(head) or v.file_content_type or "application/octet-stream"
    response = FileResponse(handle, content_type=content_type)
    name = (v.file_name or "file").replace('"', "")
    response["Content-Disposition"] = f'inline; filename="{name}"'
    response["X-Content-Type-Options"] = "nosniff"
    response["Cache-Control"] = "private, no-store"
    return response


# ─────────────────────────── the public link ───────────────────────────


@api_view(["GET"])
@throttle("forms_public")
@guarded
def public_form_view(request: Request, token: str) -> Response:
    return Response(public.info(token))


@api_view(["POST"])
@throttle("forms_public")
@guarded
def public_identify_view(request: Request, token: str) -> Response:
    return Response(public.identify(token, request))


@api_view(["POST"])
@throttle("forms_public")
@parser_classes([MultiPartParser, FormParser, JSONParser])
@guarded
def public_submit_view(request: Request, token: str) -> Response:
    return Response(public.submit(token, request), status=201)
