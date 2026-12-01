"""Routes of the HOD Employee Monitor (mobile app + Employee Web App, 2026-11-30; hod_monitor_views.py). Included from
api/urls.py."""

from django.urls import path

from .hod_monitor_views import (
    monitor_attendance,
    monitor_day,
    monitor_employees,
    monitor_journey,
    monitor_on_duty,
    monitor_request_detail,
    monitor_requests,
)

urlpatterns: list = [
    path("manager/monitor/employees", monitor_employees),
    path("manager/monitor/employees/<int:pk>/attendance", monitor_attendance),
    path("manager/monitor/employees/<int:pk>/day", monitor_day),
    path("manager/monitor/employees/<int:pk>/on-duty", monitor_on_duty),
    path("manager/monitor/employees/<int:pk>/requests", monitor_requests),
    path("manager/monitor/employees/<int:pk>/requests/<str:key>", monitor_request_detail),
    path("manager/monitor/journeys/<int:pk>", monitor_journey),
]
