"""Employee Profile redesign + Documents (2026-12-01): employee_profile_views.py. Included from api/urls.py."""

from django.urls import path

from . import employee_profile_views as views

_E = "employees/<int:pk>"
_D = f"{_E}/documents"

urlpatterns = [
    path(f"{_E}/profile", views.employee_profile),
    path(f"{_E}/profile/history", views.employee_profile_history),
    path(f"{_E}/profile/<str:section>", views.employee_profile_section),
    path(_D, views.employee_documents_view),
    path(f"{_D}/shares/<int:share_id>", views.employee_document_share_revoke),
    path(f"{_D}/<str:key>/file", views.employee_document_file),
    path(f"{_D}/<str:key>/replace", views.employee_document_replace),
    path(f"{_D}/<str:key>/history", views.employee_document_history),
    path(f"{_D}/<str:key>/share", views.employee_document_share),
    path(f"{_D}/<str:key>/shares/<int:share_id>", views.employee_document_share_revoke),
    # the public side of a share link: no login, the token is the key (employee_documents.open_shared)
    path("shared-docs/<str:token>", views.shared_document),
]
