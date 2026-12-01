"""Employees -> Contractor Employees (owner brief 2026-12-01, /hr/Contracters-emp): contractors, their workers, the device
user id each worker is enrolled under, the punches those ids make and each worker's present / absent day.

An ISOLATED module. A contract worker is NOT an Employee: no table here points at Employee, and nothing in payroll, the
attendance engine, leave, compensation, reports, the apps or notifications reads these tables. The rules live in
api/contract_workforce/; these are only the tables.

    Contractor            a labour contractor (firm, contact, the units it supplies)
    ContractWorker        one worker: code CW-0001, the device user id the SYSTEM gave them (900001 up), basic details
    ContractWorkerDevice  "enrolled on this device" (HR's tick) + the first / last punch that device saw from the worker;
                          device NULL = any device
    ContractPunch         one punch of a worker's device id (never an AttendanceLog): unique per worker, day, time, device
    ContractPresenceDay   one worker-day: present (written as punches arrive) or absent (written by the nightly job for the
                          days that are over); today's absent is worked out live. Unit and contractor are a snapshot.
"""

from django.db import models
from django.db.models import Q

from .attendance import BiometricDevice
from .core import Branch


class Contractor(models.Model):
    STATUS_ACTIVE = "active"
    STATUS_INACTIVE = "inactive"
    STATUSES = (STATUS_ACTIVE, STATUS_INACTIVE)

    name = models.TextField()
    firm_name = models.TextField(blank=True, default="")
    contact_person = models.TextField(blank=True, default="")
    phone = models.TextField(blank=True, default="")
    email = models.TextField(blank=True, default="")
    gstin = models.TextField(blank=True, default="")
    address = models.TextField(blank=True, default="")
    # the units (branches) this contractor supplies workers to; none = not tied to a unit
    units = models.ManyToManyField(Branch, blank=True, related_name="contractors", db_table="contract_contractor_units")
    status = models.TextField(default=STATUS_ACTIVE)  # active | inactive
    notes = models.TextField(blank=True, default="")
    created_by = models.TextField(blank=True, default="")
    updated_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "contract_contractors"
        ordering = ["name", "id"]

    def __str__(self) -> str:
        return self.name


class ContractWorker(models.Model):
    STATUS_ACTIVE = "active"
    STATUS_LEFT = "left"
    STATUSES = (STATUS_ACTIVE, STATUS_LEFT)

    code = models.TextField(unique=True)  # CW-0001, given by the system
    # the user id enrolled on the biometric devices: given by the system from its own range (900001 up), never an
    # Employee code. Every punch path checks this column BEFORE treating an id as an employee's or as unknown.
    device_user_id = models.TextField(unique=True)
    name = models.TextField()
    phone = models.TextField(blank=True, default="")
    gender = models.TextField(blank=True, default="")  # male | female | other | ""
    contractor = models.ForeignKey(Contractor, on_delete=models.PROTECT, related_name="workers")
    unit = models.ForeignKey(Branch, on_delete=models.SET_NULL, null=True, blank=True, related_name="contract_workers")
    work_type = models.TextField(blank=True, default="")
    joining_date = models.DateField(null=True, blank=True)
    status = models.TextField(default=STATUS_ACTIVE)  # active | left
    left_on = models.DateField(null=True, blank=True)  # the last working day
    id_proof_type = models.TextField(blank=True, default="")
    # the full number is kept; the API only ever returns it masked to the last 4 characters
    id_proof_number = models.TextField(blank=True, default="")
    notes = models.TextField(blank=True, default="")
    created_by = models.TextField(blank=True, default="")
    updated_by = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "contract_workers"
        ordering = ["code", "id"]
        indexes = [
            models.Index(fields=["contractor", "status"], name="contract_worker_contr_idx"),
            models.Index(fields=["unit", "status"], name="contract_worker_unit_idx"),
        ]

    def __str__(self) -> str:
        return f"{self.code} {self.name}"


class ContractWorkerDevice(models.Model):
    worker = models.ForeignKey(ContractWorker, on_delete=models.CASCADE, related_name="device_links")
    device = models.ForeignKey(
        BiometricDevice, on_delete=models.CASCADE, null=True, blank=True, related_name="contract_worker_links"
    )
    enrolled = models.BooleanField(default=False)
    enrolled_at = models.DateTimeField(null=True, blank=True)
    enrolled_by = models.TextField(blank=True, default="")
    first_punch_at = models.DateTimeField(null=True, blank=True)
    last_punch_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "contract_worker_devices"
        ordering = ["worker_id", "device_id", "id"]
        constraints = [
            models.UniqueConstraint(fields=["worker", "device"], name="contract_worker_device_unique"),
            # one "any device" row per worker (a NULL device is not equal to another NULL in a plain unique constraint)
            models.UniqueConstraint(
                fields=["worker"], condition=Q(device__isnull=True), name="contract_worker_any_device_unique"
            ),
        ]


class ContractPunch(models.Model):
    SOURCE_ADMS = "adms"
    SOURCE_CONNECTOR = "connector"
    SOURCE_FETCH = "fetch"
    SOURCE_SYNC = "sync"
    SOURCE_PUSH = "push"  # the JSON push endpoint (/api/biometric/punch)
    SOURCE_EXCEL = "excel"  # Attendance -> Manual Import and Punch View uploads
    SOURCES = (SOURCE_ADMS, SOURCE_CONNECTOR, SOURCE_FETCH, SOURCE_SYNC, SOURCE_PUSH, SOURCE_EXCEL)

    worker = models.ForeignKey(ContractWorker, on_delete=models.CASCADE, related_name="punches")
    date = models.DateField()
    time = models.TimeField()
    device_serial = models.TextField(blank=True, default="")
    device = models.ForeignKey(
        BiometricDevice, on_delete=models.SET_NULL, null=True, blank=True, related_name="contract_punches"
    )
    source = models.TextField(default=SOURCE_SYNC)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "contract_punches"
        ordering = ["date", "time", "id"]
        constraints = [
            models.UniqueConstraint(fields=["worker", "date", "time", "device_serial"], name="contract_punch_unique"),
        ]
        indexes = [models.Index(fields=["date"], name="contract_punch_date_idx")]


class ContractPresenceDay(models.Model):
    STATUS_PRESENT = "present"
    STATUS_ABSENT = "absent"
    STATUSES = (STATUS_PRESENT, STATUS_ABSENT)

    worker = models.ForeignKey(ContractWorker, on_delete=models.CASCADE, related_name="presence_days")
    date = models.DateField()
    status = models.TextField()  # present | absent
    first_punch = models.TimeField(null=True, blank=True)
    last_punch = models.TimeField(null=True, blank=True)
    punch_count = models.IntegerField(default=0)
    # snapshots, so a past day's headcount by unit / contractor stays what it was when the worker moves
    unit = models.ForeignKey(Branch, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    contractor = models.ForeignKey(Contractor, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "contract_presence_days"
        ordering = ["date", "worker_id"]
        constraints = [models.UniqueConstraint(fields=["worker", "date"], name="contract_presence_day_unique")]
        indexes = [models.Index(fields=["date", "status"], name="contract_presence_date_idx")]
