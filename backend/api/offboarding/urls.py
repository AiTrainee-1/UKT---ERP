"""/api/offboarding/... (HR, views.py) and the public portals (portal_views.py): /api/portal/offboarding/<token>/...,
/api/portal/exit-clearance/<token>/... and /api/portal/settlement-review/<token>/... (each also with the purpose's own
spelling exit_clearance / settlement_review). Included from api/urls.py."""

from django.urls import path

from . import portal_views, views

_R = "offboarding/requests/<int:pk>"
_P = "portal/offboarding/<str:token>"

urlpatterns = [
    path("offboarding/overview", views.overview_view),
    path("offboarding/requests", views.requests_view),
    path(_R, views.request_view),
    path(f"{_R}/evidence", views.evidence_view),
    path(f"{_R}/decision", views.decision_view),
    path(f"{_R}/md-decision", views.md_decision_view),
    path(f"{_R}/lwd", views.lwd_view),
    path(f"{_R}/early-release", views.early_release_view),
    path(f"{_R}/notice-waiver", views.notice_waiver_view),
    path(f"{_R}/withdrawal", views.withdrawal_view),
    path(f"{_R}/handover", views.handover_view),
    path(f"{_R}/clearance", views.clearance_view),
    path(f"{_R}/clearance/<int:task_id>", views.clearance_task_view),
    path(f"{_R}/clearance/<int:task_id>/resend", views.clearance_resend_view),
    path(f"{_R}/clearance/<int:task_id>/file", views.clearance_file_view),
    path(f"{_R}/interview", views.interview_view),
    path(f"{_R}/settlement", views.settlement_view),
    path(f"{_R}/settlement/prepare", views.settlement_prepare_view),
    path(f"{_R}/settlement/items", views.settlement_items_view),
    path(f"{_R}/settlement/advance", views.settlement_advance_view),
    path(f"{_R}/settlement/paid", views.settlement_paid_view),
    path(f"{_R}/settlement/bank-file", views.settlement_bank_file_view),
    path(f"{_R}/letters", views.letters_view),
    path(f"{_R}/letters/<int:letter_id>/pdf", views.letter_pdf_view),
    path(f"{_R}/separation/validation", views.separation_validation_view),
    path(f"{_R}/separation", views.separation_view),
    path(f"{_R}/complete", views.complete_view),
    path(f"{_R}/tasks/<int:task_id>", views.task_view),
    path(f"{_R}/portal-link", views.portal_link_view),
    path("offboarding/history", views.history_view),
    path("offboarding/analytics", views.analytics_view),
    path("offboarding/settings", views.settings_view),
    # the employee's exit portal: public, the e-mailed link + the one-time code session are the key
    path(f"{_P}/state", portal_views.state_view),
    path(f"{_P}/handover", portal_views.handover_view),
    path(f"{_P}/interview", portal_views.interview_view),
    path(f"{_P}/contact", portal_views.contact_view),
    path(f"{_P}/query", portal_views.query_view),
    path(f"{_P}/withdrawal", portal_views.withdrawal_view),
    path(f"{_P}/documents/<int:letter_id>/pdf", portal_views.document_pdf_view),
]
for _spelling in ("exit-clearance", "exit_clearance"):
    urlpatterns += [
        path(f"portal/{_spelling}/<str:token>/state", portal_views.clearance_state_view),
        path(f"portal/{_spelling}/<str:token>/decide", portal_views.clearance_decide_view),
    ]
for _spelling in ("settlement-review", "settlement_review"):
    urlpatterns += [
        path(f"portal/{_spelling}/<str:token>/state", portal_views.review_state_view),
        path(f"portal/{_spelling}/<str:token>/decide", portal_views.review_decide_view),
    ]
