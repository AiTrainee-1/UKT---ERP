"""Production Payroll -> the pay-cycle schedule (production_schedule_views.py, 2026-12-03): the schedule, a preview of a
change, Reset and Remove generated payroll. One routes file so these never edit the same lines as the rest of urls.py."""

from django.urls import path

from . import production_schedule_views as v

urlpatterns = [
    path("payroll/production/schedule", v.production_schedule),
    path("payroll/production/schedule/preview", v.production_schedule_preview),
    path("payroll/production/schedule/reset", v.production_schedule_reset),
    path("payroll/production/schedule/remove-preview", v.production_schedule_remove_preview),
    path("payroll/production/schedule/remove", v.production_schedule_remove),
]
