"""Employees -> Contractor Employees (contract_workforce/views.py): /api/contract-workforce/*."""

from django.urls import path

from . import views as v

urlpatterns = [
    path("contract-workforce/summary", v.summary),
    path("contract-workforce/lookups", v.lookups),
    path("contract-workforce/devices", v.devices),
    path("contract-workforce/contractors", v.contractors),
    path("contract-workforce/contractors/<int:pk>", v.contractor_detail),
    path("contract-workforce/workers", v.workers),
    path("contract-workforce/workers/<int:pk>", v.worker_detail),
    path("contract-workforce/workers/<int:pk>/leave", v.worker_leave),
    path("contract-workforce/workers/<int:pk>/enrol", v.worker_enrol),
    path("contract-workforce/workers/<int:pk>/presence", v.worker_presence),
    path("contract-workforce/presence", v.presence),
    path("contract-workforce/export", v.export),
]
