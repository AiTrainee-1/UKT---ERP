"""/api/onboarding/... (HR, views.py) and /api/portal/onboarding/<token>/... (the candidate's portal, portal_views.py).
Included from api/urls.py."""

from django.urls import path

from . import portal_views, views

_C = "onboarding/candidates/<int:pk>"
_P = "portal/onboarding/<str:token>"

urlpatterns = [
    path("onboarding/overview", views.overview_view),
    path("onboarding/candidates", views.candidates_view),
    path("onboarding/candidates/check-code", views.check_code_view),
    path(_C, views.candidate_view),
    path(f"{_C}/resend-invitation", views.resend_invitation_view),
    path(f"{_C}/cancel", views.cancel_view),
    path(f"{_C}/reopen", views.reopen_view),
    path(f"{_C}/documents/<int:doc_id>/file", views.document_file_view),
    path(f"{_C}/review", views.review_view),
    path(f"{_C}/request-corrections", views.request_corrections_view),
    path(f"{_C}/request-document", views.request_document_view),
    path(f"{_C}/reveal", views.reveal_view),
    path(f"{_C}/employment", views.employment_view),
    path(f"{_C}/confirm-salary", views.confirm_salary_view),
    path(f"{_C}/letters", views.letters_view),
    path(f"{_C}/letters/<int:letter_id>/revoke", views.letter_revoke_view),
    path(f"{_C}/confirm-joining", views.confirm_joining_view),
    path(f"{_C}/validation", views.validation_view),
    path(f"{_C}/insert", views.insert_view),
    path(f"{_C}/tasks/<int:task_id>", views.task_view),
    path("onboarding/department-heads", views.department_heads_view),
    path("onboarding/history", views.history_view),
    path("onboarding/settings", views.settings_view),
    # the candidate's portal: public, the e-mailed link + the one-time code session are the key
    path(f"{_P}/state", portal_views.state_view),
    path(f"{_P}/sections/<str:key>", portal_views.section_view),
    path(f"{_P}/documents/<str:key>", portal_views.document_view),
    path(f"{_P}/documents/<str:key>/file", portal_views.document_file_view),
    path(f"{_P}/submit", portal_views.submit_view),
    path(f"{_P}/letters/<int:letter_id>/pdf", portal_views.letter_pdf_view),
    path(f"{_P}/letters/<int:letter_id>/acknowledge", portal_views.letter_ack_view),
    path(f"{_P}/language", portal_views.language_view),
]
