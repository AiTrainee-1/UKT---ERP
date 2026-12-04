"""Staff Payroll -> Payroll -> Rules: Automatic Payroll Generation (payroll_auto_generation_views.py, 2026-12-03). One
routes file so these never edit the same lines as the rest of urls.py."""

from django.urls import path

from . import payroll_auto_generation_views as v

urlpatterns = [
    path("payroll/auto-generation", v.auto_generation_config),
    path("payroll/auto-generation/runs", v.auto_generation_runs),
    path("payroll/auto-generation/run-now", v.auto_generation_run_now),
]
