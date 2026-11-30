"""/api/vehicle-portal/... (the portal's own session) and /api/vehicle-portal-accounts/... (Account Management). Included
from api/urls.py. Neither is in the permission tree: tests_permission_tree.API_ALLOWLIST says why."""

from django.urls import path

from . import admin_views, views

_A = "vehicle-portal-accounts/<int:pk>"

urlpatterns = [
    path("vehicle-portal/login", views.portal_login),
    path("vehicle-portal/me", views.portal_me),
    path("vehicle-portal/logout", views.portal_logout),
    path("vehicle-portal-accounts", admin_views.accounts_view),
    path(_A, admin_views.account_view),
    path(f"{_A}/password", admin_views.password_view),
    path(f"{_A}/reveal-password", admin_views.reveal_password_view),
    path(f"{_A}/sign-out-everywhere", admin_views.sign_out_everywhere_view),
    path(f"{_A}/sessions", admin_views.sessions_view),
    path(f"{_A}/login-history", admin_views.login_history_view),
]
