"""What a Company Vehicle portal login may do on /api/vehicles/...: its own permissions {tab: "hidden" | "view" | "edit"}
(VehicleAccount.permissions) and its branch.

* The tab of a request is the HR key of its path (permission_registry.resolve_module: the same URL -> key map the HR
  permission middleware uses, so the two never disagree): vehicles.dashboard -> "dashboard", vehicles.fleet -> "fleet"
  ... The module's own paths (key "vehicles": lookups, people, activity - the pickers and history every tab reads) need
  any tab that is not hidden. A path that maps to no vehicle key is refused (fail closed).
* hidden -> 403 permission_denied; view -> GET / HEAD / OPTIONS only (and a POST the registry lists as read-only:
  permission_registry.is_read_only_post), anything else 403 view_only; edit -> everything.
* Branch: request.hr_branch_id = the login's branch (None = every branch), set by auth.require_vehicle_portal, so the
  module's own branch scope (vehicles/records.scope) applies exactly as for a branch HR login: another branch's records
  are 404, a new vehicle / driver is filed under the login's branch, company-wide categories and settings refuse a change
  (403 branch_scope).
"""

from __future__ import annotations

from rest_framework.response import Response

from ..models.vehicle_portal import VEHICLE_PORTAL_LEVELS, VEHICLE_PORTAL_TABS, default_vehicle_permissions
from ..permission_registry import is_read_only_post, resolve_module

TABS = VEHICLE_PORTAL_TABS
LEVELS = VEHICLE_PORTAL_LEVELS
TAB_LABELS: dict[str, str] = {
    "dashboard": "Dashboard",
    "fleet": "Vehicles",
    "assignments": "Assignments",
    "service": "Service & maintenance",
    "drivers": "Drivers",
    "reports": "Reports",
    "settings": "Settings",
}
# the paths of the module itself (key "vehicles"): any tab that is not hidden opens them
MODULE = "module"
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
_RANK = {"hidden": 0, "view": 1, "edit": 2}


def permissions_of(account) -> dict:
    """The login's level on every tab: its stored ones, a tab missing or unreadable = "hidden" (fail closed)."""
    stored = account.permissions if isinstance(account.permissions, dict) else {}
    return {tab: (stored.get(tab) if stored.get(tab) in LEVELS else "hidden") for tab in TABS}


def tab_of_path(rel_path: str) -> str | None:
    """The tab a path (relative to /api/) belongs to, MODULE for the module's own paths, None for anything else."""
    key = resolve_module(rel_path)
    if key == "vehicles":
        return MODULE
    if key and key.startswith("vehicles."):
        tab = key.split(".")[1]
        return tab if tab in TABS else None
    return None


def level_on(permissions: dict, tab: str) -> str:
    if tab == MODULE:
        return max((permissions.get(t, "hidden") for t in TABS), key=lambda lv: _RANK.get(lv, 0))
    return permissions.get(tab, "hidden")


def refusal(request, account) -> Response | None:
    """None when the login may make this request, else the 403 answer {error, code, tab}."""
    path = request.path
    rel = path[len("/api/") :] if path.startswith("/api/") else ""
    tab = tab_of_path(rel) if rel.startswith("vehicles") else None
    if tab is None:
        return Response({"error": "This login cannot use this.", "code": "permission_denied", "tab": None}, status=403)
    level = level_on(permissions_of(account), tab)
    label = "Company Vehicle" if tab == MODULE else TAB_LABELS[tab]
    if level == "edit":
        return None
    if level == "view":
        if request.method in SAFE_METHODS or (request.method == "POST" and is_read_only_post(rel)):
            return None
        return Response(
            {"error": f"This login can only view {label}.", "code": "view_only", "tab": tab, "level": level},
            status=403,
        )
    return Response(
        {"error": f"This login cannot open {label}.", "code": "permission_denied", "tab": tab, "level": level},
        status=403,
    )


# ── Account Management: the permissions a login is given ───────────────────


class InvalidPermissions(ValueError):
    """str(e) is the message of the 400."""


def clean_permissions(raw, base: dict | None = None) -> dict:
    """The permissions to store from a request body's `permissions`: `base` (the current ones, or the defaults for a new
    login) with the tabs `raw` names changed. Every tab must be one of TABS and every level one of LEVELS; at least one
    tab must stay open (a login that can open nothing is switched off instead). Raises InvalidPermissions."""
    out = dict(base if base is not None else default_vehicle_permissions())
    out = {tab: (out.get(tab) if out.get(tab) in LEVELS else "hidden") for tab in TABS}
    if raw is None:
        return out
    if not isinstance(raw, dict):
        raise InvalidPermissions("permissions must be an object {tab: hidden | view | edit}.")
    unknown = sorted(k for k in raw if k not in TABS)
    if unknown:
        raise InvalidPermissions(f"Unknown tab(s): {', '.join(map(str, unknown))}. Tabs: {', '.join(TABS)}.")
    for tab, level in raw.items():
        if level not in LEVELS:
            raise InvalidPermissions(f"{TAB_LABELS[tab]}: the level must be hidden, view or edit.")
        out[tab] = level
    if all(level == "hidden" for level in out.values()):
        raise InvalidPermissions("Give the login at least one tab (view or edit), or switch it off instead.")
    return out


def summary(permissions: dict) -> str:
    """One line for the Account Management table: "Full access", "View only", or e.g. "4 edit, 2 view, 1 hidden"."""
    levels = [permissions.get(tab, "hidden") for tab in TABS]
    if all(lv == "edit" for lv in levels):
        return "Full access"
    if all(lv == "view" for lv in levels):
        return "View only"
    parts = [f"{levels.count(lv)} {lv}" for lv in ("edit", "view", "hidden") if levels.count(lv)]
    return ", ".join(parts)
