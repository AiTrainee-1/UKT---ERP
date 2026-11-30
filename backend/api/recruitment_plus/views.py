"""/api/recruitment/... (HR) and /api/careers/... (public) of Recruitment & Workforce.

HR views are @require_hr; permission keys (permission_tree.py, all follow `recruitment` until a role sets them):
recruitment.headcount (recruitment/workforce), recruitment.requisitions (+ the approval right requisition_approve for
/decision), recruitment.openings, recruitment.applicants (applicants, scheduling a round), recruitment.interviews
(recruitment/interviews: the schedule, feedback, the invitation again; the Interviews page's key), recruitment.resume_
screening (the re-screen and AI status), recruitment.settings (recruitment/settings). GET = View, the rest = Edit. A branch login sees
and acts on its own unit only (404 otherwise); the settings are company-wide (403 branch_scope). Refusals:
{error, code, field?, errors?, ...} with the status.
"""

from __future__ import annotations

import logging
from functools import wraps

from django.http import FileResponse
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.request import Request
from rest_framework.response import Response

from ..auth import require_hr
from ..hr_automation.errors import HrAutomationError
from ..throttles import throttle
from . import applicants, careers, common, config, headcount, interviews, openings, requisitions

logger = logging.getLogger(__name__)


def guarded(fn):
    """Answer an HrAutomationError as {error, code, ...} with its status."""

    @wraps(fn)
    def inner(request, *args, **kwargs):
        try:
            return fn(request, *args, **kwargs)
        except HrAutomationError as exc:
            return common.refusal(exc)

    return inner


def _company_wide(request) -> None:
    if common.scope(request) is not None:
        raise HrAutomationError("Only a login for the whole company can change these settings.", "branch_scope", 403)


# ─────────────────────────── headcount ───────────────────────────


@api_view(["GET", "PUT"])
@require_hr
@guarded
def headcount_view(request: Request) -> Response:
    if request.method == "PUT":
        saved = headcount.save_positions(common.data_of(request), request)
    else:
        saved = None
    p = request.query_params
    kind = p.get("employmentType") or None
    if kind and kind not in ("staff", "production"):
        raise HrAutomationError("employmentType must be staff or production.", "employmentType", field="employmentType")
    body = headcount.table(
        request, branch=common.param_id(request, "branch"), employment_type=kind,
        department=common.param_id(request, "department"),
    )  # fmt: skip
    body["canEdit"] = common.can(request, "recruitment.headcount")
    if saved is not None:
        body["saved"] = saved
    return Response(body)


@api_view(["GET"])
@require_hr
@guarded
def headcount_history_view(request: Request) -> Response:
    page, size = common.page_of(request)
    return Response(
        headcount.history(
            request,
            department=common.param_id(request, "department"),
            designation=common.param_id(request, "designation"),
            page=page,
            size=size,
        )  # fmt: skip
    )


# ─────────────────────────── hiring requirements ───────────────────────────


@api_view(["GET", "POST"])
@require_hr
@guarded
def requisitions_view(request: Request) -> Response:
    if request.method == "GET":
        return Response(requisitions.listing(request))
    r = requisitions.create(common.data_of(request), request)
    return Response(requisitions.detail(requisitions.get(request, r.pk), request), status=201)


@api_view(["GET"])
@require_hr
@guarded
def requisition_suggestions_view(request: Request) -> Response:
    return Response({"items": requisitions.suggestions(request)})


@api_view(["GET", "PATCH"])
@require_hr
@guarded
def requisition_view(request: Request, pk: int) -> Response:
    r = requisitions.get(request, pk)
    if request.method == "PATCH":
        requisitions.update(r, common.data_of(request), request)
        r = requisitions.get(request, pk)
    return Response(requisitions.detail(r, request))


_REQ_ACTIONS = {
    "submit": lambda r, data, request: requisitions.submit(r, request),
    "decision": requisitions.decide,
    "hold": requisitions.hold,
    "cancel": requisitions.cancel,
    "reopen": requisitions.reopen,
    "mark-filled": requisitions.mark_filled,
}


@api_view(["POST"])
@require_hr
@guarded
def requisition_action_view(request: Request, pk: int, action: str) -> Response:
    fn = _REQ_ACTIONS.get(action)
    if fn is None:
        return Response({"error": "Not found", "code": "not_found"}, status=404)
    r = requisitions.get(request, pk)
    fn(r, common.data_of(request), request)
    return Response(requisitions.detail(requisitions.get(request, pk), request))


# ─────────────────────────── job openings ───────────────────────────


@api_view(["GET", "POST"])
@require_hr
@guarded
def openings_view(request: Request) -> Response:
    if request.method == "GET":
        return Response(openings.listing(request))
    job = openings.create(common.data_of(request), request)
    return Response(openings.detail(openings.get(request, job.pk), request), status=201)


@api_view(["GET", "PATCH"])
@require_hr
@guarded
def opening_view(request: Request, pk: int) -> Response:
    job = openings.get(request, pk)
    if request.method == "PATCH":
        openings.update(job, common.data_of(request), request)
        job = openings.get(request, pk)
    return Response(openings.detail(job, request))


@api_view(["POST"])
@require_hr
@guarded
def opening_action_view(request: Request, pk: int, action: str) -> Response:
    job = openings.get(request, pk)
    data = common.data_of(request)
    if action == "publish":
        openings.publish(job, request)
    elif action == "pause":
        openings.pause(job, request)
    elif action == "close":
        openings.close(job, data, request)
    elif action == "duplicate":
        copy = openings.duplicate(job, request)
        return Response(openings.detail(openings.get(request, copy.pk), request), status=201)
    else:
        return Response({"error": "Not found", "code": "not_found"}, status=404)
    return Response(openings.detail(openings.get(request, pk), request))


# ─────────────────────────── applicants ───────────────────────────


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser, FormParser, JSONParser])
@require_hr
@guarded
def applicants_view(request: Request) -> Response:
    if request.method == "GET":
        return Response(applicants.listing(request))
    a = applicants.create(common.data_of(request), request.FILES, request)
    return Response(applicants.detail(applicants.get(request, a.pk), request), status=201)


@api_view(["POST"])
@require_hr
@guarded
def applicants_bulk_view(request: Request) -> Response:
    return Response(applicants.bulk(common.data_of(request), request))


@api_view(["GET", "PATCH"])
@require_hr
@guarded
def applicant_view(request: Request, pk: int) -> Response:
    a = applicants.get(request, pk)
    if request.method == "PATCH":
        applicants.update(a, common.data_of(request), request)
        a = applicants.get(request, pk)
    return Response(applicants.detail(a, request))


@api_view(["POST"])
@require_hr
@guarded
def applicant_stage_view(request: Request, pk: int) -> Response:
    a = applicants.get(request, pk)
    _a, email = applicants.move(a, common.data_of(request), request)
    body = applicants.detail(applicants.get(request, pk), request)
    if email is not None:
        body["email"] = email
    return Response(body)


@api_view(["POST"])
@require_hr
@guarded
def applicant_screen_view(request: Request, pk: int) -> Response:
    from ..models import HiringRuleSet

    a = applicants.get(request, pk)
    data = common.data_of(request)
    rule_set = None
    if data.get("ruleSetId") not in (None, ""):
        rule_set = HiringRuleSet.objects.filter(pk=common.to_id(data.get("ruleSetId"))).first()
        if rule_set is None:
            raise HrAutomationError("The rule set was not found.", "ruleSetId", field="ruleSetId")
    if not (a.resume_text or "").strip():
        raise HrAutomationError("There is no resume text to screen (no resume, or a scanned one).", "no_resume_text",
                                409)  # fmt: skip
    applicants.screen(a, rule_set=rule_set, by=common.hr_name(request))
    return Response(applicants.detail(applicants.get(request, pk), request))


@api_view(["GET"])
@require_hr
@guarded
def applicant_resume_view(request: Request, pk: int):
    a = applicants.get(request, pk)
    if not a.resume:
        raise HrAutomationError("This applicant has no resume file.", "not_found", 404)
    import os

    from . import constants as C

    name = a.resume_name or os.path.basename(a.resume.name)
    response = FileResponse(a.resume.open("rb"),
                            content_type=C.RESUME_TYPES.get(os.path.splitext(name)[1].lower(), "application/octet-stream"))  # fmt: skip
    disposition = "attachment" if request.query_params.get("download") else "inline"
    safe = name.replace('"', "").replace("\r", "").replace("\n", "")
    response["Content-Disposition"] = f'{disposition}; filename="{safe}"'
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


@api_view(["POST"])
@require_hr
@guarded
def applicant_onboarding_view(request: Request, pk: int) -> Response:
    a = applicants.get(request, pk)
    c = applicants.start_onboarding(a, common.data_of(request), request)
    return Response(
        {
            "onboardingCandidateId": c.pk,
            "refNo": c.ref_no,
            "status": c.status,
            "applicant": applicants.detail(applicants.get(request, pk), request),
        },
        status=201,
    )


@api_view(["POST"])
@require_hr
@guarded
def applicant_interviews_view(request: Request, pk: int) -> Response:
    a = applicants.get(request, pk)
    i, invite = interviews.schedule(a, common.data_of(request), request)
    return Response({**interviews.row(i), "invite": invite}, status=201)


# ─────────────────────────── interviews ───────────────────────────


@api_view(["GET"])
@require_hr
@guarded
def interviews_view(request: Request) -> Response:
    return Response(interviews.schedule_list(request))


@api_view(["GET", "PATCH"])
@require_hr
@guarded
def interview_view(request: Request, pk: int) -> Response:
    i = interviews.get(request, pk)
    invite = None
    if request.method == "PATCH":
        i, invite = interviews.update(i, common.data_of(request), request)
    return Response({**interviews.row(i, with_applicant=True), "invite": invite})


@api_view(["POST"])
@require_hr
@guarded
def interview_invite_view(request: Request, pk: int) -> Response:
    i = interviews.get(request, pk)
    if i.status != "scheduled":
        raise HrAutomationError("Only a scheduled interview can be sent.", "not_scheduled", 409)
    invite = interviews.send_invite(i, request)
    i.refresh_from_db()
    return Response({**interviews.row(i, with_applicant=True), "invite": invite})


# ─────────────────────────── settings ───────────────────────────


@api_view(["GET", "PUT"])
@require_hr
@guarded
def settings_view(request: Request) -> Response:
    if request.method == "PUT":
        _company_wide(request)
        s = config.update(common.data_of(request), request)
    else:
        s = config.get()
    body = config.as_json(s, request)
    body["canChange"] = common.can(request, "recruitment.settings") and common.scope(request) is None
    return Response(body)


# ─────────────────────────── Resume Screening additions ───────────────────────────


@api_view(["POST"])
@require_hr
@guarded
def rescreen_view(request: Request, pk: int) -> Response:
    """Re-screen one Resume Screening candidate with AI (its stored resume, else the kept text excerpt)."""
    from ..branch_scope import scope_to_branch
    from ..models import ScreeningCandidate
    from ..resume_screening_views import _candidate_json
    from . import screening_ai

    c = (
        scope_to_branch(ScreeningCandidate.objects, request, field="department__branch_id")
        .select_related("rule_set__department", "department")
        .filter(pk=pk)
        .first()
    )
    if c is None:
        raise HrAutomationError("Candidate not found", "not_found", 404)
    text = ""
    if c.resume_file:
        try:
            with c.resume_file.open("rb") as f:
                text = screening_ai.extract_text(f.read(), c.original_filename or c.resume_file.name)
        except Exception:
            logger.exception("Could not read screening candidate %s's resume", c.pk)
    text = text or c.raw_text_excerpt or ""
    try:
        result = screening_ai.screen(text, rule_set=c.rule_set)
    except ValueError as exc:
        raise HrAutomationError(str(exc), "no_resume_text", 409)
    fields = screening_ai.ai_fields(result)
    for key, value in fields.items():
        setattr(c, key, value)
    c.save(update_fields=[*fields, "updated_at"])
    return Response(_candidate_json(c))


@api_view(["GET"])
@require_hr
@guarded
def ai_status_view(request: Request) -> Response:
    from . import screening_ai

    s = config.get()
    models = config.md_assistant_models()
    return Response(
        {
            "enabled": s.ai_enabled,
            "configured": config.ai_configured(),
            "model": s.ai_model or (models[0] if models else ""),
            "weight": float(s.ai_weight),
            "dailyLimit": s.daily_ai_limit,
            "usedToday": screening_ai.used_today(),
            "redactPii": True,
            "summaryLanguage": s.summary_language,
        }
    )


# ─────────────────────────── the public careers page ───────────────────────────


@api_view(["GET"])
@throttle("careers")
@guarded
def careers_view(request: Request) -> Response:
    return Response(careers.listing(request.query_params))


@api_view(["GET"])
@throttle("careers")
def careers_logo_view(request: Request):
    """Settings -> Company's logo for the careers page's brand band (public; cached by the browser for a day, the
    address carries ?v=<settings version> so a new logo shows at once). 404 when there is none."""
    import hashlib

    from django.http import HttpResponse, HttpResponseNotModified

    found = careers.logo()
    if found is None:
        return Response({"error": "No company logo.", "code": "not_found"}, status=404)
    content_type, raw = found
    etag = '"' + hashlib.sha256(raw).hexdigest()[:32] + '"'
    if request.headers.get("If-None-Match") == etag:
        return HttpResponseNotModified()
    response = HttpResponse(raw, content_type=content_type)
    response["Cache-Control"] = "public, max-age=86400"
    response["ETag"] = etag
    response["X-Content-Type-Options"] = "nosniff"
    if content_type == "image/svg+xml":
        response["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    return response


@api_view(["GET"])
@throttle("careers")
@guarded
def career_view(request: Request, slug: str) -> Response:
    return Response(careers.detail(slug))


@api_view(["POST"])
@throttle("careers_apply")
@parser_classes([MultiPartParser, FormParser, JSONParser])
@guarded
def career_apply_view(request: Request, slug: str) -> Response:
    return Response(careers.apply(slug, request.data, request.FILES, request), status=201)
