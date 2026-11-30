from django.http import JsonResponse

from .auth import get_bearer_token
from .jwt_utils import verify_token
from .permission_registry import effective_permissions, is_read_only_post, resolve_module, resolve_permission

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# auth/* must always be reachable to log in or check identity; healthz for
# uptime probes. Everything else under /api/ is a candidate for gating.
# shared/* is the Endpoint Sharing public call (shared_endpoint_views.py): it
# authenticates with its own API key, never an HR token, so an HR token sent
# there by mistake is not looked at (it would otherwise be checked against the
# database, and a disabled account would answer 401 account_disabled).
EXEMPT_PREFIXES = ("auth/", "shared/")
EXEMPT_PATHS = ("healthz",)

# Read-only aggregate/config data pulled by many pages regardless of the
# viewer's access to that data's "owning" module -company branding
# (payroll-settings), a device picker (biometric-devices), the company
# holiday calendar, and audit-log *counts* (not the log entries themselves,
# which stay behind activity_logs). None of these expose the kind of
# per-record sensitive detail their owning module's full page does, so GET
# is always allowed here; writes still go through the normal module check
# below (payroll-settings/biometric-devices POST still needs "settings" edit,
# holidays POST still needs "leave" edit).
ALWAYS_READABLE_GET_PREFIXES = (
    "payroll-settings",
    "biometric-devices",
    "holidays",
    "audit-logs/stats",
)


def _is_always_readable_get(path: str) -> bool:
    for prefix in ALWAYS_READABLE_GET_PREFIXES:
        if path == prefix or path.startswith(prefix + "/"):
            return True
    return False


class HrPermissionMiddleware:
    """
    Enforces Role.permissions (hidden/view/edit) for HR-portal requests.

    Deliberately implemented as middleware rather than extending the
    @require_hr decorator: several views in this codebase dispatch per-HTTP-
    method internally (e.g. views.py::employees calls require_auth(...) for
    GET but require_hr(...) for POST from inside one function body), so GET
    traffic on some modules never passes through @require_hr at all. A
    decorator-only check would miss those; middleware runs on every request
    regardless of which decorator (or none) the matched view uses.

    Employee/manager-portal tokens (role != "hr") are untouched -this only
    ever restricts the HR portal. Endpoints not present in the module
    registry (dashboard summaries, notifications, chat, roles/hr-users —
    the latter gated separately by require_super_admin) are left ungated.

    Also resolves branch scope for data isolation: request.hr_branch_id is
    set to the requesting HR user's branch_id (None = unscoped -super
    admins and branch-less roles see every branch, same as today). Views
    read it via branch_scope.get_branch_scope()/scope_to_branch() rather
    than touching the attribute directly. Resolved fresh from the DB per
    request, same as role.permissions above, so reassigning someone's branch
    takes effect immediately rather than waiting for their token to expire.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.hr_branch_id = None
        # The HR account behind this request (None for every other caller), and whether it was let through only to decide
        # a request on a module it may just view (hr_access.DECISION_ROUTES).
        request.hr_actor = None
        request.hr_decision_only = False
        rel_path = None
        if request.path.startswith("/api/"):
            rel_path = request.path[len("/api/"):]
            if not rel_path.startswith(EXEMPT_PREFIXES) and rel_path not in EXEMPT_PATHS:
                denial = self._check(request, rel_path)
                if denial is not None:
                    return denial

        actor = request.hr_actor
        if actor is None:
            return self.get_response(request)
        from . import hr_access
        from .hr_activity_views import capture_write, record_write

        # The approval engine and every request's `approval` block read who is deciding from here (hr_access.py).
        token = hr_access.set_actor(actor)
        captured = capture_write(request, actor, rel_path)
        try:
            response = self.get_response(request)
        finally:
            hr_access.reset_actor(token)
        if captured is not None:
            record_write(request, response, captured)
        return response

    def _check(self, request, rel_path):
        token = get_bearer_token(request)
        if not token:
            return None  # no/absent token -let the view's own auth decorator 401 it

        try:
            payload = verify_token(token)
        except Exception:
            return None  # invalid/expired -let the view's own auth decorator handle it

        if payload.get("role") != "hr":
            return None

        from .models import HRUser

        hr_user_id = payload.get("hrUserId")
        hr_user = (
            HRUser.objects.select_related("role").filter(id=hr_user_id, is_active=True).first()
            if hr_user_id
            else None
        )
        if hr_user is None:
            # Token references an account that no longer exists or has been
            # disabled -reject immediately rather than waiting for JWT expiry.
            return JsonResponse({"error": "account_disabled", "message": "This account is disabled."}, status=401)
        request.hr_actor = hr_user

        # The executive portal's API belongs to the Managing Director alone. The view decorator (auth.require_md) is the
        # real gate; this is a second lock for the case where someone adds a /api/md/ view and forgets it, because the
        # rest of this middleware lets any path it does not map straight through. Not branch-scoped, not permission
        # gated: the MD sees the whole company by definition.
        if rel_path == "md" or rel_path.startswith("md/"):
            if not hr_user.is_md:
                return JsonResponse(
                    {"error": "permission_denied", "message": "This section is for the Managing Director."}, status=403
                )
            request.hr_branch_id = None
            return None

        if hr_user.is_super_admin:
            return None

        # The Managing Director reads the Report Center like a super administrator does (company-wide, read-only):
        # GETs under reports/ skip the role check, which this account usually has no role for. Every report is itself
        # checked in reporting/access.py, and nothing else about this account's HR access changes.
        if hr_user.is_md and request.method in SAFE_METHODS and (rel_path == "reports" or rel_path.startswith("reports/")):
            request.hr_branch_id = None
            return None

        request.hr_branch_id = hr_user.branch_id

        if request.method in SAFE_METHODS and _is_always_readable_get(rel_path):
            return None

        module_key = resolve_module(rel_path)
        if module_key is None:
            return None  # not a gated sidebar module

        # Cascading: a submodule (e.g. "employees.departments") with no
        # explicit entry inherits its parent's ("employees") level.
        # (effective_permissions adds the Managing Director's working access to the pages the MD portal reproduces)
        level = resolve_permission(effective_permissions(hr_user), module_key)

        if level == "edit":
            return None
        # (a POST that only reads, e.g. the Production shifts "Try it" calculator, is a view, not a change)
        only_reads = request.method in SAFE_METHODS or (request.method == "POST" and is_read_only_post(rel_path))
        if level == "view" and only_reads:
            return None
        if level == "view":
            # Approving is a right of its own (hr_access.py): an account whose approvals are explicit may DECIDE a request
            # on a module it may only view, when it may approve that kind. The view refuses anything else it is asked.
            from . import hr_access

            kind = hr_access.decision_kind(rel_path, request.method)
            if kind and hr_access.uses_explicit_approvals(hr_user):
                if hr_access.may_approve(hr_user, kind):
                    request.hr_decision_only = True
                    return None
                # the plain reason ("HR Assistants can't approve missing-punch requests ...") rather than "no access"
                return JsonResponse(
                    {"error": hr_access.refusal_text(hr_user, kind), "code": "approval_not_permitted", "kind": kind},
                    status=403,
                )

        message = "You do not have access to this section."
        if hr_user.is_md and level == "view":
            # a section the Managing Director may look at but not change (permission_registry.MD_VIEW_ONLY)
            message = "The Managing Director can view this section but cannot change it."
        return JsonResponse({"error": "permission_denied", "message": message}, status=403)
