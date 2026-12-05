"""Production Payroll -> BiWeekly / Monthly consolidated windows (production_consolidation_views.py, 2026-12-04). One routes
file so these never edit the same lines as the rest of urls.py."""

from django.urls import path

from . import production_consolidation_views as v

urlpatterns = [
    path("payroll/production/consolidated/windows", v.consolidated_windows),
    path("payroll/production/consolidated/window", v.consolidated_window),
    path("payroll/production/consolidated/rows", v.consolidated_rows),
    path("payroll/production/consolidated/history", v.consolidated_history),
    path("payroll/production/consolidated/schedule", v.consolidated_schedule),
    path("payroll/production/consolidated/finalize", v.consolidated_finalize),
    path("payroll/production/consolidated/unlock", v.consolidated_unlock),
    path("payroll/production/consolidated/paid", v.consolidated_paid),
    path("payroll/production/consolidated/hold", v.consolidated_hold),
    path("payroll/production/consolidated/statement", v.consolidated_statement),
    path("payroll/production/consolidated/download/statement", v.consolidated_download_statement),
]
