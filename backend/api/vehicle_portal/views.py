"""
The Company Vehicle portal's own endpoints, under /api/vehicle-portal/* (the portal's pages call /api/vehicles/... for
everything else, with the same token: auth.require_hr_or_vehicle_portal). Never an HR token: these paths are not in the
permission tree (tests_permission_tree.API_ALLOWLIST says why).

    POST login    public, throttle "login". {username, password} -> {token, expiresAt, account}. The username decides the
                  login (case does not matter). 400 missing / 401 wrong / 403 switched_off / 429 locked (five wrong tries
                  in 15 min; + retryAfter seconds and a Retry-After header), each {error, code}. Every try is a
                  VehicleLoginAttempt row. A success opens a VehicleSession and hands out a 30-day token for it.
    GET  me       {account, session, expiresAt} plus `token` (a fresh one for the same session) when fewer than 15 days
                  are left, so a portal in daily use never runs out.
    POST logout   ends THIS session only (other browsers of the login stay signed in) -> 204.

account = {id, name, username, branch ({id, name, code, unit} | null = every branch), permissions {dashboard, fleet,
assignments, service, drivers, reports, settings: "hidden" | "view" | "edit"}}. A switched-off or deleted login gets 401
code "account_revoked" and an ended session 401 code "session_ended" (auth.require_vehicle_portal): the portal then
forgets its token and shows /vehicle-login.
"""

from __future__ import annotations

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from ..auth import require_vehicle_portal
from ..jwt_utils import verify_token
from ..models import VehicleSession
from ..throttles import throttle
from ..vehicles.serializers import branch_json
from . import credentials as vpc
from .access import permissions_of


def portal_account_json(account) -> dict:
    """What the portal shows about its own login (never the password, its hash or copy, or the sessions' ids)."""
    return {
        "id": account.id,
        "name": account.name,
        "username": account.username,
        "branch": branch_json(account.branch) if account.branch_id else None,
        "permissions": permissions_of(account),
    }


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def _session_json(session) -> dict:
    """This browser's sign-in. Never the sid."""
    return {
        "id": session.id,
        "deviceLabel": session.device_label or None,
        "createdAt": _iso(session.created_at),
        "lastSeenAt": _iso(session.last_seen_at),
    }


@api_view(["POST"])
@throttle("login")
def portal_login(request: Request) -> Response:
    data = request.data if hasattr(request.data, "get") else {}
    username, password = data.get("username"), data.get("password")
    if not isinstance(username, str) or not username.strip() or not isinstance(password, str) or not password:
        return Response({"error": "Enter your username and password.", "code": "missing"}, status=400)
    account, outcome = vpc.check_login(request, username, password)
    if outcome != vpc.LOGIN_OK:
        status, message = vpc.LOGIN_ERRORS[outcome]
        body = {"error": message, "code": outcome}
        if outcome == vpc.LOGIN_LOCKED:
            body["retryAfter"] = vpc.retry_after(username)
            response = Response(body, status=status)
            response["Retry-After"] = str(body["retryAfter"])
            return response
        return Response(body, status=status)
    _session, token = vpc.start_session(account, request)
    return Response(
        {"token": token, "expiresAt": vpc.expires_at_iso(verify_token(token)), "account": portal_account_json(account)}
    )


@api_view(["GET"])
@require_vehicle_portal
def portal_me(request: Request) -> Response:
    account, session = request.vehicle_account, request.vehicle_session
    body = {
        "account": portal_account_json(account),
        "session": _session_json(session),
        "expiresAt": vpc.expires_at_iso(request.jwt_user),
    }
    if vpc.token_expires_soon(request.jwt_user):
        fresh = vpc.renew_token(account, session)
        body["token"] = fresh
        body["expiresAt"] = vpc.expires_at_iso(verify_token(fresh))
    return Response(body)


@api_view(["POST"])
@require_vehicle_portal
def portal_logout(request: Request) -> Response:
    vpc.end_session(request.vehicle_session, VehicleSession.REVOKED_LOGOUT)
    return Response(status=204)
