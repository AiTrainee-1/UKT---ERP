"""/api/hr-automation/... (HR) and /api/portal/... (public) - views.py. Included from api/urls.py."""

from django.urls import path

from . import views

urlpatterns = [
    path("hr-automation/emails", views.emails_view),
    path("hr-automation/emails/preview", views.email_preview_view),
    path("hr-automation/emails/compose", views.email_compose_view),
    path("hr-automation/emails/<int:pk>", views.email_detail_view),
    path("hr-automation/emails/<int:pk>/attachments/<int:aid>", views.email_attachment_view),
    path("hr-automation/emails/<int:pk>/resend", views.email_resend_view),
    path("hr-automation/stats", views.stats_view),
    path("hr-automation/queue", views.queue_view),
    path("hr-automation/queue/<int:pk>/cancel", views.queue_cancel_view),
    path("hr-automation/queue/<int:pk>/send-now", views.queue_send_now_view),
    path("hr-automation/queue/<int:pk>/retry", views.queue_retry_view),
    path("hr-automation/variables", views.variables_view),
    path("hr-automation/letter-templates", views.letter_templates_view),
    path("hr-automation/letter-templates/<int:pk>", views.letter_template_view),
    path("hr-automation/letter-templates/<int:pk>/versions", views.letter_template_versions_view),
    path("hr-automation/letter-templates/<int:pk>/preview", views.letter_template_preview_view),
    path("hr-automation/letters", views.letters_view),
    path("hr-automation/letters/<int:pk>/pdf", views.letter_pdf_view),
    path("hr-automation/letters/<int:pk>/revoke", views.letter_revoke_view),
    path("hr-automation/activity", views.activity_view),
    path("hr-automation/settings", views.settings_view),
    path("hr-automation/portal-test-link", views.portal_test_link_view),
    # the external portals: public, the e-mailed expiring link + a one-time code are the key
    path("portal/<str:purpose>/<str:token>", views.portal_view),
    path("portal/<str:purpose>/<str:token>/otp", views.portal_otp_view),
    path("portal/<str:purpose>/<str:token>/verify", views.portal_verify_view),
    path("portal/<str:purpose>/<str:token>/logout", views.portal_logout_view),
]
