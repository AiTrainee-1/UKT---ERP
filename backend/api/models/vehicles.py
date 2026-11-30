"""Company Vehicle (owner brief 2026-11-28): the company's vehicles, who uses them (permanently or for a trip), their
service and maintenance, their drivers. An independent module (sidebar: Recruitment section -> Company Vehicle); it reads
the HRMS employees and branches and changes nothing else. The rules live in api/vehicles/; these are only the tables.

    VehicleCategory             Two-Wheeler / Auto / Car / Lorry ... (Settings), with the service interval of its vehicles
    Vehicle                     one vehicle: registration, details, documents' expiry dates, operational status
    VehicleDriver               a driver: an HRMS employee or an external person, with the driving licence
    VehiclePermanentAssignment  a dedicated holder (employee and / or driver); to_date empty = the current one
    VehicleTrip                 a temporary assignment (a booking / trip): who, when, why, odometer, return
    VehicleServiceRecord        a service / maintenance / repair / accident / inspection, with its costs and invoice
    VehicleActivity             the module's own history: who did what, when
    VehicleSettings             one row (pk=1): assignment rules, alert days, notifications

Trips never overlap: services.create_trip checks it under a row lock on the vehicle, and migration 0200 adds a
PostgreSQL exclusion constraint (btree_gist) on (vehicle, [start, min(actual return, expected return))) for every trip
that is not cancelled, where the extension can be installed.
"""

from django.db import models
from django.db.models import Q
from django.db.models.functions import Lower

from .core import Branch, Employee


class VehicleCategory(models.Model):
    GROUP_TWO_WHEELER = "two_wheeler"
    GROUP_FOUR_WHEELER_OTHER = "four_wheeler_other"

    name = models.TextField()
    group = models.TextField(default=GROUP_FOUR_WHEELER_OTHER)  # two_wheeler | four_wheeler_other
    icon = models.TextField(blank=True, default="")  # a lucide icon name the portal shows (Bike, Car, Truck ...)
    is_active = models.BooleanField(default=True)
    sort = models.IntegerField(default=0)
    # Settings -> service intervals: a vehicle of this category is due for service this many days / km after its last
    service_interval_days = models.IntegerField(null=True, blank=True)
    service_interval_km = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "vehicle_categories"
        ordering = ["sort", "name", "id"]
        constraints = [models.UniqueConstraint(Lower("name"), name="vehicle_category_name_unique")]


class Vehicle(models.Model):
    """status is the operational status HR sets (an open service record sets under_service / under_maintenance until it
    is completed): active | under_service | under_maintenance | inactive | retired. Retired is permanent: the vehicle
    stays as read-only history. Availability (available / in use / permanent / overdue ...) is computed, never stored."""

    STATUS_ACTIVE = "active"
    STATUS_UNDER_SERVICE = "under_service"
    STATUS_UNDER_MAINTENANCE = "under_maintenance"
    STATUS_INACTIVE = "inactive"
    STATUS_RETIRED = "retired"

    # as shown (upper case, single spaces: "TN 39 AB 1234"); registration_key is the same without spaces or
    # punctuation ("TN39AB1234") and is what must be unique
    registration_no = models.TextField()
    registration_key = models.TextField(unique=True)
    name = models.TextField(blank=True, default="")
    make = models.TextField(blank=True, default="")
    model = models.TextField(blank=True, default="")
    category = models.ForeignKey(VehicleCategory, on_delete=models.PROTECT, related_name="vehicles")
    photo = models.FileField(upload_to="vehicles/photos/%Y/%m/", max_length=255, blank=True, default="")
    photo_name = models.TextField(blank=True, default="")
    year = models.IntegerField(null=True, blank=True)
    fuel_type = models.TextField(blank=True, default="")  # petrol | diesel | cng | electric | lpg | hybrid | other
    colour = models.TextField(blank=True, default="")
    seating_capacity = models.IntegerField(null=True, blank=True)
    load_capacity = models.TextField(blank=True, default="")  # free text: "1.5 tonnes", "750 kg"
    chassis_no = models.TextField(blank=True, default="")
    engine_no = models.TextField(blank=True, default="")
    branch = models.ForeignKey(Branch, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    notes = models.TextField(blank=True, default="")
    insurance_expiry = models.DateField(null=True, blank=True)
    fitness_expiry = models.DateField(null=True, blank=True)  # FC
    pollution_expiry = models.DateField(null=True, blank=True)  # PUC
    permit_expiry = models.DateField(null=True, blank=True)
    road_tax_expiry = models.DateField(null=True, blank=True)
    current_odometer = models.IntegerField(null=True, blank=True)  # km, the highest reading recorded
    last_service_on = models.DateField(null=True, blank=True)
    last_service_odometer = models.IntegerField(null=True, blank=True)
    status = models.TextField(default=STATUS_ACTIVE)
    status_reason = models.TextField(blank=True, default="")
    status_changed_at = models.DateTimeField(null=True, blank=True)
    status_changed_by = models.TextField(blank=True, default="")
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "vehicles"
        ordering = ["registration_no", "id"]
        indexes = [models.Index(fields=["status"], name="vehicles_status_idx")]


class VehicleDriver(models.Model):
    """A driver: linked to an HRMS employee (name / phone taken from the employee when left empty) or an external one."""

    employee = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    name = models.TextField()
    phone = models.TextField(blank=True, default="")
    licence_no = models.TextField(blank=True, default="")
    licence_class = models.TextField(blank=True, default="")  # LMV, MCWG, HGMV, TRANS ...
    licence_expiry = models.DateField(null=True, blank=True)
    photo = models.FileField(upload_to="vehicles/drivers/%Y/%m/", max_length=255, blank=True, default="")
    photo_name = models.TextField(blank=True, default="")
    branch = models.ForeignKey(Branch, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    is_active = models.BooleanField(default=True)
    notes = models.TextField(blank=True, default="")
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "vehicle_drivers"
        ordering = ["name", "id"]


class VehiclePermanentAssignment(models.Model):
    """A dedicated holder of a vehicle: an employee and / or a driver. to_date empty = the current one (at most one per
    vehicle). Changing the holder ends the current row and starts a new one, so the history stays."""

    vehicle = models.ForeignKey(Vehicle, on_delete=models.CASCADE, related_name="permanent_assignments")
    employee = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    driver = models.ForeignKey(VehicleDriver, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    employee_name = models.TextField(blank=True, default="")  # as it was, should the employee ever be deleted
    driver_name = models.TextField(blank=True, default="")
    from_date = models.DateField()
    to_date = models.DateField(null=True, blank=True)
    reason = models.TextField(blank=True, default="")
    assigned_by = models.TextField(blank=True, default="")
    assigned_at = models.DateTimeField(auto_now_add=True)
    ended_by = models.TextField(blank=True, default="")
    ended_at = models.DateTimeField(null=True, blank=True)
    end_reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "vehicle_permanent_assignments"
        ordering = ["-from_date", "-id"]
        constraints = [
            models.UniqueConstraint(
                fields=["vehicle"], condition=Q(to_date__isnull=True), name="vehicle_one_current_permanent"
            )
        ]


class VehicleTrip(models.Model):
    """A temporary assignment. status (stored): scheduled | active | returned | cancelled - scheduled / active is only
    what it was when last written; every answer computes it from the time (scheduled before the start, active after it,
    overdue past the expected return + Settings' grace minutes)."""

    STATUS_SCHEDULED = "scheduled"
    STATUS_ACTIVE = "active"
    STATUS_RETURNED = "returned"
    STATUS_CANCELLED = "cancelled"

    vehicle = models.ForeignKey(Vehicle, on_delete=models.CASCADE, related_name="trips")
    employee = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    employee_name = models.TextField(blank=True, default="")
    driver = models.ForeignKey(VehicleDriver, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    start_at = models.DateTimeField()
    expected_return_at = models.DateTimeField()
    actual_return_at = models.DateTimeField(null=True, blank=True)
    status = models.TextField(default=STATUS_SCHEDULED)
    purpose = models.TextField(blank=True, default="")
    destination = models.TextField(blank=True, default="")
    start_odometer = models.IntegerField(null=True, blank=True)
    end_odometer = models.IntegerField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    return_remarks = models.TextField(blank=True, default="")  # fuel / condition on return
    holder_released = models.BooleanField(default=False)  # a permanent holder released the vehicle for this trip
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)
    returned_by = models.TextField(blank=True, default="")
    returned_at = models.DateTimeField(null=True, blank=True)  # when the return was recorded
    cancelled_by = models.TextField(blank=True, default="")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.TextField(blank=True, default="")
    overdue_notified_at = models.DateTimeField(null=True, blank=True)  # the overdue email went (Settings switch)

    class Meta:
        db_table = "vehicle_trips"
        ordering = ["-start_at", "-id"]
        indexes = [
            models.Index(fields=["vehicle", "start_at"], name="vehicle_trips_vehicle_start"),
            models.Index(fields=["employee", "start_at"], name="vehicle_trips_employee_start"),
            models.Index(fields=["status", "expected_return_at"], name="vehicle_trips_status_due"),
        ]
        constraints = [
            models.CheckConstraint(
                condition=Q(expected_return_at__gt=models.F("start_at")), name="vehicle_trip_return_after_start"
            )
        ]


class VehicleServiceRecord(models.Model):
    """An open record keeps its vehicle under_service (service, inspection) or under_maintenance (maintenance, repair,
    accident) until it is completed or cancelled. cost_total = cost_parts + cost_labour when either is given."""

    TYPE_SERVICE = "service"
    TYPE_MAINTENANCE = "maintenance"
    TYPE_REPAIR = "repair"
    TYPE_ACCIDENT = "accident"
    TYPE_INSPECTION = "inspection"

    STATUS_OPEN = "open"
    STATUS_COMPLETED = "completed"
    STATUS_CANCELLED = "cancelled"

    vehicle = models.ForeignKey(Vehicle, on_delete=models.CASCADE, related_name="service_records")
    service_type = models.TextField(default=TYPE_SERVICE)
    reason = models.TextField(blank=True, default="")
    provider_name = models.TextField(blank=True, default="")
    provider_phone = models.TextField(blank=True, default="")
    start_date = models.DateField()
    expected_completion = models.DateField(null=True, blank=True)
    actual_completion = models.DateField(null=True, blank=True)
    odometer = models.IntegerField(null=True, blank=True)
    cost_parts = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    cost_labour = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    cost_total = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    invoice = models.FileField(upload_to="vehicles/invoices/%Y/%m/", max_length=255, blank=True, default="")
    invoice_name = models.TextField(blank=True, default="")
    invoice_content_type = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")
    status = models.TextField(default=STATUS_OPEN)
    created_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)
    completed_by = models.TextField(blank=True, default="")
    completed_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.TextField(blank=True, default="")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancel_reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "vehicle_service_records"
        ordering = ["-start_date", "-id"]
        indexes = [models.Index(fields=["vehicle", "status"], name="vehicle_service_vehicle_status")]


class VehicleActivity(models.Model):
    """The module's history: one line per change (who, when, what). vehicle is empty for a change that is not about one
    vehicle (a category, a driver, the settings); ref_type / ref_id name the record (trip, service, driver, category)."""

    vehicle = models.ForeignKey(Vehicle, null=True, blank=True, on_delete=models.CASCADE, related_name="activity")
    event = models.TextField()
    title = models.TextField()
    detail = models.TextField(blank=True, default="")
    actor = models.TextField(blank=True, default="")
    data = models.JSONField(default=dict, blank=True)
    ref_type = models.TextField(blank=True, default="")
    ref_id = models.IntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "vehicle_activity"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["vehicle", "created_at"], name="vehicle_activity_vehicle_at")]


def _default_notify_emails():
    return []


class VehicleSettings(models.Model):
    """One row (pk=1), company-wide: Company Vehicle -> Settings. The service intervals are on each category."""

    max_trip_hours = models.IntegerField(default=72)  # the longest temporary assignment; 0 = no limit
    overdue_grace_minutes = models.IntegerField(default=30)
    require_purpose = models.BooleanField(default=True)
    allow_temp_on_permanent = models.BooleanField(default=False)
    one_active_per_employee = models.BooleanField(default=False)
    booking_days_ahead = models.IntegerField(default=30)  # how far ahead a trip may be booked
    document_alert_days = models.IntegerField(default=30)  # insurance / FC / PUC / permit / road tax
    licence_alert_days = models.IntegerField(default=30)
    service_alert_days = models.IntegerField(default=15)
    service_alert_km = models.IntegerField(default=500)
    # Emails to HR when a trip becomes overdue (email_catalog "vehicle_overdue"): OFF unless HR turns it on
    notify_overdue_email = models.BooleanField(default=False)
    notify_emails = models.JSONField(default=_default_notify_emails, blank=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "vehicle_settings"

    @classmethod
    def get(cls) -> "VehicleSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj

    @classmethod
    def read(cls) -> "VehicleSettings":
        """The settings without writing anything (a GET never inserts the row): the stored row or the defaults."""
        return cls.objects.filter(pk=1).first() or cls(pk=1)
