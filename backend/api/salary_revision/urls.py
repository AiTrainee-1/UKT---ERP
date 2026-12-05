"""Promotion & Increment routes (owner 2026-12-04), included from api/urls.py. `increments/staff/...` and
`increments/production/...` are guarded by increment.staff / increment.production (permission_tree.py: spelled out per
kind so each path maps to its page's key); salary-approval-settings by user_management.approval_workflow;
salary-approval/<token> is public (the expiring single-use token is the key: tests_permission_tree API_ALLOWLIST)."""

from django.urls import path

from . import views


def _kind_routes(kind: str) -> list:
    k = {"kind": kind}
    base = f"increments/{kind}"
    return [
        path(f"{base}/overview", views.overview_view, k),
        path(f"{base}/check", views.check_view, k),
        path(f"{base}/requests", views.requests_view, k),
        path(f"{base}/requests/<int:pk>", views.request_detail_view, k),
        path(f"{base}/requests/<int:pk>/submit", views.submit_view, k),
        path(f"{base}/requests/<int:pk>/resend", views.resend_view, k),
        path(f"{base}/requests/<int:pk>/cancel", views.cancel_view, k),
    ]


urlpatterns = [
    *_kind_routes("staff"),
    *_kind_routes("production"),
    path("salary-approval-settings", views.settings_view),
    path("salary-approval/<str:token>", views.public_view),
    path("salary-approval/<str:token>/decide", views.public_decide_view),
]
