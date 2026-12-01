"""Employees -> Contractor Employees (owner brief 2026-12-01).

What is pinned here
-------------------
NUMBERING   the system gives CW-0001.. and device user ids from 900001 up, skipping every id already used as an employee
            code, an employee's biometric id, a device user or an unmatched id; Employee create / edit / bulk / onboarding
            refuse a contract worker's id as a code.
INGESTION   every biometric path (ADMS push, Sync / Auto Sync and Manual Import through _ingest_punches, Device Control
            Data Fetch, the Site Connector's scheduled reads, the JSON push, Punch View's upload) turns a contract worker's
            id into a ContractPunch + a present day + the device link's first / last punch (first punch = enrolled) and
            NOTHING into AttendanceLog / Attendance / UnmatchedPunch, even when an Employee with that code exists. A punch
            read again never doubles; the employee punches of the same batch are untouched.
HR API      contractors and workers (create, change, leave, enrol, filters, today), the month calendar, the day's presence,
            the summary, the export; branch scope by unit; View may read but not change; ID proof always masked; audited.
NIGHTLY     absent rows for the days that are over, idempotent, with the unit / contractor snapshot.
SHARING     contract_headcount: only a Contract workers key reads it, and that key reads nothing else.

Run via: python manage.py test api.tests_contract_workforce
"""

import io
import json
from datetime import datetime, time, timedelta
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone

from fake_zk_device import FakeDevice, FakeServer

from . import device_fetch as fetch
from .biometric_sync import _ingest_punches
from .clock import ist_today
from .contract_workforce import service
from .contract_workforce.ingest import record_punches
from .device_health import record_unmatched_punch
from .jwt_utils import sign_token
from .models import (
    Attendance,
    AttendanceLog,
    AuditLog,
    BiometricDevice,
    BiometricDeviceUser,
    BiometricFetchRun,
    Branch,
    ContractPresenceDay,
    ContractPunch,
    Contractor,
    ContractWorker,
    ContractWorkerDevice,
    Employee,
    HRUser,
    Role,
    SharedEndpointKey,
    UnmatchedPunch,
)
from .tests_device_connector import ConnectorBase
from .tests_shared_endpoints import ManageBase, key_body, key_headers, make_endpoint, make_key

API = "/api/contract-workforce"
TODAY = ist_today()


def hdr(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


def make_worker(contractor, unit=None, *, name="Worker", joined=None, **extra) -> ContractWorker:
    """A worker numbered the way the API numbers them."""
    code, device_user_id = service.next_identifiers()
    return ContractWorker.objects.create(
        code=code,
        device_user_id=device_user_id,
        name=name,
        contractor=contractor,
        unit=unit,
        joining_date=joined or TODAY - timedelta(days=30),
        **extra,
    )


class Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.unit_a = Branch.objects.create(name="CW Unit A", code="CW_UA")
        cls.unit_b = Branch.objects.create(name="CW Unit B", code="CW_UB")
        cls.admin = HRUser.objects.create(username="cw_admin", password_hash="x", is_super_admin=True)
        cls.device = BiometricDevice.objects.create(name="Gate 1", host="10.9.0.1", serial_number="SN-CW1")
        cls.acme = Contractor.objects.create(name="Acme Labour", firm_name="Acme Pvt Ltd")
        cls.acme.units.set([cls.unit_a])

    def setUp(self):
        cache.clear()
        self.auth = hdr(self.admin)

    def get(self, path, params=None, auth=None):
        return self.client.get(API + path, params or {}, **(auth or self.auth))

    def send(self, method, path, body=None, auth=None):
        return self.client.generic(
            method, API + path, json.dumps(body or {}), content_type="application/json", **(auth or self.auth)
        )

    def assert_no_employee_trace(self, device_user_id):
        self.assertFalse(AttendanceLog.objects.exists(), "a contract punch must never be an AttendanceLog")
        self.assertFalse(Attendance.objects.exists())
        self.assertFalse(UnmatchedPunch.objects.filter(device_user_id=device_user_id).exists())


# ═══ numbering and the employee-code guard ═══════════════════════════════════════════════════════════════════════════


class NumberingTests(Base):
    def test_codes_and_device_ids_start_at_the_range_and_skip_every_id_in_use(self):
        Employee.objects.create(employee_code="900001", first_name="E", last_name="1")
        Employee.objects.create(employee_code="E9", first_name="E", last_name="2", biometric_device_id="900002")
        BiometricDeviceUser.objects.create(device=self.device, uid=1, user_id="900003", read_at=timezone.now())
        UnmatchedPunch.objects.create(device_user_id="900004", device_serial="SN-CW1")
        self.assertEqual(service.next_identifiers(), ("CW-0001", "900005"))
        make_worker(self.acme)
        self.assertEqual(service.next_identifiers(), ("CW-0002", "900006"))

    @override_settings(CONTRACT_WORKER_DEVICE_ID_START=700100)
    def test_the_range_is_a_setting(self):
        self.assertEqual(service.next_identifiers()[1], "700100")

    def test_the_api_numbers_the_worker_and_says_what_to_enrol(self):
        r = self.send(
            "POST",
            "/workers",
            {"name": "Selvi", "contractorId": self.acme.pk, "unitId": self.unit_a.pk, "gender": "female"},
        )
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual((body["code"], body["deviceUserId"]), ("CW-0001", "900001"))
        self.assertEqual(body["enrolMessage"], "Enrol this number on the device: 900001")
        self.assertEqual(body["joiningDate"], TODAY.isoformat())
        self.assertFalse(body["enrolled"])
        self.assertEqual(body["today"], {"status": "absent", "firstPunch": None})
        r2 = self.send("POST", "/workers", {"name": "Ravi", "contractorId": self.acme.pk, "unitId": self.unit_a.pk})
        self.assertEqual((r2.json()["code"], r2.json()["deviceUserId"]), ("CW-0002", "900002"))

    def test_an_employee_can_never_take_a_contract_workers_id(self):
        w = make_worker(self.acme, self.unit_a)
        r = self.client.post(
            "/api/employees",
            {
                "employeeCode": w.device_user_id,
                "firstName": "Clash",
                "lastName": "X",
                "phone": "9876500000",
                "branchId": self.unit_a.pk,
            },
            content_type="application/json",
            **self.auth,
        )
        self.assertEqual(r.status_code, 400, r.content)
        self.assertIn("contract worker", r.json()["error"])
        self.assertFalse(Employee.objects.filter(employee_code=w.device_user_id).exists())
        emp = Employee.objects.create(employee_code="E100", first_name="A", last_name="B", branch=self.unit_a)
        r = self.client.patch(
            f"/api/employees/{emp.pk}", {"employeeCode": w.device_user_id}, content_type="application/json", **self.auth
        )
        self.assertEqual(r.status_code, 400, r.content)
        self.assertIn("contract worker", r.json()["error"])
        emp.refresh_from_db()
        self.assertEqual(emp.employee_code, "E100")

    def test_the_bulk_upload_path_refuses_it_too_from_one_look(self):
        from .employee_views import _create_employee_from_data
        from .org_lookup import ImportContext

        w = make_worker(self.acme, self.unit_a)
        ctx = ImportContext()
        request = mock.Mock(hr_branch_id=None)
        emp, error, _w = _create_employee_from_data(
            {"employeeCode": w.device_user_id, "firstName": "A", "branchId": self.unit_a.pk}, request, False, ctx
        )
        self.assertIsNone(emp)
        self.assertIn("contract worker", error)
        self.assertIn(w.device_user_id, ctx.contract_ids["ids"])

    def test_onboarding_cannot_reserve_it(self):
        from .onboarding.records import code_problem

        w = make_worker(self.acme, self.unit_a)
        self.assertIn("contract worker", code_problem(w.device_user_id))


# ═══ every punch path ═════════════════════════════════════════════════════════════════════════════════════════════════


class AdmsTests(Base):
    def push(self, *lines, serial="SN-CW1"):
        body = "".join(f"{code}\t{when}\t255\t15\n" for code, when in lines)
        r = self.client.post(f"/iclock/cdata?SN={serial}&table=ATTLOG", body, content_type="text/plain")
        self.assertEqual(r.status_code, 200)

    def test_a_contract_id_becomes_a_contract_punch_and_the_first_punch_enrols_the_worker(self):
        w = make_worker(self.acme, self.unit_a)
        day = TODAY.isoformat()
        self.push((w.device_user_id, f"{day} 08:05:10"), (w.device_user_id, f"{day} 17:30:00"))
        self.assert_no_employee_trace(w.device_user_id)
        punches = list(
            ContractPunch.objects.filter(worker=w).values_list("time", "source", "device_serial", "device_id")
        )
        self.assertEqual(
            punches,
            [(time(8, 5, 10), "adms", "SN-CW1", self.device.pk), (time(17, 30), "adms", "SN-CW1", self.device.pk)],
        )
        d = ContractPresenceDay.objects.get(worker=w, date=TODAY)
        self.assertEqual(
            (d.status, d.first_punch, d.last_punch, d.punch_count), ("present", time(8, 5, 10), time(17, 30), 2)
        )
        self.assertEqual((d.unit_id, d.contractor_id), (self.unit_a.pk, self.acme.pk))
        link = ContractWorkerDevice.objects.get(worker=w)
        self.assertEqual((link.device_id, link.enrolled), (self.device.pk, True))
        self.assertIsNotNone(link.first_punch_at)
        # the same push again (the device retrying) adds nothing
        self.push((w.device_user_id, f"{day} 08:05:10"))
        self.assertEqual(ContractPunch.objects.filter(worker=w).count(), 2)

    def test_an_employee_with_the_same_code_never_gets_the_punch(self):
        w = make_worker(self.acme, self.unit_a)
        # an employee that slipped past the guard (made straight in the database)
        Employee.objects.create(employee_code=w.device_user_id, first_name="Same", last_name="Code")
        self.push((w.device_user_id, f"{TODAY.isoformat()} 09:00:00"))
        self.assert_no_employee_trace(w.device_user_id)
        self.assertEqual(ContractPunch.objects.filter(worker=w).count(), 1)

    def test_employee_punches_of_the_same_push_are_untouched_and_unknown_ids_still_skipped(self):
        w = make_worker(self.acme, self.unit_a)
        emp = Employee.objects.create(employee_code="1001", first_name="Asha", last_name="K")
        day = TODAY.isoformat()
        self.push((w.device_user_id, f"{day} 09:00:00"), ("1001", f"{day} 09:01:00"), ("7777", f"{day} 09:02:00"))
        self.assertEqual(AttendanceLog.objects.filter(employee=emp).count(), 1)
        self.assertEqual(ContractPunch.objects.count(), 1)
        self.assertEqual(list(UnmatchedPunch.objects.values_list("device_user_id", flat=True)), ["7777"])

    def test_a_left_worker_still_never_becomes_unmatched(self):
        w = make_worker(self.acme, self.unit_a, status="left", left_on=TODAY - timedelta(days=3))
        self.push((w.device_user_id, f"{TODAY.isoformat()} 09:00:00"))
        self.assert_no_employee_trace(w.device_user_id)
        self.assertEqual(ContractPunch.objects.filter(worker=w).count(), 1)


class SharedWritePathTests(Base):
    def test_sync_and_manual_import_route_contract_ids(self):
        w = make_worker(self.acme, self.unit_a)
        emp = Employee.objects.create(employee_code="2001", first_name="B", last_name="C", status="active")
        rows = [(w.device_user_id, TODAY, time(9, 0), "IN"), ("2001", TODAY, time(9, 1), "IN")]
        out = _ingest_punches(rows, None, "biometric:Gate 1", device_id=self.device.pk)
        self.assertEqual((out["created"], out["contract"], out["notFound"]), (1, 1, set()))
        self.assertEqual(AttendanceLog.objects.filter(employee=emp).count(), 1)
        p = ContractPunch.objects.get(worker=w)
        self.assertEqual((p.source, p.device_id, p.device_serial), ("sync", self.device.pk, "SN-CW1"))
        out = _ingest_punches([(w.device_user_id, TODAY, time(18, 0), "OUT")], None, "biometric:excel-import")
        self.assertEqual(out["contract"], 1)
        self.assertEqual(ContractPunch.objects.get(worker=w, time=time(18, 0)).source, "excel")
        self.assertFalse(UnmatchedPunch.objects.exists())
        self.assertEqual(ContractPresenceDay.objects.get(worker=w, date=TODAY).punch_count, 2)
        # the excel punch names no device: it is kept on the worker's "any device" link
        self.assertEqual(
            set(ContractWorkerDevice.objects.filter(worker=w).values_list("device_id", flat=True)),
            {self.device.pk, None},
        )

    def test_the_unmatched_recorder_refuses_a_contract_id(self):
        w = make_worker(self.acme, self.unit_a)
        record_unmatched_punch(w.device_user_id, "SN-CW1", datetime.now())
        record_unmatched_punch("5555", "SN-CW1", datetime.now())
        self.assertEqual(list(UnmatchedPunch.objects.values_list("device_user_id", flat=True)), ["5555"])

    def test_a_punch_read_again_by_another_road_is_not_counted_twice(self):
        w = make_worker(self.acme, self.unit_a)
        self.assertEqual(
            record_punches([(w.pk, TODAY, time(9, 0))], source="adms", device_serial="SN-CW1")["recorded"], 1
        )
        again = record_punches(
            [(w.pk, TODAY, time(9, 0)), (w.pk, TODAY, time(9, 0))], source="fetch", device=self.device
        )
        self.assertEqual(again, {"recorded": 0, "already": 1})
        self.assertEqual(ContractPunch.objects.count(), 1)

    def test_a_failure_never_raises_into_the_ingest_loop(self):
        w = make_worker(self.acme, self.unit_a)
        with mock.patch("api.contract_workforce.ingest._write", side_effect=RuntimeError("boom")):
            with self.assertLogs("api.contract_workforce.ingest", "ERROR"):
                self.assertEqual(record_punches([(w.pk, TODAY, time(9, 0))], source="adms")["recorded"], 0)

    def test_the_json_push_records_a_contract_punch(self):
        w = make_worker(self.acme, self.unit_a)
        with override_settings(BIOMETRIC_API_KEY="k"):
            body = {"personId": w.device_user_id, "time": f"{TODAY.isoformat()}T09:15:00", "devSN": "SN-CW1"}
            r = self.client.post("/api/biometric/punch", body, content_type="application/json", HTTP_X_DEVICE_KEY="k")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue(r.json()["contractWorker"])
        self.assert_no_employee_trace(w.device_user_id)
        self.assertEqual(ContractPunch.objects.get(worker=w).source, "push")


class PunchViewUploadTests(Base):
    def upload(self, rows, **flags):
        from openpyxl import Workbook

        from .punch_views import PUNCH_EXPORT_HEADERS

        wb = Workbook()
        ws = wb.active
        ws.title = "Punches"
        ws.append(PUNCH_EXPORT_HEADERS)
        for row in rows:
            ws.append(row)
        buf = io.BytesIO()
        wb.save(buf)
        f = SimpleUploadedFile("punches.xlsx", buf.getvalue(), content_type="application/octet-stream")
        return self.client.post("/api/attendance/punches/import", {"file": f, **flags}, **self.auth)

    def test_a_contract_row_is_a_contract_punch_never_an_employee_punch(self):
        w = make_worker(self.acme, self.unit_a)
        row = [None, w.device_user_id, "", "", TODAY.isoformat(), "09:30:00", "IN", ""]
        preview = self.upload([row], preview="1").json()
        self.assertEqual((preview["contractPunches"], preview["created"]), (1, 0))
        self.assertFalse(ContractPunch.objects.exists())
        body = self.upload([row]).json()
        self.assertEqual((body["contractPunches"], body["contractRecorded"], body["errorCount"]), (1, 1, 0))
        self.assertEqual(ContractPunch.objects.get(worker=w).source, "excel")
        self.assert_no_employee_trace(w.device_user_id)

    def test_an_employee_punch_cannot_be_moved_onto_a_contract_id(self):
        w = make_worker(self.acme, self.unit_a)
        emp = Employee.objects.create(employee_code="3001", first_name="D", last_name="E", branch=self.unit_a)
        log = AttendanceLog.objects.create(employee=emp, date=TODAY, punch_time=time(9, 0), punch_type="IN")
        body = self.upload([[log.pk, w.device_user_id, "", "", TODAY.isoformat(), "09:00:00", "IN", ""]]).json()
        self.assertEqual(body["errorCount"], 1)
        self.assertIn("contract worker", body["errors"][0])
        log.refresh_from_db()
        self.assertEqual(log.employee_id, emp.pk)
        self.assertFalse(ContractPunch.objects.exists())


def _at(day, hour, minute=0):
    return datetime.combine(day, time(hour, minute))


class DataFetchTests(Base):
    def setUp(self):
        super().setUp()
        self.fake = FakeDevice(serial="SN-FETCH")
        server = FakeServer(self.fake).start()
        self.addCleanup(server.stop)
        self.dev = BiometricDevice.objects.create(
            name="Fetch",
            host="127.0.0.1",
            port=server.port,
            serial_number="SN-FETCH",
            connection_config={"password": 0},
        )
        self.worker = make_worker(self.acme, self.unit_a)
        self.emp = Employee.objects.create(employee_code="4001", first_name="F", last_name="G")
        uid = self.worker.device_user_id
        self.fake.add_user(1, uid, uid)
        self.fake.add_user(2, "4001", "4001")
        self.fake.add_punch(uid, _at(TODAY, 8), 0)
        self.fake.add_punch(uid, _at(TODAY, 17), 1)
        self.fake.add_punch("4001", _at(TODAY, 9), 0)
        self.fake.add_punch("9999", _at(TODAY, 9, 5), 0)

    def run_fetch(self, mode):
        run = BiometricFetchRun.objects.create(
            mode=mode,
            status="running",
            started_by="Tester",
            range_label="Today",
            date_from=TODAY,
            date_to=TODAY,
            device_ids=[self.dev.pk],
            results=[{"deviceId": self.dev.pk, "deviceName": "Fetch", "status": "reading"}],
        )
        fetch.execute_run(run.pk)
        run.refresh_from_db()
        return run

    def test_a_preview_counts_contract_punches_apart_and_writes_nothing(self):
        run = self.run_fetch("preview")
        r = run.results[0]
        self.assertEqual((r["status"], r["contractPunches"], r["contractRecorded"], r["matched"]), ("done", 2, 0, 1))
        self.assertEqual([u["userId"] for u in r["unmatched"]], ["9999"])
        self.assertFalse(ContractPunch.objects.exists())

    def test_an_update_writes_them_as_contract_punches_only(self):
        run = self.run_fetch("update")
        self.assertEqual((run.summary["contractPunches"], run.summary["contractRecorded"]), (2, 2))
        self.assertEqual(set(ContractPunch.objects.values_list("source", flat=True)), {"fetch"})
        self.assertEqual(AttendanceLog.objects.filter(employee=self.emp).count(), 1)
        self.assertFalse(AttendanceLog.objects.exclude(employee=self.emp).exists())
        self.assertEqual([u["userId"] for u in run.summary["unmatched"]], ["9999"])
        again = self.run_fetch("update")
        self.assertEqual(again.summary["contractRecorded"], 0)
        self.assertEqual(ContractPunch.objects.count(), 2)

    def test_a_run_limited_to_some_employees_takes_no_contract_punch(self):
        run = BiometricFetchRun.objects.create(
            mode="update",
            status="running",
            started_by="Tester",
            range_label="Today",
            date_from=TODAY,
            date_to=TODAY,
            device_ids=[self.dev.pk],
            scope={"employmentType": "staff"},
            results=[{"deviceId": self.dev.pk, "deviceName": "Fetch", "status": "reading"}],
        )
        fetch.execute_run(run.pk)
        self.assertFalse(ContractPunch.objects.exists())


class ConnectorPunchTests(ConnectorBase):
    def test_the_connectors_scheduled_read_routes_contract_ids(self):
        dev, _fake = self.remote_device("R1")
        contractor = Contractor.objects.create(name="Conn Labour")
        w = make_worker(contractor)
        self.employee("1001", "Asha", "K")
        rows = [
            {"userId": w.device_user_id, "at": _at(TODAY, 8).isoformat(), "status": 0},
            {"userId": "1001", "at": _at(TODAY, 9).isoformat(), "status": 0},
        ]
        body = self.sim.post("/punches", {"deviceId": dev.pk, "punches": rows}).json()
        self.assertEqual((body["created"], body["contractPunches"], body["contractRecorded"]), (1, 1, 1))
        self.assertEqual(body["unmatchedIds"], 0)
        self.assertFalse(UnmatchedPunch.objects.exists())
        p = ContractPunch.objects.get(worker=w)
        self.assertEqual((p.source, p.device_id), ("connector", dev.pk))
        self.assertFalse(AttendanceLog.objects.exclude(employee__employee_code="1001").exists())


# ═══ the HR API ═══════════════════════════════════════════════════════════════════════════════════════════════════════


class ContractorApiTests(Base):
    def test_create_list_change_and_deactivate(self):
        r = self.send(
            "POST",
            "/contractors",
            {
                "name": "Bharat Manpower",
                "firmName": "Bharat Manpower Services",
                "contactPerson": "Kannan",
                "phone": "+91 98765 43210",
                "email": "kannan@example.com",
                "gstin": "33abcde1234f1z5",
                "unitIds": [self.unit_a.pk, self.unit_b.pk],
            },
        )
        self.assertEqual(r.status_code, 201, r.content)
        c = r.json()
        self.assertEqual(
            (c["gstin"], c["status"], c["unitIds"]),
            ("33ABCDE1234F1Z5", "active", sorted([self.unit_a.pk, self.unit_b.pk])),
        )
        self.assertEqual((c["workerCount"], c["activeCount"], c["presentToday"]), (0, 0, 0))
        self.assertEqual(self.send("POST", "/contractors", {"name": "bharat manpower"}).status_code, 409)
        self.assertEqual(
            self.send("POST", "/contractors", {"name": "X", "gstin": "12"}).json()["code"], "invalid_gstin"
        )
        self.assertEqual(self.send("POST", "/contractors", {}).json()["code"], "name_required")
        w = make_worker(Contractor.objects.get(pk=c["id"]), self.unit_a)
        record_punches([(w.pk, TODAY, time(9, 0))], source="adms")
        rows = {x["name"]: x for x in self.get("/contractors").json()["results"]}
        self.assertEqual(
            (
                rows["Bharat Manpower"]["workerCount"],
                rows["Bharat Manpower"]["activeCount"],
                rows["Bharat Manpower"]["presentToday"],
            ),
            (1, 1, 1),
        )
        r = self.send("PATCH", f"/contractors/{c['id']}", {"contactPerson": "Murali", "unitIds": [self.unit_b.pk]})
        self.assertEqual((r.json()["contactPerson"], r.json()["unitIds"]), ("Murali", [self.unit_b.pk]))
        r = self.send("DELETE", f"/contractors/{c['id']}")
        self.assertEqual(r.json()["status"], "inactive")
        self.assertTrue(Contractor.objects.filter(pk=c["id"]).exists(), "deactivated, never deleted")
        refused = self.send("POST", "/workers", {"name": "New", "contractorId": c["id"], "unitId": self.unit_a.pk})
        self.assertEqual(refused.json()["code"], "contractor_inactive")
        self.assertEqual(self.get("/contractors", {"status": "inactive"}).json()["total"], 1)
        actions = AuditLog.objects.filter(module="contract_workforce").values_list("action", flat=True)
        self.assertEqual(sorted(set(actions)), ["create", "update"])


class WorkerApiTests(Base):
    def create(self, **extra):
        body = {"name": "Selvi", "contractorId": self.acme.pk, "unitId": self.unit_a.pk, **extra}
        r = self.send("POST", "/workers", body)
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def test_the_id_proof_is_kept_whole_and_shown_masked(self):
        w = self.create(idProofType="Aadhaar", idProofNumber="1234 5678 9012")
        self.assertEqual(w["idProofMasked"], "********9012")
        self.assertNotIn("idProofNumber", w)
        self.assertEqual(ContractWorker.objects.get(pk=w["id"]).id_proof_number, "123456789012")
        self.assertNotIn("123456789012", json.dumps(list(AuditLog.objects.values("old_values", "new_values"))))
        detail = self.get(f"/workers/{w['id']}").json()
        self.assertEqual(detail["idProofMasked"], "********9012")
        self.assertNotIn("123456789012", json.dumps(detail))

    def test_enrol_unenrol_and_enrolled_but_never_punched(self):
        w = self.create()
        r = self.send("POST", f"/workers/{w['id']}/enrol", {"deviceId": self.device.pk, "enrolled": True})
        body = r.json()
        self.assertTrue(body["enrolled"])
        self.assertEqual([d["id"] for d in body["enrolledDevices"]], [self.device.pk])
        never = self.get("/workers", {"enrolled": "never_punched"}).json()
        self.assertEqual([x["id"] for x in never["results"]], [w["id"]])
        self.assertEqual(self.get("/summary").json()["enrolledNeverPunched"], 1)
        record_punches([(w["id"], TODAY, time(9, 0))], source="adms", device=self.device)
        self.assertEqual(self.get("/workers", {"enrolled": "never_punched"}).json()["total"], 0)
        r = self.send("POST", f"/workers/{w['id']}/enrol", {"deviceId": self.device.pk, "enrolled": False})
        self.assertFalse(r.json()["enrolled"])
        self.assertEqual(self.send("POST", f"/workers/{w['id']}/enrol", {"deviceId": 999999}).status_code, 404)
        self.assertEqual(
            self.send("POST", f"/workers/{w['id']}/enrol", {"enrolled": "yes"}).json()["code"], "invalid_enrolled"
        )

    def test_list_filters_and_today(self):
        a = self.create(name="Arun", workType="Loading")
        b = self.create(name="Bala")
        c = self.create(name="Chitra", joiningDate=(TODAY + timedelta(days=3)).isoformat())
        record_punches([(a["id"], TODAY, time(8, 15))], source="adms")
        present = self.get("/workers", {"today": "present"}).json()["results"]
        self.assertEqual(
            [(x["id"], x["today"]) for x in present], [(a["id"], {"status": "present", "firstPunch": "08:15:00"})]
        )
        self.assertEqual([x["id"] for x in self.get("/workers", {"today": "absent"}).json()["results"]], [b["id"]])
        self.assertEqual(self.get("/workers", {"today": "not_joined"}).json()["results"][0]["id"], c["id"])
        self.assertEqual(self.get("/workers", {"q": "loading"}).json()["total"], 1)
        self.assertEqual(self.get("/workers", {"contractorId": self.acme.pk, "pageSize": 2}).json()["pageSize"], 2)
        page = self.get("/workers", {"pageSize": 2, "page": 2}).json()
        self.assertEqual((page["total"], len(page["results"])), (3, 1))

    def test_change_leave_and_the_code_cannot_change(self):
        w = self.create()
        r = self.send("PATCH", f"/workers/{w['id']}", {"phone": "9876543210", "workType": "Helper"})
        self.assertEqual((r.json()["phone"], r.json()["workType"]), ("9876543210", "Helper"))
        self.assertEqual(self.send("PATCH", f"/workers/{w['id']}", {"deviceUserId": "123"}).json()["code"], "immutable")
        future = (TODAY + timedelta(days=1)).isoformat()
        self.assertEqual(
            self.send("POST", f"/workers/{w['id']}/leave", {"leftOn": future}).json()["code"], "invalid_left_on"
        )
        r = self.send("POST", f"/workers/{w['id']}/leave", {"leftOn": TODAY.isoformat()})
        self.assertEqual((r.json()["status"], r.json()["leftOn"]), ("left", TODAY.isoformat()))
        r = self.send("PATCH", f"/workers/{w['id']}", {"status": "active"})
        self.assertEqual((r.json()["status"], r.json()["leftOn"]), ("active", None))

    def test_the_month_calendar(self):
        joined = TODAY.replace(day=1)
        w = make_worker(self.acme, self.unit_a, joined=joined)
        record_punches([(w.pk, joined, time(9, 0)), (w.pk, joined, time(18, 0))], source="adms")
        body = self.get(f"/workers/{w.pk}/presence", {"month": f"{TODAY:%Y-%m}"}).json()
        first = body["days"][0]
        self.assertEqual(
            (first["status"], first["firstPunch"], first["lastPunch"], first["punchCount"]),
            ("present", "09:00:00", "18:00:00", 2),
        )
        by_day = {d["date"]: d["status"] for d in body["days"]}
        if TODAY.day > 1:
            self.assertEqual(by_day[TODAY.isoformat()], "absent")
        if TODAY.day < len(body["days"]):
            self.assertEqual(by_day[(TODAY + timedelta(days=1)).isoformat()], "upcoming")
        self.assertEqual(self.get(f"/workers/{w.pk}/presence", {"month": "2026-13"}).json()["code"], "invalid_month")

    def test_summary_presence_and_export(self):
        a = make_worker(self.acme, self.unit_a, name="Arun")
        make_worker(self.acme, self.unit_b, name="Bala")
        other = Contractor.objects.create(name="Zeta Labour")
        make_worker(other, self.unit_a, name="Chitra")
        make_worker(other, self.unit_a, name="Left", status="left", left_on=TODAY - timedelta(days=2))
        record_punches([(a.pk, TODAY, time(8, 0))], source="adms", device=self.device)
        s = self.get("/summary").json()
        self.assertEqual(
            (s["registered"], s["present"], s["absent"], s["notEnrolled"], s["enrolledNeverPunched"]), (3, 1, 2, 2, 0)
        )
        self.assertEqual(
            [(g["name"], g["registered"], g["present"], g["absent"]) for g in s["byContractor"]],
            [("Acme Labour", 2, 1, 1), ("Zeta Labour", 1, 0, 1)],
        )
        self.assertEqual(
            [(g["id"], g["registered"], g["present"]) for g in s["byUnit"]],
            [(self.unit_a.pk, 2, 1), (self.unit_b.pk, 1, 0)],
        )
        self.assertEqual(s["contractors"], 2)
        self.assertEqual(s["date"], TODAY.isoformat())
        self.assertIn("asOf", s)
        day = self.get("/presence", {"status": "present"}).json()
        self.assertEqual(day["counts"], {"registered": 3, "present": 1, "absent": 2})
        self.assertEqual(
            [(r["name"], r["firstPunch"], r["punchCount"]) for r in day["results"]], [("Arun", "08:00:00", 1)]
        )
        self.assertEqual(self.get("/presence", {"unitId": self.unit_b.pk}).json()["counts"]["registered"], 1)
        future = (TODAY + timedelta(days=1)).isoformat()
        self.assertEqual(self.get("/summary", {"date": future}).json()["code"], "future_date")
        r = self.get("/export")
        self.assertEqual(r.status_code, 200)
        self.assertIn("spreadsheetml", r["Content-Type"])
        from openpyxl import load_workbook

        ws = load_workbook(io.BytesIO(r.content)).active
        self.assertEqual(ws.cell(row=4, column=1).value, "Code")
        self.assertEqual(ws.max_row, 7)

    def test_branch_scope_and_view_only_rights(self):
        mine = make_worker(self.acme, self.unit_a, name="Mine")
        theirs = make_worker(self.acme, self.unit_b, name="Theirs")
        role = Role.objects.create(name="cw-view", permissions={"employees": "view"})
        viewer = HRUser.objects.create(username="cw_view", password_hash="x", role=role, branch=self.unit_a)
        auth = hdr(viewer)
        rows = self.get("/workers", auth=auth).json()["results"]
        self.assertEqual([r["id"] for r in rows], [mine.pk])
        self.assertEqual(self.get(f"/workers/{theirs.pk}", auth=auth).status_code, 404)
        self.assertEqual(self.get("/summary", auth=auth).json()["registered"], 1)
        self.assertEqual(self.send("POST", "/workers", {"name": "X"}, auth=auth).status_code, 403)
        role.permissions = {"employees": "view", "employees.contract": "edit"}
        role.save()
        r = self.send(
            "POST", "/workers", {"name": "X", "contractorId": self.acme.pk, "unitId": self.unit_b.pk}, auth=auth
        )
        self.assertEqual(r.json()["code"], "unit_out_of_scope")
        r = self.send("POST", "/workers", {"name": "X", "contractorId": self.acme.pk}, auth=auth)
        self.assertEqual((r.status_code, r.json()["unit"]["id"]), (201, self.unit_a.pk))
        role.permissions = {"employees": "edit", "employees.contract": "hidden"}
        role.save()
        self.assertEqual(self.get("/workers", auth=auth).status_code, 403)

    def test_lookups_and_devices(self):
        body = self.get("/lookups").json()
        self.assertIn({"id": self.acme.pk, "name": "Acme Labour", "status": "active"}, body["contractors"])
        self.assertEqual(body["deviceIdStart"], 900001)
        self.assertIn(self.device.pk, [d["id"] for d in self.get("/devices").json()["results"]])


# ═══ the nightly absent rows and history ═════════════════════════════════════════════════════════════════════════════


class AbsentDayTests(Base):
    def test_absent_rows_are_written_once_with_the_snapshot_and_a_late_punch_turns_them_present(self):
        yesterday = TODAY - timedelta(days=1)
        a = make_worker(self.acme, self.unit_a, name="A")
        b = make_worker(self.acme, self.unit_a, name="B")
        make_worker(self.acme, self.unit_a, name="Later", joined=TODAY)
        record_punches([(a.pk, yesterday, time(9, 0))], source="adms")
        self.assertEqual(service.write_absent_days(yesterday), 1)
        self.assertEqual(service.write_absent_days(yesterday), 0, "idempotent")
        self.assertEqual(service.write_absent_days(TODAY), 0, "today is worked out live")
        row = ContractPresenceDay.objects.get(worker=b, date=yesterday)
        self.assertEqual((row.status, row.unit_id, row.contractor_id), ("absent", self.unit_a.pk, self.acme.pk))
        # the worker moves: yesterday's headcount keeps the unit they had then
        ContractWorker.objects.filter(pk=b.pk).update(unit=self.unit_b)
        s = service.summary(yesterday)
        self.assertEqual([(g["id"], g["registered"]) for g in s["byUnit"]], [(self.unit_a.pk, 2)])
        # a punch fetched late turns the absent day present
        record_punches([(b.pk, yesterday, time(10, 0))], source="fetch")
        self.assertEqual(ContractPresenceDay.objects.get(worker=b, date=yesterday).status, "present")
        self.assertGreaterEqual(service.catch_up_absent(), 0)

    def test_leaving_removes_the_absent_rows_after_the_leaving_day(self):
        w = make_worker(self.acme, self.unit_a)
        for n in (1, 2, 3):
            service.write_absent_days(TODAY - timedelta(days=n))
        self.assertEqual(ContractPresenceDay.objects.filter(worker=w).count(), 3)
        r = self.send("POST", f"/workers/{w.pk}/leave", {"leftOn": (TODAY - timedelta(days=3)).isoformat()})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(ContractPresenceDay.objects.filter(worker=w).count(), 1)


# ═══ Endpoint Sharing: contract_headcount ════════════════════════════════════════════════════════════════════════════


class ContractHeadcountSharingTests(ManageBase):
    def setUp(self):
        super().setUp()
        self.unit = Branch.objects.create(name="CW Share Unit", code="CW_SU")
        self.acme = Contractor.objects.create(name="Acme Labour")
        a = make_worker(self.acme, self.unit, name="A")
        make_worker(self.acme, self.unit, name="B")
        record_punches([(a.pk, TODAY, time(9, 0))], source="adms")
        Employee.objects.create(employee_code="S1", first_name="S", last_name="One", employment_type="staff")
        self.fields = ["date", "scope", "id", "name", "registered", "present", "absent", "notEnrolled"]

    def contract_endpoint(self):
        r = self.create(slug="contract-headcount", dataset="contract_headcount", fields=self.fields)
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()

    def test_the_catalog_offers_the_dataset_and_the_category(self):
        body = self.call("GET", "/api/shared-endpoints/catalog").json()
        ds = next(d for d in body["datasets"] if d["key"] == "contract_headcount")
        self.assertEqual((ds["categoryScope"], ds["keyCategories"]), ("contract", ["contract"]))
        cats = {c["key"]: c for c in body["categories"]}
        self.assertEqual(cats["contract"]["label"], "Contract workers")
        self.assertEqual(cats["contract"]["datasets"], ["contract_headcount"])
        self.assertNotIn("contract_headcount", cats["staff"]["datasets"])

    def test_only_a_contract_key_can_be_made_for_it_and_a_contract_key_only_for_it(self):
        ep = self.contract_endpoint()
        url = f"/api/shared-endpoints/{ep['id']}/keys"
        for category in ("staff", "production"):
            r = self.call("POST", url, key_body(category=category))
            self.assertEqual(r.status_code, 400, category)
            self.assertIn("Contract workers key", r.json()["error"])
        r = self.call("POST", url, key_body(category="contract"))
        self.assertEqual((r.status_code, r.json()["category"]), (201, "contract"))
        other = self.make(slug="hr-people")
        r = self.call("POST", f"/api/shared-endpoints/{other['id']}/keys", key_body(category="contract"))
        self.assertEqual(r.status_code, 400)
        self.assertIn("contract workers' headcount", r.json()["error"])

    def test_the_public_call_serves_the_live_counts_to_a_contract_key_only(self):
        ep = self.contract_endpoint()
        key = self.call("POST", f"/api/shared-endpoints/{ep['id']}/keys", key_body(category="contract")).json()["key"]
        body = self.client.get(f"/api/shared/{ep['slug']}", **key_headers(key)).json()
        total = body["data"][0]
        self.assertEqual(
            (total["scope"], total["registered"], total["present"], total["absent"], total["notEnrolled"]),
            ("total", 2, 1, 1, 1),  # the punch of A (no device named) enrolled A on "any device"
        )
        self.assertEqual(body["meta"]["category"], "contract")
        self.assertEqual({r["scope"] for r in body["data"]}, {"total", "contractor", "unit"})
        units = self.client.get(f"/api/shared/{ep['slug']}", {"scope": "unit"}, **key_headers(key)).json()["data"]
        self.assertEqual([(r["id"], r["registered"]) for r in units], [(self.unit.pk, 2)])
        future = (TODAY + timedelta(days=1)).isoformat()
        r = self.client.get(f"/api/shared/{ep['slug']}", {"date": future}, **key_headers(key))
        self.assertEqual((r.status_code, r.json()["parameter"]), (400, "date"))
        # keys of any other category (made straight in the database, past the admin checks) read nothing
        endpoint = make_endpoint(slug="cw-forced", dataset="contract_headcount", fields=self.fields)
        for category in ("staff", "production", "", "bogus"):
            plain, _row = make_key(endpoint, category=category)
            got = self.client.get(f"/api/shared/{endpoint.slug}", **key_headers(plain)).json()
            self.assertEqual((got["data"], got["meta"]["total"]), ([], 0), category)

    def test_a_contract_key_reads_no_employee_dataset(self):
        for dataset, fields, params in (
            ("employees", ["employeeCode"], {}),
            ("holidays", ["name"], {}),
            ("branches", ["name"], {}),
        ):
            ep = make_endpoint(slug=f"cw-{dataset}", dataset=dataset, fields=fields)
            plain, _row = make_key(ep, category="contract")
            got = self.client.get(f"/api/shared/{ep.slug}", params, **key_headers(plain)).json()
            self.assertEqual((got["data"], got["meta"]["total"]), ([], 0), dataset)

    def test_the_preview_shows_it(self):
        ep = self.contract_endpoint()
        body = self.call("POST", f"/api/shared-endpoints/{ep['id']}/preview", {"category": "contract"}).json()
        self.assertEqual(body["data"][0]["scope"], "total")
        staff = self.call("POST", f"/api/shared-endpoints/{ep['id']}/preview", {"category": "staff"}).json()
        self.assertEqual(staff["meta"]["total"], 0)
        self.assertEqual(SharedEndpointKey.objects.count(), 0)
