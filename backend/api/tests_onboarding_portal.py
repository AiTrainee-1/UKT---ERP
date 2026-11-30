"""Staff Onboarding: the candidate's portal (/api/portal/onboarding/<token>/...). The one-time code gate, auto-save, upload
limits and versions, submit validation, read-only after submit, corrections that open only the rejected parts, the
company letters and their acknowledgement, the language. smtplib is patched (tests_onboarding.OnboardingBase)."""

from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile

from .models import OnboardingCandidate, OnboardingSettings, PortalLink
from .onboarding import automation, crypto, records
from .tests_onboarding import PDF, OnboardingBase, png_bytes


class PortalBase(OnboardingBase):
    def setUp(self):
        super().setUp()
        self.c = self.register()
        self.token = automation.portal_url(self.c).rsplit("/", 1)[1]
        self.session = None

    def url(self, suffix=""):
        return f"/api/portal/onboarding/{self.token}{suffix}"

    def open_session(self, code=123456):
        with mock.patch("api.hr_automation.portal.secrets.randbelow", return_value=code):
            r = self.client.post(self.url("/otp"))
        self.assertEqual(r.status_code, 200, r.content)
        r = self.client.post(self.url("/verify"), {"code": f"{code:06d}"}, content_type="application/json")
        self.assertEqual(r.status_code, 200, r.content)
        self.session = {"HTTP_X_PORTAL_SESSION": r.json()["session"]}
        return self.session

    def pget(self, suffix, **params):
        return self.client.get(self.url(suffix), params, **(self.session or {}))

    def pput(self, suffix, body):
        return self.client.put(self.url(suffix), body, content_type="application/json", **(self.session or {}))

    def ppost(self, suffix, body=None):
        return self.client.post(self.url(suffix), body or {}, content_type="application/json", **(self.session or {}))

    def pupload(self, key, name, content):
        return self.client.post(self.url(f"/documents/{key}"), {"file": SimpleUploadedFile(name, content)},
                                **(self.session or {}))  # fmt: skip

    def fill_via_portal(self):
        steps = {
            "personal": {"fullName": "Arun Kumar", "dateOfBirth": "1998-04-02", "gender": "male"},
            "contact": {"mobile": "9876543210", "currentAddress": {"line1": "12 Mill Road", "city": "Tirupur",
                                                                    "state": "Tamil Nadu", "pincode": "641601"}},
            "emergency": {"name": "Lakshmi", "relation": "Mother", "phone": "9876500000"},
            "education": {"items": [{"level": "12th", "course": "HSC", "institution": "GHSS", "yearOfPassing": 2016}]},
            "bank": {"accountHolder": "Arun Kumar", "bankName": "SBI", "accountNumber": "123456789012",
                     "ifsc": "SBIN0001234"},
            "statutory": {"aadhaarNumber": "123456789012"},
        }  # fmt: skip
        for key, body in steps.items():
            r = self.pput(f"/sections/{key}", body)
            self.assertEqual(r.status_code, 200, r.content)
            self.assertEqual(r.json()["errors"], {}, key)
        for doc in records.current_documents(self.c):
            if records.applicable(doc) and doc.requirement == "mandatory":
                photo = doc.doc_type == "photo"
                r = self.pupload(doc.doc_type, "p.png" if photo else "d.pdf", png_bytes() if photo else PDF)
                self.assertEqual(r.status_code, 200, r.content)


class Access(PortalBase):
    def test_the_code_gate_and_first_visit(self):
        r = self.pget("/state")
        self.assertEqual((r.status_code, r.json()["code"]), (401, "session_required"))
        self.assertEqual(r["Cache-Control"], "no-store")
        self.assertEqual(self.client.get(self.url()).json()["otpRequired"], True)
        self.open_session()
        r = self.pget("/state")
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(r["Cache-Control"], "no-store")
        self.assertEqual((body["candidate"]["refNo"], body["candidate"]["designation"]), (self.c.ref_no,
                                                                                          "Application Developer"))  # fmt: skip
        self.assertEqual([s["key"] for s in body["steps"]], ["personal", "contact", "emergency", "education", "bank",
                                                              "statutory", "documents", "review"])  # fmt: skip
        self.assertFalse(body["submitted"] or body["readOnly"] or body["canSubmit"])
        self.assertTrue(all(d["editable"] for d in body["documents"]))
        self.assertTrue(body["missing"])
        c = OnboardingCandidate.objects.get(pk=self.c.pk)
        self.assertEqual(c.status, "portal_accessed")
        self.assertIsNotNone(c.first_opened_at)
        self.assertEqual(self.client.get(self.url("/state"), HTTP_X_PORTAL_SESSION="x" * 40).status_code, 401)
        self.assertEqual(
            self.client.get("/api/portal/onboarding/" + "y" * 40 + "/state").json()["code"], "link_invalid"
        )

    def test_otp_can_be_switched_off_in_settings(self):
        OnboardingSettings.objects.update_or_create(pk=1, defaults={"require_otp": False})
        self.assertEqual(self.client.get(self.url()).json()["otpRequired"], False)
        self.assertEqual(self.pget("/state").status_code, 200)

    def test_a_cancelled_onboarding_closes_the_portal(self):
        self.open_session()
        self.post(f"candidates/{self.c.pk}/cancel", {"reason": "Declined"})
        self.assertEqual(self.pget("/state").status_code, 410)


class AutoSave(PortalBase):
    def setUp(self):
        super().setUp()
        self.open_session()

    def test_steps_save_lightly_validated_and_sensitive_numbers_encrypted(self):
        r = self.pput("/sections/contact", {"mobile": "98765 43210", "currentAddress": {"city": "Tirupur",
                                                                                         "pincode": "64160"}})  # fmt: skip
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(body["errors"], {"currentAddress.pincode": "The pincode has 6 digits."})
        self.assertEqual(body["personal"]["mobile"], "9876543210")
        self.assertEqual(body["personal"]["currentAddress"]["city"], "Tirupur")
        self.assertIn("savedAt", body)
        self.assertEqual(OnboardingCandidate.objects.get(pk=self.c.pk).status, "in_progress")
        r = self.pput("/sections/bank", {"accountNumber": "1234 5678 9012", "ifsc": "sbin0001234"})
        self.assertEqual(r.json()["bank"]["accountNumber"], "123456789012")  # in full while editable
        self.assertEqual(r.json()["bank"]["ifsc"], "SBIN0001234")
        bank = OnboardingCandidate.objects.get(pk=self.c.pk).bank
        self.assertNotEqual(bank.account_number, "123456789012")
        self.assertEqual(crypto.decrypt(bank.account_number), "123456789012")
        r = self.pput("/sections/statutory", {"aadhaarNumber": "12345", "panNumber": "abcde1234f"})
        self.assertEqual(r.json()["errors"], {"aadhaarNumber": "The Aadhaar number has 12 digits."})
        self.assertEqual(r.json()["statutory"]["panNumber"], "ABCDE1234F")
        r = self.pput("/sections/education", {"items": [{"level": "ug", "course": "B.Com", "yearOfPassing": 2021},
                                                        {"level": "12th", "yearOfPassing": 2018}]})  # fmt: skip
        self.assertEqual([e["level"] for e in r.json()["education"]], ["ug", "12th"])
        r = self.pput("/sections/education", {"items": [{"level": "pg", "yearOfPassing": "abc"}]})
        self.assertEqual(len(r.json()["education"]), 1)
        self.assertIn("items.0.yearOfPassing", r.json()["errors"])
        self.assertEqual(self.pput("/sections/experience", {"items": []}).status_code, 404)  # a fresher has none
        self.assertEqual(self.pput("/sections/nope", {}).status_code, 404)

    def test_upload_limits_types_and_versions(self):
        big = SimpleUploadedFile("big.pdf", b"%PDF-" + b"0" * (10 * 1024 * 1024 + 1))
        r = self.client.post(self.url("/documents/resume"), {"file": big}, **self.session)
        self.assertEqual(r.json()["code"], "file_too_large")
        self.assertEqual(self.pupload("resume", "run.exe", b"MZ").json()["code"], "file_type")
        self.assertEqual(self.pupload("resume", "fake.pdf", b"not a pdf").json()["code"], "file_type")
        self.assertEqual(self.pupload("photo", "photo.pdf", PDF).json()["code"], "file_type")
        self.assertEqual(self.pupload("experience_certificate", "x.pdf", PDF).status_code, 404)  # not applicable
        r = self.pupload("resume", "resume.pdf", PDF)
        self.assertEqual(r.status_code, 200, r.content)
        doc = next(d for d in r.json()["documents"] if d["key"] == "resume")
        self.assertEqual((doc["status"], doc["file"]["name"], doc["file"]["version"]), ("uploaded", "resume.pdf", 1))
        r = self.pupload("resume", "resume2.pdf", PDF)
        doc = next(d for d in r.json()["documents"] if d["key"] == "resume")
        self.assertEqual(doc["file"]["version"], 2)
        rows = self.c.documents.filter(doc_type="resume").order_by("version")
        self.assertEqual([(x.version, x.superseded, bool(x.file)) for x in rows], [(1, True, True), (2, False, True)])
        f = self.pget("/documents/resume/file")
        self.assertEqual(f.status_code, 200)
        self.assertEqual(b"".join(f.streaming_content), PDF)
        r = self.client.delete(self.url("/documents/resume"), **self.session)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(next(d for d in r.json()["documents"] if d["key"] == "resume")["status"], "missing")
        r = self.pupload("photo", "me.png", png_bytes((2000, 1500)))
        photo = next(d for d in r.json()["documents"] if d["key"] == "photo")
        self.assertTrue(photo["file"]["contentType"].startswith("image/"))
        self.assertTrue(photo["isPhoto"])

    def test_submit_validates_then_everything_is_read_only(self):
        r = self.ppost("/submit")
        self.assertEqual((r.status_code, r.json()["code"]), (400, "incomplete"))
        labels = {m["label"] for m in r.json()["missing"]}
        self.assertIn("Passport-size photograph", labels)
        self.assertIn("Aadhaar number", labels)
        self.fill_via_portal()
        state = self.pget("/state").json()
        self.assertTrue(state["canSubmit"], state["missing"])
        self.assertEqual(state["progressPercent"], 100)
        r = self.ppost("/submit")
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertTrue(body["submitted"] and body["readOnly"])
        self.assertEqual(body["bank"]["accountNumber"], "XXXX XXXX 9012")  # masked once read-only
        self.assertEqual(body["statutory"]["aadhaarNumber"], "XXXX XXXX 9012")
        self.assertEqual(OnboardingCandidate.objects.get(pk=self.c.pk).status, "submitted")
        self.assertEqual((self.pput("/sections/personal", {"fullName": "X"}).status_code), 423)
        self.assertEqual(self.pupload("resume", "r.pdf", PDF).status_code, 423)
        self.assertEqual(self.ppost("/submit").json()["code"], "already_submitted")


class CorrectionsAndLetters(PortalBase):
    def setUp(self):
        super().setUp()
        self.open_session()
        self.fill_via_portal()
        self.ppost("/submit")

    def test_only_the_rejected_parts_open_and_resubmit(self):
        c = self.reload(self.c)
        items = [{"kind": "section", "key": "bank", "decision": "correction", "reason": "Wrong IFSC"},
                 {"kind": "section", "key": "personal", "decision": "verified"}]  # fmt: skip
        self.post(f"candidates/{c.pk}/review", {"items": items})
        self.post(f"candidates/{c.pk}/request-corrections")
        state = self.pget("/state").json()
        editable = {s["key"]: s["editable"] for s in state["sections"]}
        self.assertEqual(editable, {"personal": False, "emergency": False, "education": False, "bank": True,
                                    "statutory": False})  # fmt: skip
        self.assertEqual(state["corrections"], [{"kind": "section", "key": "bank", "label": "Bank details",
                                                 "reason": "Wrong IFSC"}])  # fmt: skip
        self.assertFalse(state["readOnly"])
        self.assertEqual(state["bank"]["accountNumber"], "123456789012")  # editable again: shown in full
        self.assertEqual(self.pput("/sections/personal", {"fullName": "X"}).status_code, 423)
        self.assertEqual(self.pupload("resume", "r.pdf", PDF).status_code, 423)
        r = self.pput("/sections/bank", {"ifsc": "HDFC0004321"})
        self.assertEqual(r.status_code, 200, r.content)
        r = self.ppost("/submit")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(OnboardingCandidate.objects.get(pk=c.pk).status, "resubmitted")
        self.assertTrue(r.json()["readOnly"])

    def test_letters_download_acknowledge_and_language(self):
        c = self.verify_all(self.c)
        self.put(f"candidates/{c.pk}/employment", {"salaryAmount": 20000})
        self.post(f"candidates/{c.pk}/confirm-salary")
        self.post(f"candidates/{c.pk}/letters", {"templateKeys": ["offer_letter", "policy_handbook"]})
        state = self.pget("/state").json()
        self.assertEqual(state["steps"][-1]["key"], "letters")
        policy = next(x for x in state["letters"] if x["requiresAck"])
        offer = next(x for x in state["letters"] if not x["requiresAck"])
        pdf = self.pget(f"/letters/{offer['id']}/pdf")
        self.assertEqual(pdf["Content-Type"], "application/pdf")
        self.assertTrue(b"".join(pdf.streaming_content).startswith(b"%PDF"))
        r = self.ppost(f"/letters/{policy['id']}/acknowledge", {"accepted": True, "name": ""})
        self.assertEqual(r.json()["code"], "name")
        r = self.ppost(f"/letters/{policy['id']}/acknowledge", {"accepted": True, "name": "Arun Kumar"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(next(x for x in r.json()["letters"] if x["id"] == policy["id"])["ackStatus"], "accepted")
        self.assertEqual(self.ppost(f"/letters/{policy['id']}/acknowledge", {"accepted": True, "name": "A"}).status_code,
                         409)  # fmt: skip
        self.assertEqual(self.pget("/letters/999999/pdf").status_code, 404)
        r = self.pput("/language", {"language": "ta"})
        self.assertEqual(r.json()["candidate"]["language"], "ta")
        self.assertEqual(self.pput("/language", {"language": "fr"}).json()["code"], "language")
        self.assertTrue(PortalLink.objects.filter(ref_id=c.pk, revoked_at__isnull=True).exists())
