"""/api/missed-payroll/... (views.py)."""

from django.urls import path

from . import views

urlpatterns = [
    path("employees", views.employees),
    path("entry", views.entry),
    path("generate", views.generate),
    # Move to Missed Payroll (staff, from the Staff Payroll pages once the month is finalized; 2026-12-03)
    path("move", views.move),
    path("clear", views.clear),
    path("unclear", views.unclear),
    path("discard", views.discard),
    path("done", views.done),
    path("paid", views.paid),
    # payment batches (one per Mark as Paid, 2026-12-03)
    path("batches", views.batch_list),
    path("batch", views.batch_view),
    path("bank-check", views.bank_check),
    path("download/report", views.download_report),
    path("download/statement", views.download_statement),
    path("download/bank-file", views.download_bank_file),
]
