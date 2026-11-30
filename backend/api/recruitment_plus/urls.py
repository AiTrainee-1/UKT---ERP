"""/api/recruitment/... (HR) and /api/careers/... (public) of Recruitment & Workforce - views.py. Included from api/urls.py.
The MD's list of requirements waiting for the MD is md_portal/routes/recruitment.py (/api/md/recruitment/requisitions)."""

from django.urls import path

from . import views

urlpatterns = [
    path("recruitment/workforce/headcount", views.headcount_view),
    path("recruitment/workforce/headcount/history", views.headcount_history_view),
    path("recruitment/requisitions", views.requisitions_view),
    path("recruitment/requisitions/suggestions", views.requisition_suggestions_view),
    path("recruitment/requisitions/<int:pk>", views.requisition_view),
    path("recruitment/requisitions/<int:pk>/<str:action>", views.requisition_action_view),
    path("recruitment/openings", views.openings_view),
    path("recruitment/openings/<int:pk>", views.opening_view),
    path("recruitment/openings/<int:pk>/<str:action>", views.opening_action_view),
    path("recruitment/applicants", views.applicants_view),
    path("recruitment/applicants/bulk", views.applicants_bulk_view),
    path("recruitment/applicants/<int:pk>", views.applicant_view),
    path("recruitment/applicants/<int:pk>/stage", views.applicant_stage_view),
    path("recruitment/applicants/<int:pk>/screen", views.applicant_screen_view),
    path("recruitment/applicants/<int:pk>/resume", views.applicant_resume_view),
    path("recruitment/applicants/<int:pk>/start-onboarding", views.applicant_onboarding_view),
    path("recruitment/applicants/<int:pk>/interviews", views.applicant_interviews_view),
    path("recruitment/interviews", views.interviews_view),
    path("recruitment/interviews/<int:pk>", views.interview_view),
    path("recruitment/interviews/<int:pk>/send-invite", views.interview_invite_view),
    path("recruitment/settings", views.settings_view),
    path("recruitment/resume-screening/ai-status", views.ai_status_view),
    path("recruitment/resume-screening/candidates/<int:pk>/rescreen", views.rescreen_view),
    # the public careers page: no login (throttled per address; Settings careers_enabled)
    path("careers", views.careers_view),
    path("careers/logo", views.careers_logo_view),
    path("careers/<str:slug>", views.career_view),
    path("careers/<str:slug>/apply", views.career_apply_view),
]
