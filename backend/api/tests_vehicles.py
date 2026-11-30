"""Company Vehicle (api/vehicles/, migration 0200): vehicles, trips (no overlaps), permanent holders, service, drivers,
dashboard, reports + exports, settings, the overdue email (always mocked: this dev machine really sends email),
permissions (View / Edit, following Recruitment until a role sets it) and branch scope.

Run: DB_NAME=uktex_vehicles python manage.py test api.tests_vehicles --noinput
"""

from __future__ import annotations

import io
import threading
from datetime import timedelta
from types import SimpleNamespace
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import IntegrityError, connection, connections, transaction
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone

from .clock import ist_today
from .jwt_utils import sign_token
from .models import (
    Branch,
    Employee,
    HRUser,
    Role,
    Vehicle,
    VehicleActivity,
    VehicleCategory,
    VehicleDriver,
    VehiclePermanentAssignment,
    VehicleServiceRecord,
    VehicleSettings,
    VehicleTrip,
)
from .vehicles import constants as C
from .vehicles import notifications, records, services
from .vehicles.records import VehicleError

BASE = "/api/vehicles"


def bearer(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


def png_bytes(size=(64, 48)) -> bytes:
    from PIL import Image

    out = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(out, format="PNG")
    return out.getvalue()


def iso(dt) -> str:
    return dt.isoformat()


@override_settings(EMAIL_ALLOW_SENDING=False)
class VehicleBase(TestCase):
    def setUp(self):
        # nothing in these tests may reach a mail server
        mock.patch("api.email_service.smtplib.SMTP").start()
        mock.patch("api.email_service.smtplib.SMTP_SSL").start()
        self.addCleanup(mock.patch.stopall)
        self.admin = HRUser.objects.create(username="veh_admin", password_hash="x", is_super_admin=True)
        self.hr = bearer(self.admin)
        self.branch = Branch.objects.create(name="Veh Head Office", code="VEHHO", is_head_office=True)
        self.other_branch = Branch.objects.create(name="Veh Unit 2", code="VEHU2")
        self.car = VehicleCategory.objects.create(name="Test Car", group="four_wheeler_other", icon="Car", sort=1)
        self.bike = VehicleCategory.objects.create(name="Test Bike", group="two_wheeler", icon="Bike", sort=2)
        self.emp = Employee.objects.create(
            employee_code="V100", first_name="Arun", last_name="Kumar", status="active", branch=self.branch
        )
        self.emp2 = Employee.objects.create(
            employee_code="V101", first_name="Meena", last_name="R", status="active", branch=self.branch
        )
        self.emp_other = Employee.objects.create(
            employee_code="V200", first_name="Ravi", last_name="S", status="active", branch=self.other_branch
        )
        VehicleSettings.objects.update_or_create(pk=1, defaults={})
        self.now = timezone.now().replace(microsecond=0)

    # ── helpers ──

    def login(self, permissions, branch=None):
        role = Role.objects.create(name=f"VEH role {Role.objects.count()}", permissions=permissions)
        user = HRUser.objects.create(
            username=f"veh_{HRUser.objects.count()}", password_hash="x", role=role, category="admin", branch=branch
        )
        return bearer(user)

    def get(self, path, headers=None, **params):
        return self.client.get(f"{BASE}{path}", params, **(headers or self.hr))

    def post(self, path, body=None, headers=None):
        return self.client.post(f"{BASE}{path}", body or {}, content_type="application/json", **(headers or self.hr))

    def patch(self, path, body, headers=None):
        return self.client.patch(f"{BASE}{path}", body, content_type="application/json", **(headers or self.hr))

    def put(self, path, body, headers=None):
        return self.client.put(f"{BASE}{path}", body, content_type="application/json", **(headers or self.hr))

    def vehicle(self, reg="TN 39 AB 1234", category=None, branch=None, **extra) -> Vehicle:
        body = {
            "registrationNo": reg,
            "categoryId": (category or self.car).pk,
            "make": "Tata",
            "model": "Ace",
            "branchId": (branch or self.branch).pk,
            **extra,
        }
        r = self.post("", body)
        self.assertEqual(r.status_code, 201, r.content)
        return Vehicle.objects.get(pk=r.json()["id"])

    def book(self, vehicle, start, end, employee=None, expect=201, **extra):
        body = {
            "vehicleId": vehicle.pk,
            "employeeId": (employee or self.emp).pk,
            "startAt": iso(start),
            "expectedReturnAt": iso(end),
            "purpose": "Bank visit",
            **extra,
        }
        r = self.post("/trips", body)
        self.assertEqual(r.status_code, expect, r.content)
        return r.json()

    def settings(self, **fields):
        VehicleSettings.objects.filter(pk=1).update(**fields)


# ─────────────────────────── vehicles ───────────────────────────


class VehicleCrudTests(VehicleBase):
    def test_create_normalises_the_registration_and_refuses_a_duplicate(self):
        v = self.vehicle("tn-39  ab 1234 ")
        self.assertEqual(v.registration_no, "TN-39 AB 1234")
        self.assertEqual(v.registration_key, "TN39AB1234")
        self.assertEqual(v.name, "Tata Ace")
        r = self.post("", {"registrationNo": "TN39AB1234", "categoryId": self.car.pk})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["code"], "duplicate_registration")
        self.assertEqual(r.json()["conflict"]["id"], v.pk)
        self.assertEqual(Vehicle.objects.count(), 1)

    def test_create_validates_its_fields(self):
        self.assertEqual(self.post("", {"categoryId": self.car.pk}).status_code, 400)
        self.assertEqual(self.post("", {"registrationNo": "KA01"}).status_code, 400)
        r = self.post("", {"registrationNo": "KA01", "categoryId": self.car.pk, "fuelType": "steam"})
        self.assertEqual(r.status_code, 400)
        r = self.post("", {"registrationNo": "KA01", "categoryId": self.car.pk, "year": 1800})
        self.assertEqual(r.status_code, 400)
        self.car.is_active = False
        self.car.save()
        r = self.post("", {"registrationNo": "KA01", "categoryId": self.car.pk})
        self.assertEqual(r.json()["code"], "category_inactive")

    def test_edit_records_the_changes_and_the_detail_has_everything(self):
        v = self.vehicle(insuranceExpiry=(ist_today() + timedelta(days=10)).isoformat())
        r = self.patch(f"/{v.pk}", {"colour": "White", "seatingCapacity": 2, "notes": "Goods carrier"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["colour"], "White")
        line = VehicleActivity.objects.filter(vehicle=v, event="vehicle_updated").get()
        self.assertIn("colour", line.data["changes"])
        detail = self.get(f"/{v.pk}").json()
        for key in (
            "permanentHistory",
            "trips",
            "service",
            "activity",
            "stats",
            "availability",
            "alerts",
            "serviceDue",
        ):
            self.assertIn(key, detail)
        self.assertEqual(detail["availability"]["status"], "available")
        self.assertEqual(detail["alerts"][0]["kind"], "insurance")
        self.assertEqual(detail["alerts"][0]["daysLeft"], 10)
        listed = self.get("").json()
        self.assertEqual(listed["total"], 1)
        self.assertEqual(listed["counts"]["available"], 1)

    def test_photo_upload_signed_link_and_token(self):
        r = self.client.post(
            f"{BASE}",
            {
                "registrationNo": "TN 01 X 1",
                "categoryId": str(self.car.pk),
                "photo": SimpleUploadedFile("van.png", png_bytes(), content_type="image/png"),
            },
            **self.hr,
        )
        self.assertEqual(r.status_code, 201, r.content)
        url = r.json()["photoUrl"]
        self.assertIn(f"/api/vehicles/{r.json()['id']}/photo?v=", url)
        path = url[url.index("/api/") :]
        ok = self.client.get(path)  # an <img>: no token
        self.assertEqual(ok.status_code, 200)
        self.assertTrue(ok.content[:3] == b"\xff\xd8\xff" or ok.content[:4] == b"\x89PNG")
        self.assertEqual(self.client.get(path[:-3] + "abc").status_code, 404)
        self.assertEqual(self.client.get(f"/api/vehicles/{r.json()['id']}/photo").status_code, 401)
        self.assertEqual(self.client.get(f"/api/vehicles/{r.json()['id']}/photo", **self.hr).status_code, 200)
        bad = self.client.post(
            f"{BASE}",
            {"registrationNo": "TN 01 X 2", "categoryId": str(self.car.pk),
             "photo": SimpleUploadedFile("van.exe", b"MZ", content_type="application/octet-stream")},
            **self.hr,
        )  # fmt: skip
        self.assertEqual(bad.status_code, 400)
        self.assertEqual(bad.json()["code"], "invalid_file")

    def test_status_rules_and_retired_is_read_only(self):
        v = self.vehicle()
        self.assertEqual(self.post(f"/{v.pk}/status", {"status": "under_service"}).json()["code"], "reason_required")
        r = self.post(f"/{v.pk}/status", {"status": "under_service", "reason": "Brakes"})
        self.assertEqual(r.json()["availability"]["status"], "service")
        self.assertEqual(r.json()["availability"]["colour"], "orange")
        self.assertEqual(self.post(f"/{v.pk}/status", {"status": "active"}).status_code, 200)
        r = self.post(f"/{v.pk}/status", {"status": "retired", "reason": "Sold"})
        self.assertEqual(r.json()["availability"]["status"], "retired")
        self.assertTrue(r.json()["isReadOnly"])
        self.assertEqual(self.patch(f"/{v.pk}", {"colour": "Red"}).json()["code"], "retired")
        self.assertEqual(self.post(f"/{v.pk}/status", {"status": "active"}).json()["code"], "retired")
        trip = self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2), expect=409)
        self.assertEqual(trip["reason"], "retired")

    def test_retire_needs_no_bookings_and_no_permanent_holder(self):
        v = self.vehicle()
        self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2))
        r = self.post(f"/{v.pk}/status", {"status": "retired", "reason": "Sold"})
        self.assertEqual(r.json()["code"], "has_bookings")


# ─────────────────────────── trips ───────────────────────────


class TripTests(VehicleBase):
    def test_overlap_is_refused_and_adjacent_is_fine(self):
        v = self.vehicle()
        t0 = self.now + timedelta(hours=1)
        first = self.book(v, t0, t0 + timedelta(hours=2))
        self.assertEqual(first["status"], "scheduled")
        clash = self.book(v, t0 + timedelta(hours=1), t0 + timedelta(hours=3), employee=self.emp2, expect=409)
        self.assertEqual(clash["code"], "overlap")
        self.assertEqual(clash["conflict"]["id"], first["id"])
        self.book(v, t0 + timedelta(hours=2), t0 + timedelta(hours=3), employee=self.emp2)  # [10,12) then [12,13)
        inside = self.book(v, t0 + timedelta(minutes=30), t0 + timedelta(minutes=45), expect=409)
        self.assertEqual(inside["code"], "overlap")

    def test_a_cancelled_trip_frees_the_window(self):
        v = self.vehicle()
        t0 = self.now + timedelta(hours=1)
        first = self.book(v, t0, t0 + timedelta(hours=2))
        self.assertEqual(self.post(f"/trips/{first['id']}/cancel", {}).json()["code"], "reason_required")
        r = self.post(f"/trips/{first['id']}/cancel", {"reason": "Not needed"})
        self.assertEqual(r.json()["status"], "cancelled")
        self.book(v, t0, t0 + timedelta(hours=2), employee=self.emp2)

    def test_return_frees_the_vehicle_from_its_actual_return(self):
        v = self.vehicle()
        start = self.now - timedelta(hours=1)
        trip = self.book(v, start, self.now + timedelta(hours=3), startOdometer=1000)
        self.assertEqual(trip["status"], "active")
        dash = self.get("/dashboard").json()
        self.assertEqual(dash["vehicles"][0]["status"], "in_use")
        self.assertEqual(dash["vehicles"][0]["colour"], "blue")
        self.assertEqual(dash["counts"]["inUse"], 1)
        # a booking inside the planned window is refused while it is out
        self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2), employee=self.emp2, expect=409)
        r = self.post(f"/trips/{trip['id']}/return", {"endOdometer": 999})
        self.assertEqual(r.status_code, 400)
        r = self.post(f"/trips/{trip['id']}/return", {"endOdometer": 1042, "remarks": "Full tank"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["status"], "returned")
        self.assertEqual(r.json()["distanceKm"], 42)
        v.refresh_from_db()
        self.assertEqual(v.current_odometer, 1042)
        self.assertEqual(self.get("/dashboard").json()["vehicles"][0]["status"], "available")
        self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2), employee=self.emp2)
        self.assertEqual(self.post(f"/trips/{trip['id']}/return", {}).json()["code"], "already_returned")

    def test_a_future_trip_cannot_be_returned_and_rules_of_settings(self):
        v = self.vehicle()
        future = self.book(v, self.now + timedelta(hours=5), self.now + timedelta(hours=6))
        self.assertEqual(self.post(f"/trips/{future['id']}/return", {}).json()["code"], "not_started")
        r = self.book(v, self.now + timedelta(days=1), self.now + timedelta(days=5), expect=400)
        self.assertEqual(r["code"], "too_long")
        r = self.book(v, self.now + timedelta(days=40), self.now + timedelta(days=40, hours=1), expect=400)
        self.assertEqual(r["code"], "too_far_ahead")
        r = self.book(v, self.now + timedelta(hours=8), self.now + timedelta(hours=9), purpose="", expect=400)
        self.assertEqual(r["code"], "purpose_required")
        r = self.book(v, self.now + timedelta(hours=9), self.now + timedelta(hours=8), expect=400)
        self.assertEqual(r["code"], "invalid_window")
        self.settings(require_purpose=False)
        self.book(v, self.now + timedelta(hours=8), self.now + timedelta(hours=9), purpose="")

    def test_overdue_uses_the_grace_minutes(self):
        v = self.vehicle()
        trip = self.book(v, self.now - timedelta(hours=2), self.now - timedelta(minutes=30))
        self.settings(overdue_grace_minutes=60)
        self.assertEqual(self.get(f"/trips/{trip['id']}").json()["status"], "active")
        self.assertEqual(self.get("/dashboard").json()["vehicles"][0]["status"], "in_use")
        self.settings(overdue_grace_minutes=10)
        data = self.get(f"/trips/{trip['id']}").json()
        self.assertEqual(data["status"], "overdue")
        self.assertIn(data["overdueMinutes"], (30, 31))
        card = self.get("/dashboard").json()["vehicles"][0]
        self.assertEqual((card["status"], card["colour"]), ("overdue", "red"))
        self.assertEqual(self.get("/trips", status="overdue").json()["total"], 1)
        self.assertEqual(self.get("/trips", status="active").json()["total"], 0)

    def test_an_overdue_trip_still_out_blocks_later_bookings_until_returned(self):
        v = self.vehicle()
        trip = self.book(v, self.now - timedelta(hours=3), self.now - timedelta(hours=1))
        r = self.book(v, self.now + timedelta(days=2), self.now + timedelta(days=2, hours=1), employee=self.emp2,
                      expect=409)  # fmt: skip
        self.assertEqual(r["code"], "overlap")
        self.assertIn("mark that trip returned", r["error"])
        self.post(f"/trips/{trip['id']}/return", {})
        self.book(v, self.now + timedelta(days=2), self.now + timedelta(days=2, hours=1), employee=self.emp2)

    def test_extend_rechecks_overlaps(self):
        v = self.vehicle()
        t0 = self.now + timedelta(hours=1)
        a = self.book(v, t0, t0 + timedelta(hours=1))
        self.book(v, t0 + timedelta(hours=2), t0 + timedelta(hours=3), employee=self.emp2)
        r = self.patch(f"/trips/{a['id']}", {"expectedReturnAt": iso(t0 + timedelta(hours=2, minutes=30))})
        self.assertEqual(r.status_code, 409)
        r = self.patch(f"/trips/{a['id']}", {"expectedReturnAt": iso(t0 + timedelta(hours=2))})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["expectedReturnAt"], records.iso(t0 + timedelta(hours=2)))
        self.assertTrue(VehicleActivity.objects.filter(event="trip_updated", ref_id=a["id"]).exists())

    def test_maintenance_blocks_assignment_until_completed(self):
        v = self.vehicle()
        r = self.post("/service", {"vehicleId": v.pk, "type": "repair", "reason": "Clutch", "costParts": "1200.50",
                                   "costLabour": 300})  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["costTotal"], 1500.5)
        v.refresh_from_db()
        self.assertEqual(v.status, "under_maintenance")
        refused = self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2), expect=409)
        self.assertEqual((refused["code"], refused["reason"]), ("vehicle_unavailable", "under_maintenance"))
        self.assertEqual(self.post(f"/{v.pk}/status", {"status": "active"}).json()["code"], "open_service")
        done = self.post(f"/service/{r.json()['id']}/complete", {"costs": {"parts": 1000, "labour": 400}})
        self.assertEqual(done.status_code, 200, done.content)
        self.assertEqual(done.json()["status"], "completed")
        self.assertEqual(done.json()["costTotal"], 1400.0)
        v.refresh_from_db()
        self.assertEqual(v.status, "active")
        self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2))

    def test_completing_a_service_sets_the_last_service_and_the_next_due(self):
        self.car.service_interval_days = 90
        self.car.service_interval_km = 5000
        self.car.save()
        v = self.vehicle()
        rec = self.post("/service", {"vehicleId": v.pk, "type": "service", "reason": "Periodic", "odometer": 12000})
        v.refresh_from_db()
        self.assertEqual(v.status, "under_service")
        self.post(f"/service/{rec.json()['id']}/complete", {"costTotal": 2500})
        v.refresh_from_db()
        self.assertEqual((v.last_service_on, v.last_service_odometer, v.status), (ist_today(), 12000, "active"))
        due = self.get(f"/{v.pk}").json()["serviceDue"]
        self.assertEqual(due["byDate"]["daysLeft"], 90)
        self.assertEqual(due["byKm"], {"dueAtKm": 17000, "kmLeft": 5000})
        self.assertEqual(VehicleServiceRecord.objects.get().cost_total, 2500)

    def test_service_invoice_upload_and_download(self):
        v = self.vehicle()
        r = self.client.post(
            f"{BASE}/service",
            {"vehicleId": str(v.pk), "type": "inspection", "reason": "FC",
             "invoice": SimpleUploadedFile("bill.pdf", b"%PDF-1.4 test", content_type="application/pdf")},
            **self.hr,
        )  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["invoiceName"], "bill.pdf")
        got = self.client.get(r.json()["invoiceUrl"], **self.hr)
        self.assertEqual(got.status_code, 200)
        self.assertEqual(b"".join(got.streaming_content), b"%PDF-1.4 test")
        cancel = self.post(f"/service/{r.json()['id']}/cancel", {"reason": "Wrong vehicle"})
        self.assertEqual(cancel.json()["status"], "cancelled")
        v.refresh_from_db()
        self.assertEqual(v.status, "active")

    def test_availability_explains_why(self):
        free, busy, shop = self.vehicle("TN 01 A 1"), self.vehicle("TN 01 A 2"), self.vehicle("TN 01 A 3")
        t0 = self.now + timedelta(hours=1)
        self.book(busy, t0, t0 + timedelta(hours=2))
        self.post(f"/{shop.pk}/status", {"status": "under_maintenance", "reason": "Tyres"})
        r = self.get("/availability", start=iso(t0), end=iso(t0 + timedelta(hours=1)))
        self.assertEqual(r.status_code, 200, r.content)
        rows = {row["id"]: row for row in r.json()["vehicles"]}
        self.assertTrue(rows[free.pk]["available"])
        self.assertEqual(rows[busy.pk]["reason"], "overlap")
        self.assertIsNotNone(rows[busy.pk]["conflict"])
        self.assertEqual(rows[shop.pk]["reason"], "under_maintenance")
        self.assertEqual(r.json()["availableCount"], 1)

    def test_one_vehicle_per_employee_when_settings_say_so(self):
        a, b = self.vehicle("TN 01 A 1"), self.vehicle("TN 01 A 2")
        t0 = self.now + timedelta(hours=1)
        self.book(a, t0, t0 + timedelta(hours=2))
        self.book(b, t0, t0 + timedelta(hours=2))  # allowed by default
        VehicleTrip.objects.filter(vehicle=b).update(status="cancelled")
        self.settings(one_active_per_employee=True)
        r = self.book(b, t0 + timedelta(hours=1), t0 + timedelta(hours=3), expect=409)
        self.assertEqual(r["code"], "employee_busy")


class OverlapConstraintTests(VehicleBase):
    def test_the_database_refuses_overlapping_trips_too(self):
        with connection.cursor() as c:
            c.execute("SELECT 1 FROM pg_constraint WHERE conname = 'vehicle_trips_no_overlap'")
            if c.fetchone() is None:
                self.skipTest("btree_gist is not available here: the locked check alone guards overlaps")
        v = self.vehicle()
        t0 = self.now + timedelta(hours=1)
        VehicleTrip.objects.create(
            vehicle=v, employee=self.emp, start_at=t0, expected_return_at=t0 + timedelta(hours=2)
        )
        with self.assertRaises(IntegrityError), transaction.atomic():
            VehicleTrip.objects.create(
                vehicle=v,
                employee=self.emp2,
                start_at=t0 + timedelta(hours=1),
                expected_return_at=t0 + timedelta(hours=3),
            )
        # a cancelled one and an adjacent one are fine
        VehicleTrip.objects.create(
            vehicle=v, employee=self.emp2, start_at=t0, expected_return_at=t0 + timedelta(hours=1), status="cancelled"
        )
        VehicleTrip.objects.create(
            vehicle=v, employee=self.emp2, start_at=t0 + timedelta(hours=2), expected_return_at=t0 + timedelta(hours=3)
        )

    def test_a_violation_of_the_constraint_is_answered_as_a_409(self):
        v = self.vehicle()
        t0 = self.now + timedelta(hours=1)
        existing = VehicleTrip.objects.create(
            vehicle=v,
            employee=self.emp,
            employee_name="Arun Kumar",
            start_at=t0,
            expected_return_at=t0 + timedelta(hours=2),
        )
        trip = VehicleTrip(vehicle=v, employee=self.emp2, start_at=t0, expected_return_at=t0 + timedelta(hours=1))
        with connection.cursor() as c:
            c.execute("SELECT 1 FROM pg_constraint WHERE conname = 'vehicle_trips_no_overlap'")
            if c.fetchone() is None:
                self.skipTest("btree_gist is not available here")
        with self.assertRaises(VehicleError) as caught:
            services._save_trip(trip, timezone.now(), 30)
        self.assertEqual((caught.exception.code, caught.exception.status), ("overlap", 409))
        self.assertEqual(caught.exception.extra["conflict"]["id"], existing.pk)


@override_settings(EMAIL_ALLOW_SENDING=False)
class ConcurrentBookingTests(TransactionTestCase):
    """Two bookings of one vehicle for the same time, at the same moment: the row lock makes the second wait for the
    first and then see it, so exactly one is made."""

    def test_only_one_of_two_simultaneous_bookings_wins(self):
        branch = Branch.objects.create(name="Veh Race", code="VEHRACE")
        cat = VehicleCategory.objects.create(name="Race Car", group="four_wheeler_other")
        vehicle = Vehicle.objects.create(registration_no="TN 99 Z 1", registration_key="TN99Z1", category=cat,
                                         branch=branch)  # fmt: skip
        employees = [
            Employee.objects.create(employee_code=f"VR{i}", first_name=f"Racer{i}", last_name="X", status="active")
            for i in range(2)
        ]
        VehicleSettings.objects.get_or_create(pk=1)
        start = timezone.now() + timedelta(hours=1)
        barrier = threading.Barrier(2)
        results: list = []

        def book(emp):
            request = SimpleNamespace(jwt_user={"role": "hr", "name": "racer"}, hr_branch_id=None, META={})
            try:
                barrier.wait(timeout=10)
                services.create_trip(
                    request,
                    {
                        "vehicleId": vehicle.pk,
                        "employeeId": emp.pk,
                        "startAt": start.isoformat(),
                        "expectedReturnAt": (start + timedelta(hours=2)).isoformat(),
                        "purpose": "Race",
                    },
                )
                results.append("ok")
            except VehicleError as exc:
                results.append(exc.code)
            except Exception as exc:  # pragma: no cover - shown in the assertion
                results.append(repr(exc))
            finally:
                connections.close_all()

        threads = [threading.Thread(target=book, args=(e,)) for e in employees]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)
        self.assertEqual(sorted(results), ["ok", "overlap"], results)
        self.assertEqual(VehicleTrip.objects.filter(vehicle=vehicle).count(), 1)


# ─────────────────────────── permanent assignments ───────────────────────────


class PermanentTests(VehicleBase):
    def test_history_and_a_single_current_assignment(self):
        v = self.vehicle()
        today = ist_today()
        r = self.post(f"/{v.pk}/permanent", {"employeeId": self.emp.pk, "fromDate": (today - timedelta(days=10)).isoformat(),
                                             "reason": "Sales rep"})  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue(r.json()["isCurrent"])
        card = self.get("/dashboard").json()["vehicles"][0]
        self.assertEqual((card["status"], card["colour"]), ("permanent", "purple"))
        self.assertEqual(card["permanent"]["employee"]["id"], self.emp.pk)
        # not available for a temporary trip (Settings default)
        refused = self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2), employee=self.emp2,
                            expect=409)  # fmt: skip
        self.assertEqual(refused["reason"], "permanent")
        # change the holder: the first one ends the day before
        r = self.post(
            f"/{v.pk}/permanent", {"employeeId": self.emp2.pk, "fromDate": today.isoformat(), "reason": "Moved"}
        )
        self.assertEqual(r.status_code, 201, r.content)
        rows = VehiclePermanentAssignment.objects.filter(vehicle=v).order_by("id")
        self.assertEqual(rows[0].to_date, today - timedelta(days=1))
        self.assertIsNone(rows[1].to_date)
        history = self.get(f"/{v.pk}/permanent").json()
        self.assertEqual(len(history), 2)
        self.assertEqual(self.get("/permanent", current="1").json()["total"], 1)
        # the database allows one current assignment per vehicle
        with self.assertRaises(IntegrityError), transaction.atomic():
            VehiclePermanentAssignment.objects.create(vehicle=v, employee=self.emp, from_date=today)
        r = self.post(f"/{v.pk}/permanent/end", {"reason": "Left the company"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertFalse(r.json()["isCurrent"])
        self.assertEqual(self.get("/dashboard").json()["vehicles"][0]["status"], "available")
        self.assertEqual(self.post(f"/{v.pk}/permanent/end", {}).json()["code"], "no_permanent")

    def test_temporary_on_a_permanent_vehicle_needs_the_setting_and_the_release(self):
        v = self.vehicle()
        self.post(f"/{v.pk}/permanent", {"employeeId": self.emp.pk})
        self.settings(allow_temp_on_permanent=True)
        t0 = self.now + timedelta(hours=1)
        r = self.book(v, t0, t0 + timedelta(hours=1), employee=self.emp2, expect=409)
        self.assertEqual(r["reason"], "permanent_release_required")
        trip = self.book(v, t0, t0 + timedelta(hours=1), employee=self.emp2, holderReleased=True)
        self.assertTrue(trip["holderReleased"])

    def test_permanent_needs_someone_and_no_open_trips(self):
        v = self.vehicle()
        self.assertEqual(self.post(f"/{v.pk}/permanent", {}).status_code, 400)
        self.book(v, self.now + timedelta(hours=1), self.now + timedelta(hours=2))
        self.assertEqual(self.post(f"/{v.pk}/permanent", {"employeeId": self.emp.pk}).json()["code"], "has_bookings")
        driver = VehicleDriver.objects.create(name="Murugan", branch=self.branch)
        VehicleTrip.objects.filter(vehicle=v).update(status="cancelled")
        r = self.post(f"/{v.pk}/permanent", {"driverId": driver.pk})
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["driver"]["name"], "Murugan")


# ─────────────────────────── drivers ───────────────────────────


class DriverTests(VehicleBase):
    def test_external_and_linked_drivers_and_licence_alerts(self):
        r = self.post("/drivers", {"name": "Murugan S", "phone": "9876543210", "licenceNo": "TN39 2020 1",
                                   "licenceClass": "LMV", "licenceExpiry": (ist_today() + timedelta(days=5)).isoformat()})  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue(r.json()["isExternal"])
        self.assertEqual(r.json()["licenceStatus"], "expiring")
        linked = self.post("/drivers", {"employeeId": self.emp.pk})
        self.assertEqual(linked.status_code, 201, linked.content)
        self.assertEqual(linked.json()["name"], "Arun Kumar")
        self.assertEqual(linked.json()["employee"]["id"], self.emp.pk)
        self.assertEqual(self.post("/drivers", {"employeeId": self.emp.pk}).json()["code"], "duplicate_driver")
        self.assertEqual(
            self.post("/drivers", {"name": "X", "licenceNo": "tn39 2020 1"}).json()["code"], "duplicate_licence"
        )
        alerts = self.get("/dashboard").json()["alerts"]["licences"]
        self.assertEqual([a["driverId"] for a in alerts], [r.json()["id"]])
        r2 = self.patch(f"/drivers/{r.json()['id']}", {"isActive": False})
        self.assertFalse(r2.json()["isActive"])
        self.assertEqual(self.get("/drivers", active="true").json()["total"], 1)


# ─────────────────────────── dashboard ───────────────────────────


class DashboardTests(VehicleBase):
    def test_the_shape_and_the_counts(self):
        a, b, c = self.vehicle("TN 01 A 1"), self.vehicle("TN 01 A 2"), self.vehicle("TN 01 A 3", category=self.bike)
        self.book(a, self.now - timedelta(hours=1), self.now + timedelta(hours=1))
        self.book(b, self.now + timedelta(hours=1), self.now + timedelta(hours=2), employee=self.emp2)
        self.post(f"/{c.pk}/status", {"status": "inactive", "reason": "Parked"})
        data = self.get("/dashboard").json()
        for key in ("counts", "vehicles", "today", "charts", "alerts"):
            self.assertIn(key, data)
        counts = data["counts"]
        self.assertEqual(counts["total"], 3)
        self.assertEqual(counts["inUse"], 1)
        self.assertEqual(counts["available"], 1)
        self.assertEqual(counts["retired"], 1)
        self.assertGreaterEqual(counts["temporaryToday"], 1)
        card = data["vehicles"][0]
        for key in ("id", "registrationNo", "name", "model", "category", "photoUrl", "status", "statusLabel", "colour",
                    "permanent", "currentTrip", "nextTrip", "openService", "alerts"):  # fmt: skip
            self.assertIn(key, card)
        self.assertEqual(card["registrationNo"], "TN 01 A 1")  # in use comes first
        self.assertEqual(card["currentTrip"]["employee"]["id"], self.emp.pk)
        self.assertEqual(len(data["charts"]["tripsPerDay"]), 7)
        self.assertEqual({s["status"] for s in data["charts"]["byStatus"]}, set(C.AVAILABILITY))
        today_ids = {row["vehicleId"] for row in data["today"]}
        self.assertIn(a.pk, today_ids)
        only_bikes = self.get("/dashboard", categoryId=self.bike.pk).json()
        self.assertEqual([v["id"] for v in only_bikes["vehicles"]], [c.pk])
        in_use = self.get("/dashboard", status="in_use").json()
        self.assertEqual([v["id"] for v in in_use["vehicles"]], [a.pk])
        self.assertEqual(self.get("/dashboard", status="nope").status_code, 400)


# ─────────────────────────── reports ───────────────────────────


class ReportTests(VehicleBase):
    def setUp(self):
        super().setUp()
        self.a = self.vehicle("TN 01 A 1")
        self.b = self.vehicle("TN 01 B 2", category=self.bike)
        today = ist_today()
        for vehicle, parts, labour, kind in ((self.a, 1000, 500, "service"), (self.a, 200, 0, "repair"),
                                             (self.b, 300, 100, "maintenance")):  # fmt: skip
            r = self.post("/service", {"vehicleId": vehicle.pk, "type": kind, "reason": "x", "costParts": parts,
                                       "costLabour": labour, "startDate": today.isoformat()})  # fmt: skip
            self.post(f"/service/{r.json()['id']}/complete", {})
        trip = self.book(self.a, self.now - timedelta(hours=3), self.now - timedelta(hours=1), startOdometer=100)
        self.post(
            f"/trips/{trip['id']}/return", {"actualReturnAt": iso(self.now - timedelta(hours=1)), "endOdometer": 160}
        )

    def test_service_history_and_expense_sums(self):
        r = self.get("/reports/service_history").json()
        self.assertEqual(r["rowCount"], 3)
        self.assertEqual(r["totals"]["costTotal"], 2100.0)
        self.assertEqual(r["totals"]["costParts"], 1500.0)
        by_cat = self.get("/reports/maintenance_expenses", groupBy="category").json()
        totals = {row["group"]: row["costTotal"] for row in by_cat["rows"]}
        self.assertEqual(totals, {"Test Car": 1700.0, "Test Bike": 400.0})
        self.assertEqual(by_cat["totals"]["records"], 3)
        by_month = self.get("/reports/maintenance_expenses", groupBy="month").json()
        self.assertEqual(by_month["totals"]["costTotal"], 2100.0)
        only_repairs = self.get("/reports/service_history", serviceType="repair").json()
        self.assertEqual(only_repairs["totals"]["costTotal"], 200.0)

    def test_usage_reports(self):
        start = self.now - timedelta(hours=3)
        day = records.ist_date(start).isoformat()
        daily = self.get("/reports/daily_usage", **{"from": day, "to": ist_today().isoformat()}).json()
        self.assertEqual(daily["totals"]["km"], 60)
        self.assertAlmostEqual(daily["totals"]["hours"], 2.0, places=1)
        per_emp = self.get("/reports/employee_usage", **{"from": day}).json()
        self.assertEqual(per_emp["rows"][0]["employee"], "Arun Kumar")
        self.assertEqual(per_emp["rows"][0]["trips"], 1)
        self.assertEqual(per_emp["rows"][0]["km"], 60)

    def test_availability_and_assignment_history(self):
        self.post(f"/{self.b.pk}/permanent", {"employeeId": self.emp2.pk})
        avail = self.get("/reports/availability").json()
        status = {row["registrationNo"]: row["statusKey"] for row in avail["rows"]}
        self.assertEqual(status, {"TN 01 A 1": "available", "TN 01 B 2": "permanent"})
        earlier = self.get("/reports/availability", at=iso(self.now - timedelta(hours=2))).json()
        status = {row["registrationNo"]: row["statusKey"] for row in earlier["rows"]}
        self.assertEqual(status["TN 01 A 1"], "in_use")
        history = self.get("/reports/assignment_history").json()
        self.assertEqual(sorted(row["type"] for row in history["rows"]), ["Permanent", "Temporary"])
        temp_only = self.get("/reports/assignment_history", assignmentType="temporary").json()
        self.assertEqual([row["type"] for row in temp_only["rows"]], ["Temporary"])

    def test_exports_produce_files(self):
        for kind in ("availability", "daily_usage", "employee_usage", "assignment_history", "service_history",
                     "maintenance_expenses"):  # fmt: skip
            xlsx = self.client.get(f"{BASE}/reports/{kind}/export", {"fmt": "xlsx"}, **self.hr)
            self.assertEqual(xlsx.status_code, 200, (kind, xlsx.content[:200]))
            self.assertEqual(xlsx.content[:2], b"PK")
            pdf = self.client.get(f"{BASE}/reports/{kind}/export", {"fmt": "pdf"}, **self.hr)
            self.assertEqual(pdf.status_code, 200, kind)
            self.assertEqual(pdf.content[:4], b"%PDF")
        self.assertEqual(
            self.client.get(f"{BASE}/reports/service_history/export", {"fmt": "doc"}, **self.hr).status_code, 400
        )
        self.assertEqual(self.get("/reports/nope").status_code, 404)
        self.assertEqual(len(self.get("/reports").json()), 6)


# ─────────────────────────── permissions, branch scope ───────────────────────────


class AccessTests(VehicleBase):
    def test_view_reads_and_edit_writes(self):
        viewer = self.login({"vehicles": "view"})
        self.assertEqual(self.get("/dashboard", viewer).status_code, 200)
        self.assertEqual(self.get("/lookups", viewer).status_code, 200)
        r = self.post("", {"registrationNo": "TN 1", "categoryId": self.car.pk}, viewer)
        self.assertEqual(r.status_code, 403)
        editor = self.login({"vehicles": "edit"})
        self.assertEqual(self.post("", {"registrationNo": "TN 1", "categoryId": self.car.pk}, editor).status_code, 201)

    def test_it_follows_recruitment_until_a_role_sets_it(self):
        self.assertEqual(self.get("/dashboard", self.login({"recruitment": "view"})).status_code, 200)
        self.assertEqual(self.get("/dashboard", self.login({})).status_code, 403)
        hidden = self.login({"recruitment": "edit", "vehicles": "hidden"})
        self.assertEqual(self.get("/dashboard", hidden).status_code, 403)

    def test_a_tab_can_be_hidden_or_view_only_on_its_own(self):
        role = self.login({"vehicles": "edit", "vehicles.fleet": "hidden", "vehicles.settings": "view"})
        self.assertEqual(self.get("", role).status_code, 403)
        self.assertEqual(self.get("/lookups", role).status_code, 200)
        self.assertEqual(self.get("/settings", role).status_code, 200)
        self.assertEqual(self.put("/settings", {"overdueGraceMinutes": 5}, role).status_code, 403)
        self.assertEqual(self.get("/trips", role).status_code, 200)

    def test_branch_scope(self):
        mine = self.vehicle("TN 01 M 1", branch=self.branch)
        theirs = self.vehicle("TN 01 T 1", branch=self.other_branch)
        unit = self.login({"vehicles": "edit"}, branch=self.branch)
        listed = self.get("", unit).json()
        self.assertEqual([v["id"] for v in listed["items"]], [mine.pk])
        self.assertEqual(self.get(f"/{theirs.pk}", unit).status_code, 404)
        self.assertEqual([v["id"] for v in self.get("/dashboard", unit).json()["vehicles"]], [mine.pk])
        # a unit login files a new vehicle under its own unit, whatever it sends
        r = self.post("", {"registrationNo": "TN 01 N 1", "categoryId": self.car.pk, "branchId": self.other_branch.pk},
                      unit)  # fmt: skip
        self.assertEqual(r.json()["branch"]["id"], self.branch.pk)
        # bookings: not another unit's vehicle, not another unit's employee
        body = {"vehicleId": theirs.pk, "employeeId": self.emp.pk, "startAt": iso(self.now + timedelta(hours=1)),
                "expectedReturnAt": iso(self.now + timedelta(hours=2)), "purpose": "x"}  # fmt: skip
        self.assertEqual(self.post("/trips", body, unit).status_code, 404)
        body.update(vehicleId=mine.pk, employeeId=self.emp_other.pk)
        self.assertEqual(self.post("/trips", body, unit).status_code, 404)
        # company-wide settings and categories
        self.assertEqual(self.put("/settings", {"overdueGraceMinutes": 5}, unit).json()["code"], "branch_scope")
        self.assertEqual(self.post("/categories", {"name": "Van"}, unit).json()["code"], "branch_scope")
        people = self.get("/people", unit, q="a").json()
        self.assertNotIn(self.emp_other.pk, [p["id"] for p in people])


# ─────────────────────────── settings, categories, notifications ───────────────────────────


class SettingsTests(VehicleBase):
    def test_defaults_and_partial_update(self):
        data = self.get("/settings").json()
        self.assertEqual(data["overdueGraceMinutes"], 30)
        self.assertFalse(data["notifyOverdueEmail"])
        self.assertFalse(data["allowTempOnPermanent"])
        r = self.put("/settings", {"overdueGraceMinutes": 15, "oneActivePerEmployee": True,
                                   "serviceIntervals": [{"categoryId": self.car.pk, "days": 180, "km": 10000}]})  # fmt: skip
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["overdueGraceMinutes"], 15)
        self.assertTrue(r.json()["oneActivePerEmployee"])
        self.car.refresh_from_db()
        self.assertEqual((self.car.service_interval_days, self.car.service_interval_km), (180, 10000))
        self.assertTrue(VehicleActivity.objects.filter(event="settings_updated").exists())

    def test_validation(self):
        self.assertEqual(self.put("/settings", {"overdueGraceMinutes": -1}).status_code, 400)
        self.assertEqual(self.put("/settings", {"notifyOverdueEmail": True}).status_code, 400)
        self.assertEqual(self.put("/settings", {"notifyEmails": ["not-an-email"]}).status_code, 400)
        r = self.put("/settings", {"notifyOverdueEmail": True, "notifyEmails": "hr@example.test, HR@example.test"})
        self.assertEqual(r.json()["notifyEmails"], ["hr@example.test"])

    def test_categories(self):
        r = self.post("/categories", {"name": "Van", "group": "four_wheeler_other", "icon": "Bus"})
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(self.post("/categories", {"name": "van"}).json()["code"], "duplicate_category")
        self.assertEqual(self.post("/categories", {"name": "Boat", "group": "water"}).status_code, 400)
        off = self.patch(f"/categories/{r.json()['id']}", {"isActive": False})
        self.assertFalse(off.json()["isActive"])
        names = [c["name"] for c in self.get("/categories", active="1").json()]
        self.assertNotIn("Van", names)


class OverdueEmailTests(VehicleBase):
    def setUp(self):
        super().setUp()
        self.v = self.vehicle()
        self.trip = self.book(self.v, self.now - timedelta(hours=3), self.now - timedelta(hours=1))

    def test_nothing_is_sent_while_the_switch_is_off(self):
        with mock.patch("api.email_service.send_email") as send:
            self.assertEqual(notifications.notify_overdue()["sent"], 0)
        send.assert_not_called()

    def test_one_email_per_overdue_trip_when_on(self):
        self.settings(notify_overdue_email=True, notify_emails=["hr@example.test", "fleet@example.test"])
        with mock.patch("api.email_service.send_email", return_value=SimpleNamespace(pk=1, status="sent")) as send:
            self.assertEqual(notifications.notify_overdue()["sent"], 1)
            self.assertEqual(notifications.notify_overdue()["sent"], 0)  # once only
        send.assert_called_once()
        args, kwargs = send.call_args
        self.assertEqual(args[0], "vehicle_overdue")
        self.assertEqual(kwargs["to_email"], "hr@example.test")
        self.assertEqual(kwargs["extra_to"], ["fleet@example.test"])
        self.assertEqual(kwargs["params"]["vehicle_registration"], "TN 39 AB 1234")
        self.assertTrue(kwargs["automatic"])
        self.assertIsNotNone(VehicleTrip.objects.get(pk=self.trip["id"]).overdue_notified_at)

    def test_switched_off_on_the_gmail_page_is_tried_again_later(self):
        self.settings(notify_overdue_email=True, notify_emails=["hr@example.test"])
        with mock.patch("api.email_service.send_email", return_value=None):
            self.assertEqual(notifications.notify_overdue()["skipped"], 1)
        self.assertIsNone(VehicleTrip.objects.get(pk=self.trip["id"]).overdue_notified_at)

    def test_the_email_renders(self):
        from . import email_service

        params = notifications.params_for(VehicleTrip.objects.get(pk=self.trip["id"]), timezone.now())
        subject, text, _html = email_service.render_email("vehicle_overdue", params, company="Acme Mills")
        self.assertIn("TN 39 AB 1234", subject)
        self.assertIn("Arun Kumar", text)
        self.assertNotIn("{{", text)
