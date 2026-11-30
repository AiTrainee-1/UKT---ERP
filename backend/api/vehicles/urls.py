"""/api/vehicles/... (views.py). Included from api/urls.py. Permission keys: permission_tree.py VEHICLES."""

from django.urls import path

from . import views

_V = "vehicles/<int:pk>"

urlpatterns = [
    path("vehicles", views.vehicles_view),
    path("vehicles/lookups", views.lookups_view),
    path("vehicles/people", views.people_view),
    path("vehicles/dashboard", views.dashboard_view),
    path("vehicles/activity", views.activity_view),
    path(_V, views.vehicle_view),
    path(f"{_V}/status", views.vehicle_status_view),
    path(f"{_V}/photo", views.vehicle_photo_view),
    path(f"{_V}/permanent", views.permanent_view),
    path(f"{_V}/permanent/end", views.permanent_end_view),
    path("vehicles/permanent", views.permanent_list_view),
    path("vehicles/availability", views.availability_view),
    path("vehicles/trips", views.trips_view),
    path("vehicles/trips/<int:pk>", views.trip_view),
    path("vehicles/trips/<int:pk>/return", views.trip_return_view),
    path("vehicles/trips/<int:pk>/cancel", views.trip_cancel_view),
    path("vehicles/service", views.service_list_view),
    path("vehicles/service/<int:pk>", views.service_view),
    path("vehicles/service/<int:pk>/complete", views.service_complete_view),
    path("vehicles/service/<int:pk>/cancel", views.service_cancel_view),
    path("vehicles/service/<int:pk>/invoice", views.service_invoice_view),
    path("vehicles/drivers", views.drivers_view),
    path("vehicles/drivers/<int:pk>", views.driver_view),
    path("vehicles/drivers/<int:pk>/photo", views.driver_photo_view),
    path("vehicles/reports", views.reports_catalog_view),
    path("vehicles/reports/<str:kind>", views.report_view),
    path("vehicles/reports/<str:kind>/export", views.report_export_view),
    path("vehicles/categories", views.categories_view),
    path("vehicles/categories/<int:pk>", views.category_view),
    path("vehicles/settings", views.settings_view),
]
