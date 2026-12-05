"""Production Tiffin Allowance (owner 2026-12-05): api/production_tiffin.py, the engine (payroll_views._generate_production_payroll),
the rule's API and the Tiffin Allowance tab (production_tiffin_views.py).

The worker of the brief: a week of 1.00, 2.00, 2.50, 3.00, 1.50 and 1.00 shifts and an absent Sunday earns the allowance on the
three days of 2 shifts or more: 3 x Rs 30 = Rs 90, on top of the wages (outside the gross: PF / ESI stay on the wages).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.test import TestCase

from .jwt_utils import sign_token
from .models import AttendanceDayRecord, AuditLog, Branch, Employee, HRUser, Payroll, PayrollSettings, Role, SalarySlip
from .payroll_views import _generate_production_payroll
from .production_tiffin import DEFAULT, TiffinRule, TiffinRuleError, parse_rule

W1 = (date(2026, 2, 2), date(2026, 2, 8))  # Monday to Sunday
PLAN = ["1.00", "2.00", "2.50", "3.00", "1.50", "1.00", "0"]
CYCLES = {
    "weekly": {"weekStart": "monday"},
    "biweekly": {"weekStart": "monday", "anchorDate": "2026-02-02"},
    "monthly": {"weekStart": "monday", "anchorDate": "2026-02-02"},
}
SETTINGS_URL = "/api/production-tiffin-settings"
ROWS_URL = "/api/payroll/production/tiffin"

_FROZEN_TODAY = patch("api.attendance_final.ist_today", return_value=date(2026, 12, 31))


def setUpModule():
    _FROZEN_TODAY.start()


def tearDownModule():
    _FROZEN_TODAY.stop()


def hdr(user: HRUser) -> dict:
    token = sign_token({"role": "hr", "hrUserId": user.id, "name": user.username})  # hr_login puts the name in
    return {"HTTP_AUTHORIZATION": f"Bearer {token}"}


def _rule(rule_id, low, high, rate):
    return {
        "id": rule_id,
        "label": rule_id,
        "basis": "first_portion",
        "minAmount": low,
        "maxAmount": high,
        "ratePercent": rate,
    }


class _World(TestCase):
    @classmethod
    def setUpTestData(cls):
        ps = PayrollSettings.get()
        ps.prod_attendance_mode = "simple"
        ps.prod_cycles = CYCLES
        ps.prod_pf_rules = [_rule("pf", 0, 50000, 12)]
        ps.prod_esi_rules = [_rule("esi", 0, 50000, 0.75)]
        ps.prod_tiffin = None  # the built-in default: on, 2.00 shifts, Rs 30, every category
        ps.save()
        cls.ho, _ = Branch.objects.update_or_create(code="HO", defaults={"name": "Head Office", "is_head_office": True})
        cls.u1 = Branch.objects.create(name="Unit 1", code="U1")
        cls.ravi = Employee.objects.create(
            employee_code="T101", first_name="Ravi", last_name="Tiffin", employment_type="production", status="active",
            salary_per_shift=Decimal("500"), production_pay_cycle="weekly", branch=cls.ho, co_emp_enabled=True,
        )  # fmt: skip
        for i, shifts in enumerate(PLAN):
            AttendanceDayRecord.objects.create(
                employee=cls.ravi,
                date=date.fromordinal(W1[0].toordinal() + i),
                status="present" if shifts != "0" else "absent",
                shifts_earned=Decimal(shifts),
                source="manual",
            )
        cls.admin = HRUser.objects.create(username="tf_admin", password_hash="x", is_super_admin=True)
        role = Role.objects.create(name="tf_branch", permissions={"settings": "edit", "production_payroll": "edit"})
        cls.branch_user = HRUser.objects.create(username="tf_branch", password_hash="x", role=role, branch=cls.u1)
        viewer = Role.objects.create(name="tf_viewer", permissions={"production_payroll": "view"})
        cls.viewer = HRUser.objects.create(username="tf_viewer", password_hash="x", role=viewer)

    def generate(self):
        _generate_production_payroll(self.ravi, *W1, pay_cycle="weekly")
        return Payroll.objects.get(employee=self.ravi, period_start=W1[0])

    def set_rule(self, **values):
        PayrollSettings.objects.filter(pk=1).update(prod_tiffin={**DEFAULT, **values})

    def slip(self):
        return SalarySlip.objects.get(employee=self.ravi, period_start=W1[0])


class EngineTests(_World):
    def test_the_brief_three_days_of_two_shifts_or_more_pay_rs_90(self):
        p = self.generate()
        self.assertEqual(p.tiffin_allowance, Decimal("90.00"))
        shifts = sum(Decimal(s) for s in PLAN)  # 11 shifts
        self.assertEqual(p.gross_salary, shifts * 500)
        self.assertEqual(p.final_salary, p.gross_salary + Decimal("90") - p.deductions)
        bd = self.slip().breakdown_details
        self.assertEqual(bd["tiffin"]["eligibleDates"], ["2026-02-03", "2026-02-04", "2026-02-05"])
        self.assertEqual((bd["tiffin"]["eligibleDays"], bd["tiffin"]["amount"]), (3, 90.0))
        self.assertEqual(bd["earnings"]["tiffinAllowance"], 90.0)
        self.assertEqual([d["tiffin"] for d in bd["days"]], [0, 30, 30, 30, 0, 0, 0])
        self.assertEqual(self.slip().allowances, Decimal("90.00"))
        self.assertIn("Tiffin allowance 3 days", p.notes or "")

    def test_pf_and_esi_stay_on_the_wages(self):
        self.set_rule(enabled=False)
        off = self.generate()
        pf_off, esi_off, net_off = self.slip().pf_deduction, self.slip().esi_deduction, off.final_salary
        self.set_rule(enabled=True)
        on = self.generate()
        self.assertEqual((self.slip().pf_deduction, self.slip().esi_deduction), (pf_off, esi_off))
        self.assertEqual(on.final_salary, net_off + Decimal("90"))
        self.assertEqual(off.tiffin_allowance, Decimal("0"))

    def test_the_rule_decides_the_minimum_the_amount_and_the_categories(self):
        self.set_rule(minShifts="1.50", amountPerDay="25.00")
        self.assertEqual(self.generate().tiffin_allowance, Decimal("100.00"))  # 4 days (the 1.50 one too) x 25
        self.set_rule(categories=["biweekly", "monthly"])
        p = self.generate()
        self.assertEqual(p.tiffin_allowance, Decimal("0"))
        self.assertFalse(self.slip().breakdown_details["tiffin"]["applicable"])

    def test_generating_again_never_adds_it_twice(self):
        self.generate()
        p = self.generate()
        self.assertEqual(p.tiffin_allowance, Decimal("90.00"))
        self.assertEqual(Payroll.objects.filter(employee=self.ravi, period_start=W1[0]).count(), 1)

    def test_a_deduction_change_keeps_the_allowance_in_the_net(self):
        p = self.generate()
        r = self.client.patch(
            f"/api/payroll/production/{p.id}",
            {"deductions": str(p.deductions + Decimal("100"))},
            content_type="application/json",
            **hdr(self.admin),
        )
        self.assertEqual(r.status_code, 200, r.content[:300])
        p.refresh_from_db()
        self.assertEqual(p.final_salary, p.gross_salary + p.bonus + Decimal("90") - p.deductions)


class RuleTests(TestCase):
    def test_the_default_is_the_companys_rule(self):
        rule = TiffinRule.from_stored(None)
        self.assertEqual(
            (rule.enabled, rule.min_shifts, rule.amount_per_day, rule.categories, rule.is_default),
            (True, Decimal("2.00"), Decimal("30.00"), ("weekly", "biweekly", "monthly"), True),
        )

    def test_a_save_is_checked(self):
        before = TiffinRule.from_stored(None)
        for data in (
            {"minShifts": "5"},
            {"minShifts": "0.1"},
            {"minShifts": "2.125"},
            {"amountPerDay": "0"},
            {"amountPerDay": "10000.01"},
            {"categories": ["daily"]},
            {"enabled": "yes"},
            {"enabled": True, "categories": []},
        ):
            with self.assertRaises(TiffinRuleError, msg=data):
                parse_rule(data, before)
        rule = parse_rule({"enabled": False, "categories": []}, before)  # off needs no category
        self.assertEqual((rule.enabled, rule.categories), (False, ()))


class SettingsApiTests(_World):
    def test_get_shows_the_default_and_put_saves_with_an_audit_line(self):
        body = self.client.get(SETTINGS_URL, **hdr(self.admin)).json()
        self.assertEqual(
            (body["rule"]["minShifts"], body["rule"]["amountPerDay"], body["rule"]["isDefault"]), (2.0, 30.0, True)
        )
        r = self.client.put(
            SETTINGS_URL, {"amountPerDay": "35", "minShifts": "2.5"}, content_type="application/json", **hdr(self.admin)
        )
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertEqual((r.json()["rule"]["amountPerDay"], r.json()["rule"]["minShifts"]), (35.0, 2.5))
        stored = PayrollSettings.objects.get(pk=1).prod_tiffin
        self.assertEqual(
            (stored["amountPerDay"], stored["minShifts"], stored["updatedBy"]), ("35.00", "2.50", "tf_admin")
        )
        self.assertIn("Tiffin Allowance", AuditLog.objects.order_by("-id").first().record_description)
        self.assertEqual(Payroll.objects.count(), 0)  # a save works out no payroll

    def test_a_bad_value_is_a_400_and_a_branch_login_may_not_change_it(self):
        r = self.client.put(SETTINGS_URL, {"minShifts": "4"}, content_type="application/json", **hdr(self.admin))
        self.assertEqual(r.status_code, 400)
        self.assertIn("between 0.25 and 3.00", r.content.decode())
        r = self.client.put(
            SETTINGS_URL, {"amountPerDay": "40"}, content_type="application/json", **hdr(self.branch_user)
        )
        self.assertEqual(r.status_code, 403)
        self.assertIsNone(PayrollSettings.objects.get(pk=1).prod_tiffin)
        self.assertFalse(self.client.get(SETTINGS_URL, **hdr(self.branch_user)).json()["canEdit"])


class TabTests(_World):
    def rows(self, user=None, **params):
        qs = {"cycle": "weekly", "periodStart": "2026-02-02", "periodEnd": "2026-02-08", **params}
        r = self.client.get(ROWS_URL, qs, **hdr(user or self.admin))
        self.assertEqual(r.status_code, 200, r.content[:300])
        return r.json()

    def test_each_worker_with_the_days_the_eligible_dates_and_the_amount(self):
        self.generate()
        body = self.rows(self.viewer)
        (row,) = body["rows"]
        self.assertEqual(
            (row["code"], row["state"], row["eligibleDays"], row["included"], row["earned"]),
            ("T101", "included", 3, 90.0, 90.0),
        )
        self.assertEqual([d["shifts"] for d in row["days"]], [float(s) for s in PLAN])
        self.assertEqual(row["eligibleDates"], ["2026-02-03", "2026-02-04", "2026-02-05"])
        self.assertEqual(row["unit"]["code"], "HO")
        self.assertEqual((body["totals"]["included"], body["totals"]["eligibleDays"]), (90.0, 3))

    def test_a_changed_rule_asks_a_draft_to_be_generated_again_and_a_paid_week_keeps_what_it_paid(self):
        p = self.generate()
        self.set_rule(amountPerDay="40.00")
        (row,) = self.rows()["rows"]
        self.assertEqual((row["state"], row["included"], row["earned"]), ("regenerate", 90.0, 120.0))
        Payroll.objects.filter(pk=p.pk).update(payment_status=Payroll.PAYMENT_PAID)
        (row,) = self.rows()["rows"]
        self.assertEqual((row["state"], row["included"]), ("locked", 90.0))

    def test_switched_off_and_not_covered(self):
        self.set_rule(enabled=False)
        self.generate()
        self.assertEqual(self.rows()["rows"][0]["state"], "off")
        self.set_rule(categories=["monthly"])
        self.generate()
        self.assertEqual(self.rows()["rows"][0]["state"], "not_applicable")

    def test_it_needs_production_payroll(self):
        role = Role.objects.create(name="tf_none", permissions={"payroll": "view"})
        user = HRUser.objects.create(username="tf_none", password_hash="x", role=role)
        qs = {"cycle": "weekly", "periodStart": "2026-02-02", "periodEnd": "2026-02-08"}
        self.assertEqual(self.client.get(ROWS_URL, qs, **hdr(user)).status_code, 403)
