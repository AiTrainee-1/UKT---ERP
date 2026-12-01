"""No automatic compensation from 1 Oct 2026 (owner decision 2026-12-01; compensation_rules.AUTO_COMPENSATION_END).

  * the automatic next-day Type 1 allowance never applies to an arrival on/after 1 Oct 2026, whatever the Settings dates
    (an early allowance effective-from, a late ot_claims_from, a late claims_from), and still does before it;
  * an approved legacy ot_allowance claim (no use_date) still gives an October day its allowance, and so does one placed
    on the day;
  * the old birthday rule (paid whatever the punches) never covers a birthday on/after 1 Oct 2026; a birthday nobody
    punched on is still paid birthday leave;
  * the clean-up (auto_compensation_cleanup): the targets keep approved-claim days, manual days and every day before
    1 Oct 2026; running it works the targets out again (Late again) and a second run does nothing;
  * migration 0210 moves CompensationConfig.ot_claims_from to 1 Oct 2026 when it is later, idempotently.

Fixtures: tests_compensation_engine.CompBase (08:30-17:30 shift, on time until 08:40; 60 extra minutes earn a 30 min
allowance). Today is pinned to 1 Dec 2026.
"""

import importlib
from datetime import date, time
from decimal import Decimal
from unittest import mock

from django.apps import apps as django_apps

from . import auto_compensation_cleanup as cleanup
from . import compensation_engine as comp
from . import compensation_rules as rules
from .models import AttendanceDayRecord, CompensationConfig, Employee, HolidayWorkClaim, OvertimeRecord, PayrollSettings
from .tests_compensation_engine import OLD_RULES_UNTIL, CompBase, set_config

TODAY = date(2026, 12, 1)
TUE_SEP29 = date(2026, 9, 29)
WED_SEP30 = date(2026, 9, 30)
THU_OCT1 = date(2026, 10, 1)
MON_OCT5 = date(2026, 10, 5)
TUE_OCT6 = date(2026, 10, 6)
WED_OCT7 = date(2026, 10, 7)
WED_SEP23 = date(2026, 9, 23)

# every Settings date set to bring the automatic rules back for October, if it could
EARLY = date(2026, 1, 1)
LATE = date(2027, 6, 1)


class _Base(CompBase):
    CODE = "NAC1"

    def setUp(self):
        super().setUp()
        for target in ("api.clock.ist_today", "api.attendance_final.ist_today"):
            patch = mock.patch(target, return_value=TODAY)
            patch.start()
            self.addCleanup(patch.stop)

    def arrival(self, ot_day, day, first=time(9, 5), emp=None):
        """60 minutes of OT on `ot_day` (a 30 min allowance), then `day` arriving at `first`; returns `day` computed."""
        self.worked(ot_day, time(18, 30), emp=emp)
        self.worked(day, time(17, 40), first=first, emp=emp)
        self.rec(ot_day, emp=emp)
        return self.rec(day, emp=emp)

    def allowance_record(self, d, minutes=30, emp=None):
        return OvertimeRecord.objects.create(
            employee=emp or self.emp,
            date=d,
            shift_end_time=time(17, 30),
            last_punch_out=time(18, 30),
            ot_minutes=60,
            ot_type=OvertimeRecord.OT_TYPE_ALLOWANCE,
            status=OvertimeRecord.STATUS_AUTO,
            allowance_minutes=minutes,
        )

    def approved_claim(self, record, use_date=None):
        return HolidayWorkClaim.objects.create(
            employee=record.employee,
            kind=HolidayWorkClaim.KIND_OT_ALLOWANCE,
            work_date=record.date,
            overtime_record=record,
            shifts=Decimal("0"),
            minutes=record.allowance_minutes,
            use_date=use_date,
            status=HolidayWorkClaim.STATUS_APPROVED,
            raised_by_role="employee",
            approval_trail=[],
        )

    def stored_automatically(self, ot_day, day, first=time(9, 5), emp=None):
        """`day` stored the way the engine stored it BEFORE this change (the automatic rule still on for October)."""
        with mock.patch("api.compensation_rules.automatic_compensation_on", return_value=True):
            rec = self.arrival(ot_day, day, first=first, emp=emp)
        self.assertEqual(rec.compensation_kind, "ot_allowance")
        self.assertIn(cleanup.ALLOWANCE_NOTE, rec.compensation_note)
        return rec


class ConstantTests(_Base):
    def test_the_end_is_1_oct_2026_and_a_code_constant(self):
        self.assertEqual(rules.AUTO_COMPENSATION_END, date(2026, 10, 1))
        self.assertIs(comp.AUTO_COMPENSATION_END, rules.AUTO_COMPENSATION_END)
        self.assertTrue(rules.automatic_compensation_on(WED_SEP30))
        self.assertFalse(rules.automatic_compensation_on(THU_OCT1))
        self.assertFalse(rules.automatic_compensation_on(date(2031, 1, 1)))


class AllowanceTests(_Base):
    CODE = "NAC2"

    def setUp(self):
        super().setUp()
        self.on(
            allowance_enabled=True, allowance_effective_from=EARLY, ot_claims_from=LATE, claims_from=OLD_RULES_UNTIL
        )

    def test_still_automatic_before_1_oct(self):
        r = self.arrival(TUE_SEP29, WED_SEP30)
        self.assertFalse(r.is_late)
        self.assertEqual((r.compensation_kind, r.compensation_minutes), ("ot_allowance", 25))
        self.assertIn("late-in allowance earned from 1 hour of extra work on 29 Sep", r.compensation_note)

    def test_never_automatic_from_1_oct_whatever_the_settings_say(self):
        # allowance effective-from early, ot_claims_from and claims_from far ahead: all of them asking for the old rule
        for ot_day, day in ((WED_SEP30, THU_OCT1), (MON_OCT5, TUE_OCT6)):
            with self.subTest(day=day):
                r = self.arrival(ot_day, day)
                self.assertTrue(r.is_late)
                self.assertEqual(r.arrival_zone, "late")
                self.assertEqual((r.compensation_kind, r.compensation_minutes, r.compensation_note), ("", 0, ""))

    def test_the_engine_gives_no_grant_from_1_oct(self):
        self.arrival(MON_OCT5, TUE_OCT6)
        ctx = comp.build_context(PayrollSettings.get(), TUE_OCT6, TUE_OCT6, employee_ids=[self.emp.pk])
        self.assertTrue(ctx.allowance_on)
        self.assertIsNone(comp.allowance_for_arrival(self.emp, TUE_OCT6, ctx, PayrollSettings.get()))
        ctx = comp.build_context(PayrollSettings.get(), WED_SEP30, WED_SEP30, employee_ids=[self.emp.pk])
        self.worked(TUE_SEP29, time(18, 30))
        self.rec(TUE_SEP29)
        grant = comp.allowance_for_arrival(self.emp, WED_SEP30, ctx, PayrollSettings.get())
        self.assertEqual((grant.minutes, grant.source_date, grant.placed), (30, TUE_SEP29, False))

    def test_an_approved_legacy_claim_still_gives_an_october_day_its_allowance(self):
        self.approved_claim(self.allowance_record(MON_OCT5))
        r = self.arrival(MON_OCT5, TUE_OCT6)
        self.assertFalse(r.is_late)
        self.assertEqual((r.compensation_kind, r.compensation_minutes), ("ot_allowance", 25))
        self.assertIn("30 min late-in allowance earned from", r.compensation_note)

    def test_an_approved_legacy_claim_counts_with_the_claim_dates_anywhere(self):
        # claims_from before the OT day (the claim workflow's own path) and after it (the AUTO_COMPENSATION_END path)
        self.approved_claim(self.allowance_record(MON_OCT5))
        for claims_from in (date(2026, 9, 1), OLD_RULES_UNTIL):
            with self.subTest(claims_from=claims_from):
                set_config(claims_from=claims_from)
                r = self.arrival(MON_OCT5, TUE_OCT6)
                self.assertFalse(r.is_late)
                self.assertEqual(r.compensation_kind, "ot_allowance")

    def test_a_pending_or_rejected_claim_gives_nothing(self):
        claim = self.approved_claim(self.allowance_record(MON_OCT5))
        for status in (HolidayWorkClaim.STATUS_PENDING, HolidayWorkClaim.STATUS_REJECTED):
            with self.subTest(status=status):
                HolidayWorkClaim.objects.filter(pk=claim.pk).update(status=status)
                self.assertTrue(self.arrival(MON_OCT5, TUE_OCT6).is_late)

    def test_an_allowance_placed_on_an_october_day_still_applies(self):
        set_config(ot_claims_from=THU_OCT1)
        self.approved_claim(self.allowance_record(MON_OCT5), use_date=WED_OCT7)
        self.worked(MON_OCT5, time(18, 30))
        self.worked(WED_OCT7, time(17, 40), first=time(9, 5))
        r = self.rec(WED_OCT7)
        self.assertFalse(r.is_late)
        self.assertEqual(r.compensation_kind, "ot_allowance")
        self.assertIn("placed on this day", r.compensation_note)

    def test_the_whole_month_computed_together_agrees(self):
        self.worked(TUE_SEP29, time(18, 30))
        self.worked(WED_SEP30, time(18, 30), first=time(9, 5))
        self.worked(THU_OCT1, time(17, 40), first=time(9, 5))
        sep = self.month(year=2026, month=9)
        octo = self.month(year=2026, month=10)
        self.assertEqual(sep[WED_SEP30].compensation_kind, "ot_allowance")
        self.assertFalse(sep[WED_SEP30].is_late)
        self.assertTrue(octo[THU_OCT1].is_late)
        self.assertEqual(octo[THU_OCT1].compensation_minutes, 0)


class BirthdayTests(_Base):
    CODE = "NAC3"

    def setUp(self):
        super().setUp()
        self.on(
            birthday_enabled=True, birthday_effective_from=EARLY, claims_from=OLD_RULES_UNTIL, birthday_claims_from=LATE
        )

    def born_on(self, d):
        self.emp.date_of_birth = d.replace(year=1990)
        self.emp.save()

    def test_the_old_rule_still_covers_a_birthday_before_1_oct(self):
        self.born_on(WED_SEP23)
        ctx = comp.build_context(PayrollSettings.get(), WED_SEP23, WED_SEP23, employee_ids=[self.emp.pk])
        self.assertEqual(comp.birthday_rule(self.emp, WED_SEP23, ctx), comp.BIRTHDAY_RULE_OLD)
        self.worked(WED_SEP23, time(17, 40), first=time(9, 30))
        r = self.rec(WED_SEP23)
        self.assertEqual((r.status, r.shifts_earned, r.is_late), ("present", Decimal("1.00"), False))
        self.assertIn(cleanup.BIRTHDAY_OLD_NOTE, r.compensation_note)

    def test_never_the_old_rule_from_1_oct_whatever_the_dates(self):
        self.born_on(WED_OCT7)
        config = CompensationConfig.get()
        self.assertTrue(config.birthday_claims_apply_on(WED_OCT7))
        self.assertFalse(config.claims_apply_on(WED_OCT7))
        ctx = comp.build_context(PayrollSettings.get(), WED_OCT7, WED_OCT7, employee_ids=[self.emp.pk])
        self.assertEqual(comp.birthday_rule(self.emp, WED_OCT7, ctx), comp.BIRTHDAY_RULE_NEW)
        self.assertFalse(comp.birthday_applies(self.emp, WED_OCT7, ctx))
        # worked late on the birthday: judged from the punches, nothing paid automatically
        self.worked(WED_OCT7, time(17, 40), first=time(9, 30))
        r = self.rec(WED_OCT7)
        self.assertTrue(r.is_late)
        self.assertNotIn("Birthday", r.compensation_note)

    def test_a_birthday_nobody_punched_on_is_still_paid_birthday_leave(self):
        self.born_on(WED_OCT7)
        r = self.rec(WED_OCT7)
        self.assertEqual((r.status, r.shifts_earned, r.compensation_kind), ("present", Decimal("1.00"), "birthday"))
        self.assertIn("Birthday leave: a paid day off", r.compensation_note)

    def test_the_outcome_screens_never_say_old_rule_from_1_oct(self):
        from . import compensation_effects as effects

        self.born_on(WED_OCT7)
        self.worked(WED_OCT7, time(17, 40))
        self.rec(WED_OCT7)
        outcome = effects.birthday_outcomes([(self.emp, WED_OCT7)], today=TODAY)[(self.emp.pk, WED_OCT7)]
        self.assertNotEqual(outcome["outcome"], effects.BIRTHDAY_OLD_RULE)


class CleanupTests(_Base):
    CODE = "NAC4"

    def setUp(self):
        super().setUp()
        # production before this change: ot_claims_from 1 Nov, so October arrivals had been stored automatically
        self.on(
            allowance_enabled=True, allowance_effective_from=EARLY, ot_claims_from=date(2026, 11, 1), claims_from=LATE
        )
        self.other = self.new_staff("NAC5")

    def targets(self):
        return cleanup.find_targets(AttendanceDayRecord, HolidayWorkClaim)

    def test_the_targets_are_only_october_automatic_days(self):
        self.stored_automatically(TUE_SEP29, WED_SEP30)  # history: kept
        auto = self.stored_automatically(MON_OCT5, TUE_OCT6)
        # an October allowance day an approved legacy claim gave (stored with the same note): kept
        claimed = self.stored_automatically(MON_OCT5, TUE_OCT6, emp=self.other)
        self.approved_claim(self.allowance_record(MON_OCT5, emp=self.other))
        t = self.targets()
        self.assertEqual(t.allowance, [(self.emp.pk, TUE_OCT6)])
        self.assertEqual(t.kept_claim, [(claimed.employee_id, TUE_OCT6)])
        self.assertEqual((t.birthday, t.manual), ([], 0))
        self.assertEqual(t.days, [(auto.employee_id, TUE_OCT6)])

    def test_a_day_placed_by_a_claim_or_set_by_hand_is_not_a_target(self):
        rec = self.stored_automatically(MON_OCT5, TUE_OCT6)
        self.approved_claim(self.allowance_record(date(2026, 10, 2)), use_date=TUE_OCT6)
        t = self.targets()
        self.assertEqual((t.allowance, t.kept_claim), ([], [(rec.employee_id, TUE_OCT6)]))
        HolidayWorkClaim.objects.all().delete()
        AttendanceDayRecord.objects.filter(pk=rec.pk).update(source="manual")
        t = self.targets()
        self.assertEqual((t.allowance, t.manual), ([], 1))

    def test_an_old_rule_birthday_from_1_oct_is_a_target(self):
        AttendanceDayRecord.objects.create(
            employee=self.emp,
            date=WED_OCT7,
            status="present",
            shifts_earned=Decimal("1.00"),
            compensation_kind="birthday",
            compensation_note=cleanup.BIRTHDAY_OLD_NOTE
            + ", so no late, early-out, permission or half-day detection applies",
        )
        AttendanceDayRecord.objects.create(
            employee=self.emp,
            date=WED_SEP23,
            status="present",
            shifts_earned=Decimal("1.00"),
            compensation_kind="birthday",
            compensation_note=cleanup.BIRTHDAY_OLD_NOTE,
        )
        self.assertEqual(self.targets().birthday, [(self.emp.pk, WED_OCT7)])

    def test_the_ot_day_is_read_from_the_note(self):
        note = "OT allowance: ...; covered by the 30 min late-in allowance earned from 1 hour of extra work on 31 Dec"
        self.assertEqual(cleanup.ot_day_of(note, date(2027, 1, 2)), date(2026, 12, 31))
        self.assertEqual(cleanup.ot_day_of(note.replace("31 Dec", "05 Oct"), TUE_OCT6), MON_OCT5)
        self.assertIsNone(cleanup.ot_day_of("Company-announced late-in", TUE_OCT6))

    def test_run_works_the_targets_out_again_and_a_second_run_does_nothing(self):
        sep = self.stored_automatically(TUE_SEP29, WED_SEP30)
        self.stored_automatically(MON_OCT5, TUE_OCT6)
        kept = self.stored_automatically(MON_OCT5, TUE_OCT6, emp=self.other)
        self.approved_claim(self.allowance_record(MON_OCT5, emp=self.other))
        sep_before = AttendanceDayRecord.objects.get(pk=sep.pk)

        result = cleanup.run()
        self.assertEqual((result.found_allowance, result.kept_claim, result.recomputed, result.errors), (1, 1, 1, 0))
        self.assertEqual((result.now_late, result.still_automatic, len(result.employees)), (1, 0, 1))
        day = AttendanceDayRecord.objects.get(employee=self.emp, date=TUE_OCT6)
        self.assertTrue(day.is_late)
        self.assertEqual((day.compensation_kind, day.compensation_minutes, day.compensation_note), ("", 0, ""))
        # the claim day and September are untouched
        self.assertEqual(AttendanceDayRecord.objects.get(pk=kept.pk).compensation_kind, "ot_allowance")
        self.assertEqual(AttendanceDayRecord.objects.get(pk=sep.pk).updated_at, sep_before.updated_at)
        # September still comes out the same when it is worked out again (history is reproducible)
        again = self.rec(WED_SEP30)
        self.assertEqual((again.compensation_kind, again.is_late), ("ot_allowance", False))

        second = cleanup.run()
        self.assertEqual((second.found, second.recomputed), (0, 0))

    def test_run_touches_no_ot_record_and_no_claim(self):
        self.stored_automatically(MON_OCT5, TUE_OCT6)
        record = self.allowance_record(MON_OCT5)
        claims, records = HolidayWorkClaim.objects.count(), list(OvertimeRecord.objects.values())
        cleanup.run()
        self.assertEqual(HolidayWorkClaim.objects.count(), claims)
        self.assertEqual(list(OvertimeRecord.objects.values()), records)
        self.assertTrue(OvertimeRecord.objects.filter(pk=record.pk).exists())

    def test_after_migrate_runs_only_at_the_end_of_a_real_forward_migrate(self):
        with mock.patch.object(cleanup, "run", return_value=cleanup.Result()) as run:
            cleanup.after_migrate(plan=None)  # a flush
            cleanup.after_migrate(plan=[(mock.Mock(), True)])  # something was unapplied
            cleanup.after_migrate(plan=[], using="other")
            run.assert_not_called()
            cleanup.after_migrate(plan=[], verbosity=0)
            cleanup.after_migrate(plan=[(mock.Mock(), False)], verbosity=0)
            self.assertEqual(run.call_count, 2)

    def test_after_migrate_never_raises(self):
        with mock.patch.object(cleanup, "run", side_effect=RuntimeError("boom")):
            with self.assertLogs("api.auto_compensation_cleanup", level="ERROR"):
                cleanup.after_migrate(plan=[], verbosity=0)


class MigrationTests(_Base):
    CODE = "NAC6"

    def migrate_data(self):
        module = importlib.import_module("api.migrations.0210_no_auto_compensation")
        module.no_auto_compensation(django_apps, None)

    def test_ot_claims_from_moves_to_1_oct_and_stays_there(self):
        set_config(ot_claims_from=date(2026, 11, 1))
        self.migrate_data()
        self.assertEqual(CompensationConfig.get().ot_claims_from, THU_OCT1)
        self.migrate_data()
        self.assertEqual(CompensationConfig.get().ot_claims_from, THU_OCT1)

    def test_an_earlier_date_is_left_alone(self):
        set_config(ot_claims_from=date(2026, 9, 1))
        self.migrate_data()
        self.assertEqual(CompensationConfig.get().ot_claims_from, date(2026, 9, 1))

    def test_a_new_row_starts_on_1_oct(self):
        CompensationConfig.objects.all().delete()
        self.assertEqual(CompensationConfig.get().ot_claims_from, THU_OCT1)
        self.assertTrue(Employee.objects.filter(pk=self.emp.pk).exists())
