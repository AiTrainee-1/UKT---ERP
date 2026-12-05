"""Bonus Management split into Staff Bonus and Production Bonus (owner brief 2026-12-04, api/bonus/).

    IdenticalResultsTests     with the values migration 0216 copied, every preview row, total and generated register row
                              is exactly what the single Bonus page produced before (a frozen copy of its calculation)
    MigrationCopyTests        0216's copy: both categories, branch overrides, the widened band, the register categories
    SettingsApiTests          GET / PUT per category: validation, the band, the audit line old -> new, a branch login's own
                              values, the old payroll-settings keys refused with where they went
    IndependenceTests         changing staff never changes production and the other way round (settings and figures)
    LeaversTests / MinDaysTests / BaseTests / RoundingTests   the new rules, default = the behaviour before
    RegisterTests             generate per category, Paid rows kept, status changes audited with their history, export
    PermissionTests           bonus.staff / bonus.production and their features, settings.bonus.*, the hub's cards

Financial year 2025-26 (April 2025 - March 2026) unless a test says otherwise. Run via:
    python manage.py test api.tests_bonus_split
"""

import importlib
import io
import json
from datetime import date, timedelta
from decimal import Decimal

from django.apps import apps as live_apps
from django.test import TestCase
from django.utils import timezone
from openpyxl import load_workbook

from .bonus import engine
from .bonus.rules import RulesCache, rules_for, rules_for_employee
from .jwt_utils import sign_token
from .models import (
    AuditLog,
    Bonus,
    BonusBranchOverride,
    BonusSettings,
    BonusStatusChange,
    Branch,
    BranchSettingsOverride,
    Department,
    Employee,
    HRUser,
    PayrollSettings,
    ProductionPeriodClose,
    Role,
    SalarySlip,
)
from .user_settings import settings_for_employee

FY = "2025-26"
FY_MONTHS = [(2025, m) for m in range(4, 13)] + [(2026, m) for m in range(1, 4)]
split = importlib.import_module("api.migrations.0216_bonus_split")


# ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────


def _headers(user: HRUser) -> dict:
    token = sign_token({"role": "hr", "hrUserId": user.id, "name": user.username})
    return {"HTTP_AUTHORIZATION": f"Bearer {token}"}


def _fresh():
    """No bonus settings stored: every category starts at its defaults (a kept test database may hold rows)."""
    BonusBranchOverride.objects.all().delete()
    BonusSettings.objects.all().delete()


class FreshTestCase(TestCase):
    @classmethod
    def setUpTestData(cls):
        _fresh()
        cls.data()

    @classmethod
    def data(cls):
        pass


def _admin() -> dict:
    user, _ = HRUser.objects.get_or_create(
        username="bonus_split_admin", defaults={"password_hash": "x", "is_super_admin": True}
    )
    return _headers(user)


def _login(name: str, permissions: dict, branch=None, approvals=None) -> dict:
    role = Role.objects.create(name=f"bonus_role_{name}", permissions=permissions, approvals=approvals)
    user = HRUser.objects.create(username=f"bonus_user_{name}", password_hash="x", role=role, branch=branch)
    return _headers(user)


def _legacy_settings(**fields) -> PayrollSettings:
    ps = PayrollSettings.get()
    for key, value in fields.items():
        setattr(ps, key, value)
    ps.save()
    return ps


def _employee(code, kind, pay, *, months=FY_MONTHS, branch=None, status="active", days="26", **kw) -> Employee:
    """An employee with one payslip for each of `months` whose Basic is `pay` (a production payslip holds the whole period
    pay in Basic, as the engine stores it)."""
    fields = (
        {"salary_type": "monthly", "salary_amount": Decimal(pay)}
        if kind == "staff"
        else {"salary_per_shift": Decimal("500.00")}
    )
    fields.update(kw)
    emp = Employee.objects.create(
        employee_code=code,
        first_name=code,
        last_name=kind.title(),
        employment_type=kind,
        status=status,
        branch=branch,
        **fields,
    )
    for year, month in months:
        SalarySlip.objects.create(
            employee=emp,
            month=month,
            year=year,
            slip_number=f"BSP/{code}/{year}/{month:02d}",
            basic=Decimal(pay),
            gross_salary=Decimal(pay) * 2 if kind == "staff" else Decimal(pay),
            present_days=Decimal(days),
        )
    return emp


def _weekly_worker(code, pay, branch=None) -> Employee:
    emp = Employee.objects.create(
        employee_code=code,
        first_name=code,
        last_name="Weekly",
        employment_type="production",
        status="active",
        branch=branch,
        salary_per_shift=Decimal("400.00"),
        production_pay_cycle="weekly",
    )
    for n in range(52):
        end = date(2025, 4, 6) + timedelta(days=7 * n)
        SalarySlip.objects.create(
            employee=emp,
            month=end.month,
            year=end.year,
            period_start=end - timedelta(days=6),
            period_end=end,
            pay_cycle="weekly",
            slip_number=f"BSW/{code}/{end.isoformat()}",
            basic=Decimal(pay),
            gross_salary=Decimal(pay),
            present_days=Decimal("6"),
        )
    return emp


def _put(client, category, body, headers=None):
    return client.put(
        f"/api/bonus-settings/{category}", json.dumps(body), content_type="application/json", **(headers or _admin())
    )


def _preview(client, category, fy=FY, headers=None) -> dict:
    r = client.get(f"/api/bonus/{category}/calculate?financialYear={fy}", **(headers or _admin()))
    assert r.status_code == 200, r.content
    return r.json()


def _rows(client, category, fy=FY) -> dict:
    return {row["employeeCode"]: row for row in _preview(client, category, fy)["results"]}


def _generate(client, category, fy=FY, headers=None):
    return client.post(
        f"/api/bonus/{category}/generate",
        json.dumps({"financialYear": fy}),
        content_type="application/json",
        **(headers or _admin()),
    )


# ── the single Bonus page's calculation as it was on 2026-12-03 (growth_views.py), frozen ─────────────────────────────


def _old_fy_month_years(financial_year, fy_start_month):
    start_year = int(str(financial_year).split("-")[0])
    pairs = set()
    for i in range(12):
        raw = fy_start_month + i
        pairs.add((start_year + (raw - 1) // 12, ((raw - 1) % 12) + 1))
    return pairs


def _old_rules(emp, settings):
    if emp.employment_type == "production":
        return settings.prod_bonus_percent, settings.prod_bonus_wage_ceiling, settings.prod_bonus_eligibility_ceiling
    return settings.bonus_percent, settings.bonus_wage_ceiling, settings.bonus_eligibility_ceiling


def _old_calculate(emp, financial_year, settings) -> dict:
    month_years = _old_fy_month_years(financial_year, int(settings.bonus_fy_start_month or 4))
    bonus_percent, wage_ceiling, eligibility_ceiling = _old_rules(emp, settings)
    fy_slips = sorted(
        (s for s in SalarySlip.objects.filter(employee=emp).order_by("id") if (s.year, s.month) in month_years),
        key=lambda s: (s.year, s.month),
    )
    calculation_base = sum((min(s.basic, wage_ceiling) for s in fy_slips), Decimal("0"))
    monthly_wage = fy_slips[-1].basic if fy_slips else (emp.salary_amount or Decimal("0"))
    has_data = bool(fy_slips) or bool(emp.salary_amount)
    eligible = has_data and monthly_wage <= eligibility_ceiling
    bonus_amount = (calculation_base * bonus_percent / 100).quantize(Decimal("0.01")) if eligible else Decimal("0.00")
    if not has_data:
        reason = "No salary or payroll data available"
    elif not eligible:
        reason = f"Monthly wage ₹{monthly_wage:,.2f} exceeds the ₹{eligibility_ceiling:,.0f} eligibility ceiling"
    else:
        reason = None
    return {
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department else None,
        "employmentType": emp.employment_type,
        "monthlyWage": float(monthly_wage),
        "eligible": eligible,
        "reason": reason,
        "recordsConsidered": len(fy_slips),
        "calculationBase": float(calculation_base),
        "bonusPercent": float(bonus_percent),
        "bonusAmount": float(bonus_amount),
    }


OLD_KEYS = (
    "employeeId",
    "employeeCode",
    "employeeName",
    "department",
    "employmentType",
    "monthlyWage",
    "eligible",
    "reason",
    "recordsConsidered",
    "calculationBase",
    "bonusPercent",
    "bonusAmount",
)


class IdenticalResultsTests(FreshTestCase):
    """Distinct staff / production values, three branches with overrides (a production rate, a staff rate and a branch
    financial year), every kind of employee: the old page's figures, worked out by the frozen copy above from the old
    settings, equal the new pages' figures after 0216's copy, field by field."""

    @classmethod
    def data(cls):
        _legacy_settings(
            bonus_percent=Decimal("10"),
            bonus_wage_ceiling=Decimal("6000"),
            bonus_eligibility_ceiling=Decimal("25000"),
            prod_bonus_percent=Decimal("15"),
            prod_bonus_wage_ceiling=Decimal("5000"),
            prod_bonus_eligibility_ceiling=Decimal("15000"),
            bonus_fy_start_month=4,
        )
        cls.a = Branch.objects.create(name="Split Unit A")
        cls.b = Branch.objects.create(name="Split Unit B")
        cls.c = Branch.objects.create(name="Split Unit C")
        BranchSettingsOverride.objects.create(
            branch=cls.a, overrides={"prod_bonus_percent": "20", "prod_bonus_wage_ceiling": "4000"}
        )
        BranchSettingsOverride.objects.create(branch=cls.b, overrides={"bonus_percent": "12", "pay_day": 9})
        BranchSettingsOverride.objects.create(branch=cls.c, overrides={"bonus_fy_start_month": 1})
        dept = Department.objects.create(name="Split Cutting")
        cls.people = [
            _employee("SS1", "staff", "10000.00", department=dept),
            _employee("SS2", "staff", "30000.00"),  # above the staff limit
            _employee("SS3", "staff", "8000.00", branch=cls.b),  # the branch's own staff rate
            _employee("SS4", "staff", "9000.00", branch=cls.c),  # the branch's own year: Jan - Dec 2025
            _employee("SS5", "staff", "7000.00", months=FY_MONTHS[:2], days="10"),  # 20 days, not enforced before
            Employee.objects.create(
                employee_code="SS6",
                first_name="No",
                last_name="Slips",
                employment_type="staff",
                status="active",
                salary_amount=Decimal("20000"),
            ),
            _employee("SP1", "production", "2000.00", branch=cls.a),
            _employee("SP2", "production", "16000.00"),  # above the production limit
            _employee("SP3", "production", "12000.00", branch=cls.b),  # B overrides only the staff rate
            _employee("SP4", "production", "3000.00", branch=cls.c),
            _weekly_worker("SPW", "2500.00", branch=cls.a),
            Employee.objects.create(
                employee_code="SP5",
                first_name="No",
                last_name="Data",
                employment_type="production",
                status="active",
                salary_per_shift=Decimal("400"),
            ),
        ]
        cls.gone = _employee("SS7", "staff", "9000.00", status="inactive")  # left: neither page lists them
        cls.old = {e.employee_code: _old_calculate(e, FY, settings_for_employee(e)) for e in cls.people}
        split.copy_settings(live_apps)

    def test_every_preview_row_is_the_same(self):
        new = {**_rows(self.client, "staff"), **_rows(self.client, "production")}
        self.assertEqual(sorted(new), sorted(self.old))
        for code, before in self.old.items():
            self.assertEqual({k: new[code][k] for k in OLD_KEYS}, before, code)
        # the cases that matter are really in there
        self.assertEqual(self.old["SS3"]["bonusPercent"], 12.0)
        self.assertEqual(self.old["SP1"]["bonusPercent"], 20.0)
        self.assertEqual(self.old["SS4"]["recordsConsidered"], 9)
        self.assertFalse(self.old["SS2"]["eligible"])
        self.assertFalse(self.old["SP5"]["eligible"])
        self.assertTrue(self.old["SS5"]["eligible"])
        self.assertEqual(self.old["SPW"]["recordsConsidered"], 52)

    def test_each_page_lists_only_its_own_category(self):
        self.assertEqual({r["employmentType"] for r in _rows(self.client, "staff").values()}, {"staff"})
        self.assertEqual({r["employmentType"] for r in _rows(self.client, "production").values()}, {"production"})
        self.assertNotIn("SS7", _rows(self.client, "staff"))

    def test_the_old_combined_address_gives_the_old_rows_and_totals(self):
        r = self.client.get(f"/api/bonus/calculate?financialYear={FY}", **_admin())
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        rows = {row["employeeCode"]: row for row in body["results"]}
        for code, before in self.old.items():
            self.assertEqual({k: rows[code][k] for k in OLD_KEYS}, before, code)
        eligible = [r for r in self.old.values() if r["eligible"]]
        total = sum(Decimal(str(r["bonusAmount"])) for r in eligible)
        self.assertEqual((body["totalEligible"], body["totalBonusAmount"]), (len(eligible), float(total)))
        self.assertEqual(body["avgBonusAmount"], float((total / len(eligible)).quantize(Decimal("0.01"))))

    def test_the_generated_registers_store_the_old_figures(self):
        for category in ("staff", "production"):
            self.assertEqual(_generate(self.client, category).status_code, 200)
        stored = {b.employee.employee_code: b for b in Bonus.objects.select_related("employee")}
        expected = {code for code, row in self.old.items() if row["eligible"]}
        self.assertEqual(set(stored), expected)
        for code in expected:
            b, before = stored[code], self.old[code]
            self.assertEqual(
                (
                    float(b.bonus_percent_applied),
                    float(b.calculation_base),
                    float(b.bonus_amount),
                    b.records_considered,
                ),
                (before["bonusPercent"], before["calculationBase"], before["bonusAmount"], before["recordsConsidered"]),
                code,
            )
            self.assertEqual(b.category, before["employmentType"], code)


class MigrationCopyTests(FreshTestCase):
    def test_both_categories_and_every_branch_value_are_copied(self):
        _legacy_settings(
            bonus_percent=Decimal("22"),  # outside the Act: the staff band is widened to keep it
            bonus_wage_ceiling=Decimal("9000"),
            bonus_eligibility_ceiling=Decimal("25000"),
            prod_bonus_percent=Decimal("12"),
            prod_bonus_wage_ceiling=Decimal("6500"),
            prod_bonus_eligibility_ceiling=Decimal("18000"),
            bonus_fy_start_month=7,
        )
        a, b = Branch.objects.create(name="Copy Unit A"), Branch.objects.create(name="Copy Unit B")
        BranchSettingsOverride.objects.create(
            branch=a,
            overrides={"prod_bonus_percent": "5", "bonus_percent": "22", "pf_rate": "5", "bonus_fy_start_month": 1},
        )
        BranchSettingsOverride.objects.create(branch=b, overrides={"bonus_wage_ceiling": "bad", "pay_day": 3})
        split.copy_settings(live_apps)
        staff, prod = rules_for("staff"), rules_for("production")
        self.assertEqual(
            (staff.percent, staff.wage_ceiling, staff.eligibility_ceiling, staff.fy_start_month, staff.base),
            (Decimal("22.00"), Decimal("9000.00"), Decimal("25000.00"), 7, "basic"),
        )
        self.assertEqual((staff.min_percent, staff.max_percent), (Decimal("8.33"), Decimal("22.00")))
        self.assertEqual(
            (prod.percent, prod.wage_ceiling, prod.eligibility_ceiling, prod.fy_start_month, prod.base),
            (Decimal("12.00"), Decimal("6500.00"), Decimal("18000.00"), 7, "gross"),
        )
        for rules in (staff, prod):
            self.assertEqual(
                (rules.min_days_worked, rules.enforce_min_days, rules.include_leavers, rules.rounding),
                (30, False, False, "paise"),
            )
        # branch A: production 5% (below the company band: the branch's own band starts at 5), both years from January;
        # its staff 22% equals the company's, so it is not kept as its own value
        a_prod, a_staff = rules_for("production", a.id), rules_for("staff", a.id)
        self.assertEqual((a_prod.percent, a_prod.min_percent, a_prod.fy_start_month), (Decimal("5"), Decimal("5"), 1))
        self.assertEqual((a_staff.percent, a_staff.fy_start_month), (Decimal("22.00"), 1))
        self.assertEqual(BonusBranchOverride.objects.get(category="staff", branch=a).overrides, {"fy_start_month": 1})
        # branch B kept only an unusable bonus value: nothing to copy
        self.assertFalse(BonusBranchOverride.objects.filter(branch=b).exists())
        # a second run gives the same rows
        split.copy_settings(live_apps)
        self.assertEqual(BonusSettings.objects.count(), 2)
        self.assertEqual(BonusBranchOverride.objects.filter(branch=a).count(), 2)

    def test_a_fresh_install_gets_the_defaults(self):
        PayrollSettings.objects.all().delete()
        split.copy_settings(live_apps)
        self.assertFalse(PayrollSettings.objects.exists())  # nothing invented on the old table
        self.assertEqual(rules_for("staff").percent, Decimal("8.33"))
        self.assertEqual(rules_for("production").base, "gross")

    def test_the_register_rows_take_their_employees_category(self):
        staff = _employee("MC1", "staff", "9000.00", months=[])
        prod = _employee("MC2", "production", "9000.00", months=[])
        for emp in (staff, prod):
            Bonus.objects.create(
                employee=emp,
                financial_year=FY,
                records_considered=1,
                calculation_base=1,
                bonus_percent_applied=Decimal("8.33"),
                bonus_amount=1,
            )
        Bonus.objects.update(category="staff")  # what every row was before the column
        split.backfill_categories(live_apps)
        self.assertEqual(
            dict(Bonus.objects.values_list("employee__employee_code", "category")),
            {"MC1": "staff", "MC2": "production"},
        )

    def test_no_rows_and_no_settings_still_answer_with_the_defaults(self):
        BonusSettings.objects.all().delete()
        self.assertEqual(rules_for("staff").percent, Decimal("8.33"))
        self.assertFalse(BonusSettings.objects.exists())  # reading never inserts


class SettingsApiTests(FreshTestCase):
    def test_get_reports_the_settings_the_company_values_and_the_defaults(self):
        body = self.client.get("/api/bonus-settings/production", **_admin()).json()
        self.assertEqual(body["scope"], "company")
        self.assertEqual(body["settings"]["base"], "gross")
        self.assertEqual(body["defaults"]["percent"], 8.33)
        self.assertEqual(body["settings"]["minDaysWorked"], 30)
        self.assertFalse(body["settings"]["enforceMinDays"])
        self.assertFalse(body["settings"]["includeLeavers"])
        self.assertEqual(body["fyMonths"].split(" - ")[0][:3], "Apr")

    def test_a_save_stores_only_the_sent_keys_and_logs_old_to_new(self):
        r = _put(self.client, "staff", {"percent": 12.5, "minDaysWorked": 45, "enforceMinDays": True})
        self.assertEqual(r.status_code, 200, r.content)
        row = BonusSettings.objects.get(category="staff")
        self.assertEqual((row.percent, row.min_days_worked, row.enforce_min_days), (Decimal("12.50"), 45, True))
        self.assertEqual(row.wage_ceiling, Decimal("7000.00"))
        log = AuditLog.objects.filter(module="settings").latest("id")
        self.assertEqual(log.old_values, {"percent": 8.33, "minDaysWorked": 30, "enforceMinDays": False})
        self.assertEqual(log.new_values, {"percent": 12.5, "minDaysWorked": 45, "enforceMinDays": True})
        self.assertIn("Staff bonus settings updated (company)", log.record_description)
        self.assertIn("Bonus rate 8.33 -> 12.5", log.record_description)
        # the same values again change nothing and log nothing
        count = AuditLog.objects.count()
        self.assertEqual(_put(self.client, "staff", {"percent": "12.50"}).status_code, 200)
        self.assertEqual(AuditLog.objects.count(), count)

    def test_bad_values_are_refused_and_nothing_is_saved(self):
        for body in (
            {"percent": 101},
            {"percent": "x"},
            {"percent": True},
            {"percent": 9.555},
            {"wageCeiling": -1},
            {"minDaysWorked": 2.5},
            {"minDaysWorked": 400},
            {"fyStartMonth": 13},
            {"enforceMinDays": "yes"},
            {"base": "net"},
            {"rounding": "tens"},
            {"unknownThing": 1},
            {"minPercent": 15, "maxPercent": 10},
            {"percent": 25},  # above the allowed 20
            {"maxPercent": 8.5},  # the band would leave the stored 8.33 ... still inside: see below
        ):
            r = _put(self.client, "staff", body)
            if body == {"maxPercent": 8.5}:
                self.assertEqual(r.status_code, 200, r.content)
                continue
            self.assertEqual(r.status_code, 400, (body, r.content))
        self.assertEqual(rules_for("staff").percent, Decimal("8.33"))
        r = _put(self.client, "staff", {"minPercent": 5, "maxPercent": 8})  # the rate 8.33 would fall outside
        self.assertEqual(r.status_code, 400)
        self.assertIn("between the lowest", r.json()["error"])

    def test_widening_the_band_allows_a_rate_outside_the_act_with_a_warning(self):
        r = _put(self.client, "production", {"maxPercent": 30, "percent": 25})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertIn("beyond the Payment of Bonus Act", " ".join(r.json()["warnings"]))
        self.assertEqual(rules_for("production").percent, Decimal("25.00"))

    def test_a_branch_login_keeps_its_own_values_and_follows_the_company_for_the_rest(self):
        unit = Branch.objects.create(name="Bonus Branch Unit")
        headers = _login("branch_editor", {"settings": "edit"}, branch=unit)
        r = _put(self.client, "staff", {"percent": 11, "wageCeiling": 7000}, headers)
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual((body["scope"], body["branchName"], body["branchOwn"]), ("branch", unit.name, ["percent"]))
        self.assertEqual(BonusBranchOverride.objects.get(category="staff", branch=unit).overrides, {"percent": "11.00"})
        self.assertEqual(rules_for("staff").percent, Decimal("8.33"))  # the company row is untouched
        _put(self.client, "staff", {"wageCeiling": 8000})  # the company changes: the branch follows
        self.assertEqual(rules_for("staff", unit.id).wage_ceiling, Decimal("8000.00"))
        # set back to the company's value: no longer its own
        self.assertEqual(_put(self.client, "staff", {"percent": 8.33}, headers).status_code, 200)
        self.assertEqual(BonusBranchOverride.objects.get(category="staff", branch=unit).overrides, {})
        # an employee of the branch gets the branch's rules
        emp = _employee("BR1", "staff", "6000.00", branch=unit)
        _put(self.client, "staff", {"rounding": "rupee"}, headers)
        self.assertEqual(rules_for_employee(emp).rounding, "rupee")
        self.assertEqual(rules_for("staff").rounding, "paise")

    def test_the_old_payroll_settings_keys_are_refused_with_where_they_went(self):
        for key in ("bonusPercent", "prodBonusWageCeiling"):
            r = self.client.put(
                "/api/payroll-settings", json.dumps({key: 9}), content_type="application/json", **_admin()
            )
            self.assertEqual((r.status_code, r.json()["error"]), (400, "bonus_settings_moved"))
            self.assertIn("Settings -> Bonus", r.json()["message"])
        body = self.client.get("/api/payroll-settings", **_admin()).json()
        self.assertNotIn("bonusPercent", body)
        self.assertNotIn("prodBonusPercent", body)
        self.assertIn("bonusFyStartMonth", body)  # the company financial year stays


class IndependenceTests(FreshTestCase):
    """Every setting of one category, changed: the other category's settings and figures do not move."""

    CHANGES = {
        "percent": 15,
        "minPercent": 5,
        "maxPercent": 25,
        "wageCeiling": 3000,
        "eligibilityCeiling": 9000,
        "minDaysWorked": 300,
        "enforceMinDays": True,
        "fyStartMonth": 1,
        "base": "gross",
        "includeLeavers": True,
        "rounding": "rupee_up",
    }

    @classmethod
    def data(cls):
        _employee("IN1", "staff", "6000.00")
        _employee("IN2", "staff", "9000.00", status="inactive")
        _employee("IP1", "production", "4000.00", salary_basic=Decimal("300"))
        _employee("IP2", "production", "4000.00", status="inactive")

    def _check(self, changed: str, other: str):
        before_settings = self.client.get(f"/api/bonus-settings/{other}", **_admin()).json()["settings"]
        before_other, before_changed = _rows(self.client, other), _rows(self.client, changed)
        changes = {k: ("basic" if k == "base" and changed == "production" else v) for k, v in self.CHANGES.items()}
        r = _put(self.client, changed, changes)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual({k: r.json()["settings"][k] for k in changes}, changes)  # every setting of the category moved
        self.assertNotEqual(_rows(self.client, changed), before_changed)
        self.assertEqual(
            self.client.get(f"/api/bonus-settings/{other}", **_admin()).json()["settings"], before_settings
        )
        self.assertEqual(_rows(self.client, other), before_other)

    def test_changing_staff_never_changes_production(self):
        self._check("staff", "production")

    def test_changing_production_never_changes_staff(self):
        self._check("production", "staff")


class LeaversTests(FreshTestCase):
    @classmethod
    def data(cls):
        _employee("LV1", "staff", "9000.00")
        _employee("LV2", "staff", "9000.00", status="inactive", months=FY_MONTHS[:5])  # left in August 2025
        _employee("LV3", "staff", "9000.00", status="inactive", months=[(2024, 6)])  # left the year before
        _employee("LP1", "production", "5000.00", status="inactive", months=FY_MONTHS[:3])

    def test_by_default_only_active_employees_are_listed(self):
        self.assertEqual(sorted(_rows(self.client, "staff")), ["LV1"])
        self.assertEqual(sorted(_rows(self.client, "production")), [])

    def test_including_leavers_lists_those_with_a_payslip_in_the_year(self):
        _put(self.client, "staff", {"includeLeavers": True})
        rows = _rows(self.client, "staff")
        self.assertEqual(sorted(rows), ["LV1", "LV2"])
        self.assertTrue(rows["LV2"]["leftDuringYear"])
        self.assertEqual(
            (rows["LV2"]["recordsConsidered"], rows["LV2"]["bonusAmount"]), (5, 2915.5)
        )  # 5 x 7,000 x 8.33%
        self.assertEqual(_preview(self.client, "staff")["leavers"], 1)
        self.assertEqual(sorted(_rows(self.client, "production")), [])  # production still leaves them out
        self.assertEqual(_generate(self.client, "staff").json()["generated"], 2)
        self.assertTrue(Bonus.objects.filter(employee__employee_code="LV2", category="staff").exists())


class MinDaysTests(FreshTestCase):
    @classmethod
    def data(cls):
        _employee("MD1", "staff", "9000.00", months=FY_MONTHS[:2], days="12")  # 24 days
        _employee("MD2", "staff", "9000.00", months=FY_MONTHS[:2], days="15")  # 30 days
        _employee("MP1", "production", "5000.00", months=FY_MONTHS[:2], days="5")  # 10 shifts

    def test_by_default_the_minimum_is_shown_and_not_enforced(self):
        rows = _rows(self.client, "staff")
        self.assertTrue(rows["MD1"]["eligible"])
        self.assertFalse(rows["MD1"]["meetsMinDays"])
        self.assertEqual((rows["MD1"]["daysWorked"], rows["MD1"]["minDaysWorked"]), (24.0, 30))
        self.assertIn("not enforced", rows["MD1"]["notes"][0])
        self.assertTrue(rows["MD2"]["meetsMinDays"])

    def test_enforcing_it_leaves_out_who_worked_fewer_days_in_that_category_only(self):
        _put(self.client, "staff", {"enforceMinDays": True})
        rows = _rows(self.client, "staff")
        self.assertFalse(rows["MD1"]["eligible"])
        self.assertEqual(rows["MD1"]["bonusAmount"], 0.0)
        self.assertIn("fewer than the 30 required", rows["MD1"]["reason"])
        self.assertTrue(rows["MD2"]["eligible"])
        self.assertTrue(_rows(self.client, "production")["MP1"]["eligible"])  # production does not enforce it
        _put(self.client, "staff", {"minDaysWorked": 20})
        self.assertTrue(_rows(self.client, "staff")["MD1"]["eligible"])


class BaseTests(FreshTestCase):
    @classmethod
    def data(cls):
        _employee("BS1", "staff", "5000.00")  # Basic 5,000, gross 10,000 on every payslip
        _employee("BP1", "production", "6000.00", salary_basic=Decimal("300"))  # Basic 300 of a 500 rate: 60%
        _employee("BP2", "production", "6000.00")  # no split

    def test_staff_count_basic_by_default_and_the_gross_when_chosen(self):
        self.assertEqual(_rows(self.client, "staff")["BS1"]["calculationBase"], 60000.0)  # 12 x 5,000
        _put(self.client, "staff", {"base": "gross", "wageCeiling": 20000, "eligibilityCeiling": 50000})
        row = _rows(self.client, "staff")["BS1"]
        self.assertEqual((row["calculationBase"], row["monthlyWage"], row["base"]), (120000.0, 10000.0, "gross"))

    def test_production_counts_the_whole_pay_by_default_and_the_basic_share_when_chosen(self):
        self.assertEqual(_rows(self.client, "production")["BP1"]["calculationBase"], 72000.0)  # 12 x 6,000 under 7,000
        _put(self.client, "production", {"base": "basic"})
        rows = _rows(self.client, "production")
        self.assertEqual(rows["BP1"]["calculationBase"], 43200.0)  # 12 x 3,600 (60% of 6,000)
        self.assertEqual(rows["BP1"]["monthlyWage"], 3600.0)
        self.assertEqual(rows["BP2"]["calculationBase"], 72000.0)  # no split: the whole pay
        self.assertIn("No Basic split", rows["BP2"]["notes"][0])


class RoundingTests(FreshTestCase):
    def test_the_three_roundings(self):
        _employee("RD1", "staff", "5555.55", months=FY_MONTHS[:1])  # 5,555.55 x 8.33% = 462.777...
        self.assertEqual(_rows(self.client, "staff")["RD1"]["bonusAmount"], 462.78)
        _put(self.client, "staff", {"rounding": "rupee"})
        self.assertEqual(_rows(self.client, "staff")["RD1"]["bonusAmount"], 463.0)
        _put(self.client, "staff", {"percent": 8.4, "rounding": "rupee_up"})  # 466.666...
        self.assertEqual(_rows(self.client, "staff")["RD1"]["bonusAmount"], 467.0)
        _put(self.client, "staff", {"rounding": "rupee"})
        self.assertEqual(_rows(self.client, "staff")["RD1"]["bonusAmount"], 467.0)
        self.assertEqual(engine.round_bonus(Decimal("466.49"), "rupee"), Decimal("466.00"))


class RegisterTests(FreshTestCase):
    @classmethod
    def data(cls):
        cls.staff = _employee("RG1", "staff", "9000.00")
        cls.prod = _employee("RG2", "production", "5000.00")

    def _row(self, code) -> Bonus:
        return Bonus.objects.get(employee__employee_code=code)

    def test_each_page_generates_and_lists_its_own_register(self):
        r = _generate(self.client, "staff")
        self.assertEqual(r.json(), {"category": "staff", "financialYear": FY, "generated": 1, "keptPaid": 0})
        self.assertEqual(Bonus.objects.count(), 1)
        self.assertEqual(self._row("RG1").category, "staff")
        self.assertEqual(self._row("RG1").days_worked, Decimal("312.0"))
        _generate(self.client, "production")
        staff = self.client.get(f"/api/bonus/staff?financialYear={FY}", **_admin()).json()
        prod = self.client.get(f"/api/bonus/production?financialYear={FY}", **_admin()).json()
        self.assertEqual([r["employeeCode"] for r in staff["results"]], ["RG1"])
        self.assertEqual([r["employeeCode"] for r in prod["results"]], ["RG2"])
        self.assertEqual(staff["rules"]["percent"], 8.33)
        self.assertEqual(len(self.client.get("/api/bonus", **_admin()).json()["results"]), 2)  # the old address: both

    def test_a_status_change_is_audited_with_its_history(self):
        _generate(self.client, "staff")
        b = self._row("RG1")
        r = self.client.patch(
            f"/api/bonus/staff/{b.id}",
            json.dumps({"status": "approved", "note": "Checked with accounts"}),
            content_type="application/json",
            **_admin(),
        )
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["status"], r.json()["statusChangedBy"]), ("approved", "bonus_split_admin"))
        self.client.patch(
            f"/api/bonus/staff/{b.id}", json.dumps({"status": "paid"}), content_type="application/json", **_admin()
        )
        changes = list(BonusStatusChange.objects.filter(bonus=b).values_list("from_status", "to_status", "note"))
        self.assertEqual(changes, [("calculated", "approved", "Checked with accounts"), ("approved", "paid", "")])
        log = AuditLog.objects.filter(module="bonus", action="update").latest("id")
        self.assertEqual(
            (log.old_values, log.new_values, log.record_id), ({"status": "approved"}, {"status": "paid"}, b.id)
        )
        self.assertIn("Approved -> Paid", log.record_description)
        history = self.client.get(f"/api/bonus/staff/{b.id}/history", **_admin()).json()
        self.assertEqual([h["toStatus"] for h in history["results"]], ["approved", "paid"])
        # notes alone are no status change
        self.client.patch(
            f"/api/bonus/staff/{b.id}",
            json.dumps({"notes": "Paid in Oct"}),
            content_type="application/json",
            **_admin(),
        )
        self.assertEqual(BonusStatusChange.objects.filter(bonus=b).count(), 2)
        # the production page does not reach a staff row
        r = self.client.patch(
            f"/api/bonus/production/{b.id}",
            json.dumps({"status": "calculated"}),
            content_type="application/json",
            **_admin(),
        )
        self.assertEqual(r.status_code, 404)
        r = self.client.patch(
            f"/api/bonus/staff/{b.id}", json.dumps({"status": "done"}), content_type="application/json", **_admin()
        )
        self.assertEqual(r.status_code, 400)

    def test_a_paid_row_is_never_changed_by_generating_again(self):
        _generate(self.client, "staff")
        b = self._row("RG1")
        Bonus.objects.filter(pk=b.pk).update(status="paid")
        _put(self.client, "staff", {"percent": 12})
        r = _generate(self.client, "staff")
        self.assertEqual((r.json()["generated"], r.json()["keptPaid"]), (0, 1))
        self.assertEqual(self._row("RG1").bonus_percent_applied, Decimal("8.33"))
        Bonus.objects.filter(pk=b.pk).update(status="approved")  # an approved row is updated and keeps its status
        _generate(self.client, "staff")
        self.assertEqual(
            (self._row("RG1").bonus_percent_applied, self._row("RG1").status), (Decimal("12.00"), "approved")
        )

    def test_the_export_is_one_categorys_register(self):
        _generate(self.client, "staff")
        _generate(self.client, "production")
        r = self.client.get(f"/api/bonus/production/export?financialYear={FY}", **_admin())
        self.assertEqual(r.status_code, 200)
        self.assertIn("production-bonus-register-2025-26", r["Content-Disposition"])
        ws = load_workbook(io.BytesIO(r.content)).active
        self.assertEqual(ws.title, "Production Bonus Register")
        row = [c.value for c in ws[2]]
        self.assertEqual((row[0], row[1], row[3], row[4]), ("RG2", "RG2 Production", "Production", FY))
        self.assertEqual(ws.max_row, 2)

    def test_the_hub_sums_each_categorys_years_and_previews_an_open_one(self):
        _generate(self.client, "staff")
        Bonus.objects.update(status="paid")
        body = self.client.get("/api/bonus/summary", **_admin()).json()
        cards = {c["category"]: c for c in body["categories"]}
        self.assertEqual(sorted(cards), ["production", "staff"])
        staff_year = next(y for y in cards["staff"]["years"] if y["financialYear"] == FY)
        self.assertEqual(
            (
                staff_year["generated"],
                staff_year["status"],
                staff_year["employees"],
                staff_year["byStatus"]["paid"]["count"],
            ),
            (True, "paid", 1, 1),
        )
        self.assertEqual(staff_year["total"], float(self._row("RG1").bonus_amount))
        prod_year = next(y for y in cards["production"]["years"] if y["financialYear"] == FY)
        self.assertFalse(prod_year["generated"])
        self.assertEqual(cards["production"]["preview"]["financialYear"], cards["production"]["currentYear"])
        self.assertEqual(cards["staff"]["rules"]["base"], "basic")


class PermissionTests(FreshTestCase):
    @classmethod
    def data(cls):
        _employee("PM1", "staff", "9000.00")
        _employee("PM2", "production", "5000.00")

    def test_a_category_can_be_hidden_and_the_old_keys_still_govern_until_set(self):
        only_staff = _login("only_staff", {"bonus": "edit", "bonus.production": "hidden"})
        self.assertEqual(self.client.get(f"/api/bonus/staff?financialYear={FY}", **only_staff).status_code, 200)
        self.assertEqual(self.client.get(f"/api/bonus/production?financialYear={FY}", **only_staff).status_code, 403)
        cards = self.client.get("/api/bonus/summary", **only_staff).json()["categories"]
        self.assertEqual([c["category"] for c in cards], ["staff"])
        # the old "Generate the register" key still decides for both pages until a role sets theirs
        no_generate = _login("no_generate", {"bonus": "edit", "bonus.generate": "view"})
        self.assertEqual(_generate(self.client, "staff", headers=no_generate).status_code, 403)
        self.assertEqual(_generate(self.client, "production", headers=no_generate).status_code, 403)
        own = _login("own_generate", {"bonus": "edit", "bonus.generate": "view", "bonus.production.generate": "edit"})
        self.assertEqual(_generate(self.client, "production", headers=own).status_code, 200)
        self.assertEqual(_generate(self.client, "staff", headers=own).status_code, 403)
        no_export = _login("no_export", {"bonus": "edit", "bonus.export": "hidden"})
        self.assertEqual(self.client.get("/api/bonus/staff/export", **no_export).status_code, 403)

    def test_a_view_only_category_cannot_change_a_row_even_through_the_old_address(self):
        _generate(self.client, "production")
        b = Bonus.objects.get(category="production")
        viewer = _login("prod_viewer", {"bonus": "edit", "bonus.production": "view"})
        for path in (f"/api/bonus/production/{b.id}", f"/api/bonus/{b.id}"):
            r = self.client.patch(path, json.dumps({"notes": "x"}), content_type="application/json", **viewer)
            self.assertEqual(r.status_code, 403, path)

    def test_the_approval_right_is_still_needed_for_a_status(self):
        _generate(self.client, "staff")
        b = Bonus.objects.get(category="staff")
        user = _login("no_approval", {"bonus": "edit"}, approvals={"bonus_status": False})
        r = self.client.patch(
            f"/api/bonus/staff/{b.id}", json.dumps({"status": "paid"}), content_type="application/json", **user
        )
        self.assertEqual(r.status_code, 403)
        self.assertFalse(BonusStatusChange.objects.exists())

    def test_the_settings_follow_the_old_settings_sub_tabs(self):
        user = _login("old_subtabs", {"settings": "edit", "settings.production_payroll.pay_bonus": "hidden"})
        self.assertEqual(self.client.get("/api/bonus-settings/production", **user).status_code, 403)
        self.assertEqual(_put(self.client, "staff", {"percent": 9}, user).status_code, 200)
        viewer = _login("bonus_settings_view", {"settings": "view"})
        self.assertEqual(self.client.get("/api/bonus-settings/staff", **viewer).status_code, 200)
        self.assertEqual(_put(self.client, "staff", {"percent": 10}, viewer).status_code, 403)
        cards = self.client.get("/api/bonus/summary", **_login("hub", {"bonus": "view", "settings": "hidden"})).json()
        self.assertFalse(any(c["canOpenSettings"] for c in cards["categories"]))


class WeeklyPayslipTests(FreshTestCase):
    """Production pay since the 2026-12-04 redesign: every production payslip is ONE weekly row; BiWeekly / Monthly only
    consolidate weeks into windows (ProductionPeriodClose) and write no payslip of their own. The bonus counts each
    weekly payslip once, whatever windows were consolidated over them."""

    @classmethod
    def data(cls):
        cls.worker = _weekly_worker("WKB", "4800.00")
        now = timezone.now()
        # the year consolidated as BiWeekly windows and as four-week Monthly windows (snapshots only, no payslips)
        for cycle, weeks in (("biweekly", 2), ("monthly", 4)):
            for n in range(0, 52, weeks):
                start = date(2025, 3, 31) + timedelta(days=7 * n)
                ProductionPeriodClose.objects.create(
                    cycle=cycle,
                    period_start=start,
                    period_end=start + timedelta(days=7 * weeks - 1),
                    finalized_at=now,
                    snapshot={"consolidated": True, "rows": weeks},
                )

    def test_each_weekly_payslip_counts_once(self):
        row = _rows(self.client, "production")["WKB"]
        self.assertEqual(row["recordsConsidered"], 52)
        # 52 weekly payslips of 4,800, each under the 7,000 ceiling: 249,600 at 8.33%
        self.assertEqual(row["calculationBase"], 249600.0)
        self.assertEqual(row["bonusAmount"], 20791.68)
        self.assertEqual(row["daysWorked"], 312.0)
        self.assertEqual(SalarySlip.objects.filter(employee=self.worker).count(), 52)


class EngineUnitTests(FreshTestCase):
    def test_the_financial_year_helpers(self):
        self.assertEqual(engine.fy_label_for_date(date(2026, 3, 31), 4), "2025-26")
        self.assertEqual(engine.fy_label_for_date(date(2026, 4, 1), 4), "2026-27")
        self.assertEqual(engine.fy_months_text("2025-26", 4), "Apr 2025 - Mar 2026")
        self.assertEqual(engine.fy_months_text("2025-26", 1), "Jan 2025 - Dec 2025")
        self.assertEqual(len(engine.fy_options(rules_for("staff"))), 6)

    def test_the_rules_cache_reads_once_per_category_and_branch(self):
        cache = RulesCache()
        with self.assertNumQueries(2):  # the company row and the branch's own values
            cache.get("staff", 7)
            cache.get("staff", 7)
