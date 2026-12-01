"""Routes of the Forms module (HR: /api/forms/..., the employee's link: /api/public/forms/...). Included from
api/urls.py."""

from django.urls import path

from . import views

urlpatterns: list = [
    path("forms", views.forms_view),
    path("forms/field-catalog", views.field_catalog_view),
    path("forms/<int:pk>", views.form_view),
    path("forms/<int:pk>/status", views.form_status_view),
    path("forms/<int:pk>/regenerate-link", views.form_regenerate_link_view),
    path("forms/<int:pk>/stats", views.form_stats_view),
    path("forms/<int:pk>/not-responded", views.form_not_responded_view),
    path("forms/<int:pk>/submissions", views.form_submissions_view),
    path("forms/submissions/<int:sid>", views.submission_view),
    path("forms/submissions/<int:sid>/decide", views.submission_decide_view),
    path("forms/submissions/<int:sid>/request-correction", views.submission_correction_view),
    path("forms/submissions/<int:sid>/apply", views.submission_apply_view),
    path("forms/submissions/<int:sid>/file/<int:field_id>", views.submission_file_link_view),
    path("forms/files/<int:vid>", views.file_view),
    # the employee's link: no login (throttled per address; identity = employee code + date of birth)
    path("public/forms/<str:token>", views.public_form_view),
    path("public/forms/<str:token>/identify", views.public_identify_view),
    path("public/forms/<str:token>/submit", views.public_submit_view),
]
