"""/api/emergency-loans/... (views.py). Included from api/urls.py."""

from django.urls import path

from . import views

urlpatterns = [
    path("emergency-loans", views.loans_view),
    path("emergency-loans/settings", views.settings_view),
    path("emergency-loans/eligibility", views.eligibility_view),
    path("emergency-loans/forward-bulk", views.forward_bulk_view),
    path("emergency-loans/<int:pk>", views.loan_view),
    path("emergency-loans/<int:pk>/approve", views.approve_view),
    path("emergency-loans/<int:pk>/reject", views.reject_view),
    path("emergency-loans/<int:pk>/reopen", views.reopen_view),
    path("emergency-loans/<int:pk>/forward", views.forward_view),
    path("emergency-loans/<int:pk>/payments", views.payments_view),
]
