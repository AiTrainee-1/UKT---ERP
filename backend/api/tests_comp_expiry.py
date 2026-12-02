"""
Compensation expiry / claim deadline (owner briefs 2026-12-01 and 2026-12-02; comp_window.py, comp_expiry.py,
comp_month_view.py, the Settings `expiry` block).

The rule since 2026-12-02: compensation earned in month M may be REQUESTED until day `claimUntilDay` (8) of M+1 (0 = the end
of M) and USED only on a day of M; the carry forward is off (still a setting); days mode requests until E + N days, usable
days the earned month.

Covers: the arithmetic (mid-month, month end, February, December -> January, claimUntilDay 0 / 28, days mode, the carry
forward switched on again, the used day not checked, applies-from, per-type off, switched off, the words), the Settings
block (shape, PUT, claimUntilDay validation, branch logins, examples), the migration's data step, the balance (FIFO by
deadline, available per day, the nightly expiry after the deadline: exact remainder, idempotent, pending requests reserve
and survive, cancelled when pendingStaysValid is off, legacy credits), every path that requests or uses compensation obeying
the deadline and the usable days (OT v2 items / calendar / claim / HR assign, holiday work, use of the balance, HR Redeem
now) while a request sent in time stays valid, the month filter of the three employee lists, and the request window of a
use of the balance during the claim deadline. Birthday Compensation is untouched.

Fixtures: tests_ot_claims_v2.OtV2Base (shift 08:30-17:30, on time until 08:40, ot_claims_from 1 Nov, claims_from 19 Nov) with
a MOVABLE today (self.set_today).

Run via: DB_NAME=uktex_deadline python manage.py test api.tests_comp_expiry --noinput
"""

import datetime
import importlib
from datetime import date, time
from decimal import Decimal
from unittest import mock

from django.apps import apps
from django.utils import timezone

from . import comp_expiry
from . import comp_window as win
from . import tests_compensation_engine as base
from . import tests_ot_claims_v2 as v2
from .compensation_apply import balance_of
from .models import (
    AttendanceDayRecord,
    BirthdayCompensationUse,
    Branch,
    CompensationConfig,
    CompensationLeaveCredit,
    CompensationLedger,
    HolidayWorkClaim,
    HRUser,
    OvertimeRecord,
    Role,
)

D = date
EXTRA_TODAY_PATCHES = (
    "api.comp_expiry.ist_today",
    "api.compensation_settings_views.ist_today",
    "api.holiday_work_views.ist_today",
)
NOV = "for a November day"


# ── the arithmetic (no database) ────────────────────────────────────────────


class WindowMathTests(base.CompBase):
    def test_the_owners_rule(self):
        r = win.ExpiryRules()
        # requested until the 8th of the next month, used on a day of the earned month
        self.assertEqual(r.claim_by(D(2026, 11, 12), "balance"), D(2026, 12, 8))
        self.assertEqual(r.claim_by(D(2026, 11, 30), "balance"), D(2026, 12, 8))
        self.assertEqual(r.use_range(D(2026, 11, 12), "balance"), (D(2026, 11, 1), D(2026, 11, 30)))
        self.assertEqual(r.use_range(D(2026, 11, 30), "balance"), (D(2026, 11, 1), D(2026, 11, 30)))  # no carry
        self.assertEqual(r.window(D(2026, 11, 12), "balance"), (D(2026, 11, 1), D(2026, 12, 8)))
        self.assertEqual(r.expires_on(D(2026, 11, 12), "balance"), D(2026, 12, 8))
        self.assertEqual(r.claim_by(D(2026, 12, 31), "balance"), D(2027, 1, 8))  # December -> January
        self.assertEqual(r.claim_by(D(2027, 1, 31), "balance"), D(2027, 2, 8))
        self.assertEqual(r.use_range(D(2027, 2, 14), "balance"), (D(2027, 2, 1), D(2027, 2, 28)))
        self.assertEqual(r.use_range(D(2028, 2, 29), "balance"), (D(2028, 2, 1), D(2028, 2, 29)))  # leap year
        self.assertTrue(r.request_open(D(2026, 11, 12), D(2026, 12, 1), "balance"))
        self.assertTrue(r.request_open(D(2026, 11, 30), D(2026, 12, 8), "balance"))
        self.assertFalse(r.request_open(D(2026, 11, 30), D(2026, 12, 9), "balance"))
        self.assertTrue(r.is_expired(D(2026, 10, 31), D(2026, 11, 9), "balance"))
        self.assertTrue(r.use_day_ok(D(2026, 11, 20), D(2026, 11, 3), "balance"))  # before the day earned
        self.assertTrue(r.use_day_ok(D(2026, 11, 20), D(2026, 11, 30), "balance"))
        self.assertFalse(r.use_day_ok(D(2026, 11, 20), D(2026, 12, 1), "balance"))
        self.assertFalse(r.use_day_ok(D(2026, 11, 30), D(2026, 12, 2), "balance"))
        self.assertFalse(r.use_day_ok(D(2026, 11, 20), D(2026, 10, 31), "balance"))
        self.assertEqual(r.month_claim_by(D(2026, 11, 1)), D(2026, 12, 8))

    def test_claim_until_day_zero_and_the_last_days(self):
        end = win.ExpiryRules(claim_until_day=0)
        self.assertEqual(end.claim_by(D(2026, 11, 12), "balance"), D(2026, 11, 30))
        self.assertEqual(end.claim_by(D(2027, 2, 3), "balance"), D(2027, 2, 28))
        late = win.ExpiryRules(claim_until_day=28)
        self.assertEqual(late.claim_by(D(2027, 1, 15), "balance"), D(2027, 2, 28))
        self.assertEqual(late.claim_by(D(2026, 12, 15), "balance"), D(2027, 1, 28))
        self.assertEqual(late.use_range(D(2027, 1, 15), "balance"), (D(2027, 1, 1), D(2027, 1, 31)))

    def test_days_mode_and_the_carry_forward_switched_on(self):
        days = win.ExpiryRules(validity="days", validity_days=30)
        self.assertEqual(days.claim_by(D(2026, 11, 12), "balance"), D(2026, 12, 12))  # request until E + N days
        self.assertEqual(days.use_range(D(2026, 11, 12), "balance"), (D(2026, 11, 1), D(2026, 11, 30)))
        # the carry forward on again: the 29th-31st also usable until the 2nd; the deadline never before the last day
        carry = win.ExpiryRules(carry_enabled=True)
        self.assertEqual(carry.use_range(D(2026, 11, 29), "balance"), (D(2026, 11, 1), D(2026, 12, 2)))
        self.assertEqual(carry.use_range(D(2026, 11, 28), "balance"), (D(2026, 11, 1), D(2026, 11, 30)))
        self.assertEqual(carry.claim_by(D(2026, 11, 29), "balance"), D(2026, 12, 8))
        self.assertEqual(
            carry.expiry_text(D(2026, 11, 30), "balance"), "Claim by 8 Dec (for a day from 1 Nov to 2 Dec)"
        )
        old = win.ExpiryRules(carry_enabled=True, claim_until_day=0)  # the 2026-12-01 rule
        self.assertEqual(old.claim_by(D(2026, 11, 12), "balance"), D(2026, 11, 30))
        self.assertEqual(old.claim_by(D(2026, 11, 30), "balance"), D(2026, 12, 2))
        other = win.ExpiryRules(carry_enabled=True, claim_until_day=0, carry_from_day=25, carry_until_day=5)
        self.assertEqual(other.claim_by(D(2026, 11, 26), "balance"), D(2026, 12, 5))
        self.assertEqual(other.claim_by(D(2026, 11, 24), "balance"), D(2026, 11, 30))
        feb = win.ExpiryRules(carry_enabled=True, carry_until_day=28)  # a carry day the next month lacks: its last
        self.assertEqual(feb.use_range(D(2027, 1, 30), "balance"), (D(2027, 1, 1), D(2027, 2, 28)))

    def test_used_day_not_checked_applies_from_types_and_off(self):
        loose = win.ExpiryRules(use_day_in_window=False)
        self.assertTrue(loose.use_day_ok(D(2026, 11, 12), D(2027, 1, 5), "balance"))
        self.assertIsNone(loose.use_range(D(2026, 11, 12), "balance"))
        self.assertTrue(loose.request_open(D(2026, 11, 12), D(2026, 12, 8), "balance"))
        self.assertFalse(loose.request_open(D(2026, 11, 12), D(2026, 12, 9), "balance"))
        self.assertEqual(loose.expiry_text(D(2026, 11, 12), "balance"), "Claim by 8 Dec")
        later = win.ExpiryRules(applies_from=D(2026, 11, 15))
        self.assertIsNone(later.window(D(2026, 11, 14), "balance"))
        self.assertTrue(later.request_open(D(2026, 11, 14), D(2027, 6, 1), "balance"))
        self.assertIsNotNone(later.window(D(2026, 11, 15), "balance"))
        only = win.ExpiryRules(types=frozenset({"balance"}))
        self.assertIsNone(only.window(D(2026, 11, 12), "otAllowance"))
        self.assertIsNotNone(only.window(D(2026, 11, 12), "balance"))
        self.assertIsNone(win.ExpiryRules(enabled=False).window(D(2026, 11, 12), "balance"))
        self.assertIsNone(win.ExpiryRules(enabled=False).month_claim_by(D(2026, 11, 1)))

    def test_the_words_and_the_keys(self):
        r = win.ExpiryRules()
        self.assertEqual(r.expiry_text(D(2026, 11, 12), "otShift"), f"Claim by 8 Dec ({NOV})")
        self.assertEqual(
            r.expiry_json(D(2026, 11, 12), "otShift"),
            {
                "expiresOn": "2026-12-08",
                "claimBy": "2026-12-08",
                "usableFrom": "2026-11-01",
                "usableUntil": "2026-11-30",
                "expiryLabel": f"Claim by 8 Dec ({NOV})",
            },
        )
        self.assertEqual(
            win.ExpiryRules(enabled=False).expiry_json(D(2026, 11, 12), "otShift"),
            dict.fromkeys(("expiresOn", "claimBy", "usableFrom", "usableUntil", "expiryLabel")),
        )
        self.assertEqual(
            r.rule_text(),
            "Compensation earned in a month can be requested until the 8th of the next month, and used only on a day of "
            "the month it was earned in.",
        )
        self.assertIn("until the end of the month", win.ExpiryRules(claim_until_day=0).rule_text())
        self.assertIn("8 Dec", r.expired_text(D(2026, 11, 12), "balance"))
        self.assertIn("a November day", r.outside_text(D(2026, 11, 12), D(2026, 12, 3), "balance"))

    def test_from_config_and_examples(self):
        cfg = base.set_config(expiry_enabled=True)  # CompBase switches it off for the older suites
        rules = win.ExpiryRules.from_config(cfg)
        self.assertEqual(rules, win.ExpiryRules())
        self.assertEqual((cfg.expiry_claim_until_day, cfg.expiry_carry_enabled), (8, False))
        examples = {e["earned"]: e for e in rules.examples(D(2026, 11, 20))}
        self.assertEqual(set(examples), {"2026-11-12", "2026-11-30"})
        self.assertEqual(
            examples["2026-11-12"],
            {
                "earned": "2026-11-12",
                "claimBy": "2026-12-08",
                "useBy": "2026-12-08",
                "usableFrom": "2026-11-01",
                "usableUntil": "2026-11-30",
                "label": "Earned 12 Nov -> claim by 8 Dec, for a day in November",
            },
        )
        self.assertEqual(examples["2026-11-30"]["claimBy"], "2026-12-08")
        # 0 is stored as 0 (the end of the month), never replaced by the default
        cfg = base.set_config(expiry_claim_until_day=0)
        self.assertEqual(win.ExpiryRules.from_config(cfg).claim_by(D(2026, 11, 12), "balance"), D(2026, 11, 30))


# ── the Settings block ──────────────────────────────────────────────────────


class SettingsTests(base.CompBase):
    URL = "/api/compensation/settings"

    def setUp(self):
        super().setUp()
        self.hr = base.hr_headers("exp_admin")
        base.set_config(expiry_enabled=True)  # CompBase switches it off for the older suites
        p = mock.patch("api.compensation_settings_views.ist_today", return_value=D(2026, 11, 20))
        p.start()
        self.addCleanup(p.stop)

    def put(self, expiry, who=None):
        return self.client.put(self.URL, {"expiry": expiry}, content_type="application/json", **(who or self.hr))

    def test_the_block_and_its_defaults(self):
        block = self.client.get(self.URL, **self.hr).json()["expiry"]
        self.assertEqual(
            set(block),
            {
                "enabled",
                "validity",
                "validityDays",
                "claimUntilDay",
                "carryForwardEnabled",
                "carryFromDay",
                "carryUntilDay",
                "useDayInWindow",
                "pendingStaysValid",
                "types",
                "appliesFrom",
                "typeLabels",
                "ruleText",
                "examples",
                "note",
                "help",
            },
        )
        self.assertEqual(
            {
                k: block[k]
                for k in (
                    "enabled",
                    "validity",
                    "validityDays",
                    "claimUntilDay",
                    "carryForwardEnabled",
                    "carryFromDay",
                    "carryUntilDay",
                )
            },
            {
                "enabled": True,
                "validity": "month",
                "validityDays": 30,
                "claimUntilDay": 8,
                "carryForwardEnabled": False,
                "carryFromDay": 29,
                "carryUntilDay": 2,
            },
        )
        self.assertEqual(block["types"], {"otAllowance": True, "otShift": True, "holidayWork": True, "balance": True})
        self.assertIsNone(block["appliesFrom"])
        self.assertIn("never restored", block["note"])
        self.assertIn("8th of the next month", block["ruleText"])
        self.assertIn(
            {"earned": "2026-11-30", "claimBy": "2026-12-08", "usableUntil": "2026-11-30"},
            [{k: e[k] for k in ("earned", "claimBy", "usableUntil")} for e in block["examples"]],
        )
        # the read-only Compensation page body carries it too
        self.assertEqual(self.client.get("/api/compensation/config", **self.hr).json()["expiry"]["claimUntilDay"], 8)

    def test_the_claim_deadline_day_is_saved_and_audited(self):
        res = self.put({"claimUntilDay": 0})
        self.assertEqual(res.status_code, 200, res.content)
        block = res.json()["expiry"]
        self.assertEqual(block["claimUntilDay"], 0)
        self.assertEqual({e["earned"]: e["claimBy"] for e in block["examples"]}["2026-11-12"], "2026-11-30")
        self.assertEqual(CompensationConfig.get().expiry_claim_until_day, 0)
        res = self.put({"claimUntilDay": 15, "carryForwardEnabled": True})
        self.assertEqual(res.status_code, 200, res.content)
        examples = {e["earned"]: e for e in res.json()["expiry"]["examples"]}
        self.assertEqual(examples["2026-11-12"]["claimBy"], "2026-12-15")
        self.assertEqual(examples["2026-11-29"]["usableUntil"], "2026-12-02")  # the carry is back
        from .models import AuditLog

        self.assertTrue(AuditLog.objects.filter(module="compensation_settings").exists())

    def test_a_save_changes_every_setting_and_the_examples_follow(self):
        res = self.put(
            {
                "validity": "days",
                "validityDays": 10,
                "carryForwardEnabled": False,
                "useDayInWindow": False,
                "pendingStaysValid": False,
                "types": {"otShift": False},
                "appliesFrom": "2026-11-05",
            }
        )
        self.assertEqual(res.status_code, 200, res.content)
        block = res.json()["expiry"]
        self.assertEqual((block["validity"], block["validityDays"]), ("days", 10))
        self.assertEqual(block["types"], {"otAllowance": True, "otShift": False, "holidayWork": True, "balance": True})
        self.assertEqual(block["appliesFrom"], "2026-11-05")
        self.assertFalse(block["useDayInWindow"])
        self.assertIn("cancelled", " ".join(res.json()["warnings"]))
        example = {e["earned"]: e for e in block["examples"]}["2026-11-12"]
        self.assertEqual(
            (example["claimBy"], example["useBy"], example["usableUntil"]), ("2026-11-22", "2026-11-22", None)
        )
        cfg = CompensationConfig.get()
        self.assertEqual((cfg.expiry_validity, cfg.expiry_pending_survives), ("days", False))
        off = self.put({"enabled": False})
        self.assertFalse(off.json()["expiry"]["enabled"])
        self.assertIn("not restored", " ".join(off.json()["warnings"]))

    def test_validation(self):
        for body, words in (
            ({"validity": "weeks"}, "validity"),
            ({"validityDays": 0}, "between 1 and 366"),
            ({"validityDays": 367}, "between 1 and 366"),
            ({"claimUntilDay": -1}, "between 0 and 28"),
            ({"claimUntilDay": 29}, "between 0 and 28"),
            ({"claimUntilDay": "soon"}, "whole number"),
            ({"claimUntilDay": None}, "required"),
            ({"carryFromDay": 32}, "between 1 and 31"),
            ({"carryUntilDay": 29}, "between 1 and 28"),
            ({"types": {"birthday": True}}, "unknown kind"),
            ({"types": {"balance": "yes"}}, "true or false"),
            ({"appliesFrom": "soon"}, "date"),
            ({"enabled": "on"}, "true or false"),
            ({"colour": "red"}, "unknown setting"),
        ):
            with self.subTest(body=body):
                res = self.put(body)
                self.assertEqual(res.status_code, 400, res.content)
                self.assertIn(words, res.json()["error"])
        cfg = CompensationConfig.get()
        self.assertTrue(cfg.expiry_enabled)
        self.assertEqual(cfg.expiry_claim_until_day, 8)

    def test_a_branch_login_cannot_change_it(self):
        north = Branch.objects.create(name="Exp North", code="EXN")
        role = Role.objects.create(name="exp-role", permissions={"settings.compensation": "edit"})
        user = HRUser.objects.create(username="exp-branch", password_hash="x", role=role, branch=north)
        who = base.bearer({"role": "hr", "hrUserId": user.id, "name": "Branch"})
        self.assertEqual(self.put({"claimUntilDay": 3}, who).status_code, 403)
        self.assertEqual(CompensationConfig.get().expiry_claim_until_day, 8)


class MigrationTests(base.CompBase):
    def test_the_data_step_switches_the_carry_forward_off_and_runs_again_harmlessly(self):
        step = importlib.import_module("api.migrations.0209_comp_claim_deadline").carry_forward_off
        base.set_config(expiry_carry_enabled=True, expiry_claim_until_day=8)
        step(apps, None)
        cfg = CompensationConfig.get()
        self.assertEqual((cfg.expiry_carry_enabled, cfg.expiry_claim_until_day), (False, 8))
        step(apps, None)  # idempotent
        self.assertFalse(CompensationConfig.get().expiry_carry_enabled)


# ── shared fixtures with a movable today ────────────────────────────────────


class ExpiryBase(v2.OtV2Base):
    CODE = "EXP1"

    def setUp(self):
        super().setUp()
        self.today = v2.TODAY
        for target in (*v2.TODAY_PATCHES, *EXTRA_TODAY_PATCHES):
            p = mock.patch(target, side_effect=lambda: self.today)
            p.start()
            self.addCleanup(p.stop)
        self.expiry(enabled=True, claim_until_day=8, carry_enabled=False)

    def set_today(self, d):
        self.today = d

    @staticmethod
    def expiry(**fields):
        return base.set_config(**{f"expiry_{k}": v for k, v in fields.items()})

    def credit(self, earned, shifts="1.00", emp=None, source="holiday_work", created=None):
        entry = CompensationLedger.objects.create(
            employee=emp or self.emp, entry_type="credit", shifts=Decimal(shifts), date=earned, source=source
        )
        if created is not None:
            CompensationLedger.objects.filter(pk=entry.pk).update(created_at=created)
        return entry

    def debit(self, day, shifts, created, emp=None, source="redemption"):
        entry = CompensationLedger.objects.create(
            employee=emp or self.emp, entry_type="debit", shifts=Decimal(shifts), date=day, source=source
        )
        CompensationLedger.objects.filter(pk=entry.pk).update(created_at=created)
        return entry

    @staticmethod
    def at(d):
        return timezone.make_aware(datetime.datetime(d.year, d.month, d.day, 10, 0))

    def credits(self):
        return {c.key: c for c in comp_expiry.credits_of(self.emp)}

    def use(self, day, shifts, who=None, reason="Family function"):
        return self.client.post(
            "/api/employee/compensation/use",
            {"date": day.isoformat(), "shifts": shifts, "reason": reason},
            content_type="application/json",
            **(who or self.me),
        )

    def absent(self, day, emp=None):
        """A past day the employee did not work (a day off can be taken from the balance on it)."""
        return AttendanceDayRecord.objects.update_or_create(
            employee=emp or self.emp, date=day, defaults={"status": "absent", "shifts_earned": Decimal("0")}
        )[0]

    def get(self, url, who=None, **params):
        res = self.client.get(url, params, **(who or self.me))
        self.assertEqual(res.status_code, 200, res.content)
        return res.json()


# ── the balance: FIFO, available per day, the nightly expiry ─────────────────


class BalanceTests(ExpiryBase):
    def test_fifo_by_deadline_and_available_per_day(self):
        a = self.credit(D(2026, 10, 20), "0.50", created=self.at(D(2026, 10, 20)))  # claim by 8 Nov, for October
        b = self.credit(D(2026, 11, 20), "1.00", created=self.at(D(2026, 11, 20)))  # claim by 8 Dec, for November
        c = self.credit(D(2026, 11, 30), "1.00", created=self.at(D(2026, 11, 30)))  # the same
        # a use requested 5 Nov for 30 Oct: October's credit, still within its deadline (the 8th) for an October day
        self.debit(D(2026, 10, 30), "0.50", self.at(D(2026, 11, 5)))
        # a use requested 25 Nov for 26 Nov: B and C allow it; the same deadline, B was earned first
        self.debit(D(2026, 11, 26), "0.75", self.at(D(2026, 11, 25)))
        book = self.credits()
        self.assertEqual(
            (book[f"L{a.id}"].used, book[f"L{b.id}"].used, book[f"L{c.id}"].used),
            (Decimal("0.50"), Decimal("0.75"), Decimal("0")),
        )
        self.set_today(D(2026, 12, 1))
        # after the month: a November day can still be asked for (until the 8th), a December day never
        self.assertEqual(comp_expiry.available_for(self.emp, self.today, D(2026, 11, 27)), Decimal("1.25"))
        self.assertEqual(comp_expiry.available_for(self.emp, self.today, D(2026, 12, 2)), Decimal("0"))
        self.set_today(D(2026, 12, 9))
        self.assertEqual(comp_expiry.available_for(self.emp, self.today, D(2026, 11, 27)), Decimal("0"))
        self.set_today(D(2026, 12, 1))
        expiring = comp_expiry.expiring(comp_expiry.credits_of(self.emp), self.today)
        self.assertEqual(
            expiring,
            [
                {
                    "shifts": 1.25,
                    "expiresOn": "2026-12-08",
                    "claimBy": "2026-12-08",
                    "usableFrom": "2026-11-01",
                    "usableUntil": "2026-11-30",
                    "label": f"Claim by 8 Dec ({NOV})",
                    "credits": ["Holiday worked on Fri 20 Nov", "Holiday worked on Mon 30 Nov"],
                }
            ],
        )

    def test_the_nightly_expiry_waits_for_the_deadline_and_takes_the_exact_remainder_once(self):
        b = self.credit(D(2026, 11, 20), "1.00", created=self.at(D(2026, 11, 20)))
        c = self.credit(D(2026, 11, 29), "1.00")
        self.debit(D(2026, 11, 26), "0.25", self.at(D(2026, 11, 25)))
        self.assertEqual(comp_expiry.expire_due(D(2026, 12, 1))["credits"], 0)  # the month is over, the deadline is not
        self.assertEqual(comp_expiry.expire_due(D(2026, 12, 8))["credits"], 0)  # the deadline day itself is still open
        summary = comp_expiry.expire_due(D(2026, 12, 9))
        self.assertEqual((summary["credits"], summary["shifts"], summary["employees"]), (2, 1.75, 1))
        expired = CompensationLedger.objects.get(source="expired", expires_entry=b)
        self.assertEqual((expired.shifts, expired.date), (Decimal("0.75"), D(2026, 12, 8)))
        self.assertIn("not claimed by 8 Dec", expired.note)
        self.assertEqual(CompensationLedger.objects.get(source="expired", expires_entry=c).shifts, Decimal("1.00"))
        self.assertEqual(balance_of(self.emp), Decimal("0"))
        self.assertEqual(comp_expiry.expire_due(D(2026, 12, 9))["credits"], 0)  # idempotent
        entries = self.client.get("/api/compensation/balance", {"employeeId": self.emp.id}, **self.hr).json()["entries"]
        self.assertTrue(any(e["source"] == "expired" and e["sourceLabel"] == "Expired" for e in entries))

    def test_a_pending_use_sent_in_time_survives_and_a_rejection_later_expires(self):
        self.credit(D(2026, 11, 20), "1.00", created=self.at(D(2026, 11, 20)))
        self.set_today(D(2026, 11, 25))
        res = self.use(D(2026, 11, 27), 0.5)
        self.assertEqual(res.status_code, 201, res.content)
        cid = res.json()["id"]
        self.assertEqual(comp_expiry.expire_due(D(2026, 12, 9))["shifts"], 0.5)  # the held half survives
        self.assertEqual(balance_of(self.emp), Decimal("0.50"))
        self.set_today(D(2026, 12, 9))
        res = self.hod_decide(cid, "rejected")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(comp_expiry.expire_due(D(2026, 12, 10))["shifts"], 0.5)
        self.assertEqual(balance_of(self.emp), Decimal("0"))

    def test_a_pending_use_can_be_approved_after_the_deadline(self):
        self.credit(D(2026, 11, 20), "1.00", created=self.at(D(2026, 11, 20)))
        self.set_today(D(2026, 11, 25))
        cid = self.use(D(2026, 11, 27), 1.0).json()["id"]
        comp_expiry.expire_due(D(2026, 12, 9))
        self.set_today(D(2026, 12, 9))
        res = self.hod_decide(cid)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(HolidayWorkClaim.objects.get(pk=cid).status, "approved")
        self.assertEqual(balance_of(self.emp), Decimal("0"))
        self.assertFalse(CompensationLedger.objects.filter(source="expired").exists())

    def test_pending_cancelled_when_it_should_not_survive(self):
        self.expiry(pending_survives=False)
        self.credit(D(2026, 11, 20), "1.00", created=self.at(D(2026, 11, 20)))
        self.set_today(D(2026, 11, 25))
        cid = self.use(D(2026, 11, 27), 0.5).json()["id"]
        self.assertEqual(comp_expiry.expire_due(D(2026, 12, 8))["cancelled"], [])  # before the deadline: kept
        summary = comp_expiry.expire_due(D(2026, 12, 9))
        self.assertEqual(summary["cancelled"], [cid])
        claim = HolidayWorkClaim.objects.get(pk=cid)
        self.assertEqual(claim.status, "rejected")
        self.assertIn("Cancelled automatically", claim.review_comment)
        self.assertEqual(summary["shifts"], 1.0)
        self.assertEqual(balance_of(self.emp), Decimal("0"))

    def test_switched_off_applies_from_and_type_off_never_expire(self):
        self.credit(D(2026, 11, 20), "1.00")
        for fields in ({"enabled": False}, {"applies_from": D(2026, 11, 21)}, {"types": {"balance": False}}):
            with self.subTest(fields=fields):
                self.expiry(enabled=True, applies_from=None, types={})
                self.expiry(**fields)
                self.assertEqual(comp_expiry.expire_due(D(2026, 12, 15))["credits"], 0)
                self.assertEqual(balance_of(self.emp), Decimal("1.00"))
                self.set_today(D(2026, 12, 15))
                self.assertEqual(comp_expiry.available_for(self.emp, self.today, D(2026, 12, 16)), Decimal("1.00"))
                self.set_today(v2.TODAY)

    def test_a_legacy_alternative_day_credit_expires_too(self):
        record = OvertimeRecord.objects.create(
            employee=self.emp,
            date=D(2026, 10, 7),
            shift_end_time=time(17, 30),
            last_punch_out=time(23, 0),
            ot_minutes=330,
            ot_type="legacy",
            status="announced",
        )
        legacy = CompensationLeaveCredit.objects.create(employee=self.emp, source_overtime_record=record)
        self.assertEqual(balance_of(self.emp), Decimal("1.00"))
        self.assertEqual(comp_expiry.expire_due(D(2026, 11, 8))["credits"], 0)  # October's deadline: 8 Nov
        summary = comp_expiry.expire_due(D(2026, 11, 9))
        self.assertEqual(summary["credits"], 1)
        self.assertEqual(CompensationLedger.objects.get(source="expired").expires_leave_credit_id, legacy.id)
        self.assertEqual(balance_of(self.emp), Decimal("0"))
        self.set_today(D(2026, 12, 1))
        res = self.client.post(
            f"/api/compensation/credits/{legacy.id}/redeem",
            {"date": "2026-12-02"},
            content_type="application/json",
            **self.hr,
        )
        self.assertEqual((res.status_code, res.json()["code"]), (400, "expired"))

    def test_birthday_compensation_is_untouched(self):
        use = BirthdayCompensationUse.objects.create(
            employee=self.emp,
            birthday=D(2026, 10, 5),
            use_date=D(2026, 10, 9),
            portion="full",
            days=Decimal("1.00"),
            status="pending",
            raised_by_role="employee",
        )
        comp_expiry.expire_due(D(2026, 12, 9))
        use.refresh_from_db()
        self.assertEqual(use.status, "pending")
        self.assertNotIn("birthday", win.KINDS)


# ── every path obeys the deadline and the usable days ───────────────────────


class UseOfTheBalanceTests(ExpiryBase):
    def hr_use(self, day, shifts=0.5):
        return self.client.post(
            "/api/compensation/use",
            {"employeeId": self.emp.id, "date": day.isoformat(), "shifts": shifts, "reason": "x"},
            content_type="application/json",
            **self.hr,
        )

    def test_the_day_off_must_be_a_day_of_the_earned_month(self):
        self.credit(D(2026, 11, 20), "1.00")
        self.set_today(D(2026, 11, 25))
        res = self.hr_use(D(2026, 12, 3))
        self.assertEqual((res.status_code, res.json()["code"]), (400, "day_outside_window"))
        self.assertIn("from 1 Nov to 30 Nov", res.json()["error"])
        self.assertEqual(self.hr_use(D(2026, 11, 27)).status_code, 201)
        # the used day out of the earned month is allowed when the setting says so
        self.expiry(use_day_in_window=False)
        res = self.hr_use(D(2026, 12, 3))
        self.assertEqual(res.status_code, 201, res.content)

    def test_after_the_month_a_day_of_it_can_be_asked_for_until_the_deadline(self):
        self.credit(D(2026, 11, 20), "1.00")
        self.absent(D(2026, 11, 27))
        self.set_today(D(2026, 12, 5))
        res = self.hr_use(D(2026, 11, 27))
        self.assertEqual(res.status_code, 201, res.content)
        res = self.hr_use(D(2026, 12, 7))  # a December day: never
        self.assertEqual((res.status_code, res.json()["code"]), (400, "day_outside_window"))
        self.absent(D(2026, 11, 26))
        self.set_today(D(2026, 12, 9))
        res = self.hr_use(D(2026, 11, 26))
        self.assertEqual((res.status_code, res.json()["code"]), (400, "expired"))

    def test_the_employee_may_ask_for_last_months_day_until_the_deadline(self):
        # the request window's grace is the 1st-5th; the claim deadline (the 8th) replaces it for a use of the balance
        self.credit(D(2026, 11, 20), "1.00")
        self.absent(D(2026, 11, 27))
        self.set_today(D(2026, 12, 7))
        res = self.use(D(2026, 11, 27), 0.5)
        self.assertEqual(res.status_code, 201, res.content)
        self.set_today(D(2026, 12, 9))
        res = self.use(D(2026, 11, 26), 0.5)
        self.assertEqual((res.status_code, res.json()["code"]), (400, "request_window_closed"))
        # with the rule off for the balance the request window decides, as before
        self.expiry(types={"otAllowance": True, "otShift": True, "holidayWork": True, "balance": False})
        self.set_today(D(2026, 12, 7))
        res = self.use(D(2026, 11, 26), 0.5)
        self.assertEqual((res.status_code, res.json()["code"]), (400, "request_window_closed"))

    def test_hr_redeem_now_obeys_the_usable_days(self):
        self.credit(D(2026, 11, 20), "1.00")
        self.set_today(D(2026, 11, 25))
        res = self.client.post(
            "/api/compensation/balance/redeem",
            {"employeeId": self.emp.id, "date": "2026-12-03", "shifts": 0.5},
            content_type="application/json",
            **self.hr,
        )
        self.assertEqual((res.status_code, res.json()["code"]), (400, "day_outside_window"))
        res = self.client.post(
            "/api/compensation/balance/redeem",
            {"employeeId": self.emp.id, "date": "2026-11-27", "shifts": 0.5},
            content_type="application/json",
            **self.hr,
        )
        self.assertEqual(res.status_code, 201, res.content)

    def test_the_employee_page_and_hr_show_the_next_deadlines(self):
        self.credit(D(2026, 10, 20), "0.25")
        self.credit(D(2026, 11, 20), "0.50")
        self.credit(D(2026, 11, 29), "1.00")
        self.set_today(D(2026, 11, 5))
        body = self.get("/api/employee/compensation")
        self.assertEqual(
            [(e["expiresOn"], e["shifts"], e["label"]) for e in body["balanceExpiring"]],
            [
                ("2026-11-08", 0.25, "Claim by 8 Nov (for an October day)"),
                ("2026-12-08", 1.5, f"Claim by 8 Dec ({NOV})"),
            ],
        )
        hr = self.client.get("/api/compensation/balance", {"employeeId": self.emp.id}, **self.hr).json()
        self.assertEqual(hr["expiring"][0]["claimBy"], "2026-11-08")
        credit = next(c for c in hr["credits"] if c["earnedOn"] == "2026-11-20")
        self.assertEqual(
            {k: credit[k] for k in ("expiresOn", "claimBy", "usableFrom", "usableUntil", "expiryLabel")},
            {
                "expiresOn": "2026-12-08",
                "claimBy": "2026-12-08",
                "usableFrom": "2026-11-01",
                "usableUntil": "2026-11-30",
                "expiryLabel": f"Claim by 8 Dec ({NOV})",
            },
        )


class OtItemTests(ExpiryBase):
    def ot(self, **params):
        return self.get("/api/employee/compensation/ot", **params)

    def test_items_stay_claimable_until_the_deadline_then_expire_by_computation(self):
        old = self.allowance(v2.MON16)
        late = self.allowance(D(2026, 11, 30))
        ot = self.shift_ot(v2.MON23)
        self.set_today(D(2026, 12, 1))
        t1 = {i["recordId"]: i for i in self.ot()["allowance"]["items"]}
        self.assertEqual(t1[old.id]["status"], "available")
        self.assertEqual(
            {k: t1[old.id][k] for k in ("expiresOn", "claimBy", "usableFrom", "usableUntil", "expiryLabel")},
            {
                "expiresOn": "2026-12-08",
                "claimBy": "2026-12-08",
                "usableFrom": "2026-11-01",
                "usableUntil": "2026-11-30",
                "expiryLabel": f"Claim by 8 Dec ({NOV})",
            },
        )
        self.assertEqual(t1[old.id]["earnedMonth"], "2026-11")
        self.assertTrue(t1[late.id]["canClaim"])
        self.set_today(D(2026, 12, 9))
        body = self.ot(month="2026-11")
        t1 = {i["recordId"]: i for i in body["allowance"]["items"]}
        self.assertEqual((t1[old.id]["status"], t1[old.id]["expiresOn"]), ("expired", "2026-12-08"))
        self.assertEqual(t1[old.id]["statusLabel"], "Expired on Tue 8 Dec")
        self.assertFalse(t1[old.id]["canClaim"])
        self.assertEqual(body["allowance"]["expired"], 2)
        t2 = {i["recordId"]: i for i in body["shift"]["items"]}
        self.assertEqual(t2[ot.id]["status"], "expired")
        res = self.post_claim(f"allowance:{old.id}", D(2026, 11, 27))
        self.assertEqual((res.status_code, res.json()["code"]), (400, "expired"))
        res = self.assign(f"overtime:{ot.id}", D(2026, 11, 27))
        self.assertEqual((res.status_code, res.json()["code"]), (400, "expired"))

    def test_the_calendar_offers_only_the_earned_month_and_a_claim_after_it_is_taken(self):
        late = self.allowance(D(2026, 11, 30))
        self.arrive(D(2026, 11, 27), time(8, 55))  # 15 min late: the 30 min allowance covers it
        self.set_today(D(2026, 12, 1))
        res = self.calendar(f"allowance:{late.id}")  # no month: the earned month (December is not usable)
        self.assertEqual(res.status_code, 200, res.content)
        body = res.json()
        self.assertEqual(body["month"]["key"], "2026-11")
        self.assertEqual((body["window"]["from"], body["window"]["to"]), ("2026-11-01", "2026-11-30"))
        self.assertEqual((body["month"]["prev"], body["month"]["next"]), (None, None))
        self.assertEqual((body["source"]["expiresOn"], body["source"]["claimBy"]), ("2026-12-08", "2026-12-08"))
        self.assertEqual((body["source"]["usableFrom"], body["source"]["usableUntil"]), ("2026-11-01", "2026-11-30"))
        self.assertEqual(body["source"]["expiryLabel"], f"Claim by 8 Dec ({NOV})")
        self.assertTrue(self.days(res)["2026-11-27"]["selectable"])
        self.assertEqual(self.calendar(f"allowance:{late.id}", "2026-12").status_code, 400)
        res = self.post_claim(f"allowance:{late.id}", D(2026, 12, 2))
        self.assertEqual((res.status_code, res.json()["code"]), (400, "day_outside_window"))
        res = self.post_claim(f"allowance:{late.id}", D(2026, 11, 27))  # after the month, for a day of it
        self.assertEqual(res.status_code, 201, res.content)

    def test_a_claim_sent_in_time_is_approved_after_the_deadline(self):
        self.worked(v2.MON16, time(18, 45))
        record = self.allowance(v2.MON16)
        self.arrive(v2.MON23, time(8, 55))
        cid = self.post_claim(f"allowance:{record.id}", v2.MON23).json()["claim"]["id"]
        self.set_today(D(2026, 12, 9))
        res = self.hod_decide(cid)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(HolidayWorkClaim.objects.get(pk=cid).status, "approved")

    def test_per_type_off_lifts_the_rule_for_that_type_only(self):
        old = self.allowance(v2.MON16)
        ot = self.shift_ot(v2.MON23)
        self.expiry(types={"otAllowance": False, "otShift": True, "holidayWork": True, "balance": True})
        self.set_today(D(2026, 12, 9))
        # no deadline for it: still open, so the default view keeps it after November's deadline
        t1 = {i["recordId"]: i for i in self.ot()["allowance"]["items"]}
        self.assertEqual(
            (t1[old.id]["status"], t1[old.id]["expiresOn"], t1[old.id]["usableUntil"]), ("available", None, None)
        )
        t2 = {i["recordId"]: i for i in self.ot(month="2026-11")["shift"]["items"]}
        self.assertEqual(t2[ot.id]["status"], "expired")
        self.assertEqual(self.post_claim(f"allowance:{old.id}", D(2026, 12, 10)).status_code, 201)

    def test_the_type1_list_row_carries_the_deadline(self):
        from . import compensation_views

        old = self.allowance(v2.MON16)
        records = list(OvertimeRecord.objects.filter(pk=old.pk).select_related("employee"))
        for today, status in ((D(2026, 12, 8), "available"), (D(2026, 12, 9), "expired")):
            self.set_today(today)
            info = compensation_views._ot_claim_info(records, CompensationConfig.get(), self.today)
            row = compensation_views._ot_dict(records[0], None, {}, info.get(old.pk))
            self.assertEqual(
                (row["claimStatus"], row["expiresOn"], row["claimBy"], row["usableUntil"]),
                (status, "2026-12-08", "2026-12-08", "2026-11-30"),
            )
            self.assertEqual(row["expiryLabel"], f"Claim by 8 Dec ({NOV})")
        self.assertFalse(row["canAssign"])


class HolidayWorkTests(ExpiryBase):
    def claim_sunday(self):
        return self.client.post(
            "/api/employee/compensation/claims",
            {"kind": "holiday_work", "date": "2026-11-22", "reason": "Shipment"},
            content_type="application/json",
            **self.me,
        )

    def test_a_sunday_can_be_claimed_until_the_deadline_and_not_after(self):
        # the employee's own holiday-work claim through the old dialog: the rule of a day before off_day_claims_from
        # (2026-12-02; from 1 Oct 2026 it is a Type 2 item for the system's value: tests_off_day_work)
        base.set_config(holiday_work_enabled=True, off_day_claims_from=D(2099, 1, 1))
        self.punch(v2.SUN22, time(9, 0), time(17, 0))
        self.set_today(D(2026, 12, 9))
        res = self.claim_sunday()
        self.assertEqual((res.status_code, res.json()["code"]), (400, "expired"))
        eligible = self.client.get("/api/compensation/holiday-work/eligible", {"date": "2026-11-22"}, **self.hr).json()
        self.assertEqual((eligible["expiresOn"], eligible["claimBy"]), ("2026-12-08", "2026-12-08"))
        self.assertEqual((eligible["usableFrom"], eligible["usableUntil"]), ("2026-11-01", "2026-11-30"))
        self.assertFalse(eligible["claimable"])
        month = self.client.get("/api/compensation/holiday-work/month", {"month": 11, "year": 2026}, **self.hr).json()
        row = next(d for d in month["days"] if d["date"] == "2026-11-22")
        self.assertEqual((row["claimBy"], row["expiryLabel"]), ("2026-12-08", f"Claim by 8 Dec ({NOV})"))
        self.set_today(D(2026, 12, 5))  # after the month, before the deadline
        res = self.claim_sunday()
        self.assertEqual(res.status_code, 201, res.content)

    def test_the_type_switched_off_has_no_deadline(self):
        # the employee's own holiday-work claim through the old dialog: the rule of a day before off_day_claims_from
        # (2026-12-02; from 1 Oct 2026 it is a Type 2 item for the system's value: tests_off_day_work)
        base.set_config(holiday_work_enabled=True, off_day_claims_from=D(2099, 1, 1))
        self.punch(v2.SUN22, time(9, 0), time(17, 0))
        self.expiry(types={"otAllowance": True, "otShift": True, "holidayWork": False, "balance": True})
        self.set_today(D(2026, 12, 9))
        self.assertEqual(self.claim_sunday().status_code, 201)


# ── the month filter of the employee's lists ─────────────────────────────────


class MonthFilterTests(ExpiryBase):
    def view_keys(self, view):
        self.assertEqual(set(view), {"month", "label", "isDefault", "previous", "months"})

    def test_the_ot_list(self):
        nov = self.allowance(v2.MON16)
        dec = self.allowance(D(2026, 12, 3))
        self.allowance(v2.MON_OCT19)  # automatic (before the cut): October's history
        self.set_today(D(2026, 12, 5))
        body = self.get("/api/employee/compensation/ot")
        self.view_keys(body["view"])
        self.assertEqual({i["recordId"] for i in body["allowance"]["items"]}, {nov.id, dec.id})
        self.assertEqual(
            {k: body["view"][k] for k in ("month", "label", "isDefault", "previous")},
            {
                "month": "2026-12",
                "label": "December 2026",
                "isDefault": True,
                "previous": {"month": "2026-11", "label": "November 2026", "claimBy": "2026-12-08", "count": 1},
            },
        )
        self.assertEqual(
            body["view"]["months"],
            [
                {"key": "2026-12", "label": "December 2026", "count": 1},
                {"key": "2026-11", "label": "November 2026", "count": 1},
                {"key": "2026-10", "label": "October 2026", "count": 1},
            ],
        )
        self.assertEqual(body["allowance"]["available"], 2)
        # after November's deadline: this month only
        self.set_today(D(2026, 12, 9))
        body = self.get("/api/employee/compensation/ot")
        self.assertEqual({i["recordId"] for i in body["allowance"]["items"]}, {dec.id})
        self.assertIsNone(body["view"]["previous"])
        # a month: its items, every status
        body = self.get("/api/employee/compensation/ot", month="2026-11")
        self.assertEqual([(i["recordId"], i["status"]) for i in body["allowance"]["items"]], [(nov.id, "expired")])
        self.assertEqual(
            (body["view"]["month"], body["view"]["isDefault"], body["view"]["previous"]), ("2026-11", False, None)
        )
        self.assertEqual(
            [i["status"] for i in self.get("/api/employee/compensation/ot", month="2026-10")["allowance"]["items"]],
            ["auto"],
        )
        for bad in ("2026-13", "Nov", "2026-1", "2026-11-05"):
            with self.subTest(month=bad):
                res = self.client.get("/api/employee/compensation/ot", {"month": bad}, **self.me)
                self.assertEqual((res.status_code, res.json()["code"]), (400, "invalid"))

    def test_a_waiting_claim_of_last_month_is_followed_until_the_deadline(self):
        record = self.allowance(v2.MON16)
        self.claim(record, v2.MON23, status="pending")
        self.set_today(D(2026, 12, 4))
        body = self.get("/api/employee/compensation/ot")
        self.assertEqual([i["status"] for i in body["allowance"]["items"]], ["pending"])
        self.assertEqual(body["view"]["previous"]["count"], 1)
        self.set_today(D(2026, 12, 9))
        self.assertEqual(self.get("/api/employee/compensation/ot")["allowance"]["items"], [])
        self.assertEqual(
            [i["status"] for i in self.get("/api/employee/compensation/ot", month="2026-11")["allowance"]["items"]],
            ["pending"],
        )

    def test_the_compensation_page(self):
        # the employee's own holiday-work claim through the old dialog: the rule of a day before off_day_claims_from
        # (2026-12-02; from 1 Oct 2026 it is a Type 2 item for the system's value: tests_off_day_work)
        base.set_config(holiday_work_enabled=True, off_day_claims_from=D(2099, 1, 1))
        ot = self.shift_ot(v2.MON23)
        self.punch(v2.SUN22, time(9, 0), time(17, 0))
        self.set_today(D(2026, 12, 5))
        body = self.get("/api/employee/compensation")
        self.view_keys(body["view"])
        items = {i["key"]: i for i in body["items"]}
        # a Type 2 value under the chosen-date rules: claimed under Claims > OT shift (Type 2), never here (2026-12-02)
        ot_item = items[f"ot-{ot.id}"]
        self.assertEqual(
            (ot_item["status"], ot_item["claimable"], ot_item["claimIn"], ot_item["earnedMonth"]),
            ("available", False, "ot_shift", "2026-11"),
        )
        sunday = items["hwd-2026-11-22"]
        self.assertEqual((sunday["status"], sunday["claimable"], sunday["earnedMonth"]), ("claimable", True, "2026-11"))
        self.assertEqual(
            {k: sunday[k] for k in ("expiresOn", "claimBy", "usableFrom", "usableUntil", "expiryLabel")},
            {
                "expiresOn": "2026-12-08",
                "claimBy": "2026-12-08",
                "usableFrom": "2026-11-01",
                "usableUntil": "2026-11-30",
                "expiryLabel": f"Claim by 8 Dec ({NOV})",
            },
        )
        self.assertEqual(body["view"]["previous"]["claimBy"], "2026-12-08")
        self.assertGreaterEqual(body["view"]["previous"]["count"], 2)
        # after the deadline: gone from the default view, expired in November's history
        self.set_today(D(2026, 12, 9))
        body = self.get("/api/employee/compensation")
        self.assertFalse(any(i["earnedMonth"] == "2026-11" for i in body["items"]))
        self.assertIsNone(body["view"]["previous"])
        items = {i["key"]: i for i in self.get("/api/employee/compensation", month="2026-11")["items"]}
        self.assertEqual(
            (items[f"ot-{ot.id}"]["status"], items[f"ot-{ot.id}"]["statusLabel"]), ("expired", "Expired on 8 Dec")
        )
        self.assertEqual((items["hwd-2026-11-22"]["status"], items["hwd-2026-11-22"]["claimable"]), ("expired", False))
        res = self.client.get("/api/employee/compensation", {"month": "11-2026"}, **self.me)
        self.assertEqual((res.status_code, res.json()["code"]), (400, "invalid"))

    def test_an_expired_part_of_the_balance_is_not_a_day_taken(self):
        self.credit(D(2026, 11, 20), "1.00")
        comp_expiry.expire_due(D(2026, 12, 9))
        self.set_today(D(2026, 12, 9))
        items = [i for i in self.get("/api/employee/compensation")["items"] if i["kind"] == "redemption"]
        self.assertEqual([(i["status"], i["title"]) for i in items], [("expired", "Compensation expired: 1.00 shift")])
        self.assertIn("not claimed by 8 Dec", items[0]["detail"])

    def test_the_claims_list(self):
        # the employee's own holiday-work claim through the old dialog: the rule of a day before off_day_claims_from
        # (2026-12-02; from 1 Oct 2026 it is a Type 2 item for the system's value: tests_off_day_work)
        base.set_config(holiday_work_enabled=True, off_day_claims_from=D(2099, 1, 1))
        self.punch(v2.SUN22, time(9, 0), time(17, 0))
        res = self.client.post(
            "/api/employee/compensation/claims",
            {"kind": "holiday_work", "date": "2026-11-22", "reason": "Shipment"},
            content_type="application/json",
            **self.me,
        )
        self.assertEqual(res.status_code, 201, res.content)
        HolidayWorkClaim.objects.create(
            employee=self.emp, work_date=D(2026, 10, 18), shifts=Decimal("1.00"), status="approved", approval_trail=[]
        )
        self.set_today(D(2026, 12, 5))
        body = self.get("/api/employee/compensation/claims")
        self.view_keys(body["view"])
        self.assertEqual([(i["workDate"], i["earnedMonth"]) for i in body["items"]], [("2026-11-22", "2026-11")])
        self.assertEqual(body["view"]["previous"]["count"], 1)
        self.assertEqual(
            {m["key"]: m["count"] for m in body["view"]["months"]}, {"2026-12": 0, "2026-11": 1, "2026-10": 1}
        )
        self.set_today(D(2026, 12, 9))
        self.assertEqual(self.get("/api/employee/compensation/claims")["items"], [])
        self.assertEqual(len(self.get("/api/employee/compensation/claims", month="2026-11")["items"]), 1)
        october = self.get("/api/employee/compensation/claims", month="2026-10")["items"]
        self.assertEqual([(i["status"], i["earnedMonth"]) for i in october], [("approved", "2026-10")])
        res = self.client.get("/api/employee/compensation/claims", {"month": "x"}, **self.me)
        self.assertEqual((res.status_code, res.json()["code"]), (400, "invalid"))

    def test_a_production_employee_gets_an_empty_view(self):
        who = base.bearer({"role": "employee", "employeeId": self.prod.id})
        for url in ("/api/employee/compensation", "/api/employee/compensation/ot", "/api/employee/compensation/claims"):
            with self.subTest(url=url):
                view = self.get(url, who=who)["view"]
                self.view_keys(view)
                self.assertEqual((view["previous"], view["months"][0]["count"]), (None, 0))
