"""Forms - employee data collection & verification (owner brief 2026-12-01).

What is pinned here
-------------------
CATALOG      every field the apps' profile shows, salary never; Aadhaar / PAN inside id_proof keep the rest of it; the
             emergency contact's parts; masking (last 4), "missing" (placeholders), the cleaners.
IDENTITY     employee code + date of birth; a wrong try never says whether the code exists; 5 wrong tries for a code on a
             form (or IP_MAX_FAILURES from one address) lock it for 15 minutes, the right date of birth included; every
             try is logged; the session is for that employee and form, ends with time and with a new link.
MODES        missing only (only the empty mapped fields; nothing missing -> "complete"), verification (everything, the
             sensitive values masked, Correct = "same"), custom.
AUDIENCE     filters / chosen employees / active only.
SUBMIT       required, types, the catalog's checks, files (type, size, content), a waiting submission blocks a re-send
             unless the form allows it.
REVIEW       per-field decisions (a rejection needs a remark), approve / reject all, the status, the correction loop
             (version 2 carries what HR did not ask about).
APPLY        dry run = the exact old -> new and no write; the real run writes ONLY approved fields, never an empty value,
             keeps the old value, audits (Activity Logs + the profile's history), and sets applied / partially_applied.
ACCESS       View reads, Edit changes, forms_verify decides and applies; a branch login sees its own unit; the file link.
FORMS        the default form is created on the first list and cannot be deleted; a form with answers cannot be deleted;
             closed / disabled / not yet open forms refuse.

Run via: DB_TEST_NAME=uktex_forms python manage.py test api.tests_forms
"""

from __future__ import annotations

import io
import json
from datetime import date, timedelta
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase
from django.utils import timezone
from PIL import Image

from . import employee_fields as catalog
from .forms_module import public
from .jwt_utils import sign_token
from .models import (
    AuditLog,
    Branch,
    Department,
    Employee,
    EmployeeEducation,
    EmployeeProfileChange,
    FamilyDependent,
    FormAccessAttempt,
    FormDefinition,
    FormSubmission,
    FormSubmissionValue,
    HRUser,
    Role,
)

API = "/api/forms"
PUB = "/api/public/forms"
DOB = date(1995, 5, 17)


def hdr(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


def png_bytes(color=(200, 10, 10)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (40, 40), color).save(out, format="PNG")
    return out.getvalue()


def field(label, mapping=None, **extra) -> dict:
    return {"label": label, "mapping": mapping, **extra}


# ═══ the catalog ═════════════════════════════════════════════════════════════════════════════════════════════════════


class CatalogTests(SimpleTestCase):
    def test_every_profile_field_of_the_apps_is_there_and_salary_never_is(self):
        keys = set(catalog.CATALOG)
        for key in (
            "first_name",
            "last_name",
            "gender",
            "date_of_birth",
            "blood_group",
            "nationality",
            "photo",
            "phone",
            "email",
            "address",
            "emergency_name",
            "emergency_phone",
            "father_name",
            "mother_name",
            "spouse_name",
            "child1_name",
            "edu_10th_institution",
            "edu_ug_course",
            "job1_company",
            "bank_name",
            "bank_account",
            "bank_ifsc",
            "aadhaar_number",
            "pan_number",
            "uan_number",
            "esi_number",
            "pf_number",
            "employee_code",
            "department",
            "designation",
            "branch",
            "join_date",
            "workstation",
            "zone",
            "staff_tier",
        ):
            self.assertIn(key, keys)
        self.assertFalse([k for k in keys if "salary" in k])
        for key in ("employee_code", "department", "branch", "join_date"):
            spec = catalog.get(key)
            self.assertFalse(spec.employee_editable or spec.writable, key)
        sensitive = {f.key for f in catalog.FIELDS if f.sensitive}
        self.assertEqual(
            sensitive, {"bank_account", "aadhaar_number", "pan_number", "uan_number", "esi_number", "pf_number"}
        )
        body = catalog.catalog_json()
        self.assertEqual(body["sections"][0], {"key": "personal", "label": "Personal details"})
        row = next(f for f in body["fields"] if f["key"] == "bank_account")
        self.assertEqual(
            {k: row[k] for k in ("section", "type", "sensitive", "employeeEditable", "readOnly")},
            {"section": "bank", "type": "text", "sensitive": True, "employeeEditable": True, "readOnly": False},
        )

    def test_aadhaar_and_pan_live_in_id_proof_and_keep_the_rest(self):
        self.assertEqual(
            catalog.split_id_proof("Aadhaar 1234 5678 9012 | PAN abcde1234f | Voter ID XYZ123"),
            ("123456789012", "ABCDE1234F", "Voter ID XYZ123"),
        )
        self.assertEqual(catalog.split_id_proof("123456789012"), ("123456789012", None, ""))
        emp = Employee(id_proof="Voter ID XYZ123")
        catalog.write(emp, "aadhaar_number", catalog.clean("aadhaar_number", "1234 5678 9012"))
        catalog.write(emp, "pan_number", catalog.clean("pan_number", "abcde1234f"))
        self.assertEqual(emp.id_proof, "Aadhaar 123456789012 | PAN ABCDE1234F | Voter ID XYZ123")
        self.assertEqual(catalog.read(emp, "pan_number"), "ABCDE1234F")

    def test_the_emergency_contact_parts(self):
        emp = Employee(emergency_contact="Ravi (Brother) 98765 43210")
        self.assertEqual(catalog.read(emp, "emergency_name"), "Ravi")
        self.assertEqual(catalog.read(emp, "emergency_relation"), "Brother")
        self.assertEqual(catalog.read(emp, "emergency_phone"), "9876543210")
        catalog.write(emp, "emergency_phone", "9123456780")
        self.assertEqual(emp.emergency_contact, "Ravi (Brother) 9123456780")

    def test_masking_missing_and_the_cleaners(self):
        self.assertEqual(catalog.mask("123456789012"), "•" * 8 + "9012")
        self.assertEqual(catalog.mask("12"), "•" * 4)
        for empty in (None, "", "  ", "-", "NA", "n/a", "nil", "0", "0000000000"):
            self.assertTrue(catalog.missing(empty), empty)
        self.assertFalse(catalog.missing("B+"))
        self.assertEqual(catalog.clean("phone", "+91 98765-43210"), "9876543210")
        self.assertEqual(catalog.clean("bank_ifsc", "sbin0001234"), "SBIN0001234")
        self.assertEqual(catalog.clean("blood_group", "b +ve"), "B+")
        self.assertEqual(catalog.clean("gender", "female"), "Female")
        self.assertEqual(catalog.clean("date_of_birth", "17-05-1995"), "1995-05-17")
        for key, bad in (
            ("phone", "12345"),
            ("bank_ifsc", "SBIN1234"),
            ("aadhaar_number", "1234"),
            ("pan_number", "12345ABCDE"),
            ("email", "nope"),
            ("date_of_birth", "2999-01-01"),
        ):
            with self.assertRaises(catalog.FieldValueError, msg=key):
                catalog.clean(key, bad)
        self.assertTrue(catalog.same("phone", "98765 43210", "+919876543210"))

    def test_a_form_never_writes_an_empty_value_or_an_hr_only_field(self):
        emp = Employee(phone="9876543210")
        with self.assertRaises(catalog.FieldValueError):
            catalog.write(emp, "phone", "")
        with self.assertRaises(catalog.FieldValueError):
            catalog.write(emp, "department", "Cutting")
        self.assertEqual(emp.phone, "9876543210")


# ═══ the API ═════════════════════════════════════════════════════════════════════════════════════════════════════════


class Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.unit = Branch.objects.create(name="Forms Unit A", code="FU_A")
        cls.unit2 = Branch.objects.create(name="Forms Unit B", code="FU_B")
        cls.dept = Department.objects.create(name="Forms Sewing", branch=cls.unit)
        cls.admin = HRUser.objects.create(username="forms_admin", password_hash="x", is_super_admin=True)
        cls.emp = Employee.objects.create(
            employee_code="F100",
            first_name="Kavi",
            last_name="R",
            date_of_birth=DOB,
            branch=cls.unit,
            department=cls.dept,
            phone="9876543210",
            bank_account="123456789012",
            bank_ifsc="SBIN0001234",
            id_proof="Voter ID XYZ123",
            employment_type="staff",
        )
        cls.other = Employee.objects.create(
            employee_code="F200",
            first_name="Mani",
            last_name="S",
            date_of_birth=date(1990, 1, 2),
            branch=cls.unit2,
            employment_type="production",
        )

    def setUp(self):
        cache.clear()
        self.auth = hdr(self.admin)

    # HR
    def get(self, path, params=None, auth=None):
        return self.client.get(API + path, params or {}, **(auth or self.auth))

    def send(self, method, path, body=None, auth=None):
        return self.client.generic(
            method, API + path, json.dumps(body or {}), content_type="application/json", **(auth or self.auth)
        )

    def make_form(self, fields, *, mode="missing_only", audience=None, open_it=True, **extra) -> dict:
        body = {
            "title": extra.pop("title", "Test form"),
            "mode": mode,
            "audience": audience or {"mode": "all"},
            "sections": [{"title": "Details", "fields": fields}],
            **extra,
        }
        r = self.send("POST", "", body)
        self.assertEqual(r.status_code, 201, r.content)
        form = r.json()
        if open_it:
            r = self.send("POST", f"/{form['id']}/status", {"status": "open"})
            self.assertEqual(r.status_code, 200, r.content)
            form = r.json()
        return form

    def field_id(self, form, mapping_or_label) -> int:
        for s in form["sections"]:
            for f in s["fields"]:
                if f["mapping"] == mapping_or_label or f["label"] == mapping_or_label:
                    return f["id"]
        raise AssertionError(mapping_or_label)

    # public
    def identify(self, token, code="F100", dob="1995-05-17", ip="10.1.1.1"):
        return self.client.post(
            f"{PUB}/{token}/identify",
            json.dumps({"employeeCode": code, "dateOfBirth": dob}),
            content_type="application/json",
            REMOTE_ADDR=ip,
        )

    def session(self, token, code="F100", dob="1995-05-17") -> dict:
        r = self.identify(token, code, dob)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def submit(self, token, session, values=None, confirmed=None, files=None, ip="10.1.1.1"):
        data = {"values": json.dumps({str(k): v for k, v in (values or {}).items()})}
        if confirmed is not None:
            data["confirmed"] = json.dumps(confirmed)
        for fid, upload in (files or {}).items():
            data[f"file_{fid}"] = upload
        return self.client.post(f"{PUB}/{token}/submit", data, HTTP_X_FORM_SESSION=session, REMOTE_ADDR=ip)

    def sent(self, form, values, code="F100", dob="1995-05-17", **kw) -> int:
        s = self.session(form["token"], code, dob)["session"]
        r = self.submit(form["token"], s, values, **kw)
        self.assertEqual(r.status_code, 201, r.content)
        return r.json()["submissionId"]


class FormsCrudTests(Base):
    def test_the_default_master_form_is_made_on_the_first_list_and_cannot_be_deleted(self):
        r = self.get("")
        self.assertEqual(r.status_code, 200, r.content)
        (master,) = [f for f in r.json()["items"] if f["kind"] == "master_data"]
        self.assertEqual(
            (master["title"], master["mode"], master["status"]), ("Employee Master Data", "missing_only", "draft")
        )
        self.assertEqual(master["stats"]["audience"], 2)
        detail = self.get(f"/{master['id']}").json()
        mapped = {f["mapping"] for s in detail["sections"] for f in s["fields"]}
        self.assertIn("bank_account", mapped)
        self.assertNotIn("department", mapped)  # HR-only
        self.assertNotIn("edu_ug_board_university", mapped)  # not in the default form
        self.get("")
        self.assertEqual(FormDefinition.objects.filter(kind="master_data").count(), 1)
        r = self.send("DELETE", f"/{master['id']}")
        self.assertEqual((r.status_code, r.json()["code"]), (409, "default_form"))

    def test_create_change_structure_and_delete(self):
        form = self.make_form(
            [field("Mobile", "phone", type="textarea"), field("Size", type="dropdown", options=["S", "M", "S", " "])],
            open_it=False,
        )
        phone = form["sections"][0]["fields"][0]
        self.assertEqual(
            (phone["type"], phone["label"]), ("phone", "Mobile")
        )  # a mapped field is asked as the catalog says
        size = form["sections"][0]["fields"][1]
        self.assertEqual(size["options"], ["S", "M"])
        self.assertEqual(form["publicPath"], f"/f/{form['token']}")
        r = self.send(
            "PATCH",
            f"/{form['id']}",
            {"title": "Renamed", "sections": [{"id": form["sections"][0]["id"], "title": "One", "fields": [size]}]},
        )
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual((body["title"], body["fieldCount"]), ("Renamed", 1))
        self.assertEqual(body["sections"][0]["fields"][0]["id"], size["id"])  # kept
        r = self.send("PATCH", f"/{form['id']}", {"sections": [{"fields": [field("A", "phone"), field("B", "phone")]}]})
        self.assertEqual(r.status_code, 400)  # a profile field mapped twice
        r = self.send("PATCH", f"/{form['id']}", {"sections": [{"fields": [field("X", "no_such_key")]}]})
        self.assertEqual(r.status_code, 400)
        r = self.send("DELETE", f"/{form['id']}")
        self.assertEqual(r.status_code, 204)
        self.assertTrue(AuditLog.objects.filter(module="forms", action="delete").exists())

    def test_status_and_a_new_link(self):
        form = self.make_form([field("Mobile", "phone")], open_it=False)
        r = self.send("POST", f"/{form['id']}/status", {"action": "open"})
        self.assertEqual((r.status_code, r.json()["status"], r.json()["open"]), (200, "open", True))
        r = self.send("PATCH", f"/{form['id']}", {"closesAt": "2026-12-31"})
        self.assertEqual(r.json()["closesAt"], "2026-12-31T23:59:59+05:30")  # a date alone: the end of that day (IST)
        r = self.send("POST", f"/{form['id']}/status", {"enabled": False})
        self.assertEqual((r.json()["status"], r.json()["open"]), ("open", False))
        r = self.send("POST", f"/{form['id']}/regenerate-link")
        self.assertNotEqual(r.json()["token"], form["token"])
        self.assertEqual(self.client.get(f"{PUB}/{form['token']}").status_code, 404)  # the old link stops at once
        empty = self.make_form([], open_it=False)
        r = self.send("POST", f"/{empty['id']}/status", {"status": "open"})
        self.assertEqual((r.status_code, r.json()["code"]), (400, "no_fields"))

    def test_a_form_with_answers_cannot_be_deleted(self):
        form = self.make_form([field("Email", "email")])
        self.sent(form, {self.field_id(form, "email"): "kavi@example.com"})
        r = self.send("DELETE", f"/{form['id']}")
        self.assertEqual((r.status_code, r.json()["code"]), (409, "has_submissions"))

    def test_the_catalog_endpoint(self):
        r = self.get("/field-catalog")
        self.assertEqual(r.status_code, 200)
        self.assertIn("fields", r.json())
        self.assertIn("aadhaar_number", {f["key"] for f in r.json()["fields"]})


class PublicTests(Base):
    def test_the_public_info_says_nothing_personal_and_follows_the_window(self):
        form = self.make_form([field("Email", "email")])
        r = self.client.get(f"{PUB}/{form['token']}")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual((body["title"], body["open"], body["closedMessage"]), ("Test form", True, ""))
        self.assertIn("company", body)
        self.assertEqual(self.client.get(f"{PUB}/no-such-token-here").status_code, 404)
        FormDefinition.objects.filter(pk=form["id"]).update(opens_at=timezone.now() + timedelta(days=1))
        body = self.client.get(f"{PUB}/{form['token']}").json()
        self.assertFalse(body["open"])
        self.assertIn("opens on", body["closedMessage"])
        r = self.identify(form["token"])
        self.assertEqual((r.status_code, r.json()["code"]), (403, "form_closed"))
        FormDefinition.objects.filter(pk=form["id"]).update(opens_at=None, status="closed")
        self.assertEqual(self.identify(form["token"]).json()["code"], "form_closed")

    def test_a_wrong_try_never_says_whether_the_code_exists(self):
        form = self.make_form([field("Email", "email")])
        known = self.identify(form["token"], "F100", "2000-01-01")
        unknown = self.identify(form["token"], "NOBODY", "2000-01-01")
        self.assertEqual(known.status_code, 400)
        self.assertEqual(known.json(), unknown.json())
        self.assertEqual(known.json()["code"], "no_match")
        self.assertEqual(FormAccessAttempt.objects.filter(success=False).count(), 2)

    def test_five_wrong_tries_lock_the_code_even_with_the_right_date(self):
        form = self.make_form([field("Email", "email")])
        for i in range(public.CODE_MAX_FAILURES):
            r = self.identify(form["token"], "F100", "2000-01-01", ip=f"10.2.0.{i}")
            self.assertEqual(r.json()["attemptsLeft"], public.CODE_MAX_FAILURES - i - 1)
        r = self.identify(form["token"], "F100", "1995-05-17", ip="10.9.9.9")
        self.assertEqual((r.status_code, r.json()["code"]), (429, "locked"))
        self.assertGreater(r.json()["retryAfterSeconds"], 0)
        self.assertTrue(FormAccessAttempt.objects.filter(outcome="locked").exists())
        # another form is not locked; after the window the code opens again
        other = self.make_form([field("Email", "email")], title="Other")
        self.assertEqual(self.identify(other["token"]).status_code, 200)
        later = timezone.now() + timedelta(minutes=public.LOCK_MINUTES + 1)
        with mock.patch("api.forms_module.public.now", return_value=later):
            self.assertEqual(self.identify(form["token"]).status_code, 200)

    def test_one_address_is_locked_after_many_wrong_tries(self):
        form = self.make_form([field("Email", "email")])
        for i in range(public.IP_MAX_FAILURES):
            self.identify(form["token"], f"X{i}", "2000-01-01", ip="10.3.3.3")
        self.assertEqual(self.identify(form["token"], ip="10.3.3.3").status_code, 429)
        self.assertEqual(self.identify(form["token"], ip="10.4.4.4").status_code, 200)

    def test_the_session_is_for_that_employee_and_form_and_ends(self):
        form = self.make_form([field("Email", "email")])
        body = self.session(form["token"])
        self.assertEqual(body["employee"]["code"], "F100")
        self.assertTrue(body["session"] and body["expiresAt"])
        fid = self.field_id(form, "email")
        other = self.make_form([field("Email", "email")], title="Other")
        r = self.submit(other["token"], body["session"], {self.field_id(other, "email"): "a@b.co"})
        self.assertEqual((r.status_code, r.json()["code"]), (401, "session_expired"))
        r = self.submit(form["token"], "garbage", {fid: "a@b.co"})
        self.assertEqual((r.status_code, r.json()["code"]), (401, "session_required"))
        later = timezone.now() + timedelta(minutes=public.SESSION_MINUTES + 1)
        with mock.patch("django.core.signing.time.time", return_value=later.timestamp()):
            r = self.submit(form["token"], body["session"], {fid: "a@b.co"})
        self.assertEqual(r.json()["code"], "session_expired")
        new = self.send("POST", f"/{form['id']}/regenerate-link").json()["token"]
        r = self.submit(new, body["session"], {fid: "a@b.co"})
        self.assertEqual(r.json()["code"], "session_expired")

    def test_audience(self):
        form = self.make_form([field("Email", "email")], audience={"mode": "filters", "employmentType": "production"})
        r = self.identify(form["token"])
        self.assertEqual((r.status_code, r.json()["code"]), (403, "not_in_audience"))
        self.assertEqual(self.identify(form["token"], "F200", "02-01-1990").status_code, 200)
        picked = self.make_form([field("Email", "email")], audience={"mode": "selected", "employeeIds": [self.emp.id]})
        self.assertEqual(self.identify(picked["token"]).status_code, 200)
        self.assertEqual(self.identify(picked["token"], "F200", "1990-01-02").status_code, 403)
        Employee.objects.filter(pk=self.emp.pk).update(status="inactive")
        self.assertEqual(self.identify(picked["token"]).status_code, 403)
        stats = self.get(f"/{form['id']}/stats").json()
        self.assertEqual((stats["audience"], stats["notResponded"]), (1, 1))


class ModeTests(Base):
    def test_missing_only_shows_only_what_is_empty_on_this_profile(self):
        form = self.make_form([field("Mobile", "phone"), field("Email", "email"), field("Shirt size")])
        body = self.session(form["token"])
        self.assertEqual([f["label"] for f in body["fields"]], ["Email", "Shirt size"])  # the phone is on record
        Employee.objects.filter(pk=self.emp.pk).update(email="k@example.com")
        complete = self.make_form([field("Mobile", "phone"), field("Email", "email")], title="Two")
        body = self.session(complete["token"])
        self.assertEqual((body["fields"], body["complete"], body["canSubmit"]), ([], True, False))
        self.assertEqual(body["message"], "Your details are complete, thank you.")

    def test_verification_shows_everything_masked_and_correct_means_same(self):
        form = self.make_form(
            [field("Mobile", "phone"), field("Account", "bank_account"), field("Code", "employee_code")],
            mode="verify_existing",
        )
        body = self.session(form["token"])
        by = {f["mapping"]: f for f in body["fields"]}
        self.assertEqual(by["phone"]["existing"], "9876543210")
        self.assertEqual(by["bank_account"]["existing"], "•" * 8 + "9012")
        self.assertNotIn("123456789012", json.dumps(body))
        self.assertTrue(by["bank_account"]["sensitive"] and by["bank_account"]["verify"])
        self.assertTrue(by["employee_code"]["readOnly"])
        sid = self.sent(
            form,
            {by["employee_code"]["id"]: "HACKED", by["bank_account"]["id"]: "123456789012"},
            confirmed=[by["phone"]["id"]],
        )
        rows = {v.field_mapping: v for v in FormSubmissionValue.objects.filter(submission_id=sid)}
        self.assertNotIn("employee_code", rows)  # HR-only: never collected
        self.assertEqual(rows["phone"].change_kind, "same")
        self.assertEqual(rows["bank_account"].change_kind, "same")  # typed the same number
        self.assertEqual(FormSubmission.objects.get(pk=sid).status, "approved")  # nothing to decide

    def test_custom_fields_mode_asks_everything(self):
        form = self.make_form([field("Mobile", "phone"), field("Shirt size")], mode="custom_fields")
        body = self.session(form["token"])
        self.assertEqual(len(body["fields"]), 2)
        self.assertFalse(body["fields"][0]["verify"])


class SubmitTests(Base):
    def test_required_types_and_the_catalogs_checks(self):
        form = self.make_form(
            [
                field("Email", "email", required=True),
                field("Age", type="number", validation={"min": 18, "max": 60}),
                field("Size", type="dropdown", options=["S", "M"]),
                field("IFSC", "aadhaar_number"),
                field("Agree", type="checkbox", required=True),
            ]
        )
        s = self.session(form["token"])["session"]
        ids = {f["label"]: f["id"] for f in self.session(form["token"])["fields"]}
        r = self.submit(form["token"], s, {ids["Age"]: "12", ids["Size"]: "XL", ids["IFSC"]: "123"})
        self.assertEqual(r.status_code, 400)
        errors = r.json()["errors"]
        self.assertEqual(set(errors), {str(ids[k]) for k in ("Email", "Age", "Size", "IFSC", "Agree")})
        r = self.submit(
            form["token"],
            s,
            {
                ids["Email"]: "K@Example.com",
                ids["Age"]: "30",
                ids["Size"]: "m",
                ids["IFSC"]: "1234 5678 9012",
                ids["Agree"]: "true",
            },
        )
        self.assertEqual(r.status_code, 201, r.content)
        values = {v.field_label: v for v in FormSubmissionValue.objects.filter(submission_id=r.json()["submissionId"])}
        self.assertEqual(values["Email"].new_value, "k@example.com")
        self.assertEqual((values["Email"].change_kind, values["Size"].change_kind), ("added", "custom"))
        self.assertEqual(values["Size"].new_value, "M")
        self.assertEqual(values["IFSC"].new_value, "123456789012")

    def test_files_are_checked_by_type_size_and_content(self):
        form = self.make_form([field("Proof", type="file", required=True)])
        s = self.session(form["token"])["session"]
        fid = self.session(form["token"])["fields"][0]["id"]
        bad = {
            "exe": SimpleUploadedFile("x.exe", b"MZ...", content_type="application/octet-stream"),
            "fake pdf": SimpleUploadedFile("x.pdf", b"not a pdf", content_type="application/pdf"),
            "big": SimpleUploadedFile("x.pdf", b"%PDF" + b"0" * (5 * 1024 * 1024), content_type="application/pdf"),
        }
        for why, upload in bad.items():
            r = self.submit(form["token"], s, {}, files={fid: upload})
            self.assertEqual(r.status_code, 400, why)
            self.assertIn(str(fid), r.json()["errors"], why)
        r = self.submit(
            form["token"], s, {}, files={fid: SimpleUploadedFile("p.pdf", b"%PDF-1.4 ok", "application/pdf")}
        )
        self.assertEqual(r.status_code, 201, r.content)
        v = FormSubmissionValue.objects.get(submission_id=r.json()["submissionId"])
        self.assertEqual((v.file_name, v.file_size, v.change_kind), ("p.pdf", 11, "custom"))

    def test_a_waiting_submission_blocks_a_resend_unless_the_form_allows_it(self):
        form = self.make_form([field("Email", "email")])
        fid = self.field_id(form, "email")
        self.sent(form, {fid: "a@b.co"})
        body = self.session(form["token"])
        self.assertFalse(body["canSubmit"])
        self.assertEqual(body["previous"]["status"], "pending")
        r = self.submit(form["token"], body["session"], {fid: "c@d.co"})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "already_pending"))
        self.send("PATCH", f"/{form['id']}", {"allowResubmitWhilePending": True})
        second = self.sent(form, {fid: "c@d.co"})
        first = FormSubmission.objects.exclude(pk=second).get(form_id=form["id"])
        self.assertIsNotNone(first.superseded_at)
        self.assertEqual(FormSubmission.objects.get(pk=second).version, 2)


class ReviewAndApplyTests(Base):
    def setUp(self):
        super().setUp()
        self.form = self.make_form(
            [
                field("Email", "email"),
                field("Account", "bank_account"),
                field("Aadhaar", "aadhaar_number"),
                field("Spouse", "spouse_name"),
                field("Blood group", "blood_group"),
                field("Shirt size"),
            ],
            mode="custom_fields",
        )
        f = {
            m: self.field_id(self.form, m)
            for m in ("email", "bank_account", "aadhaar_number", "spouse_name", "blood_group")
        }
        f["shirt"] = self.field_id(self.form, "Shirt size")
        self.f = f
        self.sid = self.sent(
            self.form,
            {
                f["email"]: "kavi@example.com",
                f["bank_account"]: "999988887777",
                f["aadhaar_number"]: "1234 5678 9012",
                f["spouse_name"]: "Priya",
                f["blood_group"]: "O+",
                f["shirt"]: "L",
            },
        )

    def decide(self, body, auth=None):
        return self.send("POST", f"/submissions/{self.sid}/decide", body, auth=auth)

    def test_the_review_masks_existing_and_shows_the_full_new_value_only_to_a_verifier(self):
        r = self.get(f"/submissions/{self.sid}")
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        by = {v["mapping"]: v for v in body["values"]}
        self.assertEqual(by["bank_account"]["existing"], "•" * 8 + "9012")
        self.assertEqual(by["bank_account"]["new"], "•" * 8 + "7777")
        self.assertEqual(by["bank_account"]["newFull"], "999988887777")
        self.assertEqual((by["bank_account"]["changeKind"], by["email"]["changeKind"]), ("modified", "added"))
        self.assertEqual(by[None]["changeKind"], "custom")
        self.assertEqual((body["status"], body["employee"]["code"], body["canDecide"]), ("pending", "F100", True))
        rows = self.get(f"/{self.form['id']}/submissions", {"status": "pending"}).json()
        self.assertEqual((rows["total"], rows["items"][0]["changedCount"]), (1, 6))
        self.assertEqual(self.get(f"/{self.form['id']}/submissions", {"q": "Mani"}).json()["total"], 0)

    def test_a_rejection_needs_a_remark_and_the_status_follows_the_decisions(self):
        r = self.decide({"fields": [{"fieldId": self.f["email"], "decision": "rejected"}]})
        self.assertEqual(r.status_code, 400)
        r = self.decide({"fields": [{"fieldId": self.f["email"], "decision": "rejected", "remark": "Typo"}]})
        self.assertEqual((r.status_code, r.json()["status"]), (200, "pending"))
        r = self.decide({"all": "approve"})
        self.assertEqual(r.json()["status"], "approved")  # every value, the rejection included
        r = self.decide({"fields": [{"fieldId": self.f["email"], "decision": "rejected", "remark": "Typo"}]})
        self.assertEqual(r.json()["status"], "partially_approved")
        self.assertEqual(self.decide({"all": "reject"}).status_code, 400)  # needs a remark
        self.assertEqual(self.decide({"all": "reject", "remark": "Wrong person"}).json()["status"], "rejected")
        self.assertTrue(any(h["action"] == "decided" for h in self.get(f"/submissions/{self.sid}").json()["history"]))

    def test_apply_writes_only_approved_fields_audits_and_keeps_the_old_value(self):
        self.decide(
            {
                "fields": [
                    {"fieldId": self.f["email"], "decision": "approved"},
                    {"fieldId": self.f["bank_account"], "decision": "rejected", "remark": "Passbook does not match"},
                    {"fieldId": self.f["aadhaar_number"], "decision": "approved"},
                    {"fieldId": self.f["spouse_name"], "decision": "approved"},
                    {"fieldId": self.f["blood_group"], "decision": "approved"},
                    {"fieldId": self.f["shirt"], "decision": "approved"},
                ]
            }
        )
        dry = self.send("POST", f"/submissions/{self.sid}/apply", {"dryRun": True}).json()
        self.assertTrue(dry["dryRun"])
        by = {i["label"]: i for i in dry["items"]}
        self.assertEqual(set(by), {"Email", "Aadhaar", "Spouse", "Blood group", "Shirt size"})
        self.assertEqual((by["Email"]["old"], by["Email"]["new"]), (None, "kavi@example.com"))
        self.emp.refresh_from_db()
        self.assertIsNone(self.emp.email)  # a dry run writes nothing
        r = self.send("POST", f"/submissions/{self.sid}/apply", {})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["applied"], r.json()["status"]), (5, "partially_applied"))
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.email, "kavi@example.com")
        self.assertEqual(self.emp.bank_account, "123456789012")  # rejected: untouched
        self.assertEqual(self.emp.id_proof, "Aadhaar 123456789012 | Voter ID XYZ123")
        self.assertEqual(self.emp.blood_group, "O+")
        self.assertEqual(FamilyDependent.objects.get(employee=self.emp, relation="spouse").name, "Priya")
        email = FormSubmissionValue.objects.get(submission_id=self.sid, field_mapping="aadhaar_number")
        self.assertEqual(email.applied_old_value, None)
        self.assertIsNotNone(email.applied_at)
        history = EmployeeProfileChange.objects.filter(employee=self.emp)
        self.assertEqual({h.section for h in history}, {"contact", "governmentIds", "family", "personal"})
        ids = history.get(section="governmentIds").changes[0]
        self.assertEqual((ids["old"], ids["new"]), ("•" * 8 + "Z123", "•" * 8 + "Z123"))
        self.assertNotIn("123456789012", json.dumps([h.changes for h in history]))
        self.assertTrue(AuditLog.objects.filter(module="employees", record_id=self.emp.id).exists())
        # nothing left to apply; a decided-and-applied field cannot be changed any more
        r = self.send("POST", f"/submissions/{self.sid}/apply", {})
        self.assertEqual((r.status_code, r.json()["code"]), (409, "nothing_to_apply"))
        r = self.decide({"fields": [{"fieldId": self.f["email"], "decision": "rejected", "remark": "x"}]})
        self.assertEqual(r.status_code, 400)

    def test_apply_never_overwrites_with_an_empty_value_and_keeps_the_replaced_value(self):
        Employee.objects.filter(pk=self.emp.pk).update(email="old@example.com")
        FormSubmissionValue.objects.filter(submission_id=self.sid, field_mapping="blood_group").update(new_value="")
        self.decide({"all": "approve"})
        body = self.send("POST", f"/submissions/{self.sid}/apply", {}).json()
        self.assertIn("Blood group", [s["label"] for s in body["skipped"]])
        self.emp.refresh_from_db()
        self.assertIsNone(self.emp.blood_group)
        self.assertEqual(self.emp.bank_account, "999988887777")
        self.assertEqual(
            FormSubmissionValue.objects.get(submission_id=self.sid, field_mapping="email").applied_old_value,
            "old@example.com",
        )
        self.assertEqual(
            FormSubmissionValue.objects.get(submission_id=self.sid, field_mapping="bank_account").applied_old_value,
            "123456789012",
        )

    def test_the_correction_loop(self):
        self.decide({"fields": [{"fieldId": self.f["email"], "decision": "approved"}]})
        r = self.send(
            "POST",
            f"/submissions/{self.sid}/request-correction",
            {"remark": "Use your full name", "fieldIds": [self.f["spouse_name"]]},
        )
        self.assertEqual((r.status_code, r.json()["status"]), (200, "correction_requested"))
        self.assertEqual(self.decide({"all": "approve"}).status_code, 409)  # waiting for the employee
        body = self.session(self.form["token"])
        self.assertEqual([f["mapping"] for f in body["fields"]], ["spouse_name"])
        self.assertEqual(body["fields"][0]["correctionRemark"], "Use your full name")
        self.assertEqual(body["fields"][0]["previousValue"], "Priya")
        self.assertEqual(body["previous"]["status"], "correction_requested")
        r = self.submit(self.form["token"], body["session"], {self.f["spouse_name"]: "Priya Kavi"})
        self.assertEqual(r.status_code, 201, r.content)
        v2 = FormSubmission.objects.get(pk=r.json()["submissionId"])
        self.assertEqual((v2.version, v2.previous_id, v2.status), (2, self.sid, "pending"))
        old = FormSubmission.objects.get(pk=self.sid)
        self.assertIsNotNone(old.superseded_at)
        values = {v.field_mapping: v for v in v2.values.all()}
        self.assertEqual(values["spouse_name"].new_value, "Priya Kavi")
        self.assertEqual(values["email"].decision, "approved")  # carried over with HR's decision
        self.assertEqual(len(values), 6)
        rows = self.get(f"/{self.form['id']}/submissions").json()
        self.assertEqual([r["id"] for r in rows["items"]], [v2.id])  # the latest version only

    def test_access(self):
        viewer_role = Role.objects.create(name="Forms viewer", permissions={"reports": "view"})
        viewer = HRUser.objects.create(username="forms_viewer", password_hash="x", role=viewer_role)
        self.assertEqual(self.get(f"/submissions/{self.sid}", auth=hdr(viewer)).status_code, 200)
        self.assertEqual(self.decide({"all": "approve"}, auth=hdr(viewer)).status_code, 403)
        self.assertNotIn("newFull", json.dumps(self.get(f"/submissions/{self.sid}", auth=hdr(viewer)).json()))
        self.assertEqual(self.send("POST", "", {"title": "x"}, auth=hdr(viewer)).status_code, 403)
        # Edit without the approval right: may build forms, may not decide or apply
        no_verify = Role.objects.create(
            name="Forms editor", permissions={"reports": "edit"}, approvals={"forms_verify": False}
        )
        editor = HRUser.objects.create(username="forms_editor", password_hash="x", role=no_verify)
        r = self.decide({"all": "approve"}, auth=hdr(editor))
        self.assertEqual((r.status_code, r.json()["code"]), (403, "approval_not_permitted"))
        self.assertEqual(self.send("POST", f"/submissions/{self.sid}/apply", {}, auth=hdr(editor)).status_code, 403)
        # a branch login sees its own unit's employees only
        branch_role = Role.objects.create(name="Forms unit B", permissions={"reports": "edit"})
        unit_b = HRUser.objects.create(username="forms_unit_b", password_hash="x", role=branch_role, branch=self.unit2)
        self.assertEqual(self.get(f"/submissions/{self.sid}", auth=hdr(unit_b)).status_code, 404)
        self.assertEqual(self.get(f"/{self.form['id']}/submissions", auth=hdr(unit_b)).json()["total"], 0)
        hidden = Role.objects.create(name="No forms", permissions={"reports": "edit", "reports.forms": "hidden"})
        nobody = HRUser.objects.create(username="forms_hidden", password_hash="x", role=hidden)
        self.assertEqual(self.get("", auth=hdr(nobody)).status_code, 403)

    def test_the_file_link(self):
        form = self.make_form([field("Photo", "photo")], title="Photo form")
        fid = self.field_id(form, "photo")
        sid = self.sent(form, {}, files={fid: SimpleUploadedFile("me.png", png_bytes(), "image/png")})
        value = FormSubmissionValue.objects.get(submission_id=sid)
        detail = self.get(f"/submissions/{sid}").json()
        url = detail["values"][0]["fileUrl"]
        self.assertIn(f"/api/forms/files/{value.id}?exp=", url)
        r = self.client.get(url[url.index("/api/") :])
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r["Content-Type"].startswith("image/"))
        self.assertEqual(self.client.get(f"/api/forms/files/{value.id}?exp=9999999999&sig=bad").status_code, 404)
        self.assertEqual(self.client.get(f"/api/forms/files/{value.id}").status_code, 401)
        self.assertEqual(self.get(f"/files/{value.id}").status_code, 200)
        link = self.get(f"/submissions/{sid}/file/{fid}").json()
        self.assertIn("/api/forms/files/", link["url"])
        # an approved photo becomes the profile photo (compressed, as every photo)
        self.send("POST", f"/submissions/{sid}/decide", {"all": "approve"})
        self.assertEqual(self.send("POST", f"/submissions/{sid}/apply", {}).json()["status"], "applied")
        self.emp.refresh_from_db()
        self.assertTrue(self.emp.photo_url.startswith("data:image/"))


class ListRowsTests(Base):
    def test_education_starts_from_the_onboarding_rows_and_family_children_follow_their_order(self):
        form = self.make_form(
            [
                field("Degree", "edu_ug_course"),
                field("College", "edu_ug_institution"),
                field("Year", "edu_ug_year"),
                field("Child 2", "child2_name"),
            ],
            mode="custom_fields",
        )
        ids = {m: self.field_id(form, m) for m in ("edu_ug_course", "edu_ug_institution", "edu_ug_year", "child2_name")}
        s = self.session(form["token"])["session"]
        r = self.submit(form["token"], s, {ids["edu_ug_course"]: "B.Com", ids["child2_name"]: "Anu"})
        errors = r.json()["errors"]
        self.assertEqual(set(errors), {str(ids["edu_ug_course"]), str(ids["child2_name"])})  # needs college / child 1
        r = self.submit(
            form["token"],
            s,
            {ids["edu_ug_course"]: "B.Com", ids["edu_ug_institution"]: "PSG College", ids["edu_ug_year"]: 2016},
        )
        self.assertEqual(r.status_code, 201, r.content)
        sid = r.json()["submissionId"]
        self.send("POST", f"/submissions/{sid}/decide", {"all": "approve"})
        self.assertEqual(self.send("POST", f"/submissions/{sid}/apply", {}).json()["status"], "applied")
        row = EmployeeEducation.objects.get(employee=self.emp)
        self.assertEqual(
            (row.level, row.course, row.institution, row.year_of_passing), ("ug", "B.Com", "PSG College", 2016)
        )
        self.assertEqual(catalog.read(self.emp, "edu_ug_year"), "2016")
