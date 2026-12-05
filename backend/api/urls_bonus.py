"""Bonus Management (api/bonus/views.py): the hub, the Staff Bonus and Production Bonus pages and their settings.

The category addresses are written out for each category (bonus/staff/..., bonus/production/...) rather than matched with
a <category> parameter, so that "bonus/calculate" and the other addresses of the single Bonus page before the split keep
reaching their own views, and every address is a real path the permission tree can map (permission_tree.py).
"""

from django.urls import path

from .bonus import views
from .bonus.rules import CATEGORIES

urlpatterns = [
    path("bonus/summary", views.summary),
    # the single Bonus page's addresses (both categories at once, each employee with their own category's rules)
    path("bonus/calculate", views.legacy_calculate),
    path("bonus/generate", views.legacy_generate),
    path("bonus/export", views.legacy_export),
    path("bonus", views.legacy_list),
    path("bonus/<int:pk>", views.legacy_detail),
]

for _category in CATEGORIES:
    _kw = {"category": _category}
    urlpatterns += [
        path(f"bonus/{_category}", views.register, _kw),
        path(f"bonus/{_category}/calculate", views.calculate, _kw),
        path(f"bonus/{_category}/generate", views.generate, _kw),
        path(f"bonus/{_category}/export", views.export, _kw),
        path(f"bonus/{_category}/<int:pk>", views.detail, _kw),
        path(f"bonus/{_category}/<int:pk>/history", views.history, _kw),
        path(f"bonus-settings/{_category}", views.settings_view, _kw),
    ]
