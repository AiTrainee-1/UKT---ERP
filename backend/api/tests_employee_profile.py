"""Employee Profile redesign + Documents (owner brief 2026-12-01): employee_profile.py, employee_documents.py.

Masking by permission, section edits through the old update rule (salary split, codes, branch, org kinds) with their audit,
documents aggregated per category, upload / replace versions, share links (expiry, revoke, log), and the promise that the
apps' endpoints keep their shapes."""

from datetime import timedelta
from decimal import Decimal

from django.core.cache import cache
from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from django.utils import timezone

from .jwt_utils import sign_token
from .models import (
    AuditLog,
    Branch,
    Department,
    Designation,
    DocumentAccessLog,
    DocumentShareLink,
    Employee,
    EmployeeDocument,
    EmployeeDocumentVersion,
    EmployeeEducation,
    EmployeeProfileChange,
    EmployeeProfileDetail,
    ExitClearanceTask,
    FamilyDependent,
    HRUser,
    IssuedLetter,
    LetterTemplate,
    OnboardingCandidate,
    OnboardingDocument,
    OnboardingEducation,
    OnboardingPersonal,
    ResignationRequest,
    Role,
)
from .serializers import employee_json

PDF = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
PDF2 = b"%PDF-1.4\n% second version\n%%EOF\n"

# GET /api/employees/<id>: what the mobile app and the Employee Web App read (must not change shape)
APP_EMPLOYEE_KEYS = {
    "id", "employeeCode", "firstName", "lastName", "name", "gender", "dateOfBirth", "email", "phone", "photoUrl",
    "bloodGroup", "emergencyContact", "role", "employmentType", "departmentId", "departmentName", "designationId",
    "designationTitle", "branchId", "branchName", "branchCode", "branchAddress", "branchLat", "branchLng", "unitCode",
    "salaryType", "salaryAmount", "salaryBreakup", "salaryPerShift", "productionPayCycle", "status", "bankName",
    "bankAccount", "bankIfsc", "idProof", "pfNumber", "esiNumber", "uanNumber", "address", "joinDate", "fatherName",
    "motherName", "biometricDeviceId", "hasPassword", "passwordUpdatedAt", "locationTrackingEnabled", "coEmpEnabled",
    "tdsEnabled", "tdsPercent", "nationality", "workstation", "zone", "staffTier", "reportingManagerId",
    "reportingManager", "isConfirmed", "confirmationDate", "createdAt",
    "productionSplit",  # additive (Promotion & Increment, 2026-12-04): the production rate split, null for staff
}  # fmt: skip


def _auth(user) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


class Base(TestCase):
    def setUp(self):
        cache.clear()
        self.branch = Branch.objects.create(name="Head Office", code="PHO")
        self.other_branch = Branch.objects.create(name="Unit 2", code="PU2")
        self.dept = Department.objects.create(name="Stitching", branch=self.branch, category="staff")
        self.prod_dept = Department.objects.create(name="Cutting", branch=self.branch, category="production")
        self.desig = Designation.objects.create(title="Supervisor", department=self.dept, category="staff")
        self.manager = Employee.objects.create(
            employee_code="M1", first_name="Meena", last_name="R", phone="9000000009", branch=self.branch
        )
        self.emp = Employee.objects.create(
            employee_code="E1",
            first_name="Asha",
            last_name="Kumar",
            phone="9000000001",
            email="asha@example.com",
            branch=self.branch,
            department=self.dept,
            designation=self.desig,
            salary_amount=Decimal("43000"),
            bank_name="SBI",
            bank_account="123456789012",
            bank_ifsc="SBIN0001234",
            pf_number="TN/123",
            esi_number="1234567890",
            id_proof="Aadhaar 1234 5678 9012",
            join_date="2024-01-15",
        )
        self.admin = HRUser.objects.create(username="profile_admin", password_hash="x", is_super_admin=True)
        self.hr = _auth(self.admin)

    def role_user(self, permissions: dict, *, name="r", branch=None):
        role = Role.objects.create(name=f"role-{name}-{Role.objects.count()}", permissions=permissions)
        user = HRUser.objects.create(
            username=f"u-{name}-{HRUser.objects.count()}", password_hash="x", role=role, branch=branch
        )
        return _auth(user)

    def get(self, path, auth=None):
        return self.client.get(path, **(auth or self.hr))

    def patch(self, path, body, auth=None):
        return self.client.patch(path, body, content_type="application/json", **(auth or self.hr))

    def profile(self, auth=None):
        res = self.get(f"/api/employees/{self.emp.id}/profile", auth)
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()


class ProfileReadTests(Base):
    def test_every_section_is_there_for_a_super_admin(self):
        body = self.profile()
        self.assertEqual(body["employee"]["employeeCode"], "E1")
        self.assertEqual(
            set(body["sections"]),
            {
                "personal", "contact", "emergency", "employment", "education", "experience", "family", "bank",
                "governmentIds", "statutory", "salary", "other",
            },
        )  # fmt: skip
        self.assertEqual(body["sections"]["bank"]["bankAccount"], "123456789012")
        self.assertEqual(body["sections"]["salary"]["salaryAmount"], 43000.0)
        self.assertIn("salaryBreakup", body["sections"]["salary"])  # (none recorded: created without the split)
        self.assertTrue(all(body["permissions"]["canView"].values()))
        self.assertFalse(body["permissions"]["canEdit"]["other"])
        self.assertTrue(body["permissions"]["canEdit"]["bank"])
        self.assertIn("personal", body["editable"])
        self.assertGreater(body["completeness"]["total"], 10)
        self.assertLess(body["completeness"]["percent"], 100)

    def test_the_apps_endpoints_keep_their_shapes(self):
        res = self.get(f"/api/employees/{self.emp.id}")
        self.assertEqual(set(res.json()), APP_EMPLOYEE_KEYS)
        self.assertEqual(set(employee_json(self.emp)), APP_EMPLOYEE_KEYS)
        FamilyDependent.objects.create(employee=self.emp, name="Ravi", relation="spouse")
        token = {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'employee', 'employeeId': self.emp.id})}"}
        family = self.client.get("/api/my/family", **token).json()
        self.assertEqual(
            set(family["dependents"][0]),
            {"id", "name", "relation", "dateOfBirth", "isInsuranceNominee", "coveredUnderHealthScheme"},
        )
        docs = self.client.get("/api/my/documents", **token)
        self.assertEqual(docs.status_code, 200)

    def test_another_branch_login_does_not_see_the_employee(self):
        auth = self.role_user({"employees": "edit"}, branch=self.other_branch)
        self.assertEqual(self.get(f"/api/employees/{self.emp.id}/profile", auth).status_code, 404)

    def test_education_comes_from_onboarding_until_the_profile_keeps_its_own(self):
        c = OnboardingCandidate.objects.create(
            ref_no="ONB-T-1", first_name="Asha", email="a@x.com", proposed_employee_code="E1", employee=self.emp,
            status="inserted",
        )  # fmt: skip
        OnboardingEducation.objects.create(
            candidate=c, level="ug", course="B.Sc", institution="PSG", year_of_passing=2015
        )
        body = self.profile()
        self.assertEqual(body["meta"]["educationSource"], "onboarding")
        self.assertEqual(body["sections"]["education"][0]["course"], "B.Sc")
        res = self.patch(
            f"/api/employees/{self.emp.id}/profile/education",
            {"items": [{"level": "ug", "course": "B.Sc", "institution": "PSG", "yearOfPassing": 2015},
                       {"level": "pg", "course": "M.Sc", "institution": "PSG", "yearOfPassing": 2017}]},
        )  # fmt: skip
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["profile"]["meta"]["educationSource"], "profile")
        self.assertEqual(EmployeeEducation.objects.filter(employee=self.emp).count(), 2)
        self.assertEqual(OnboardingEducation.objects.filter(candidate=c).count(), 1)  # the submission stays as sent
        self.assertEqual([ch["label"] for ch in res.json()["changes"]], ["Education added"])


class MaskingTests(Base):
    def test_bank_hidden_masks_bank_government_ids_and_statutory(self):
        body = self.profile(self.role_user({"employees": "edit", "employees.profile.bank": "hidden"}))
        bank = body["sections"]["bank"]
        self.assertTrue(bank["masked"])
        self.assertEqual(bank["bankAccount"], "XXXX XXXX 9012")
        self.assertIsNone(bank["bankName"])
        self.assertTrue(body["sections"]["governmentIds"]["masked"])  # follows Bank until set
        self.assertEqual(body["sections"]["statutory"]["esiNumber"], "XX XXXX 7890")
        self.assertFalse(body["permissions"]["canView"]["bank"])
        self.assertFalse(body["permissions"]["canEdit"]["bank"])
        self.assertEqual(body["sections"]["salary"]["salaryAmount"], 43000.0)

    def test_government_ids_can_be_set_apart_from_bank(self):
        body = self.profile(
            self.role_user({"employees": "edit", "employees.profile.bank": "hidden", "employees.profile.government_ids": "view"})
        )  # fmt: skip
        self.assertTrue(body["sections"]["bank"]["masked"])
        self.assertEqual(body["sections"]["governmentIds"]["idProof"], "Aadhaar 1234 5678 9012")
        self.assertFalse(body["permissions"]["canEdit"]["governmentIds"])  # an explicit View: no Edit

    def test_salary_hidden_blanks_the_figures(self):
        body = self.profile(self.role_user({"employees": "edit", "employees.profile.salary": "hidden"}))
        salary = body["sections"]["salary"]
        self.assertTrue(salary["masked"])
        self.assertIsNone(salary["salaryAmount"])
        self.assertIsNone(salary["salaryBreakup"])

    def test_a_hidden_plain_section_is_empty(self):
        body = self.profile(self.role_user({"employees": "edit", "employees.profile.personal": "hidden"}))
        self.assertTrue(body["sections"]["personal"]["hidden"])
        self.assertIsNone(body["sections"]["personal"]["firstName"])
        self.assertEqual(body["employee"]["name"], "Asha Kumar")  # the header stays

    def test_defaults_keep_todays_access(self):
        edit_all = self.profile(self.role_user({"employees": "edit"}))["permissions"]
        self.assertTrue(all(v for k, v in edit_all["canEdit"].items() if k not in ("other", "documents")))
        self.assertFalse(edit_all["canEdit"]["documents"])  # uploads needed Documents -> Extra documents before
        view_only = self.profile(self.role_user({"employees": "view"}))["permissions"]
        self.assertTrue(all(view_only["canView"].values()))
        self.assertFalse(any(view_only["canEdit"].values()))
        no_edit_page = self.profile(self.role_user({"employees": "edit", "employees.edit": "hidden"}))["permissions"]
        self.assertFalse(any(no_edit_page["canEdit"].values()))
        page_view_edit_form = self.profile(
            self.role_user({"employees": "edit", "employees.profile": "view", "employees.edit": "edit"})
        )["permissions"]
        self.assertTrue(page_view_edit_form["canEdit"]["personal"])  # it edited them on the Edit page before
        docs = self.profile(
            self.role_user({"employees": "edit", "recruitment": "view", "recruitment.documents.employee.extra": "edit"})
        )["permissions"]
        self.assertTrue(docs["canEdit"]["documents"])

    def test_history_masks_what_the_viewer_may_not_see(self):
        self.patch(f"/api/employees/{self.emp.id}/profile/bank", {"bankAccount": "999988887777"})
        rows = self.get(
            f"/api/employees/{self.emp.id}/profile/history",
            self.role_user({"employees": "view", "employees.profile.bank": "hidden"}),
        ).json()["items"]
        change = next(r for r in rows if r["section"] == "bank")["changes"][0]
        self.assertTrue(change["masked"])
        self.assertEqual(change["new"], "XXXX XXXX 7777")
        full = self.get(f"/api/employees/{self.emp.id}/profile/history").json()["items"]
        self.assertEqual(next(r for r in full if r["section"] == "bank")["changes"][0]["new"], "999988887777")


class SectionEditTests(Base):
    def url(self, section):
        return f"/api/employees/{self.emp.id}/profile/{section}"

    def test_personal_edit_is_saved_and_audited_once(self):
        logs_before = AuditLog.objects.filter(module="employees", record_id=self.emp.id).count()
        res = self.patch(
            self.url("personal"), {"firstName": "Asha ", "lastName": "K", "nationality": "Indian", "fullName": "x"}
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.emp.refresh_from_db()
        self.assertEqual((self.emp.last_name, self.emp.nationality), ("K", "Indian"))
        self.assertEqual({c["field"] for c in res.json()["changes"]}, {"lastName", "nationality"})
        change = EmployeeProfileChange.objects.get(employee=self.emp, section="personal")
        self.assertEqual(change.changes[0]["old"], "Kumar")
        logs = AuditLog.objects.filter(module="employees", record_id=self.emp.id)
        self.assertEqual(logs.count(), logs_before + 1)  # the old rule's row, given old -> new values
        log = logs.order_by("-id").first()
        self.assertEqual(log.id, change.audit_log_id)
        self.assertEqual(log.new_values["Last name"], "K")
        history = self.get(f"/api/employees/{self.emp.id}/profile/history").json()
        self.assertEqual(sum(1 for r in history["items"] if r["id"] == f"log-{log.id}"), 0)  # never listed twice

    def test_an_unchanged_save_writes_nothing(self):
        res = self.patch(
            self.url("contact"), {"phone": "9000000001", "email": "asha@example.com", "branchAddress": "x"}
        )
        self.assertEqual(res.json()["changes"], [])
        self.assertFalse(EmployeeProfileChange.objects.exists())

    def test_fields_of_another_section_are_refused(self):
        res = self.patch(self.url("personal"), {"firstName": "A", "salaryAmount": 1})
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.json()["code"], "unknown_fields")
        self.emp.refresh_from_db()
        self.assertEqual((self.emp.first_name, self.emp.salary_amount), ("Asha", Decimal("43000.00")))

    def test_the_salary_is_locked_once_set(self):
        # Promotion & Increment (owner 2026-12-04): a salary already set changes only through an approved request
        res = self.patch(self.url("salary"), {"salaryAmount": 50000})
        self.assertEqual((res.status_code, res.json()["code"]), (409, "salary_locked"))
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.salary_amount, Decimal("43000.00"))

    def test_the_salary_split_rule_still_holds(self):
        # on an employee with no salary yet (the first salary may still be entered here)
        Employee.objects.filter(pk=self.emp.pk).update(salary_amount=None)
        bad = {"basic": "1", "da": "1", "retainingAllowance": "1", "otherAllowance": "1", "petrolAllowance": "1",
               "hra": "1", "specialAllowance": "1", "ca": "1"}  # fmt: skip
        res = self.patch(self.url("salary"), {"salaryAmount": 50000, "salaryBreakup": bad})
        self.assertEqual(res.status_code, 400)
        self.assertIn("50%", res.json()["error"])
        self.emp.refresh_from_db()
        self.assertIsNone(self.emp.salary_amount)
        res = self.patch(self.url("salary"), {"salaryAmount": 50000})
        self.assertEqual(res.status_code, 200, res.content)
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.salary_amount, Decimal("50000.00"))
        self.assertEqual(
            self.emp.salary_basic + self.emp.salary_da + self.emp.salary_retaining_allowance, Decimal("25000")
        )
        self.assertIn("salaryBreakup", {c["field"] for c in res.json()["changes"]})

    def test_employment_rules_of_the_old_form_hold(self):
        Employee.objects.create(employee_code="E2", first_name="B", last_name="C", phone="1", branch=self.branch)
        res = self.patch(self.url("employment"), {"employeeCode": "E2"})
        self.assertEqual((res.status_code, res.json()["error"]), (400, "Employee code already exists"))
        res = self.patch(self.url("employment"), {"branchId": None})
        self.assertEqual(res.status_code, 400)
        res = self.patch(self.url("employment"), {"departmentId": self.prod_dept.id})
        self.assertEqual(res.status_code, 400)  # a production department for a staff employee
        res = self.patch(self.url("employment"), {"reportingManagerId": self.emp.id})
        self.assertEqual(res.status_code, 400)
        res = self.patch(
            self.url("employment"),
            {"reportingManagerId": self.manager.id, "workstation": "Line 4", "branchId": self.other_branch.id},
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.emp.refresh_from_db()
        self.assertEqual((self.emp.reporting_manager_id, self.emp.workstation), (self.manager.id, "Line 4"))
        self.assertTrue(self.emp.unit_code.startswith("PU2"))  # a new Unit Code with the branch move
        fields = {c["field"] for c in res.json()["changes"]}
        self.assertTrue({"reportingManagerId", "workstation", "branchId", "unitCode"} <= fields)

    def test_format_checks_only_on_changed_values(self):
        res = self.patch(self.url("bank"), {"bankIfsc": "BAD"})
        self.assertEqual(res.status_code, 400)
        self.assertIn("bankIfsc", res.json()["errors"])
        Employee.objects.filter(pk=self.emp.pk).update(bank_ifsc="old-format")
        res = self.patch(self.url("bank"), {"bankIfsc": "old-format", "bankName": "Canara"})
        self.assertEqual(res.status_code, 200, res.content)
        res = self.patch(self.url("statutory"), {"uanNumber": "12345", "tdsEnabled": True})
        self.assertEqual(res.status_code, 400)
        res = self.patch(self.url("statutory"), {"uanNumber": "100200300400"})
        self.assertEqual(res.status_code, 200, res.content)
        self.emp.refresh_from_db()
        self.assertEqual(self.emp.uan_number, "100200300400")

    def test_government_ids_start_from_onboarding_and_stay_encrypted(self):
        from .onboarding import crypto

        c = OnboardingCandidate.objects.create(
            ref_no="ONB-T-3", first_name="Asha", email="a@x.com", proposed_employee_code="E1", employee=self.emp,
            status="inserted",
        )  # fmt: skip
        OnboardingPersonal.objects.create(
            candidate=c, aadhaar_number=crypto.encrypt("123412341234"), pan_number=crypto.encrypt("ABCDE1234F")
        )
        body = self.profile()
        self.assertEqual(body["sections"]["governmentIds"]["aadhaarNumber"], "123412341234")
        self.assertEqual(body["meta"]["governmentIdsSource"], "onboarding")
        self.assertEqual(self.patch(self.url("governmentIds"), {"panNumber": "BAD"}).status_code, 400)
        res = self.patch(self.url("government-ids"), {"voterId": "tn/123", "panNumber": "abcde1234g"})
        self.assertEqual(res.status_code, 200, res.content)
        detail = EmployeeProfileDetail.objects.get(employee=self.emp)
        self.assertNotIn("1234", detail.aadhaar_number)  # kept encrypted, seeded from onboarding
        self.assertEqual(crypto.decrypt(detail.aadhaar_number), "123412341234")
        self.assertEqual((crypto.decrypt(detail.pan_number), detail.voter_id), ("ABCDE1234G", "TN/123"))
        pan = next(c for c in res.json()["changes"] if c["field"] == "panNumber")
        self.assertEqual((pan["old"], pan["new"]), ("XX XXXX 234F", "XX XXXX 234G"))  # never kept in full in the audit
        stored = EmployeeProfileChange.objects.get(section="governmentIds").changes
        self.assertNotIn("ABCDE1234G", str(stored))
        self.assertEqual(res.json()["profile"]["meta"]["governmentIdsSource"], "profile")

    def test_rights_per_section(self):
        no_page = self.role_user({"employees": "edit", "employees.edit": "hidden"})
        self.assertEqual(self.patch(self.url("personal"), {"lastName": "Z"}, no_page).status_code, 403)
        contact_only = self.role_user(
            {"employees": "edit", "employees.edit": "hidden", "employees.profile.contact": "edit"}
        )
        self.assertEqual(self.patch(self.url("contact"), {"address": "Tiruppur"}, contact_only).status_code, 200)
        viewer = self.role_user({"employees": "view"})
        self.assertEqual(self.patch(self.url("contact"), {"address": "X"}, viewer).status_code, 403)
        self.assertEqual(self.patch(self.url("other"), {}).status_code, 400)
        self.assertEqual(self.patch(self.url("nonsense"), {}).status_code, 404)

    def test_family_rows_are_added_changed_and_removed(self):
        keep = FamilyDependent.objects.create(employee=self.emp, name="Ravi", relation="spouse")
        drop = FamilyDependent.objects.create(employee=self.emp, name="Old", relation="other")
        res = self.patch(
            self.url("family"),
            {"items": [{"id": keep.id, "name": "Ravi", "relation": "spouse", "isInsuranceNominee": True},
                       {"name": "Kavi", "relation": "Child", "dateOfBirth": "2015-06-01"}]},
        )  # fmt: skip
        self.assertEqual(res.status_code, 200, res.content)
        self.assertFalse(FamilyDependent.objects.filter(pk=drop.pk).exists())
        keep.refresh_from_db()
        self.assertTrue(keep.is_insurance_nominee)
        self.assertEqual(FamilyDependent.objects.get(name="Kavi").relation, "child")
        labels = [c["label"] for c in res.json()["changes"]]
        self.assertIn("Family added", labels)
        self.assertIn("Family removed", labels)
        other = Employee.objects.create(
            employee_code="E9", first_name="O", last_name="P", phone="2", branch=self.branch
        )
        stranger = FamilyDependent.objects.create(employee=other, name="S", relation="spouse")
        res = self.patch(self.url("family"), {"items": [{"id": stranger.id, "name": "S", "relation": "spouse"}]})
        self.assertEqual(res.status_code, 400)

    def test_history_lists_older_activity_too(self):
        self.patch(f"/api/employees/{self.emp.id}", {"address": "Old form edit"})  # the old Edit Employee form
        self.patch(self.url("contact"), {"address": "Profile edit"})
        items = self.get(f"/api/employees/{self.emp.id}/profile/history").json()["items"]
        self.assertEqual(items[0]["kind"], "profile")
        self.assertIn("activity", {i["kind"] for i in items})


def _letter(emp, module="onboarding", key="offer_letter", ref_type="", ref_id=None, salary=False, n=[0]):
    n[0] += 1
    template, _ = LetterTemplate.objects.get_or_create(
        module=module, key=key, defaults={"name": key.replace("_", " ").title(), "salary_related": salary}
    )
    letter = IssuedLetter(
        template=template, module=module, ref_type=ref_type, ref_id=ref_id, employee=emp, ref_no=f"T/{n[0]}",
        title=template.name,
    )  # fmt: skip
    letter.pdf.save(f"letter{n[0]}.pdf", ContentFile(PDF), save=False)
    letter.save()
    return letter


class ExperienceSalaryTests(Base):
    """A role that cannot see salaries gets every previous employer's lastSalary as null; saving the rows back must keep
    the stored figures (it never saw them) and must not let it set one (2026-12-02 fix)."""

    def test_a_save_without_salary_access_keeps_the_stored_salaries(self):
        url = f"/api/employees/{self.emp.id}/profile/experience"
        res = self.patch(url, {"items": [{"company": "Old Mills", "designation": "Tailor", "lastSalary": 25000}]})
        self.assertEqual(res.status_code, 200, res.content)
        no_salary = self.role_user({"employees": "edit", "employees.profile.salary": "hidden"}, name="nosal")
        rows = self.profile(no_salary)["sections"]["experience"]
        self.assertEqual(len(rows), 1)
        self.assertIsNone(rows[0]["lastSalary"])  # masked for this role
        edited = [{**rows[0], "designation": "Senior Tailor"}, {"company": "New Co", "lastSalary": 9999}]
        res = self.patch(url, {"items": edited}, no_salary)
        self.assertEqual(res.status_code, 200, res.content)
        stored = {r["company"]: r for r in self.profile()["sections"]["experience"]}
        self.assertEqual(stored["Old Mills"]["designation"], "Senior Tailor")
        self.assertEqual(Decimal(str(stored["Old Mills"]["lastSalary"])), Decimal("25000"))  # kept
        self.assertIsNone(stored["New Co"]["lastSalary"])  # a figure it could not see is never set by it


class DocumentTests(Base):
    def setUp(self):
        super().setUp()
        self.docs_url = f"/api/employees/{self.emp.id}/documents"

    def add_doc(self, category="pan_card", content=PDF, name="pan.pdf"):
        doc = EmployeeDocument(employee=self.emp, category=category, original_filename=name, uploaded_by="HR")
        doc.file.save(name, ContentFile(content), save=False)
        doc.save()
        return doc

    def listing(self, auth=None):
        res = self.get(self.docs_url, auth)
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        return body, {i["key"]: i for c in body["categories"] for i in c["items"]}

    def test_every_source_lands_in_its_category(self):
        pan = self.add_doc("pan_card")
        offer = self.add_doc("offer_letter", name="offer.pdf")
        staff = self.add_doc("staff_letter", name="staff.pdf")
        old_letter = _letter(self.emp)
        new_letter = _letter(self.emp)
        IssuedLetter.objects.filter(pk=old_letter.pk).update(superseded_by=new_letter)
        confirmation = _letter(self.emp, module="other", key="confirmation")
        c = OnboardingCandidate.objects.create(
            ref_no="ONB-T-2", first_name="A", email="a@x.com", proposed_employee_code="E1", employee=self.emp,
            status="inserted",
        )  # fmt: skip
        pending = OnboardingDocument(candidate=c, doc_type="marksheets", label="Marksheets", status="uploaded")
        pending.file.save("m.pdf", ContentFile(PDF), save=False)
        pending.save()
        copied = OnboardingDocument(candidate=c, doc_type="pan", label="PAN", status="verified")
        copied.file.save("p.pdf", ContentFile(PDF), save=False)
        copied.save()
        r = ResignationRequest.objects.create(employee=self.emp, reason="Moving", approval_trail=[])
        r.evidence.save("resign.pdf", ContentFile(PDF), save=True)
        exit_letter = _letter(
            self.emp, module="offboarding", key="relieving_letter", ref_type="resignation", ref_id=r.id
        )
        task = ExitClearanceTask(resignation=r, dept_key="it", label="IT")
        task.file.save("it.pdf", ContentFile(PDF), save=False)
        task.save()

        body, items = self.listing()
        cat = {k: v["category"] for k, v in items.items()}
        self.assertEqual(cat[f"emp-{pan.id}"], "employee")
        self.assertEqual(cat[f"emp-{offer.id}"], "onboarding")
        self.assertEqual(cat[f"emp-{staff.id}"], "employment")
        self.assertEqual(cat[f"letter-{new_letter.id}"], "onboarding")
        self.assertNotIn(f"letter-{old_letter.id}", items)  # superseded: a version of the new one
        self.assertEqual(items[f"letter-{new_letter.id}"]["version"], 2)
        self.assertEqual(cat[f"letter-{confirmation.id}"], "employment")
        self.assertEqual(cat[f"onb-{pending.id}"], "onboarding")
        self.assertNotIn(f"onb-{copied.id}", items)  # copied to the employee's documents at the insert
        self.assertEqual(cat[f"resignation-{r.id}"], "exit")
        self.assertEqual(cat[f"letter-{exit_letter.id}"], "exit")
        self.assertEqual(cat[f"clearance-{task.id}"], "exit")
        self.assertEqual(cat["generated-offer"], "onboarding")
        self.assertEqual(cat["generated-experience"], "exit")
        self.assertEqual([c["key"] for c in body["categories"]], ["onboarding", "employment", "employee", "exit"])
        pan_item = items[f"emp-{pan.id}"]
        self.assertEqual((pan_item["fileType"], pan_item["size"]), ("application/pdf", len(PDF)))
        self.assertTrue(pan_item["canReplace"])
        self.assertFalse(items[f"letter-{new_letter.id}"]["canReplace"])
        history = self.get(f"{self.docs_url}/letter-{new_letter.id}/history").json()
        self.assertEqual([v["version"] for v in history["versions"]], [2, 1])
        self.assertEqual(self.get(history["versions"][1]["fileUrl"]).status_code, 200)

    def test_module_rights_still_apply_while_documents_is_unset(self):
        self.add_doc()
        salary_letter = _letter(self.emp, module="onboarding", key="salary_structure", salary=True)
        body, items = self.listing(self.role_user({"employees": "edit"}))
        self.assertEqual([k for k in items if k.startswith(("emp-", "letter-"))], [])  # recruitment was hidden
        self.assertGreater(body["hiddenCount"], 0)
        body, items = self.listing(self.role_user({"employees": "edit", "employees.profile.documents": "view"}))
        self.assertTrue(any(k.startswith("emp-") for k in items))
        self.assertNotIn(f"letter-{salary_letter.id}", items)  # salary letters need salary access as well
        _, items = self.listing(
            self.role_user({"employees": "edit", "employees.profile.documents": "view", "salary": "view"})
        )
        self.assertIn(f"letter-{salary_letter.id}", items)
        hidden = self.role_user({"employees": "edit", "employees.profile.documents": "hidden"})
        self.assertEqual(self.get(self.docs_url, hidden).status_code, 403)

    def test_upload_checks_and_the_apps_see_it(self):
        res = self.client.post(
            self.docs_url,
            {"file": SimpleUploadedFile("cert.pdf", PDF), "category": "educational_certificate"},
            **self.hr,
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()["category"], "employee")
        token = {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'employee', 'employeeId': self.emp.id})}"}
        mine = self.client.get("/api/my/documents", **token).json()
        self.assertEqual(
            set(mine[0]),
            {
                "id",
                "employeeId",
                "category",
                "categoryLabel",
                "originalFilename",
                "uploadedBy",
                "uploadedAt",
                "fileUrl",
            },
        )
        bad_type = self.client.post(self.docs_url, {"file": SimpleUploadedFile("x.exe", b"MZ")}, **self.hr)
        self.assertEqual(bad_type.status_code, 400)
        renamed = self.client.post(self.docs_url, {"file": SimpleUploadedFile("x.pdf", b"MZ not a pdf")}, **self.hr)
        self.assertEqual(renamed.json()["code"], "file_type")
        big = self.client.post(
            self.docs_url, {"file": SimpleUploadedFile("big.pdf", PDF + b"0" * (10 * 1024 * 1024))}, **self.hr
        )
        self.assertEqual(big.json()["code"], "file_size")
        no_right = self.role_user({"employees": "edit", "employees.profile.documents": "view"})
        res = self.client.post(self.docs_url, {"file": SimpleUploadedFile("c.pdf", PDF)}, **no_right)
        self.assertEqual(res.status_code, 403)

    def test_replace_keeps_the_old_version(self):
        doc = self.add_doc()
        key = f"emp-{doc.id}"
        old_name = doc.file.name
        res = self.client.post(
            f"{self.docs_url}/{key}/replace", {"file": SimpleUploadedFile("pan2.pdf", PDF2)}, **self.hr
        )
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()["version"], 2)
        version = EmployeeDocumentVersion.objects.get(doc_key=key)
        self.assertEqual(version.file.name, old_name)  # the same stored file, not a copy
        current = self.get(f"{self.docs_url}/{key}/file")
        self.assertEqual(b"".join(current.streaming_content), PDF2)
        old = self.get(f"{self.docs_url}/{key}/file?version=1")
        self.assertEqual(b"".join(old.streaming_content), PDF)
        history = self.get(f"{self.docs_url}/{key}/history").json()
        self.assertEqual([v["version"] for v in history["versions"]], [2, 1])
        self.assertEqual({e["action"] for e in history["events"]} >= {"replace", "view"}, True)
        letter = _letter(self.emp)
        refused = self.client.post(
            f"{self.docs_url}/letter-{letter.id}/replace", {"file": SimpleUploadedFile("l.pdf", PDF)}, **self.hr
        )
        self.assertEqual(refused.status_code, 409)
        self.assertTrue(EmployeeProfileChange.objects.filter(employee=self.emp, section="documents").exists())

    def test_share_link_expiry_revoke_and_log(self):
        doc = self.add_doc()
        key = f"emp-{doc.id}"
        res = self.client.post(f"{self.docs_url}/{key}/share", {"days": 3}, content_type="application/json", **self.hr)
        self.assertEqual(res.status_code, 201, res.content)
        share = res.json()
        self.assertEqual((share["days"], share["status"]), (3, "active"))
        link = DocumentShareLink.objects.get(pk=share["id"])
        self.assertAlmostEqual((link.expires_at - timezone.now()).total_seconds(), 3 * 86400, delta=60)
        self.assertNotIn(share["url"].rsplit("/", 1)[1], link.token_hash)  # only the hash is kept
        path = share["url"].split("://", 1)[1].split("/", 1)[1]
        opened = self.client.get("/" + path)
        self.assertEqual(opened.status_code, 200)
        self.assertEqual(b"".join(opened.streaming_content), PDF)
        link.refresh_from_db()
        self.assertEqual(link.open_count, 1)
        self.assertTrue(DocumentAccessLog.objects.filter(share=link, action="shared_open").exists())
        revoked = self.client.delete(f"{self.docs_url}/{key}/shares/{link.id}", **self.hr)
        self.assertEqual(revoked.json()["status"], "revoked")
        self.assertEqual(self.client.get("/" + path).status_code, 410)
        res = self.client.post(f"{self.docs_url}/{key}/share", {}, content_type="application/json", **self.hr)
        self.assertEqual(res.json()["days"], 7)
        second = DocumentShareLink.objects.get(pk=res.json()["id"])
        DocumentShareLink.objects.filter(pk=second.pk).update(expires_at=timezone.now() - timedelta(minutes=1))
        path2 = res.json()["url"].split("://", 1)[1].split("/", 1)[1]
        self.assertEqual(self.client.get("/" + path2).status_code, 410)
        self.assertEqual(self.client.get("/api/shared-docs/not-a-token").status_code, 404)
        history = self.get(f"{self.docs_url}/{key}/history").json()
        self.assertEqual({s["status"] for s in history["shares"]}, {"revoked", "expired"})
        self.assertIn("shared_open", {v["action"] for v in history["views"]})
        too_long = self.client.post(
            f"{self.docs_url}/{key}/share", {"days": 31}, content_type="application/json", **self.hr
        )
        self.assertEqual(too_long.status_code, 400)
        generated = self.client.post(
            f"{self.docs_url}/generated-offer/share", {"days": 2}, content_type="application/json", **self.hr
        )
        self.assertEqual(generated.status_code, 409)
        other_revoke = self.client.delete(f"{self.docs_url}/shares/{second.id}", **self.hr)
        self.assertEqual(other_revoke.status_code, 200)

    def test_public_links_are_throttled(self):
        for _ in range(61):
            last = self.client.get("/api/shared-docs/nothing-here")
        self.assertEqual(last.status_code, 429)

    def test_viewing_is_logged(self):
        doc = self.add_doc()
        self.get(f"{self.docs_url}/emp-{doc.id}/file?download=1")
        log = DocumentAccessLog.objects.get(doc_key=f"emp-{doc.id}")
        self.assertEqual((log.action, log.actor_name), ("download", "profile_admin"))
