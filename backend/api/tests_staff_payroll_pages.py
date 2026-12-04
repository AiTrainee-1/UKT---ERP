"""Staff Payroll pages (owner 2026-12-03): Confirm before Finalize, a hold that lasts until Unhold, New Joiners = staff not
added to the regular payroll (Add to Payroll), This Month without held / new / Missed Payroll rows, the pages' lists and
counts, and Move to Missed Payroll only after Finalize.

Run via: python manage.py test api.tests_staff_payroll_pages
"""

from datetime import date
from decimal import Decimal

from django.test import override_settings

from . import payroll_month_workflow as wf
from .models import (
    AttendanceDayRecord,
    Employee,
    MissedPayroll,
    Payroll,
    PayrollMonthConfirm,
    StaffPayrollStanding,
)
from .payroll_views import _build_working_days
from .tests_payroll_month_workflow import MONTH, YEAR, WorkflowBase

OCT = 10
OCT_DAYS = _build_working_days(OCT, YEAR, False, set())


class PagesBase(WorkflowBase):
    def present_in_october(self, emp):
        for d in OCT_DAYS:
            AttendanceDayRecord.objects.create(
                employee=emp, date=d, status="present", shifts_earned=Decimal("1.00"), source="manual"
            )

    def row(self, emp, month=MONTH) -> Payroll:
        return Payroll.objects.get(employee=emp, month=month, year=YEAR, week_number=None)

    def hold_many(self, emps, hold=True, month=MONTH, user=None, reason=""):
        return self.post(
            "/api/payroll/hold-employees",
            {"month": month, "year": YEAR, "employeeIds": [e.pk for e in emps], "hold": hold, "reason": reason},
            user,
        )

    def add_many(self, emps, month=MONTH, user=None):
        return self.post(
            "/api/payroll/add-employees", {"month": month, "year": YEAR, "employeeIds": [e.pk for e in emps]}, user
        )

    def page(self, name, month=MONTH, user=None) -> dict:
        r = self.get(f"/api/payroll/pages/{name}?month={month}&year={YEAR}", user)
        self.assertEqual(r.status_code, 200, r.content[:300])
        return r.json()

    def codes(self, name, month=MONTH) -> list[str]:
        return sorted(r["code"] for r in self.page(name, month)["rows"])

    def unconfirm(self, reason="checking again"):
        return self.post("/api/payroll/month-unconfirm", {"month": MONTH, "year": YEAR, "reason": reason})


# ─────────────────────────────────────────────────────────────────────────────
#  Confirm
# ─────────────────────────────────────────────────────────────────────────────


class ConfirmTests(PagesBase):
    def setUp(self):
        super().setUp()
        self.asha, self.ravi = self.staff("PG_ASHA"), self.staff("PG_RAVI", "24000.00")
        self.assertEqual(self.generate().status_code, 201)

    def test_confirm_marks_every_record_cleared_and_freezes_the_month(self):
        r = self.confirm()
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual((body["state"], body["confirmed"], body["frozen"]), ("confirmed", True, True))
        self.assertEqual({p.status for p in Payroll.objects.all()}, {Payroll.STATUS_PAID})
        self.assertEqual(PayrollMonthConfirm.objects.get().snapshot["clearedNow"], 2)
        # frozen: no generate, no hold, no add, no change of a payroll row
        r = self.generate()
        self.assertEqual(r.status_code, 409)
        self.assertIn("confirmed", r.json()["error"])
        self.assertEqual(self.hold_many([self.asha]).status_code, 409)
        r = self.client.patch(
            f"/api/payroll/{self.row(self.asha).pk}",
            data='{"bonus": 500}',
            content_type="application/json",
            **self._auth(),
        )
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.confirm().status_code, 409)  # only once

    def _auth(self):
        from .tests_payroll_month_workflow import _hdr

        return _hdr(self.admin)

    def test_undo_confirm_needs_a_reason_and_opens_the_month_again(self):
        self.confirm()
        self.assertEqual(self.unconfirm("").status_code, 409)
        r = self.unconfirm()
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["state"], "open")
        self.assertEqual(self.generate().status_code, 201)
        # the records stay Cleared
        self.assertEqual({p.status for p in Payroll.objects.all()}, {Payroll.STATUS_PAID})

    def test_finalize_needs_confirm_and_then_undo_is_refused(self):
        r = self.post("/api/payroll/month-finalize", {"month": MONTH, "year": YEAR})
        self.assertEqual(r.status_code, 409)
        self.assertIn("Confirm", r.json()["error"])
        self.assertEqual(self.finalize().status_code, 201)
        r = self.unconfirm()
        self.assertEqual(r.status_code, 409)
        self.assertIn("unlock it first", r.json()["error"])

    def test_a_unit_login_and_a_view_only_role_cannot_confirm(self):
        self.assertEqual(self.confirm(self.unit_editor).status_code, 403)
        self.assertEqual(self.confirm(self.viewer).status_code, 403)
        self.assertFalse(PayrollMonthConfirm.objects.exists())

    def test_unlock_after_finalize_goes_back_to_confirmed(self):
        self.finalize()
        r = self.post("/api/payroll/month-unlock", {"month": MONTH, "year": YEAR, "reason": "wrong attendance"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["state"], "confirmed")


# ─────────────────────────────────────────────────────────────────────────────
#  Hold until Unhold
# ─────────────────────────────────────────────────────────────────────────────


class HoldUntilUnholdTests(PagesBase):
    def setUp(self):
        super().setUp()
        self.asha, self.ravi = self.staff("PG_ASHA"), self.staff("PG_RAVI", "24000.00")
        for emp in (self.asha, self.ravi):
            self.present_in_october(emp)
        self.generate()

    def test_a_hold_carries_into_the_next_month_until_unhold(self):
        r = self.hold_many([self.asha], reason="documents pending")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["rowsChanged"], 1)
        st = StaffPayrollStanding.objects.get(employee=self.asha)
        self.assertEqual((st.hold, st.hold_from, st.hold_reason), (True, date(YEAR, MONTH, 1), "documents pending"))
        self.assertEqual(self.listed(), {"PG_RAVI"})
        # October is generated later: Asha is held there too, without anyone pressing Hold again
        self.assertEqual(self.post("/api/payroll/generate", {"month": OCT, "year": YEAR}).status_code, 201)
        self.assertTrue(self.row(self.asha, OCT).on_hold)
        self.assertEqual(self.codes("hold", OCT), ["PG_ASHA"])
        hold_row = self.page("hold", OCT)["rows"][0]
        self.assertEqual((hold_row["untilUnhold"], hold_row["holdReason"]), (True, "documents pending"))
        # Unhold from September frees both open months
        self.assertEqual(self.hold_many([self.asha], hold=False).status_code, 200)
        self.assertFalse(self.row(self.asha).on_hold)
        self.assertFalse(self.row(self.asha, OCT).on_hold)
        self.assertFalse(StaffPayrollStanding.objects.get(employee=self.asha).hold)

    def test_a_hold_placed_in_october_does_not_hold_september(self):
        self.post("/api/payroll/generate", {"month": OCT, "year": YEAR})
        self.assertEqual(self.hold_many([self.asha], month=OCT).status_code, 200)
        self.generate()  # September again
        self.assertFalse(self.row(self.asha).on_hold)
        self.assertTrue(self.row(self.asha, OCT).on_hold)
        self.assertEqual(self.codes("hold"), [])

    def test_unhold_is_refused_in_a_finalized_month_and_works_from_the_next_open_month(self):
        # owner 2026-12-03: once finalized nobody goes back into the month; its held salary goes to Missed Payroll
        self.hold_many([self.asha])
        self.post("/api/payroll/generate", {"month": OCT, "year": YEAR})
        self.assertEqual(self.finalize().status_code, 201)
        r = self.hold_many([self.asha], hold=False)
        self.assertEqual(r.status_code, 409)
        self.assertIn("finalized", r.json()["error"])
        self.assertFalse(self.status()["can"]["unhold"])
        self.assertTrue(StaffPayrollStanding.objects.get(employee=self.asha).hold)
        # October's own Hold page releases October and later; September's row stays held
        r = self.hold_many([self.asha], hold=False, month=OCT)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertTrue(self.row(self.asha).on_hold)
        self.assertFalse(self.row(self.asha, OCT).on_hold)

    def test_unhold_is_refused_while_the_month_is_confirmed(self):
        self.hold_many([self.asha])
        self.confirm()
        self.assertEqual(self.hold_many([self.asha], hold=False).status_code, 409)
        self.assertFalse(self.status()["can"]["unhold"])

    def test_hold_is_refused_in_a_frozen_month_and_for_a_view_only_role(self):
        self.assertEqual(self.hold_many([self.asha], user=self.viewer).status_code, 403)
        self.confirm()
        r = self.hold_many([self.asha])
        self.assertEqual(r.status_code, 409)
        self.assertFalse(StaffPayrollStanding.objects.filter(employee=self.asha, hold=True).exists())

    def test_a_unit_login_reaches_only_its_unit(self):
        r = self.hold_many([self.asha], user=self.unit_editor)
        self.assertEqual(r.status_code, 404)


# ─────────────────────────────────────────────────────────────────────────────
#  New Joiners: Add to Payroll
# ─────────────────────────────────────────────────────────────────────────────


class NewJoinerPageTests(PagesBase):
    def setUp(self):
        super().setUp()
        self.asha = self.staff("PG_ASHA")
        self.old_joiner = self.staff("PG_OLD", join="2025-01-10", added=False)  # joined long ago, never added
        self.generate()

    def test_anyone_not_added_waits_on_new_joiners_whatever_their_join_date(self):
        self.assertTrue(self.row(self.old_joiner).new_joiner_parked)
        self.assertEqual(self.listed(), {"PG_ASHA"})
        page = self.page("new-joiners")
        self.assertEqual([r["code"] for r in page["rows"]], ["PG_OLD"])
        row = page["rows"][0]
        self.assertEqual((row["canAdd"], row["joinedThisMonth"]), (True, False))
        self.assertEqual(row["portions"]["first"] + row["portions"]["second"], 30000.0)
        self.assertIsNotNone(row["payroll"]["net"])

    def test_add_to_payroll_brings_them_into_this_month_for_good(self):
        r = self.add_many([self.old_joiner])
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([a["employeeCode"] for a in r.json()["added"]], ["PG_OLD"])
        self.assertEqual(self.listed(), {"PG_ASHA", "PG_OLD"})
        self.assertIsNotNone(StaffPayrollStanding.objects.get(employee=self.old_joiner).added_at)
        self.generate()
        self.assertFalse(self.row(self.old_joiner).new_joiner_parked)
        self.assertEqual(self.codes("new-joiners"), [])

    def test_add_works_out_the_month_for_someone_with_no_row_yet(self):
        late = self.staff("PG_LATE", added=False)  # created after the month was generated
        r = self.add_many([late])
        self.assertEqual([g["employeeCode"] for g in r.json()["generated"]], ["PG_LATE"])
        self.assertIn("PG_LATE", self.listed())

    def test_no_salary_is_refused_with_the_reason(self):
        nosal = self.staff("PG_NOSAL", added=False)
        Employee.objects.filter(pk=nosal.pk).update(salary_amount=None)
        r = self.add_many([nosal])
        self.assertEqual(r.json()["added"], [])
        self.assertIn("set the salary first", r.json()["refused"][0]["reason"])
        rows = {r["code"]: r for r in self.page("new-joiners")["rows"]}
        self.assertEqual((rows["PG_NOSAL"]["canAdd"], rows["PG_OLD"]["canAdd"]), (False, True))

    def test_add_is_refused_in_a_finalized_month_and_works_from_the_next_open_month(self):
        self.assertEqual(self.finalize().status_code, 201)
        r = self.add_many([self.old_joiner])
        self.assertEqual(r.status_code, 409)
        self.assertFalse(self.status()["can"]["addToPayroll"])
        self.assertIsNone(StaffPayrollStanding.objects.get(employee=self.old_joiner).added_at)
        # October's New Joiners page adds them for good; September's parked row stays parked (Missed Payroll pays it)
        r = self.add_many([self.old_joiner], month=OCT)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["keptFrozen"], 1)
        self.assertTrue(self.row(self.old_joiner).new_joiner_parked)
        self.assertIsNotNone(StaffPayrollStanding.objects.get(employee=self.old_joiner).added_at)

    @override_settings(PAYROLL_STANDING_DEFAULT_ADDED=False)
    def test_on_a_real_server_an_employee_with_no_standing_is_a_new_joiner(self):
        fresh = self.staff("PG_FRESH")  # no StaffPayrollStanding row at all
        self.generate()
        self.assertTrue(self.row(fresh).new_joiner_parked)
        self.assertIn("PG_FRESH", self.codes("new-joiners"))


# ─────────────────────────────────────────────────────────────────────────────
#  This Month, Skipped, Not Included, counts
# ─────────────────────────────────────────────────────────────────────────────


class ListsTests(PagesBase):
    def setUp(self):
        super().setUp()
        self.asha, self.ravi = self.staff("PG_ASHA"), self.staff("PG_RAVI", "24000.00")
        self.generate()
        self.late = self.staff("PG_LATE")  # added, but the month was generated before they existed
        self.gone = self.staff("PG_GONE", present=False)
        Employee.objects.filter(pk=self.gone.pk).update(status="inactive")
        self.idle = self.staff("PG_IDLE", present=False)
        Employee.objects.filter(pk=self.idle.pk).update(status="inactive")
        AttendanceDayRecord.objects.create(
            employee=self.gone, date=date(YEAR, MONTH, 3), status="present", shifts_earned=Decimal("1.00")
        )

    def test_skipped_lists_added_people_with_no_payroll_and_why(self):
        page = self.page("skipped")
        self.assertTrue(page["generated"])
        self.assertEqual([r["code"] for r in page["rows"]], ["PG_LATE"])
        self.assertEqual(page["rows"][0]["reasonCode"], "not_generated")

    def test_not_included_lists_every_inactive_staff_and_who_matters_this_month(self):
        rows = {r["code"]: r for r in self.page("not-included")["rows"]}
        self.assertEqual(sorted(rows), ["PG_GONE", "PG_IDLE"])
        self.assertEqual((rows["PG_GONE"]["relevant"], rows["PG_GONE"]["daysWorked"]), (True, 1))
        self.assertFalse(rows["PG_IDLE"]["relevant"])

    def test_this_month_leaves_out_a_missed_payroll_row(self):
        Payroll.objects.filter(pk=self.row(self.ravi).pk).update(source=Payroll.SOURCE_MISSED_PAYROLL)
        self.assertEqual(self.listed(), {"PG_ASHA"})
        self.assertNotIn("PG_RAVI", self.statement())

    def test_counts(self):
        self.hold_many([self.asha])
        c = self.get(f"/api/payroll/pages/counts?month={MONTH}&year={YEAR}").json()
        self.assertEqual(
            (c["thisMonth"], c["hold"], c["newJoiners"], c["skipped"], c["notIncluded"], c["state"]),
            (1, 1, 0, 1, 2, "open"),
        )

    def test_the_lists_need_a_month(self):
        self.assertEqual(self.get("/api/payroll/pages/hold?month=13&year=2026").status_code, 400)


# ─────────────────────────────────────────────────────────────────────────────
#  Move to Missed Payroll
# ─────────────────────────────────────────────────────────────────────────────


class MoveTests(PagesBase):
    def setUp(self):
        super().setUp()
        self.asha, self.held = self.staff("PG_ASHA"), self.staff("PG_HELD")
        self.generate()
        self.hold_many([self.held])

    def move(self, emps, origin="hold"):
        return self.post(
            "/api/missed-payroll/move",
            {"kind": "staff", "month": MONTH, "year": YEAR, "employeeIds": [e.pk for e in emps], "from": origin},
        )

    def test_only_after_finalize(self):
        r = self.move([self.held])
        self.assertEqual(r.status_code, 409)
        self.assertIn("Finalize", r.json()["error"])
        self.assertFalse(self.page("hold")["rows"][0]["canMove"])

    def test_a_held_salary_moves_once_and_this_month_is_never_moved(self):
        self.finalize()
        self.assertTrue(self.page("hold")["rows"][0]["canMove"])
        r = self.move([self.held, self.asha])
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual([m["employeeCode"] for m in r.json()["moved"]], ["PG_HELD"])
        self.assertIn("This Month", r.json()["skipped"][0]["reason"])
        entry = MissedPayroll.objects.get(employee=self.held)
        self.assertEqual(
            (entry.status, entry.category, entry.moved_from, entry.replaces_id),
            (MissedPayroll.STATUS_MOVED, "on_hold", "hold", self.row(self.held).pk),
        )
        again = self.move([self.held])
        self.assertEqual(again.json()["moved"], [])
        self.assertIn("Already", again.json()["skipped"][0]["reason"])
        self.assertEqual(self.page("hold")["rows"][0]["missed"]["status"], "moved")
        # the regular month did not change
        self.assertEqual(self.listed(), {"PG_ASHA"})
        self.assertTrue(wf.is_locked(MONTH, YEAR))

    def test_unlock_and_release_and_pay_are_refused_once_someone_was_moved(self):
        self.finalize()
        self.move([self.held])
        r = self.post("/api/payroll/month-unlock", {"month": MONTH, "year": YEAR, "reason": "wrong attendance"})
        self.assertEqual(r.status_code, 409)
        self.assertIn("Missed Payroll", r.json()["error"])
        r = self.post(f"/api/payroll/{self.row(self.held).pk}/release-and-pay")
        self.assertEqual(r.status_code, 409)
        self.assertIn("Missed Payroll", r.json()["error"])


class OldHoldTests(PagesBase):
    def test_regeneration_never_releases_a_one_month_hold(self):
        asha = self.staff("PG_ASHA")
        self.generate()
        Payroll.objects.filter(employee=asha, month=MONTH, year=YEAR).update(on_hold=True)  # a hold from before 3 Dec
        self.generate()
        self.assertTrue(self.row(asha).on_hold)
        row = self.page("hold")["rows"][0]
        self.assertFalse(row["untilUnhold"])
