"""The Company Vehicle module's vocabularies: statuses, their labels and colours, types, document kinds, report kinds."""

from __future__ import annotations

MODULE = "vehicles"  # audit_utils.log_action module and the email catalog module

# ── the vehicle's operational status (stored, set by HR or by an open service record) ──
VEHICLE_STATUSES = ("active", "under_service", "under_maintenance", "inactive", "retired")
VEHICLE_STATUS_LABEL = {
    "active": "Active",
    "under_service": "Under service",
    "under_maintenance": "Under maintenance",
    "inactive": "Inactive",
    "retired": "Retired",
}
OUT_OF_SERVICE = ("under_service", "under_maintenance")
OFF_FLEET = ("inactive", "retired")

# ── availability (computed, never stored): the dashboard's card status and its colour (the owner's colours) ──
AVAILABILITY = ("available", "in_use", "overdue", "permanent", "service", "inactive", "retired")
AVAILABILITY_LABEL = {
    "available": "Available",
    "in_use": "In use",
    "overdue": "Overdue return",
    "permanent": "Permanently assigned",
    "service": "Under service / maintenance",
    "inactive": "Inactive",
    "retired": "Retired",
}
AVAILABILITY_COLOUR = {
    "available": "green",
    "in_use": "blue",
    "overdue": "red",
    "permanent": "purple",
    "service": "orange",
    "inactive": "grey",
    "retired": "grey",
}

# ── a trip's status (computed from the time; stored: scheduled | active | returned | cancelled) ──
TRIP_STATUSES = ("scheduled", "active", "overdue", "returned", "cancelled")
TRIP_STATUS_LABEL = {
    "scheduled": "Scheduled",
    "active": "Out now",
    "overdue": "Overdue",
    "returned": "Returned",
    "cancelled": "Cancelled",
}
TRIP_STATUS_COLOUR = {
    "scheduled": "slate",
    "active": "blue",
    "overdue": "red",
    "returned": "green",
    "cancelled": "grey",
}

# ── service & maintenance ──
SERVICE_TYPES = ("service", "maintenance", "repair", "accident", "inspection")
SERVICE_TYPE_LABEL = {
    "service": "Service",
    "maintenance": "Maintenance",
    "repair": "Repair",
    "accident": "Accident",
    "inspection": "Inspection",
}
# what an open record of each type makes the vehicle
SERVICE_TYPE_VEHICLE_STATUS = {
    "service": "under_service",
    "inspection": "under_service",
    "maintenance": "under_maintenance",
    "repair": "under_maintenance",
    "accident": "under_maintenance",
}
SERVICE_STATUSES = ("open", "completed", "cancelled")
SERVICE_STATUS_LABEL = {"open": "Open", "completed": "Completed", "cancelled": "Cancelled"}

# ── categories ──
CATEGORY_GROUPS = ("two_wheeler", "four_wheeler_other")
CATEGORY_GROUP_LABEL = {"two_wheeler": "Two-wheeler", "four_wheeler_other": "Four-wheeler / other"}

FUEL_TYPES = ("petrol", "diesel", "cng", "electric", "lpg", "hybrid", "other")
FUEL_TYPE_LABEL = {
    "petrol": "Petrol",
    "diesel": "Diesel",
    "cng": "CNG",
    "electric": "Electric",
    "lpg": "LPG",
    "hybrid": "Hybrid",
    "other": "Other",
}

# ── document expiries: (kind, Vehicle field, label) ──
DOCUMENTS = (
    ("insurance", "insurance_expiry", "Insurance"),
    ("fitness", "fitness_expiry", "Fitness certificate (FC)"),
    ("pollution", "pollution_expiry", "Pollution (PUC)"),
    ("permit", "permit_expiry", "Permit"),
    ("road_tax", "road_tax_expiry", "Road tax"),
)

# ── reports ──
REPORT_KINDS = (
    "availability",
    "daily_usage",
    "employee_usage",
    "assignment_history",
    "service_history",
    "maintenance_expenses",
)

# ── uploads ──
MAX_UPLOAD_BYTES = 10 * 1024 * 1024
PHOTO_EXTENSIONS = ("jpg", "jpeg", "png", "webp")
INVOICE_EXTENSIONS = ("pdf", "jpg", "jpeg", "png", "webp")

# ── lists ──
DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 500
