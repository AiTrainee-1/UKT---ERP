"""Automatic Payroll Generation endpoints (owner 2026-12-03; Staff Payroll -> Payroll -> Rules). The rules are in
payroll_auto_generation.py.

    GET  /api/payroll/auto-generation                the switch, the daily time (India), last run / last successful run,
                                                     the next run and what it would do per month, and canEdit; since
                                                     2026-12-03 also productionEnabled and `production` (per cycle: the
                                                     periods the next run works out, and why)
    PUT  /api/payroll/auto-generation  {enabled?, productionEnabled?, runAt?}
                                                     change the staff switch / the production cycles' switch / the daily
                                                     time ("HH:MM", 24-hour)
    GET  /api/payroll/auto-generation/runs?page=&pageSize=  the run history, newest first
    POST /api/payroll/auto-generation/run-now        one run now, on a background thread (409 while a payroll run is in
                                                     progress); answers the run row (status "running")

Permission key payroll.rules (permission_tree.py): GET = view, PUT / POST = edit (the middleware refuses a view-only role).
Changing the settings and Run now also need payroll edit rights and a whole-company login (the run covers every unit), as
Payroll Done does. Nothing here confirms, finalizes or pays a month.
"""

from __future__ import annotations

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from . import payroll_auto_generation as auto
from . import payroll_month_workflow as wf
from .audit_utils import log_action
from .auth import require_hr
from .models import PayrollAutoGenerationRun
from .view_common import error_response as _error

RULES_KEY = "payroll.rules"
PAGE_SIZE_DEFAULT = 10
PAGE_SIZE_MAX = 100
EDIT_REFUSED = (
    "Only a whole-company login with payroll edit rights can change Automatic Payroll Generation or run it: it works out "
    "every unit's payroll at once. You can see the settings and the history."
)


def _rules_edit(request: Request) -> bool:
    """Edit rights on Payroll -> Rules itself (its own key, else what it follows; the Super Admin always)."""
    from .models import HRUser
    from .permission_registry import effective_permissions, resolve_permission

    hr_user_id = (getattr(request, "jwt_user", None) or {}).get("hrUserId")
    if not hr_user_id:
        return False
    hr_user = HRUser.objects.select_related("role").filter(id=hr_user_id, is_active=True).first()
    if hr_user is None:
        return False
    if hr_user.is_super_admin:
        return True
    return resolve_permission(effective_permissions(hr_user), RULES_KEY) == "edit"


def may_edit(request: Request) -> bool:
    return wf.can_edit_payroll(request) and wf.is_whole_company(request) and _rules_edit(request)


@api_view(["GET", "PUT"])
@require_hr
def auto_generation_config(request: Request) -> Response:
    if request.method == "GET":
        return Response(auto.config_json(may_edit(request)))

    if not may_edit(request):
        return _error(EDIT_REFUSED, 403)
    data = request.data if isinstance(request.data, dict) else {}
    if "enabled" not in data and "runAt" not in data and "productionEnabled" not in data:
        return _error("Send enabled (true or false), productionEnabled (true or false) and / or runAt (HH:MM).")
    enabled = None
    run_at = None
    production = None
    if "enabled" in data:
        if not isinstance(data["enabled"], bool):
            return _error("enabled must be true or false.")
        enabled = data["enabled"]
    if "productionEnabled" in data:
        if not isinstance(data["productionEnabled"], bool):
            return _error("productionEnabled must be true or false.")
        production = data["productionEnabled"]
    if "runAt" in data:
        run_at = auto.parse_run_at(data["runAt"])
        if run_at is None:
            return _error(auto.RUN_AT_MESSAGE)
    row, before, changes = auto.save_settings(enabled, run_at, wf.actor_name(request), production=production)
    if changes:
        log_action(
            request,
            "update",
            "payroll",
            record_id=row.pk,
            description="Automatic payroll generation: " + "; ".join(changes),
            old_values=before,
            new_values={
                "enabled": row.enabled,
                "runAt": auto.run_at_text(row.run_at),
                "productionEnabled": auto.production_enabled(),
            },
        )
    return Response(auto.config_json(True))


@api_view(["GET"])
@require_hr
def auto_generation_runs(request: Request) -> Response:
    q = request.query_params
    try:
        page = max(1, int(q.get("page") or 1))
        size = max(1, min(PAGE_SIZE_MAX, int(q.get("pageSize") or PAGE_SIZE_DEFAULT)))
    except (TypeError, ValueError):
        return _error("page and pageSize must be numbers")
    auto.expire_stale()
    qs = PayrollAutoGenerationRun.objects.order_by("-started_at", "-id")
    total = qs.count()
    pages = max(1, -(-total // size))
    page = min(page, pages)
    rows = list(qs[(page - 1) * size : page * size])
    return Response({"items": [auto.run_json(r) for r in rows], "total": total, "page": page, "pageSize": size})


@api_view(["POST"])
@require_hr
def auto_generation_run_now(request: Request) -> Response:
    if not may_edit(request):
        return _error(EDIT_REFUSED, 403)
    actor = wf.actor_name(request)
    run = auto.start_run_now(actor)
    if run is None:
        return _error("A payroll run is already in progress. Wait for it to finish, then press Run now again.", 409)
    log_action(
        request,
        "create",
        "payroll",
        record_id=run.pk,
        description=(
            "Automatic payroll generation: Run now started (the open months' draft payroll is worked out again; "
            "nothing is confirmed, finalized or paid)"
        ),
    )
    run.refresh_from_db()
    return Response(auto.run_json(run), status=202)
