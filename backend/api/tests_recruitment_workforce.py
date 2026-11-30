"""Recruitment & Workforce (Phase 4, 2026-11-30; api/recruitment_plus/, migration 0202): headcount planning, hiring
requirements (HR + MD step, approval right requisition_approve), job openings, the public careers page, applicants,
interviews, the smarter screening (Gemini mocked: redaction proven, blend, every fallback), Start onboarding and the
onboarding / offboarding hooks, the dashboard, salary visibility, permissions and branch scope.

No test talks to Google or to a mail server: GEMINI_API_KEY is emptied and requests.Session.post refuses for every test,
a test that wants Gemini hands the screening a client with a fake HTTP session; smtplib is patched.

Run: cd backend && DB_NAME=uktex_recruit python manage.py test api.tests_recruitment_workforce --noinput
"""

import io
import json
import os
from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.conf import settings as dj_settings
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone

from .clock import ist_today
from .hr_automation import refs
from .jwt_utils import sign_token
from .md_portal.assistant.gemini import GeminiClient, GeminiError, RateLimiter
from .models import (
    ActivityEntry,
    Applicant,
    AutomationJob,
    Branch,
    Department,
    DepartmentHeadcount,
    Designation,
    EmailMessageLog,
    Employee,
    HeadcountChange,
    HeadcountPosition,
    HiringRequisition,
    HiringRuleSet,
    HRUser,
    Interview,
    Job,
    OnboardingCandidate,
    PayrollSettings,
    RecruitmentSettings,
    ResignationRequest,
    Role,
    ScreeningCandidate,
)
from .recruitment_plus import automation, screening_ai
from .tests_offboarding import OffboardingBase
from .tests_onboarding import OnboardingBase

SMTP = "api.email_service.smtplib.SMTP"
BASE = "/api/recruitment"

RESUME = """Meena Iyer
Email: meena.iyer@example.test
Phone: +91 9876543210
Address: 14 Lake View Street,
Tirupur - 641 604
Aadhaar: 1234 5678 9012
PAN: ABCDE1234F
SKILLS
Quality inspection, AQL, Fabric testing, Teamwork
EXPERIENCE
Quality Inspector at Sri Lakshmi Mills
5 years of experience in garment quality
EDUCATION
B.Sc Textile Technology
"""


def docx_bytes(text: str = RESUME) -> bytes:
    import docx

    d = docx.Document()
    for line in text.split("\n"):
        d.add_paragraph(line)
    out = io.BytesIO()
    d.save(out)
    return out.getvalue()


def bearer(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


class FakeResponse:
    def __init__(self, status, body):
        self.status_code = status
        self._body = body

    def json(self):
        return self._body


class FakeSession:
    """Stands in for requests.Session: records what would have been sent to Google and answers `answer`."""

    def __init__(self, answer=None, status=200, raw_text=None):
        self.answer, self.status, self.raw_text, self.sent = answer, status, raw_text, []

    def post(self, url, headers=None, data=None, timeout=None):
        self.sent.append({"url": url, "headers": headers, "body": json.loads(data), "timeout": timeout})
        text = self.raw_text if self.raw_text is not None else json.dumps(self.answer)
        if self.status != 200:
            return FakeResponse(self.status, {"error": {"message": "boom", "status": "UNAVAILABLE"}})
        return FakeResponse(
            200,
            {"candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": "STOP"}], "modelVersion": "gm-t"},
        )


def fake_client(answer=None, **kw) -> GeminiClient:
    return GeminiClient(
        models=["gemini-test"], api_key="test-key", session=FakeSession(answer, **kw), sleep=lambda s: None,
        limiter=RateLimiter(1000, sleep=lambda s: None), timeout=(5, 30),
    )  # fmt: skip


AI_ANSWER = {
    "score": 80,
    "summary": "Experienced quality inspector with AQL and fabric testing.",
    "strengths": ["AQL", "Fabric testing"],
    "gaps": ["No ISO audit experience"],
    "recommendation": "shortlist",
    "skills": ["AQL", "Fabric testing", "Six Sigma"],
    "experience_years": 5,
    "education": "B.Sc Textile Technology",
    "current_company": "Sri Lakshmi Mills",
    "current_designation": "Quality Inspector",
    "email": "made-up@gemini.test",  # never used: contact fields come from the local parser only
}


@override_settings(EMAIL_ALLOW_SENDING=True)
class Base(TestCase):
    def setUp(self):
        self.smtp = mock.patch(SMTP).start()
        mock.patch("api.email_service.smtplib.SMTP_SSL").start()
        # no test may reach Google: no key, and a real HTTP session refuses
        mock.patch.dict(os.environ, {"GEMINI_API_KEY": ""}).start()
        mock.patch("requests.Session.post", side_effect=AssertionError("a test tried to call the network")).start()
        self.addCleanup(mock.patch.stopall)
        cache.clear()  # the careers throttles count per address
        automation.register()  # tests_hr_automation clears the queue handlers between its tests
        ps = PayrollSettings.get()
        for field, value in dict(
            smtp_host="smtp.gmail.com", smtp_port=587, smtp_username="hr@example.test",
            smtp_password="app-password-1234", smtp_from_email="hr@example.test", company_name="Acme Mills",
        ).items():  # fmt: skip
            setattr(ps, field, value)
        ps.save()
        self.admin = HRUser.objects.create(username="rw_admin", password_hash="x", is_super_admin=True)
        self.hr = bearer(self.admin)
        self.ho = Branch.objects.create(name="RW Head Office", code="RWHO", is_head_office=True, location="Tirupur")
        self.u2 = Branch.objects.create(name="RW Unit 2", code="RWU2")
        self.quality = Department.objects.create(name="Quality", branch=self.ho)
        self.cutting = Department.objects.create(name="Cutting", branch=self.ho, category="production")
        self.accounts = Department.objects.create(name="Accounts", branch=self.u2)
        self.inspector = Designation.objects.create(title="Inspector", department=self.quality)
        self.supervisor = Designation.objects.create(title="Supervisor", department=self.quality)
        self.cutter = Designation.objects.create(title="Cutter", department=self.cutting, category="production")
        self.accountant = Designation.objects.create(title="Accountant", department=self.accounts)
        self.staff = [self.employee(f"RWQ{i}", self.quality, self.inspector) for i in range(3)]
        self.employee("RWC1", self.cutting, self.cutter, kind="production")
        self.rule_set = HiringRuleSet.objects.create(
            name="QA inspector", department=self.quality, required_skills=["AQL", "Fabric testing", "ISO 9001"],
            soft_skills=["Teamwork"], education_qualification="B.Sc", min_experience_years=3, preferred_city="Tirupur",
        )  # fmt: skip

    # ── helpers ──

    def employee(self, code, dept, desig, kind="staff", branch=None):
        return Employee.objects.create(
            employee_code=code, first_name=code, last_name="E", status="active", employment_type=kind,
            branch=branch or dept.branch, department=dept, designation=desig, email=f"{code.lower()}@example.test",
        )  # fmt: skip

    def login(self, permissions, branch=None, approvals=None):
        role = Role.objects.create(name=f"RW role {Role.objects.count()}", permissions=permissions, approvals=approvals)
        user = HRUser.objects.create(
            username=f"rw_{HRUser.objects.count()}", password_hash="x", role=role, category="admin", branch=branch
        )
        return bearer(user)

    def call(self, method, path, body=None, headers=None, **kw):
        fn = getattr(self.client, method)
        if method == "get":
            return fn(f"{BASE}/{path}", body or {}, **(headers or self.hr))
        return fn(f"{BASE}/{path}", body or {}, content_type="application/json", **(headers or self.hr), **kw)

    def settings(self, **values):
        s = RecruitmentSettings.get()
        for k, v in values.items():
            setattr(s, k, v)
        s.save()
        return s

    def requisition(self, status="approved", count=1, designation=None, **extra):
        year = ist_today().year
        return HiringRequisition.objects.create(
            ref_no=f"REQ-{year}-{refs.next_ref(f'REQ-{year}'):04d}", department=self.quality,
            designation=designation or self.inspector, branch=self.ho, count=count, status=status, **extra,
        )  # fmt: skip

    def opening(self, publish=True, headers=None, **body):
        data = {"title": "Quality Inspector", "departmentId": self.quality.pk, "designationId": self.inspector.pk,
                "skills": ["AQL", "Fabric testing"], "experienceMin": 2, "description": "# Role\n- Inspect garments",
                "location": "Tirupur", **body}  # fmt: skip
        r = self.call("post", "openings", data, headers=headers)
        self.assertEqual(r.status_code, 201, r.content)
        job = Job.objects.get(pk=r.json()["id"])
        if publish:
            self.assertEqual(self.call("post", f"openings/{job.pk}/publish").status_code, 200)
            job.refresh_from_db()
        return job

    def apply(self, job, *, resume=None, **fields):
        data = {"name": "Meena Iyer", "email": "meena@example.test", "phone": "+91 98765 43210", "city": "Tirupur",
                "experience_years": "5", "current_company": "Sri Lakshmi Mills", "expected_ctc": "300000",
                "notice_days": "30", "cover_letter": "Hello", "consent": "true", "website": "", **fields}  # fmt: skip
        if resume is not False:
            data["resume"] = resume or SimpleUploadedFile("meena.docx", docx_bytes())
        return self.client.post(f"/api/careers/{job.slug}/apply", data)

    def add_applicant(self, job, headers=None, resume=True, **fields):
        data = {"openingId": job.pk, "name": "Ravi Kumar", "email": "ravi@example.test", "phone": "9876500001",
                "source": "naukri", **fields}  # fmt: skip
        if resume:
            data["resume"] = SimpleUploadedFile("ravi.docx", docx_bytes(RESUME.replace("Meena Iyer", "Ravi Kumar")))
        r = self.client.post(f"{BASE}/applicants", data, **(headers or self.hr))
        self.assertEqual(r.status_code, 201, r.content)
        return Applicant.objects.get(pk=r.json()["applicant"]["id"])

    def sent_messages(self):
        return [c.args[0] for c in self.smtp.return_value.__enter__.return_value.send_message.call_args_list]


# ─────────────────────────── headcount ───────────────────────────


class Headcount(Base):
    def test_positions_figures_gap_history_and_the_old_figure_in_step(self):
        today = ist_today()
        OnboardingCandidate.objects.create(
            ref_no="ONB-T-1", first_name="New", email="new@example.test", proposed_employee_code="RWNEW1",
            department=self.quality, designation=self.inspector, branch=self.ho, status="registered",
        )  # fmt: skip
        ResignationRequest.objects.create(
            employee=self.staff[0], status="approved", offboarding_stage="notice_period",
            confirmed_lwd=today + timedelta(days=10),
        )  # fmt: skip
        self.requisition(count=2)
        r = self.call("put", "workforce/headcount", {"positions": [
            {"departmentId": self.quality.pk, "sanctioned": 10, "notes": "FY27 plan"},
            {"departmentId": self.quality.pk, "designationId": self.inspector.pk, "sanctioned": 6},
        ], "reason": "Budget 2027"})  # fmt: skip
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["saved"], 2)
        insp = next(x for x in body["rows"] if x["designationId"] == self.inspector.pk)
        # gap = sanctioned - active + leaving - joining - open = 6 - 3 + 1 - 1 - 2
        self.assertEqual((insp["sanctioned"], insp["active"], insp["leaving"], insp["joining"], insp["open"]),
                         (6, 3, 1, 1, 2))  # fmt: skip
        self.assertEqual((insp["gap"], insp["status"], insp["planned"]), (1, "short", True))
        dept = next(x for x in body["departments"] if x["departmentId"] == self.quality.pk)
        self.assertEqual((dept["sanctioned"], dept["allocated"], dept["gap"]), (10, 6, 5))
        self.assertEqual(DepartmentHeadcount.objects.get(department=self.quality).required_count, 10)
        self.assertEqual(HeadcountChange.objects.count(), 2)
        # the departments with no figure stay out of the totals
        self.assertEqual(body["totals"]["sanctioned"], 10)
        self.assertGreaterEqual(body["totals"]["departmentsNotSet"], 1)
        # a change, then the history
        self.call("put", "workforce/headcount", {"positions": [{"departmentId": self.quality.pk, "sanctioned": 12}]})
        hist = self.call("get", "workforce/headcount/history", {"department": self.quality.pk}).json()
        self.assertEqual(hist["items"][0]["before"], 10)
        self.assertEqual(hist["items"][0]["after"], 12)
        # the old Required Roles endpoint writes the same figure into the department's position
        old = self.client.post("/api/recruitment/department-headcount", {"departmentId": self.quality.pk,
                               "requiredCount": 15}, content_type="application/json", **self.hr)  # fmt: skip
        self.assertEqual(old.status_code, 200, old.content)
        self.assertEqual(HeadcountPosition.objects.get(department=self.quality, designation=None).sanctioned, 15)
        self.assertTrue(HeadcountChange.objects.filter(source="required_roles", new_value=15).exists())
        # the old list still reads the department figure
        legacy = self.client.get("/api/recruitment/department-headcount", **self.hr).json()
        self.assertEqual(next(x for x in legacy if x["departmentId"] == self.quality.pk)["requiredCount"], 15)

    def test_designation_totals_and_filters(self):
        self.call("put", "workforce/headcount", {"positions": [
            {"departmentId": self.quality.pk, "designationId": self.inspector.pk, "sanctioned": 2},
            {"departmentId": self.quality.pk, "designationId": self.supervisor.pk, "sanctioned": 1},
            {"departmentId": self.cutting.pk, "designationId": self.cutter.pk, "sanctioned": 4,
             "employmentType": "production"},
        ]})  # fmt: skip
        body = self.call("get", "workforce/headcount", {"employmentType": "staff"}).json()
        self.assertNotIn(self.cutting.pk, [d["departmentId"] for d in body["departments"]])
        q = next(d for d in body["departments"] if d["departmentId"] == self.quality.pk)
        self.assertEqual((q["sanctioned"], q["active"], q["gap"], q["status"]), (3, 3, 0, "balanced"))
        prod = self.call("get", "workforce/headcount", {"employmentType": "production"}).json()
        cut = prod["departments"][0]
        self.assertEqual((cut["sanctioned"], cut["active"], cut["gap"]), (4, 1, 3))
        # removing a position
        self.call("put", "workforce/headcount", {"positions": [
            {"departmentId": self.quality.pk, "designationId": self.supervisor.pk, "remove": True}]})  # fmt: skip
        self.assertFalse(HeadcountPosition.objects.filter(designation=self.supervisor).exists())
        self.assertTrue(HeadcountChange.objects.filter(removed=True).exists())

    def test_refusals(self):
        bad = [
            {"departmentId": self.quality.pk, "designationId": self.accountant.pk, "sanctioned": 1},  # another dept's
            {"departmentId": self.cutting.pk, "employmentType": "staff", "sanctioned": 1},  # a production dept
            {"departmentId": self.quality.pk, "sanctioned": -1},
        ]
        for item in bad:
            r = self.call("put", "workforce/headcount", {"positions": [item]})
            self.assertEqual(r.status_code, 400, item)
            self.assertIn("errors", r.json())
        unit = self.login({"recruitment": "edit"}, branch=self.u2)
        r = self.call("put", "workforce/headcount", {"positions": [{"departmentId": self.quality.pk, "sanctioned": 1}]},
                      headers=unit)  # fmt: skip
        self.assertEqual(r.status_code, 400)
        seen = self.call("get", "workforce/headcount", headers=unit).json()
        self.assertEqual({d["departmentId"] for d in seen["departments"]}, {self.accounts.pk})
        viewer = self.login({"recruitment": "view"})
        self.assertEqual(self.call("get", "workforce/headcount", headers=viewer).status_code, 200)
        self.assertEqual(self.call("put", "workforce/headcount", {"positions": []}, headers=viewer).status_code, 403)


# ─────────────────────────── hiring requirements ───────────────────────────


class Requisitions(Base):
    def body(self, **extra):
        return {"departmentId": self.quality.pk, "designationId": self.inspector.pk, "count": 2,
                "reason": "expansion", "priority": "high", "requiredBy": (ist_today() + timedelta(days=30)).isoformat(),
                "salaryMin": 18000, "salaryMax": 25000, "experienceMin": 2, "experienceMax": 6,
                "skills": ["AQL", "Fabric testing"], "jobDescription": "Inspect garments", **extra}  # fmt: skip

    def test_raise_submit_approve_open_and_fill(self):
        r = self.call("post", "requisitions", self.body())
        self.assertEqual(r.status_code, 201, r.content)
        req = r.json()["requisition"]
        self.assertTrue(req["ref"].startswith(f"REQ-{ist_today().year}-"))
        self.assertEqual((req["status"], req["salaryMin"], req["remaining"]), ("draft", 18000, 2))
        pk = req["id"]
        self.assertEqual(self.call("patch", f"requisitions/{pk}", {"count": 3}).json()["requisition"]["count"], 3)
        self.assertEqual(self.call("post", f"requisitions/{pk}/submit").json()["requisition"]["status"], "submitted")
        # an opening can't be made from a requirement that is not approved
        early = self.call("post", "openings", {"requisitionId": pk, "title": "QI"})
        self.assertEqual(early.json()["code"], "requisition_not_approved")
        d = self.call("post", f"requisitions/{pk}/decision", {"decision": "approve", "comment": "ok"}).json()
        self.assertEqual(d["requisition"]["status"], "approved")
        self.assertEqual([s["step"] for s in d["trail"]], ["raised", "submitted", "hr"])
        self.assertTrue(d["allowed"]["createOpening"])
        # editing stops after the approval
        self.assertEqual(self.call("patch", f"requisitions/{pk}", {"count": 9}).json()["code"], "not_editable")
        # the opening takes the requirement's details; publishing it opens the requirement
        o = self.call("post", "openings", {"requisitionId": pk, "publish": True}).json()
        self.assertEqual((o["title"], o["openings"], o["status"]), ("Inspector", 3, "published"))
        self.assertEqual(o["skills"], ["AQL", "Fabric testing"])
        self.assertEqual(HiringRequisition.objects.get(pk=pk).status, "open")
        filled = self.call("post", f"requisitions/{pk}/mark-filled", {"comment": "Hired offline"}).json()
        self.assertEqual(filled["requisition"]["status"], "filled")
        self.assertEqual(Job.objects.get(pk=o["id"]).status, "filled")
        reopened = self.call("post", f"requisitions/{pk}/reopen").json()["requisition"]
        self.assertEqual(reopened["status"], "approved")  # its opening is no longer published

    def test_reject_needs_a_reason_and_hold_cancel_reopen(self):
        pk = self.call("post", "requisitions", self.body(submit=True)).json()["requisition"]["id"]
        r = self.call("post", f"requisitions/{pk}/decision", {"decision": "reject"})
        self.assertEqual(r.status_code, 400)
        r = self.call("post", f"requisitions/{pk}/decision", {"decision": "reject", "comment": "No budget"})
        self.assertEqual(r.json()["requisition"]["status"], "rejected")
        self.assertEqual(r.json()["requisition"]["rejectReason"], "No budget")
        self.assertEqual(self.call("post", f"requisitions/{pk}/reopen").json()["requisition"]["status"], "draft")
        self.call("post", f"requisitions/{pk}/submit")
        self.call("post", f"requisitions/{pk}/decision", {"decision": "approve"})
        self.assertEqual(self.call("post", f"requisitions/{pk}/hold", {}).status_code, 400)
        held = self.call("post", f"requisitions/{pk}/hold", {"reason": "Waiting for the budget"}).json()
        self.assertEqual(held["requisition"]["status"], "on_hold")
        self.assertEqual(self.call("post", f"requisitions/{pk}/reopen").json()["requisition"]["status"], "approved")
        job = self.opening(publish=False, requisitionId=pk)
        cancelled = self.call("post", f"requisitions/{pk}/cancel", {"reason": "Position merged"}).json()
        self.assertEqual(cancelled["requisition"]["status"], "cancelled")
        self.assertEqual(Job.objects.get(pk=job.pk).status, "closed")

    def test_md_step_when_settings_ask(self):
        from .tests_md_support import make_md, md_headers

        self.settings(require_md_requisition=True)
        pk = self.call("post", "requisitions", self.body(submit=True)).json()["requisition"]["id"]
        d = self.call("post", f"requisitions/{pk}/decision", {"decision": "approve"}).json()
        self.assertEqual((d["requisition"]["status"], d["requisition"]["mdStatus"]), ("md_review", "pending"))
        md = md_headers(make_md())
        waiting = self.client.get("/api/md/recruitment/requisitions", **md).json()
        self.assertTrue(waiting["requireMdRequisition"])
        item = waiting["items"][0]
        self.assertEqual((item["id"], item["department"], item["salaryMin"]), (pk, "Quality", 18000))
        self.assertEqual(item["headcount"]["active"], 3)
        url = f"/api/md/recruitment/requisitions/{pk}/decide"
        bad = self.client.post(url, {"decision": "reject"}, content_type="application/json", **md)
        self.assertEqual(bad.status_code, 400)
        ok = self.client.post(
            url, {"decision": "approve", "comment": "Go ahead"}, content_type="application/json", **md
        )
        self.assertEqual(ok.status_code, 200, ok.content)
        self.assertEqual(ok.json()["item"]["status"], "approved")
        self.assertEqual(HiringRequisition.objects.get(pk=pk).approval_trail[-1]["role"], "md")
        # an HR login is not the MD
        self.assertEqual(self.client.get("/api/md/recruitment/requisitions", **self.hr).status_code, 403)

    def test_the_approval_right_and_view_only(self):
        pk = self.call("post", "requisitions", self.body(submit=True)).json()["requisition"]["id"]
        no_right = self.login({"recruitment": "edit"}, approvals={"requisition_approve": False})
        r = self.call("post", f"requisitions/{pk}/decision", {"decision": "approve"}, headers=no_right)
        self.assertEqual((r.status_code, r.json()["code"]), (403, "approval_not_permitted"))
        detail = self.call("get", f"requisitions/{pk}", headers=no_right).json()
        self.assertFalse(detail["allowed"]["decide"])
        viewer = self.login({"recruitment": "view"})
        self.assertEqual(self.call("get", "requisitions", headers=viewer).status_code, 200)
        self.assertEqual(self.call("post", "requisitions", self.body(), headers=viewer).status_code, 403)
        hidden = self.login({"recruitment": "edit", "recruitment.requisitions": "hidden"})
        self.assertEqual(self.call("get", "requisitions", headers=hidden).status_code, 403)
        # the old rule: a role that never set approvals and may edit, may approve
        editor = self.login({"recruitment": "edit"})
        ok = self.call("post", f"requisitions/{pk}/decision", {"decision": "approve"}, headers=editor)
        self.assertEqual(ok.status_code, 200, ok.content)

    def test_salary_visibility(self):
        pk = self.call("post", "requisitions", self.body()).json()["requisition"]["id"]
        no_salary = self.login({"recruitment": "edit"})
        row = self.call("get", f"requisitions/{pk}", headers=no_salary).json()
        self.assertEqual((row["requisition"]["salaryMin"], row["requisition"]["salaryHidden"]), (None, True))
        self.assertFalse(row["salaryVisible"])
        self.call("patch", f"requisitions/{pk}", {"salaryMin": 1, "notes": "x"}, headers=no_salary)
        self.assertEqual(HiringRequisition.objects.get(pk=pk).salary_min, Decimal("18000.00"))  # not changed
        listed = self.call("get", "requisitions", headers=no_salary).json()
        self.assertIsNone(listed["items"][0]["salaryMax"])

    def test_branch_scope_lists_counts_and_filters(self):
        mine = self.call("post", "requisitions", self.body()).json()["requisition"]["id"]
        theirs = self.call("post", "requisitions", {"departmentId": self.accounts.pk, "designationId":
                           self.accountant.pk}).json()["requisition"]["id"]  # fmt: skip
        unit = self.login({"recruitment": "edit"}, branch=self.u2)
        listed = self.call("get", "requisitions", headers=unit).json()
        self.assertEqual([i["id"] for i in listed["items"]], [theirs])
        self.assertEqual(self.call("get", f"requisitions/{mine}", headers=unit).status_code, 404)
        r = self.call("post", "requisitions", {"departmentId": self.quality.pk}, headers=unit)
        self.assertEqual(r.status_code, 400)
        all_ = self.call("get", "requisitions", {"status": "draft"}).json()
        self.assertEqual(all_["counts"]["draft"], 2)
        self.assertEqual(all_["counts"]["waiting"], 2)
        self.assertEqual(self.call("get", "requisitions", {"tab": "open"}).json()["total"], 0)
        self.assertEqual(self.call("get", "requisitions", {"q": "Accountant"}).json()["total"], 1)

    def test_suggestions_gap_and_resignation_and_one_replacement_per_resignation(self):
        self.call("put", "workforce/headcount", {"positions": [
            {"departmentId": self.quality.pk, "designationId": self.inspector.pk, "sanctioned": 5}]})  # fmt: skip
        res = ResignationRequest.objects.create(
            employee=self.staff[1], status="approved", offboarding_stage="notice_period", ref_no="RES-T-1",
            confirmed_lwd=ist_today() + timedelta(days=20),
        )  # fmt: skip
        items = self.call("get", "requisitions/suggestions").json()["items"]
        gap = next(i for i in items if i["kind"] == "gap")
        self.assertEqual((gap["designationId"], gap["count"]), (self.inspector.pk, 3))  # 5 - 3 + 1 leaving
        resig = next(i for i in items if i["kind"] == "resignation")
        self.assertEqual(resig["resignation"]["id"], res.pk)
        self.assertEqual(resig["prefill"]["replacementForId"], res.pk)
        r = self.call("post", "requisitions", resig["prefill"])
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["requisition"]["reason"], "replacement")
        again = self.call("post", "requisitions", resig["prefill"])
        self.assertEqual((again.status_code, again.json()["code"]), (409, "replacement_exists"))
        items = self.call("get", "requisitions/suggestions").json()["items"]
        self.assertFalse([i for i in items if i["kind"] == "resignation"])


# ─────────────────────────── job openings + careers ───────────────────────────


class Openings(Base):
    def test_publish_is_the_old_open_and_the_careers_page_lists_it(self):
        job = self.opening(publish=False, salaryMin=18000, salaryMax=24000, showSalary=False)
        self.assertEqual(job.status, "draft")
        self.assertTrue(job.slug and job.ref_no)
        self.assertEqual(self.client.get("/api/careers").json()["openings"], [])
        r = self.call("post", f"openings/{job.pk}/publish").json()
        self.assertEqual((r["status"], r["careersUrl"].endswith(f"/careers/{job.slug}")), ("published", True))
        job.refresh_from_db()
        self.assertEqual(job.status, "open")  # what every older reader counts
        legacy = self.client.get("/api/jobs", **self.hr).json()
        self.assertEqual(next(j for j in legacy if j["id"] == job.pk)["slug"], job.slug)
        careers = self.client.get("/api/careers").json()
        card = careers["openings"][0]
        self.assertEqual((card["slug"], card["department"], card["location"]), (job.slug, "Quality", "Tirupur"))
        self.assertIsNone(card["salaryMax"])  # show_salary off
        self.call("patch", f"openings/{job.pk}", {"showSalary": True})
        detail = self.client.get(f"/api/careers/{job.slug}").json()
        self.assertEqual((detail["salaryMax"], detail["acceptingApplications"]), (24000, True))
        self.assertEqual(Job.objects.get(pk=job.pk).views, 1)
        # paused: off the list, the page says it takes no applications
        self.call("post", f"openings/{job.pk}/pause")
        self.assertEqual(self.client.get("/api/careers").json()["openings"], [])
        self.assertFalse(self.client.get(f"/api/careers/{job.slug}").json()["acceptingApplications"])
        listed = self.call("get", "openings", {"tab": "drafts"}).json()
        self.assertEqual([i["id"] for i in listed["items"]], [job.pk])
        self.assertEqual(listed["counts"]["paused"], 1)
        copy = self.call("post", f"openings/{job.pk}/duplicate")
        self.assertEqual(copy.status_code, 201)
        self.assertEqual(copy.json()["status"], "draft")
        self.assertNotEqual(copy.json()["slug"], job.slug)
        closed = self.call("post", f"openings/{job.pk}/close", {"reason": "Enough applicants"}).json()
        self.assertEqual(closed["status"], "closed")
        self.assertEqual(self.call("patch", f"openings/{job.pk}", {"title": "x"}).json()["code"], "closed")

    def test_closing_date_and_careers_switch(self):
        job = self.opening(publish=False, closingDate=(ist_today() - timedelta(days=1)).isoformat())
        r = self.call("post", f"openings/{job.pk}/publish")
        self.assertEqual(r.status_code, 400)
        self.call("patch", f"openings/{job.pk}", {"closingDate": ist_today().isoformat()})
        self.assertEqual(self.call("post", f"openings/{job.pk}/publish").status_code, 200)
        self.settings(careers_enabled=False)
        listing = self.client.get("/api/careers").json()
        self.assertEqual((listing["enabled"], listing["openings"]), (False, []))
        slug = Job.objects.get(pk=job.pk).slug
        self.assertEqual(self.client.get(f"/api/careers/{slug}").json()["code"], "careers_disabled")

    def test_branch_scope_and_production_department(self):
        r = self.call("post", "openings", {"title": "Cutter", "departmentId": self.cutting.pk})
        self.assertEqual(r.json()["employmentType"], "production")
        bad = self.call("post", "openings", {"title": "x", "departmentId": self.cutting.pk, "employmentType": "staff"})
        self.assertEqual(bad.status_code, 400)
        unit = self.login({"recruitment": "edit"}, branch=self.u2)
        self.assertEqual(self.call("get", "openings", headers=unit).json()["total"], 0)
        self.assertEqual(self.call("get", f"openings/{r.json()['id']}", headers=unit).status_code, 404)


class Careers(Base):
    def test_apply_stores_screens_acknowledges_and_flags_duplicates(self):
        job = self.opening(ruleSetId=self.rule_set.pk)
        with self.captureOnCommitCallbacks(execute=True):
            r = self.apply(job)
        self.assertEqual(r.status_code, 201, r.content)
        ref = r.json()["ref"]
        a = Applicant.objects.get(ref_no=ref)
        self.assertEqual((a.source, a.stage, a.status, a.phone), ("careers", "applied", "applied", "9876543210"))
        self.assertIsNotNone(a.consent_at)
        self.assertTrue(a.resume and "AQL" in a.resume_text)
        self.assertEqual(a.expected_ctc, Decimal("300000.00"))
        job_q = AutomationJob.objects.get(ref_type="applicant", ref_id=a.pk)
        self.assertEqual(
            (job_q.email_type, job_q.to_emails), ("recruitment_application_received", "meena@example.test")
        )
        # screened off the request (inline in tests): local only (no Gemini key here), with the reason
        a.refresh_from_db()
        self.assertEqual(a.engine, "local")
        self.assertIsNotNone(a.match_score)
        self.assertIn("Gemini key is not set", a.ai_note)
        # the same email again for the same opening: refused; for another opening: flagged as a duplicate
        again = self.apply(job)
        self.assertEqual((again.status_code, again.json()["code"], again.json()["ref"]), (409, "already_applied", ref))
        other = self.opening(title="Senior Inspector")
        r2 = self.apply(other, phone="9876543210", email="meena.other@example.test")
        self.assertEqual(r2.status_code, 201)
        self.assertEqual(Applicant.objects.get(ref_no=r2.json()["ref"]).duplicate_of_id, a.pk)

    def test_the_queue_sends_the_acknowledgement(self):
        from .hr_automation import queue

        job = self.opening()
        self.apply(job)
        summary = queue.tick()
        self.assertEqual(summary["sent"], 1, summary)
        log = EmailMessageLog.objects.get(email_type="recruitment_application_received")
        self.assertEqual((log.status, log.recipient_email), ("sent", "meena@example.test"))
        self.assertIn(job.title, log.subject)
        # switched off meanwhile: the handler skips it
        self.settings(ack_email_enabled=True)
        self.apply(job, email="second@example.test", phone="9876500002")
        self.settings(ack_email_enabled=False)
        self.assertEqual(queue.tick()["skipped"], 1)

    def test_refusals_honeypot_and_old_form(self):
        job = self.opening()
        r = self.apply(job, consent="false")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "consent"))
        self.assertIn("consent", r.json()["errors"])
        r = self.apply(job, resume=False)
        self.assertEqual(r.json()["errors"].keys(), {"resume"})
        r = self.apply(job, resume=SimpleUploadedFile("cv.txt", b"hello"))
        self.assertEqual(r.status_code, 400)
        r = self.apply(job, resume=SimpleUploadedFile("cv.pdf", b"not really a pdf"))
        self.assertEqual(r.json()["code"], "resume")
        r = self.apply(job, resume=SimpleUploadedFile("cv.pdf", b"%PDF" + b"0" * (5 * 1024 * 1024 + 10)))
        self.assertEqual(r.status_code, 400)
        r = self.apply(job, email="not-an-email")
        self.assertEqual(r.json()["errors"].keys(), {"email"})
        r = self.apply(job, phone="12345")
        self.assertEqual(r.json()["errors"].keys(), {"phone"})
        before = Applicant.objects.count()
        bot = self.apply(job, website="http://spam.example")
        self.assertEqual(bot.status_code, 201)
        self.assertEqual(Applicant.objects.count(), before)
        self.call("post", f"openings/{job.pk}/close")
        closed = self.apply(job)
        self.assertEqual((closed.status_code, closed.json()["code"]), (409, "closed"))
        self.assertEqual(self.client.get("/api/careers/no-such-opening").status_code, 404)
        # the old public form keeps working on a published opening and the applicant joins the new pipeline
        job2 = self.opening(title="Checker")
        old = self.client.post("/api/applicants", {"jobId": job2.pk, "name": "Old Form", "email": "old@example.test",
                               "phone": "9876500003"}, content_type="application/json")  # fmt: skip
        self.assertEqual(old.status_code, 201, old.content)
        a = Applicant.objects.get(pk=old.json()["id"])
        self.assertEqual((a.source, a.stage), ("careers", "applied"))
        self.assertTrue(a.ref_no.startswith("APP-"))
        # the old Interviews page's status moves the stage
        res = self.client.patch(f"/api/applicants/{a.pk}/status", {"status": "attended"},
                                content_type="application/json", **self.hr)  # fmt: skip
        self.assertEqual(res.status_code, 200)
        a.refresh_from_db()
        self.assertEqual(a.stage, "interview")

    def test_the_company_logo_for_the_brand_band(self):
        import base64

        self.assertIsNone(self.client.get("/api/careers").json()["company"]["logoUrl"])
        self.assertEqual(self.client.get("/api/careers/logo").status_code, 404)
        png = b"\x89PNG\r\n\x1a\n" + b"0" * 20
        PayrollSettings.objects.filter(pk=1).update(
            company_logo="data:image/png;base64," + base64.b64encode(png).decode()
        )
        url = self.client.get("/api/careers").json()["company"]["logoUrl"]
        self.assertTrue(url.startswith("/api/careers/logo?v="))
        r = self.client.get(url)
        self.assertEqual((r.status_code, r["Content-Type"], r.content), (200, "image/png", png))
        self.assertIn("max-age", r["Cache-Control"])
        self.assertEqual(self.client.get(url, HTTP_IF_NONE_MATCH=r["ETag"]).status_code, 304)

    def test_apply_is_throttled_per_address(self):
        if dj_settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"].get("careers_apply") != "10/min":
            self.skipTest("throttles relaxed on this machine")
        job = self.opening()
        codes = [self.apply(job, website="bot", resume=False).status_code for _ in range(11)]
        self.assertEqual(codes[:10], [201] * 10)
        self.assertEqual(codes[10], 429)


# ─────────────────────────── screening ───────────────────────────


class Screening(Base):
    def test_redaction_removes_contact_data_and_keeps_the_skills(self):
        out, counts = screening_ai.redact(RESUME, name="Meena Iyer", keep=["AQL"])
        for secret in ("meena.iyer@example.test", "98765", "43210", "641 604", "1234 5678 9012", "ABCDE1234F",
                       "Lake View", "Meena", "Iyer"):  # fmt: skip
            self.assertNotIn(secret.lower(), out.lower(), secret)
        for kept in ("AQL", "Fabric testing", "5 years of experience", "B.Sc Textile Technology", "Sri Lakshmi Mills"):
            self.assertIn(kept, out)
        self.assertGreaterEqual(counts["address"], 2)
        self.assertGreaterEqual(counts["name"], 1)
        # a skill line is never taken for a personal detail; inline numbers are tagged
        out, _ = screening_ai.redact("Mobile app development\nCall 0421-2456789 or 9876543210, pan abcde1234f")
        self.assertIn("Mobile app development", out)
        self.assertNotIn("2456789", out)
        self.assertNotIn("9876543210", out)
        self.assertNotIn("abcde1234f", out)

    def ai_on(self, client):
        """Gemini "configured", answering through `client` (until the returned patchers are stopped)."""
        patchers = [
            mock.patch("api.recruitment_plus.screening_ai.build_client", return_value=client),
            mock.patch("api.recruitment_plus.config.ai_configured", return_value=True),
        ]
        for p in patchers:
            p.start()
        return patchers

    def ai_off(self, patchers):
        for p in patchers:
            p.stop()

    def test_gemini_blend_and_only_redacted_text_leaves_the_server(self):
        client = fake_client(AI_ANSWER)
        self.ai_on(client)
        result = screening_ai.screen(RESUME, rule_set=self.rule_set)
        self.assertEqual(result["engine"], "gemini")
        local = result["localScore"]
        self.assertAlmostEqual(result["score"], round(0.6 * 80 + 0.4 * local, 2), places=2)
        self.assertEqual((result["aiScore"], result["recommendation"], result["redacted"]), (80, "shortlist", True))
        # contact fields come from the local parser, never from Gemini
        ex = result["extracted"]
        self.assertEqual((ex["email"], ex["phone"]), ("meena.iyer@example.test", "+919876543210"))
        self.assertEqual(ex["current_company"], "Sri Lakshmi Mills")
        sent = client.session.sent
        self.assertEqual(len(sent), 1)
        body = json.dumps(sent[0]["body"]).lower()
        for secret in ("meena", "iyer", "98765", "43210", "641 604", "1234 5678 9012", "abcde1234f", "lake view",
                       "example.test"):  # fmt: skip
            self.assertNotIn(secret, body, secret)
        self.assertIn("fabric testing", body)
        self.assertEqual(sent[0]["body"]["generationConfig"]["responseMimeType"], "application/json")
        self.assertEqual(sent[0]["timeout"], (5, 30))
        self.assertNotIn("key=", sent[0]["url"])  # the key goes in the header, never the address
        self.assertEqual(refs.peek(screening_ai._usage_key()), 1)
        # the weight is a setting
        self.settings(ai_weight=Decimal("1.00"))
        self.assertEqual(screening_ai.screen(RESUME, rule_set=self.rule_set)["score"], 80)

    def test_every_gemini_problem_falls_back_to_the_local_score(self):
        local = screening_ai.screen(RESUME, rule_set=self.rule_set, use_ai=False)["score"]
        cases = [
            (fake_client(status=503), "Gemini"),
            (fake_client(raw_text="this is not json"), "not valid JSON"),
            (fake_client({"score": 400}), "outside 0-100"),
            (fake_client({"summary": "no score"}), "no score"),
        ]
        for client, words in cases:
            patchers = self.ai_on(client)
            r = screening_ai.screen(RESUME, rule_set=self.rule_set)
            self.assertEqual((r["engine"], r["score"], r["redacted"]), ("local", local, False), words)
            self.assertIn(words, r["note"])
            self.ai_off(patchers)
        # a timeout from the client itself
        broken = mock.Mock(models=["m"])
        broken.generate.side_effect = GeminiError("timeout", "slow")
        self.ai_on(broken)
        r = screening_ai.screen(RESUME, rule_set=self.rule_set)
        self.assertEqual(r["engine"], "local")
        self.assertIn("took too long", r["note"])

    def test_switched_off_no_key_and_the_daily_limit(self):
        r = screening_ai.screen(RESUME, rule_set=self.rule_set)
        self.assertIn("Gemini key is not set", r["note"])
        client = fake_client(AI_ANSWER)
        self.ai_on(client)
        self.settings(ai_enabled=False)
        self.assertIn("switched off", screening_ai.screen(RESUME, rule_set=self.rule_set)["note"])
        self.settings(ai_enabled=True, daily_ai_limit=1)
        self.assertEqual(screening_ai.screen(RESUME, rule_set=self.rule_set)["engine"], "gemini")
        over = screening_ai.screen(RESUME, rule_set=self.rule_set)
        self.assertEqual(over["engine"], "local")
        self.assertIn("limit (1) is used up", over["note"])
        self.assertEqual(len(client.session.sent), 1)

    def test_build_client_uses_the_md_assistants_models_and_a_short_timeout(self):
        from .models import MdAssistantSettings

        MdAssistantSettings.objects.update_or_create(
            pk=1, defaults={"model": "gemini-a", "fallback_models": "gemini-b,x"}
        )
        client = screening_ai.build_client(self.settings(ai_model=""))
        self.assertEqual((client.models, client.timeout), (["gemini-a", "gemini-b"], (5, 30)))
        client = screening_ai.build_client(self.settings(ai_model="gemini-z"))
        self.assertEqual(client.models, ["gemini-z", "gemini-a"])

    def test_resume_screening_upload_rescreen_and_ai_status(self):
        client = fake_client(AI_ANSWER)
        patchers = self.ai_on(client)
        r = self.client.post(
            f"{BASE}/resume-screening/upload-single",
            {"ruleSetId": self.rule_set.pk, "file": SimpleUploadedFile("meena.docx", docx_bytes())},
            **self.hr,
        )
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual((body["engine"], body["aiScore"], body["aiRecommendation"]), ("gemini", 80.0, "shortlist"))
        self.assertEqual(body["email"], "meena.iyer@example.test")  # the local parser's
        self.assertTrue(body["redacted"])
        self.assertIsNone(body["aiFallbackReason"])
        c = ScreeningCandidate.objects.get(pk=body["id"])
        self.assertEqual(c.score_breakdown["blend"]["aiWeight"], 0.6)
        # Re-screen with AI after Gemini went away
        self.ai_off(patchers)
        again = self.call("post", f"resume-screening/candidates/{c.pk}/rescreen").json()
        self.assertEqual(again["engine"], "local")
        self.assertIn("Gemini key", again["aiFallbackReason"])
        status = self.call("get", "resume-screening/ai-status").json()
        self.assertEqual((status["enabled"], status["configured"], status["redactPii"]), (True, False, True))

    def test_bulk_upload_screens_the_best_with_ai_and_keeps_shortlisting(self):
        client = fake_client(AI_ANSWER)
        self.ai_on(client)
        files = [SimpleUploadedFile(f"cv{i}.docx", docx_bytes(RESUME.replace("Meena Iyer", f"Person {i}")))
                 for i in range(3)]  # fmt: skip
        r = self.client.post(f"{BASE}/resume-screening/upload-bulk", {"ruleSetId": self.rule_set.pk, "topN": 1,
                             "files": files}, **self.hr)  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["shortlisted"], 1)
        rows = ScreeningCandidate.objects.filter(source="bulk")
        self.assertEqual({c.engine for c in rows}, {"gemini"})  # all within the AI share (max(topN x 2, 5))
        progress = self.call("get", "resume-screening/upload-bulk-progress").json()
        self.assertEqual((progress["phase"], progress["aiTotal"], progress["aiCompleted"]), ("done", 3, 3))


# ─────────────────────────── applicants + interviews ───────────────────────────


class Applicants(Base):
    def test_hr_adds_screens_moves_and_rejects_with_the_email(self):
        job = self.opening(ruleSetId=self.rule_set.pk)
        a = self.add_applicant(job, experienceYears="4", currentCtc="200000", tags="night shift,urgent")
        d = self.call("get", f"applicants/{a.pk}").json()
        self.assertEqual((d["applicant"]["source"], d["applicant"]["tags"]), ("naukri", ["night shift", "urgent"]))
        self.assertEqual(d["screening"]["engine"], "local")
        self.assertIsNotNone(d["screening"]["score"])
        self.assertEqual(d["resume"]["filename"], "ravi.docx")
        file = self.client.get(f"{BASE}/applicants/{a.pk}/resume", **self.hr)
        self.assertEqual((file.status_code, file["Cache-Control"]), (200, "private, no-store"))
        self.assertEqual(self.client.get(f"{BASE}/applicants/{a.pk}/resume").status_code, 401)
        # the stage: a rejection needs the reason, the email goes with it, the old status follows
        self.assertEqual(self.call("post", f"applicants/{a.pk}/stage", {"stage": "shortlisted"}).status_code, 200)
        bad = self.call("post", f"applicants/{a.pk}/stage", {"stage": "rejected"})
        self.assertEqual(bad.status_code, 400)
        r = self.call("post", f"applicants/{a.pk}/stage", {"stage": "rejected", "reason": "Not enough experience",
                                                           "sendEmail": True}).json()  # fmt: skip
        self.assertEqual((r["applicant"]["stage"], r["applicant"]["status"]), ("rejected", "rejected"))
        self.assertEqual(r["email"]["status"], "sent")
        log = EmailMessageLog.objects.get(email_type="recruitment_application_rejected")
        self.assertEqual((log.ref_type, log.ref_id, log.related_module), ("applicant", a.pk, "recruitment"))
        self.assertEqual([h["stage"] for h in r["stageHistory"]], ["applied", "shortlisted", "rejected"])
        list_ = self.call("get", "applicants", {"opening": job.pk}).json()
        self.assertEqual((list_["counts"]["rejected"], list_["counts"]["total"]), (1, 1))
        self.assertEqual(self.call("get", "applicants", {"stage": "applied"}).json()["total"], 0)
        self.assertEqual(self.call("get", "applicants", {"scoreMin": 101}).json()["total"], 0)

    def test_decisions_need_the_interview_result_right_and_salary_is_hidden(self):
        job = self.opening()
        a = self.add_applicant(job, currentCtc="200000", resume=False)
        no_right = self.login({"recruitment": "edit"}, approvals={"interview_result": False})
        r = self.call("post", f"applicants/{a.pk}/stage", {"stage": "selected"}, headers=no_right)
        self.assertEqual(r.status_code, 403)
        ok = self.call("post", f"applicants/{a.pk}/stage", {"stage": "shortlisted"}, headers=no_right)
        self.assertEqual(ok.status_code, 200)
        d = ok.json()["applicant"]
        self.assertEqual((d["currentCtc"], d["salaryHidden"]), (None, True))
        self.call("patch", f"applicants/{a.pk}", {"currentCtc": 1}, headers=no_right)
        a.refresh_from_db()
        self.assertEqual(a.current_ctc, Decimal("200000.00"))
        hidden = self.login({"recruitment": "edit", "recruitment.applicants": "hidden"})
        self.assertEqual(self.call("get", "applicants", headers=hidden).status_code, 403)
        unit = self.login({"recruitment": "edit"}, branch=self.u2)
        self.assertEqual(self.call("get", f"applicants/{a.pk}", headers=unit).status_code, 404)

    def test_bulk_and_duplicates(self):
        job = self.opening()
        a1 = self.add_applicant(job, resume=False)
        a2 = self.add_applicant(job, resume=False, email="other@example.test", phone="9876500001")
        self.assertEqual(a2.duplicate_of_id, a1.pk)
        r = self.call("post", "applicants/bulk", {"ids": [a1.pk, a2.pk, 999999], "action": "reject",
                                                  "reason": "Position filled"}).json()  # fmt: skip
        self.assertEqual((r["done"], r["skipped"][0]["id"]), (2, 999999))
        self.assertEqual(set(Applicant.objects.filter(pk__in=[a1.pk, a2.pk]).values_list("stage", flat=True)),
                         {"rejected"})  # fmt: skip
        again = self.call("post", "applicants/bulk", {"ids": [a1.pk], "action": "screen"}).json()
        self.assertEqual(again["skipped"][0]["reason"], "No resume text to screen")
        a3 = self.add_applicant(job, resume=False, email="third@example.test", phone="9876500009")
        bad = self.call("post", "applicants/bulk", {"ids": [a3.pk], "action": "reject"})
        self.assertEqual(bad.status_code, 400)  # the reason is required for the whole request

    def test_interviews_invitation_with_calendar_reminder_and_feedback(self):
        self.settings(interview_reminder_hours=24)
        job = self.opening()
        a = self.add_applicant(job, resume=False)
        when = (timezone.now() + timedelta(days=3)).astimezone(timezone.get_fixed_timezone(330))
        r = self.call("post", f"applicants/{a.pk}/interviews", {
            "scheduledAt": when.strftime("%Y-%m-%dT%H:%M"), "mode": "video", "locationOrLink": "https://meet.example/x",
            "interviewers": [{"name": "Suresh", "email": "suresh@example.test"}, {"employeeId": self.staff[0].pk}],
        })  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual((body["round"], body["durationMin"], body["invite"]["status"]), (1, 30, "sent"))
        self.assertEqual(body["interviewers"][1]["name"], f"{self.staff[0].first_name} E")
        msg = self.sent_messages()[-1]
        ics = [p for p in msg.iter_attachments() if p.get_content_type() == "text/calendar"]
        self.assertEqual(len(ics), 1)
        self.assertIn("BEGIN:VEVENT", ics[0].get_content())
        a.refresh_from_db()
        self.assertEqual(a.stage, "interview")
        reminder = AutomationJob.objects.get(ref_type="interview", ref_id=body["id"], status="scheduled")
        self.assertEqual(reminder.email_type, "recruitment_interview_reminder")
        self.assertIn("suresh@example.test", reminder.to_emails)
        # rescheduled: the old reminder goes, a new one is planned; feedback; completed
        later = when + timedelta(days=1)
        u = self.call("patch", f"interviews/{body['id']}", {"scheduledAt": later.strftime("%Y-%m-%dT%H:%M")}).json()
        self.assertTrue(u["scheduledAt"])
        self.assertEqual(AutomationJob.objects.filter(ref_type="interview", status="scheduled").count(), 1)
        self.assertEqual(AutomationJob.objects.filter(ref_type="interview", status="cancelled").count(), 1)
        done = self.call("patch", f"interviews/{body['id']}", {"status": "completed", "feedback": "Strong on AQL",
                                                               "rating": 4, "recommendation": "yes"}).json()  # fmt: skip
        self.assertEqual((done["status"], done["rating"], done["decidedBy"]), ("completed", 4, "rw_admin"))
        self.assertEqual(AutomationJob.objects.filter(ref_type="interview", status="scheduled").count(), 0)
        bad = self.call("patch", f"interviews/{body['id']}", {"status": "cancelled"})
        self.assertEqual(bad.status_code, 400)
        week = self.call("get", "interviews", {"range": "all"}).json()
        self.assertEqual(week["items"][0]["applicant"]["id"], a.pk)
        self.assertEqual(self.call("get", "interviews", {"range": "past"}).json()["total"], 0)

    def test_the_reminder_handler_skips_a_moved_or_cancelled_interview(self):
        self.settings(interview_reminder_hours=1)
        a = self.add_applicant(self.opening(), resume=False)
        i = Interview.objects.create(applicant=a, scheduled_at=timezone.now() + timedelta(hours=5))
        from .recruitment_plus import interviews

        interviews.plan_reminder(i)
        job = AutomationJob.objects.get(ref_type="interview", ref_id=i.pk)
        Interview.objects.filter(pk=i.pk).update(status="cancelled")
        self.assertFalse(automation.handle(job).send)
        Interview.objects.filter(pk=i.pk).update(status="scheduled", scheduled_at=timezone.now() + timedelta(hours=9))
        self.assertFalse(automation.handle(job).send)


# ─────────────────────────── Start onboarding + the onboarding hook ───────────────────────────


class OnboardingHandoff(OnboardingBase):
    def setUp(self):
        super().setUp()
        mock.patch.dict(os.environ, {"GEMINI_API_KEY": ""}).start()
        automation.register()
        self.req = HiringRequisition.objects.create(
            ref_no="REQ-T-9", department=self.dept, designation=self.desig, branch=self.branch, count=1,
            status="approved",
        )  # fmt: skip
        r = self.client.post(f"{BASE}/openings", {"requisitionId": self.req.pk, "publish": True},
                             content_type="application/json", **self.hr)  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.job = Job.objects.get(pk=r.json()["id"])
        r = self.client.post(f"{BASE}/applicants", {"openingId": self.job.pk, "name": "Arun Kumar",
                             "email": "arun@example.test", "phone": "9876543210", "source": "referral",
                             "referredBy": "Suresh"}, **self.hr)  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        self.applicant = Applicant.objects.get(pk=r.json()["applicant"]["id"])

    def start(self, **body):
        data = {"proposedEmployeeCode": "30085", "expectedJoiningDate": (ist_today() + timedelta(days=10)).isoformat(),
                **body}  # fmt: skip
        return self.client.post(f"{BASE}/applicants/{self.applicant.pk}/start-onboarding", data,
                                content_type="application/json", **self.hr)  # fmt: skip

    def test_start_onboarding_then_insert_hires_and_fills(self):
        r = self.start()
        self.assertEqual(r.status_code, 201, r.content)
        c = OnboardingCandidate.objects.get(pk=r.json()["onboardingCandidateId"])
        self.assertEqual((c.first_name, c.last_name, c.applicant_id, c.requisition_id),
                         ("Arun", "Kumar", self.applicant.pk, self.req.pk))  # fmt: skip
        self.assertEqual((c.recruitment_source, c.source_detail), ("referral", "Referred by Suresh"))
        self.assertEqual(
            (c.department_id, c.designation_id, c.branch_id), (self.dept.pk, self.desig.pk, self.branch.pk)
        )
        self.applicant.refresh_from_db()
        self.assertEqual((self.applicant.stage, self.applicant.onboarding_candidate_id), ("offered", c.pk))
        again = self.start()
        self.assertEqual((again.status_code, again.json()["code"]), (409, "already_started"))
        # hired only through the insert
        early = self.client.post(f"{BASE}/applicants/{self.applicant.pk}/stage", {"stage": "hired"},
                                 content_type="application/json", **self.hr)  # fmt: skip
        self.assertEqual(early.json()["code"], "onboarding_pending")
        row = self.get(f"candidates/{c.pk}").json()["candidate"]
        self.assertEqual((row["applicantId"], row["requisitionId"]), (self.applicant.pk, self.req.pk))
        # the whole onboarding, then Insert into HRMS
        self.fill(c)
        self.submit(c)
        self.verify_all(c)
        self.assertEqual(self.put(f"candidates/{c.pk}/employment", {"salaryAmount": 30000, "shiftId": self.shift.pk,
                                  "probationMonths": 6}).status_code, 200)  # fmt: skip
        self.assertEqual(self.post(f"candidates/{c.pk}/confirm-salary").status_code, 200)
        self.assertEqual(self.post(f"candidates/{c.pk}/letters", {"send": True}).status_code, 200)
        from .onboarding import portal_service, records

        c = self.reload(c)
        for letter in records.active_letters(c):
            if letter.requires_ack:
                portal_service.acknowledge(c, letter.pk, {"accepted": True, "name": "Arun Kumar"}, "1.2.3.4")
        self.post(f"candidates/{c.pk}/confirm-joining", {"actualJoiningDate": ist_today().isoformat()})
        ins = self.post(f"candidates/{c.pk}/insert")
        self.assertEqual(ins.status_code, 201, ins.content)
        self.applicant.refresh_from_db()
        self.assertEqual((self.applicant.stage, self.applicant.status), ("hired", "selected"))
        self.req.refresh_from_db()
        self.assertEqual((self.req.filled_count, self.req.status), (1, "filled"))
        self.job.refresh_from_db()
        self.assertEqual(self.job.status, "filled")
        # New Joinees knows where the joiner came from
        emp_id = ins.json()["employee"]["id"]
        joinees = self.client.get("/api/recruitment/new-joinees", **self.hr).json()
        src = next(j for j in joinees if j["id"] == emp_id)["source"]
        self.assertEqual((src["applicantId"], src["requisitionRef"], src["openingId"]),
                         (self.applicant.pk, "REQ-T-9", self.job.pk))  # fmt: skip
        # the insert again changes nothing (idempotent)
        self.assertEqual(self.post(f"candidates/{c.pk}/insert").status_code, 200)
        self.req.refresh_from_db()
        self.assertEqual(self.req.filled_count, 1)

    def test_production_openings_have_no_onboarding_and_the_code_rules_pass_through(self):
        Employee.objects.create(employee_code="TAKEN1", first_name="X", last_name="Y", status="active")
        r = self.start(proposedEmployeeCode="TAKEN1")
        self.assertEqual((r.status_code, r.json()["code"]), (409, "code_taken"))
        prod = self.prod_dept
        job = Job.objects.create(title="Cutter", department=prod, employment_type="production", status="open")
        a = Applicant.objects.create(job=job, name="P One", email="p1@example.test", phone="9876511111")
        r = self.client.post(f"{BASE}/applicants/{a.pk}/start-onboarding", {"proposedEmployeeCode": "PX1"},
                             content_type="application/json", **self.hr)  # fmt: skip
        self.assertEqual((r.status_code, r.json()["code"]), (400, "not_staff"))
        # a production hire is counted when HR marks it hired
        req = HiringRequisition.objects.create(ref_no="REQ-T-P", department=prod, count=1, status="open",
                                               employment_type="production")  # fmt: skip
        Job.objects.filter(pk=job.pk).update(requisition=req)
        ok = self.client.post(f"{BASE}/applicants/{a.pk}/stage", {"stage": "hired"}, content_type="application/json",
                              **self.hr)  # fmt: skip
        self.assertEqual(ok.status_code, 200, ok.content)
        req.refresh_from_db()
        self.assertEqual((req.filled_count, req.status), (1, "filled"))
        self.assertEqual(Job.objects.get(pk=job.pk).status, "filled")
        # hired is final
        back = self.client.post(f"{BASE}/applicants/{a.pk}/stage", {"stage": "applied"},
                                content_type="application/json", **self.hr)  # fmt: skip
        self.assertEqual(back.json()["code"], "hired_final")

    def test_start_onboarding_needs_the_onboarding_right(self):
        role_headers = self.login({"recruitment": "edit", "recruitment.onboarding": "view"})
        r = self.client.post(f"{BASE}/applicants/{self.applicant.pk}/start-onboarding", {"proposedEmployeeCode": "1"},
                             content_type="application/json", **role_headers)  # fmt: skip
        self.assertEqual((r.status_code, r.json()["code"]), (403, "onboarding_not_permitted"))


# ─────────────────────────── the offboarding hook ───────────────────────────


class ResignationHook(OffboardingBase):
    def setUp(self):
        super().setUp()
        automation.register()

    def test_an_accepted_resignation_drafts_a_replacement_only_when_settings_ask(self):
        r1 = self.accepted()
        self.assertFalse(HiringRequisition.objects.filter(replacement_for=r1).exists())  # OFF by default
        sug = self.client.get(f"{BASE}/requisitions/suggestions", **self.hr).json()["items"]
        self.assertTrue(any(s["kind"] == "resignation" and s["resignation"]["id"] == r1.pk for s in sug))
        RecruitmentSettings.objects.update_or_create(pk=1, defaults={"auto_replacement_draft": True})
        other = Employee.objects.create(
            employee_code="30086", first_name="Kavya", last_name="R", status="active", employment_type="staff",
            branch=self.branch, department=self.dept, designation=self.desig, email="kavya@example.test",
        )  # fmt: skip
        self.emp_auth = {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'employee', 'employeeId': other.id})}"}
        r2 = self.accepted()
        req = HiringRequisition.objects.get(replacement_for=r2)
        self.assertEqual((req.status, req.reason, req.raised_role, req.auto_created), ("draft", "replacement",
                         "system", True))  # fmt: skip
        self.assertEqual((req.department_id, req.designation_id, req.count), (self.dept.pk, self.desig.pk, 1))
        self.assertTrue(ActivityEntry.objects.filter(ref_type="resignation", ref_id=r2.pk,
                                                     event="replacement_drafted").exists())  # fmt: skip


# ─────────────────────────── dashboard + settings ───────────────────────────


class DashboardAndSettings(Base):
    def test_dashboard_keeps_its_figures_and_adds_the_workforce(self):
        job = self.opening()
        self.add_applicant(job, resume=False)
        self.requisition(status="submitted")
        self.call("put", "workforce/headcount", {"positions": [{"departmentId": self.quality.pk, "sanctioned": 5}]})
        d = self.call("get", "dashboard").json()
        for old in ("totalStaffEmployees", "openRoles", "departmentAnalysis", "recentJoineeList"):
            self.assertIn(old, d)
        self.assertEqual(d["openRoles"], 1)  # the published opening is the old "open"
        self.assertEqual((d["workforce"]["sanctioned"], d["workforce"]["active"], d["workforce"]["gap"]), (5, 3, 2))
        self.assertEqual(d["requisitionsByStatus"]["submitted"], 1)
        self.assertEqual((d["openingsPublished"], d["pipeline"]["applied"], d["applicantsBySource"]), (1, 1,
                         {"naukri": 1}))  # fmt: skip
        self.assertIsNone(d["timeToHireDays"])
        self.assertEqual(d["suggestions"]["departmentsShort"], 1)

    def test_settings_read_change_and_refuse(self):
        s = self.call("get", "settings").json()
        self.assertEqual((s["careersEnabled"], s["aiWeight"], s["redactPii"], s["interviewReminderHours"]),
                         (True, 0.6, True, 0))  # fmt: skip
        self.assertFalse(s["aiConfigured"])
        r = self.call("put", "settings", {"requireMdRequisition": True, "aiWeight": 0.75, "summaryLanguage": "ta",
                                          "applicantRetentionDays": 90, "careersIntro": "Join us"})  # fmt: skip
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["aiWeight"], r.json()["summaryLanguage"]), (0.75, "ta"))
        self.assertTrue(RecruitmentSettings.get().require_md_requisition)
        self.assertEqual(self.call("put", "settings", {"redactPii": False}).status_code, 400)
        self.assertEqual(self.call("put", "settings", {"aiWeight": 2}).status_code, 400)
        self.assertEqual(self.call("put", "settings", {"applicantRetentionDays": 1}).status_code, 400)
        unit = self.login({"recruitment": "edit"}, branch=self.u2)
        self.assertEqual(self.call("put", "settings", {"careersEnabled": False}, headers=unit).status_code, 403)
        viewer = self.login({"recruitment": "view"})
        self.assertFalse(self.call("get", "settings", headers=viewer).json()["canChange"])
        self.assertEqual(self.client.get("/api/careers").json()["intro"], "Join us")

    def test_retention_purges_old_rejected_resumes(self):
        from .recruitment_plus import applicants

        a = self.add_applicant(self.opening())
        self.call("post", f"applicants/{a.pk}/stage", {"stage": "rejected", "reason": "Not a fit"})
        Applicant.objects.filter(pk=a.pk).update(stage_changed_at=timezone.now() - timedelta(days=200))
        self.assertEqual(applicants.purge_old_resumes()["purged"], 1)
        a.refresh_from_db()
        self.assertEqual((bool(a.resume), a.resume_text), (False, ""))
        self.assertIsNotNone(a.resume_purged_at)
        self.assertIsNotNone(a.match_score)  # the screening result stays

    def test_compose_variables_and_branch_check_of_the_new_records(self):
        job = self.opening()
        a = self.add_applicant(job, resume=False)
        from .hr_automation import variables

        values = variables.context("recruitment", "applicant", a.pk)
        self.assertEqual((values["candidate_name"], values["job_title"], values["application_ref"]),
                         ("Ravi Kumar", job.title, a.ref_no))  # fmt: skip
        req = self.requisition()
        self.assertEqual(variables.context("recruitment", "requisition", req.pk)["requisition_ref"], req.ref_no)
        unit = self.login({"recruitment": "edit"}, branch=self.u2)
        r = self.client.post("/api/hr-automation/emails/preview", {"module": "recruitment", "refType": "applicant",
                             "refId": a.pk, "subject": "Hi", "body": "Hello {{candidate_name}}"},
                             content_type="application/json", **unit)  # fmt: skip
        self.assertEqual(r.status_code, 404)
