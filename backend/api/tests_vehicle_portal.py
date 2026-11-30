"""Company Vehicle - the dedicated login portal (api/vehicle_portal/, migration 0201): sign-in, lock, session renewal,
logout and every way a session ends; a portal token on /api/vehicles/... under the login's own per-tab permissions and
branch; the same records seen from HR and from the portal; a portal token refused by every other endpoint (a
representative set, and a sweep of every GET path: it never gets more than no token at all); Account Management's
Vehicle portal logins (Super Admin only, validation, View password fail-closed and audited).

Email is mocked (this dev machine really sends email) and no request leaves the machine.

Run: DB_NAME=uktex_vportal python manage.py test api.tests_vehicle_portal --noinput
"""

from __future__ import annotations

from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.test import Client, TestCase, override_settings
from django.utils import timezone

from .jwt_utils import sign_token, verify_token
from .models import (
    AuditLog,
    Branch,
    Employee,
    HRUser,
    Role,
    Vehicle,
    VehicleAccount,
    VehicleActivity,
    VehicleCategory,
    VehicleLoginAttempt,
    VehicleSession,
    VehicleSettings,
    VehicleTrip,
)
from .tests_permission_tree import api_paths
from .vehicle_portal import credentials as vpc
from .vehicle_portal.access import clean_permissions, summary, tab_of_path

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
PASSWORD = "Fleet2026x"
FULL = {tab: "edit" for tab in ("dashboard", "fleet", "assignments", "service", "drivers", "reports", "settings")}


def hr_bearer(user: HRUser) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {sign_token({'role': 'hr', 'hrUserId': user.id, 'name': user.username})}"}


def bearer(token: str) -> dict:
    return {"HTTP_AUTHORIZATION": f"Bearer {token}"}


@override_settings(EMAIL_ALLOW_SENDING=False)
class PortalBase(TestCase):
    def setUp(self):
        cache.clear()  # the per-address sign-in throttle
        self.addCleanup(cache.clear)
        mock.patch("api.email_service.smtplib.SMTP").start()
        mock.patch("api.email_service.smtplib.SMTP_SSL").start()
        self.addCleanup(mock.patch.stopall)
        self.admin = HRUser.objects.create(username="vp_admin", password_hash="x", is_super_admin=True)
        self.hr = hr_bearer(self.admin)
        self.branch = Branch.objects.create(name="VP Head Office", code="VPHO", is_head_office=True)
        self.other_branch = Branch.objects.create(name="VP Unit 2", code="VPU2")
        self.car = VehicleCategory.objects.create(name="VP Car", group="four_wheeler_other", icon="Car", sort=1)
        self.emp = Employee.objects.create(
            employee_code="VP100", first_name="Arun", last_name="Kumar", status="active", branch=self.branch
        )
        VehicleSettings.objects.update_or_create(pk=1, defaults={})
        self.now = timezone.now().replace(microsecond=0)

    # ── helpers ──

    def account(self, username="fleet.mgr", password=PASSWORD, permissions=None, branch=None, **extra):
        a = VehicleAccount(
            name=extra.pop("name", "Fleet Manager"),
            username=username,
            permissions=permissions if permissions is not None else dict(FULL),
            branch=branch,
            updated_at=timezone.now() - timedelta(hours=1),
            **extra,
        )
        vpc.set_password(a, password)
        a.save()
        return a

    def login(self, username="fleet.mgr", password=PASSWORD):
        return self.client.post(
            "/api/vehicle-portal/login",
            {"username": username, "password": password},
            content_type="application/json",
            HTTP_USER_AGENT=UA,
        )

    def token(self, username="fleet.mgr", password=PASSWORD) -> str:
        r = self.login(username, password)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()["token"]

    def vget(self, path, token, **params):
        return self.client.get(f"/api/vehicles{path}", params, **bearer(token))

    def vpost(self, path, body, token):
        return self.client.post(f"/api/vehicles{path}", body, content_type="application/json", **bearer(token))

    def vsend(self, method, path, body, token):
        return getattr(self.client, method)(
            f"/api/vehicles{path}", body, content_type="application/json", **bearer(token)
        )

    def hr_vehicle(self, reg, branch=None) -> Vehicle:
        r = self.client.post(
            "/api/vehicles",
            {"registrationNo": reg, "categoryId": self.car.pk, "branchId": (branch or self.branch).pk},
            content_type="application/json",
            **self.hr,
        )
        self.assertEqual(r.status_code, 201, r.content)
        return Vehicle.objects.get(pk=r.json()["id"])

    def admin_call(self, method, path="", body=None, headers=None):
        url = f"/api/vehicle-portal-accounts{path}"
        kwargs = dict(headers or self.hr)
        if method == "get":
            return self.client.get(url, body or {}, **kwargs)
        return getattr(self.client, method)(url, body or {}, content_type="application/json", **kwargs)


# ─────────────────────────── sign-in, lock, session ───────────────────────────


class LoginTests(PortalBase):
    def test_a_right_password_opens_a_session_with_its_own_token(self):
        a = self.account(branch=self.branch)
        r = self.login("FLEET.Mgr ", PASSWORD)  # case and spaces do not matter
        self.assertEqual(r.status_code, 200, r.content)
        body = r.json()
        self.assertEqual(
            body["account"],
            {
                "id": a.id,
                "name": "Fleet Manager",
                "username": "fleet.mgr",
                "branch": {"id": self.branch.pk, "name": "VP Head Office", "code": "VPHO", "unit": mock.ANY},
                "permissions": FULL,
            },
        )
        claims = verify_token(body["token"])
        self.assertEqual(claims["role"], "vehicle_portal")
        self.assertEqual(claims["accountId"], a.id)
        self.assertNotIn("jti", claims)
        self.assertNotIn("hrUserId", claims)
        session = VehicleSession.objects.get(account=a)
        self.assertEqual(claims["vsid"], session.sid)
        self.assertEqual(session.device_label, "Chrome on Windows")
        self.assertGreater(session.expires_at, timezone.now() + timedelta(days=29))
        self.assertTrue(body["expiresAt"])
        a.refresh_from_db()
        self.assertIsNotNone(a.last_login_at)
        self.assertTrue(VehicleLoginAttempt.objects.get(username="fleet.mgr").success)
        self.assertNotIn(PASSWORD, r.content.decode())

    def test_wrong_unknown_missing_and_switched_off(self):
        self.account()
        self.account(username="off.login", is_active=False)
        wrong = self.login("fleet.mgr", "Nope12345")
        self.assertEqual((wrong.status_code, wrong.json()["code"]), (401, "wrong"))
        unknown = self.login("nobody.here", PASSWORD)
        self.assertEqual((unknown.status_code, unknown.json()["code"]), (401, "wrong"))
        missing = self.login("fleet.mgr", "")
        self.assertEqual((missing.status_code, missing.json()["code"]), (400, "missing"))
        off = self.login("off.login", PASSWORD)
        self.assertEqual((off.status_code, off.json()["code"]), (403, "switched_off"))
        self.assertFalse(VehicleSession.objects.exists())

    def test_five_wrong_tries_lock_the_username_until_hr_changes_the_login(self):
        a = self.account()
        for _ in range(5):
            self.assertEqual(self.login("fleet.mgr", "Wrong1234").status_code, 401)
        locked = self.login("fleet.mgr", PASSWORD)  # even the right password
        self.assertEqual(locked.status_code, 429)
        self.assertEqual(locked.json()["code"], "locked")
        self.assertTrue(1 <= locked.json()["retryAfter"] <= 15 * 60)
        self.assertEqual(locked["Retry-After"], str(locked.json()["retryAfter"]))
        self.assertFalse(VehicleSession.objects.exists())
        # Account Management resets the password: only the tries after that change count
        r = self.admin_call("post", f"/{a.id}/password", {"password": "NewPass99"})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.login("fleet.mgr", "NewPass99").status_code, 200)

    def test_the_lock_ends_when_the_window_passes(self):
        self.account()
        for _ in range(5):
            self.login("fleet.mgr", "Wrong1234")
        self.assertTrue(vpc.login_locked_out("fleet.mgr"))
        VehicleLoginAttempt.objects.update(created_at=timezone.now() - timedelta(minutes=16))
        self.assertFalse(vpc.login_locked_out("fleet.mgr"))
        self.assertEqual(vpc.retry_after("fleet.mgr"), 0)
        self.assertEqual(self.login().status_code, 200)

    def test_me_answers_and_renews_a_token_with_less_than_15_days_left(self):
        a = self.account(branch=self.branch)
        token = self.token()
        me = self.client.get("/api/vehicle-portal/me", **bearer(token))
        self.assertEqual(me.status_code, 200, me.content)
        self.assertEqual(me.json()["account"]["username"], "fleet.mgr")
        self.assertEqual(me.json()["session"]["deviceLabel"], "Chrome on Windows")
        self.assertNotIn("token", me.json())  # 30 days left: nothing to renew
        session = VehicleSession.objects.get(account=a)
        old = sign_token(
            {"role": "vehicle_portal", "accountId": a.id, "accountName": a.name, "vsid": session.sid},
            expires_in=timedelta(days=10),
        )
        renewed = self.client.get("/api/vehicle-portal/me", **bearer(old))
        self.assertEqual(renewed.status_code, 200)
        fresh = renewed.json()["token"]
        self.assertEqual(verify_token(fresh)["vsid"], session.sid)  # the same session
        self.assertGreater(verify_token(fresh)["exp"], verify_token(old)["exp"] + 15 * 86400)
        session.refresh_from_db()
        self.assertGreater(session.expires_at, timezone.now() + timedelta(days=29))

    def test_logout_ends_this_browser_only(self):
        self.account()
        first, second = self.token(), self.token()
        self.assertEqual(self.client.post("/api/vehicle-portal/logout", **bearer(first)).status_code, 204)
        ended = self.client.get("/api/vehicle-portal/me", **bearer(first))
        self.assertEqual((ended.status_code, ended.json()["code"]), (401, "session_ended"))
        self.assertEqual(self.vget("/dashboard", first).status_code, 401)
        self.assertEqual(self.client.get("/api/vehicle-portal/me", **bearer(second)).status_code, 200)
        self.assertEqual(
            list(VehicleSession.objects.exclude(revoked_at=None).values_list("revoked_reason", flat=True)), ["logout"]
        )

    def test_sessions_end_on_password_reset_switch_off_sign_out_everywhere_and_username_change(self):
        a = self.account()

        def me(token):
            return self.client.get("/api/vehicle-portal/me", **bearer(token))

        token = self.token()
        self.admin_call("post", f"/{a.id}/password", {"password": "Another77"})
        self.assertEqual(me(token).json()["code"], "session_ended")

        token = self.token("fleet.mgr", "Another77")
        self.assertEqual(self.admin_call("post", f"/{a.id}/sign-out-everywhere").json()["signedOut"], 1)
        self.assertEqual(me(token).json()["code"], "session_ended")

        token = self.token("fleet.mgr", "Another77")
        self.admin_call("patch", f"/{a.id}", {"username": "fleet.boss"})
        self.assertEqual(me(token).status_code, 401)

        token = self.token("fleet.boss", "Another77")
        self.admin_call("patch", f"/{a.id}", {"isActive": False})
        off = me(token)
        self.assertEqual((off.status_code, off.json()["code"]), (401, "account_revoked"))
        self.assertEqual(self.vget("/dashboard", token).status_code, 401)
        reasons = set(VehicleSession.objects.values_list("revoked_reason", flat=True))
        self.assertEqual(reasons, {"password_changed", "hr_signed_out", "username_changed", "deactivated"})

    def test_a_token_without_a_session_or_of_another_login_is_refused(self):
        a = self.account()
        b = self.account(username="second.login")
        self.token("second.login")
        other_sid = VehicleSession.objects.get(account=b).sid
        for claims in (
            {"role": "vehicle_portal", "accountId": a.id},
            {"role": "vehicle_portal", "accountId": a.id, "vsid": other_sid},
            {"role": "vehicle_portal", "accountId": a.id, "vsid": "nope"},
        ):
            r = self.client.get("/api/vehicle-portal/me", **bearer(sign_token(claims)))
            self.assertEqual((r.status_code, r.json()["code"]), (401, "session_ended"), claims)
        gone = sign_token({"role": "vehicle_portal", "accountId": 999999, "vsid": other_sid})
        self.assertEqual(self.client.get("/api/vehicle-portal/me", **bearer(gone)).json()["code"], "account_revoked")
        # an HR token is not a portal session
        self.assertEqual(self.client.get("/api/vehicle-portal/me", **self.hr).status_code, 403)
        self.assertEqual(self.client.get("/api/vehicle-portal/me").status_code, 401)


# ─────────────────────────── a portal token on /api/vehicles ───────────────────────────


class PortalVehicleAccessTests(PortalBase):
    def test_full_access_reads_and_writes_and_is_named_in_the_records(self):
        a = self.account(branch=self.branch)
        token = self.token()
        for path in ("/dashboard", "/lookups", "/people", "/activity", "", "/trips", "/service", "/drivers",
                     "/reports", "/categories", "/settings", "/permanent"):  # fmt: skip
            self.assertEqual(self.vget(path, token).status_code, 200, path)
        r = self.vpost("", {"registrationNo": "TN 01 P 1", "categoryId": self.car.pk}, token)
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(r.json()["createdBy"], "Fleet Manager (vehicle portal)")
        v = Vehicle.objects.get(pk=r.json()["id"])
        self.assertEqual(v.branch_id, self.branch.pk)
        self.assertEqual(VehicleActivity.objects.filter(vehicle=v).first().actor, "Fleet Manager (vehicle portal)")
        log = AuditLog.objects.filter(module="vehicles", action="create").latest("id")
        self.assertEqual(log.user_type, "vehicle_portal")
        self.assertEqual(log.user_name, "Fleet Manager (vehicle portal)")
        self.assertIsNone(log.hr_user_id)
        self.assertEqual(log.branch_id, self.branch.pk)
        # the account's current name, not the one in the token
        VehicleAccount.objects.filter(pk=a.pk).update(name="Fleet Lead")
        p = self.vsend("patch", f"/{v.pk}", {"colour": "White"}, token)
        self.assertEqual(p.json()["updatedBy"], "Fleet Lead (vehicle portal)")

    def test_a_hidden_tab_is_403_and_a_view_tab_reads_only(self):
        self.account(permissions={**FULL, "fleet": "hidden", "service": "view", "settings": "view"})
        token = self.token()
        v = self.hr_vehicle("TN 01 H 1")
        hidden = self.vget("", token)
        self.assertEqual(
            (hidden.status_code, hidden.json()["code"], hidden.json()["tab"]), (403, "permission_denied", "fleet")
        )
        self.assertEqual(self.vget(f"/{v.pk}", token).status_code, 403)
        self.assertEqual(self.vget(f"/{v.pk}/photo", token).status_code, 403)
        self.assertEqual(self.vpost("", {"registrationNo": "TN 2", "categoryId": self.car.pk}, token).status_code, 403)
        # the module's own paths and the other tabs still answer
        self.assertEqual(self.vget("/lookups", token).status_code, 200)
        self.assertEqual(self.vget("/dashboard", token).status_code, 200)
        # view: GET yes, a change no
        self.assertEqual(self.vget("/service", token).status_code, 200)
        body = {"vehicleId": v.pk, "type": "service", "reason": "Oil", "startDate": str(self.now.date())}
        view_only = self.vpost("/service", body, token)
        self.assertEqual((view_only.status_code, view_only.json()["code"]), (403, "view_only"))
        self.assertEqual(self.vget("/settings", token).status_code, 200)
        self.assertEqual(self.vsend("put", "/settings", {"overdueGraceMinutes": 5}, token).status_code, 403)
        self.assertEqual(self.vpost("/categories", {"name": "Van"}, token).status_code, 403)
        # edit tabs write
        trip = {"vehicleId": v.pk, "employeeId": self.emp.pk, "startAt": (self.now + timedelta(hours=1)).isoformat(),
                "expectedReturnAt": (self.now + timedelta(hours=2)).isoformat(), "purpose": "Bank"}  # fmt: skip
        self.assertEqual(self.vpost("/trips", trip, token).status_code, 201)
        self.assertEqual(VehicleTrip.objects.get().created_by, "Fleet Manager (vehicle portal)")

    def test_permissions_apply_on_the_next_request_and_fail_closed(self):
        a = self.account()
        token = self.token()
        self.assertEqual(self.vget("/drivers", token).status_code, 200)
        r = self.admin_call("patch", f"/{a.id}", {"permissions": {"drivers": "hidden"}})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["permissions"]["drivers"], "hidden")
        self.assertEqual(r.json()["permissions"]["fleet"], "edit")  # the other tabs kept
        self.assertEqual(self.vget("/drivers", token).status_code, 403)
        # a stored value that is not a level, or a missing tab, is hidden
        VehicleAccount.objects.filter(pk=a.pk).update(permissions={"fleet": "superuser"})
        self.assertEqual(self.vget("", token).status_code, 403)
        self.assertEqual(self.vget("/lookups", token).status_code, 403)  # no tab open at all
        VehicleAccount.objects.filter(pk=a.pk).update(permissions={"reports": "view"})
        self.assertEqual(self.vget("/lookups", token).status_code, 200)
        self.assertEqual(self.vget("/reports", token).status_code, 200)
        self.assertEqual(self.vget("/trips", token).status_code, 403)

    def test_branch_scope_like_a_branch_hr_login(self):
        mine = self.hr_vehicle("TN 01 M 1", self.branch)
        theirs = self.hr_vehicle("TN 01 T 1", self.other_branch)
        self.account(branch=self.branch)
        token = self.token()
        self.assertEqual([v["id"] for v in self.vget("", token).json()["items"]], [mine.pk])
        self.assertEqual(self.vget(f"/{theirs.pk}", token).status_code, 404)
        self.assertEqual([v["id"] for v in self.vget("/dashboard", token).json()["vehicles"]], [mine.pk])
        self.assertTrue(self.vget("/lookups", token).json()["unitScoped"])
        r = self.vpost("", {"registrationNo": "TN 01 N 1", "categoryId": self.car.pk, "branchId": self.other_branch.pk},
                       token)  # fmt: skip
        self.assertEqual(r.json()["branch"]["id"], self.branch.pk)  # filed under its own branch
        self.assertEqual(
            self.vsend("put", "/settings", {"overdueGraceMinutes": 5}, token).json()["code"], "branch_scope"
        )
        # every branch (no branch on the login): both
        self.account(username="all.branches")
        every = self.token("all.branches")
        self.assertEqual(len(self.vget("", every).json()["items"]), 3)

    def test_records_made_in_the_portal_show_in_hr_and_the_other_way(self):
        self.account()
        token = self.token()
        made = self.vpost("", {"registrationNo": "TN 09 X 9", "categoryId": self.car.pk}, token).json()
        self.assertIn(made["id"], [v["id"] for v in self.client.get("/api/vehicles", **self.hr).json()["items"]])
        trip = self.client.post(
            "/api/vehicles/trips",
            {"vehicleId": made["id"], "employeeId": self.emp.pk, "startAt": (self.now + timedelta(hours=1)).isoformat(),
             "expectedReturnAt": (self.now + timedelta(hours=3)).isoformat(), "purpose": "Audit"},
            content_type="application/json",
            **self.hr,
        ).json()  # fmt: skip
        seen = self.vget("/trips", token).json()["items"]
        self.assertEqual([t["id"] for t in seen], [trip["id"]])
        self.assertEqual(seen[0]["createdBy"], "vp_admin")
        # one booking rule for both: the portal cannot overlap HR's trip
        clash = self.vpost(
            "/trips",
            {"vehicleId": made["id"], "employeeId": self.emp.pk, "startAt": (self.now + timedelta(hours=2)).isoformat(),
             "expectedReturnAt": (self.now + timedelta(hours=4)).isoformat(), "purpose": "Overlap"},
            token,
        )  # fmt: skip
        self.assertEqual((clash.status_code, clash.json()["code"]), (409, "overlap"))

    def test_report_exports_work_and_are_audited_under_the_portal_login(self):
        self.account(permissions={**FULL, "reports": "view"})
        token = self.token()
        self.hr_vehicle("TN 01 R 1")
        xlsx = self.vget("/reports/availability/export", token, fmt="xlsx")
        self.assertEqual(xlsx.status_code, 200, xlsx.content[:200])
        self.assertEqual(xlsx.content[:2], b"PK")
        log = AuditLog.objects.filter(module="vehicles", action="export").latest("id")
        self.assertEqual(log.user_name, "Fleet Manager (vehicle portal)")

    def test_photo_with_the_token(self):
        self.account()
        token = self.token()
        v = self.hr_vehicle("TN 01 F 1")
        self.assertEqual(self.vget(f"/{v.pk}/photo", token).json()["code"], "not_found")  # let in; no photo yet
        # an employee token is still refused as before
        employee = sign_token({"role": "employee", "employeeId": self.emp.pk})
        self.assertEqual(self.vget(f"/{v.pk}/photo", employee).json(), {"error": "HR access required"})

    def test_path_to_tab(self):
        self.assertEqual(tab_of_path("vehicles"), "fleet")
        self.assertEqual(tab_of_path("vehicles/5/photo"), "fleet")
        self.assertEqual(tab_of_path("vehicles/5/permanent/end"), "assignments")
        self.assertEqual(tab_of_path("vehicles/trips/3/return"), "assignments")
        self.assertEqual(tab_of_path("vehicles/service/3/invoice"), "service")
        self.assertEqual(tab_of_path("vehicles/drivers/3/photo"), "drivers")
        self.assertEqual(tab_of_path("vehicles/reports/availability/export"), "reports")
        self.assertEqual(tab_of_path("vehicles/categories/2"), "settings")
        self.assertEqual(tab_of_path("vehicles/lookups"), "module")
        self.assertIsNone(tab_of_path("employees"))
        self.assertIsNone(tab_of_path("vehicle-portal-accounts"))


class HrUnchangedTests(PortalBase):
    """HR tokens on /api/vehicles behave as before (tests_vehicles is the full proof): the HR keys still decide."""

    def test_hr_roles_still_follow_the_hr_keys(self):
        role = Role.objects.create(name="VP viewer", permissions={"vehicles": "view"})
        viewer = HRUser.objects.create(username="vp_viewer", password_hash="x", role=role, category="admin")
        self.assertEqual(self.client.get("/api/vehicles/dashboard", **hr_bearer(viewer)).status_code, 200)
        r = self.client.post(
            "/api/vehicles", {"registrationNo": "TN 1", "categoryId": self.car.pk}, content_type="application/json",
            **hr_bearer(viewer),
        )  # fmt: skip
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["error"], "permission_denied")  # the HR middleware's answer, not the portal's
        self.assertEqual(self.client.get("/api/vehicles/dashboard").status_code, 401)
        employee = sign_token({"role": "employee", "employeeId": self.emp.pk})
        self.assertEqual(
            self.client.get("/api/vehicles/dashboard", **bearer(employee)).json(), {"error": "HR access required"}
        )
        gate = sign_token({"role": "gate_device", "deviceId": 1, "gsid": "x"})
        self.assertEqual(self.client.get("/api/vehicles/dashboard", **bearer(gate)).status_code, 403)


# ─────────────────────────── a portal token anywhere else ───────────────────────────


class PortalTokenRefusedElsewhereTests(PortalBase):
    # (method, path): employees, payroll, HR requests, settings, gate / reception, the employee apps, the MD portal,
    # Account Management (including its own logins), audit, sessions, notifications, attendance, dashboards
    REPRESENTATIVE = (
        ("get", "employees"),
        ("post", "employees"),
        ("get", "employees/1"),
        ("get", "payroll"),
        ("post", "payroll/generate"),
        ("get", "payroll/production"),
        ("get", "hr-requests"),
        ("get", "employee-requests"),
        ("get", "leave-requests"),
        ("get", "payroll-settings"),
        ("put", "payroll-settings"),
        ("get", "attendance"),
        ("get", "gate-devices"),
        ("post", "gate-devices"),
        ("get", "gate-monitor/me"),
        ("get", "gate-monitor/summary"),
        ("get", "reception-devices"),
        ("get", "reception-devices/me"),
        ("get", "reception-devices/summary"),
        ("get", "auth/me"),
        ("get", "my/salary-slips"),
        ("get", "my/documents"),
        ("get", "employee/compensation/claims"),
        ("get", "notifications"),
        ("get", "md/me"),
        ("get", "md/org"),
        ("get", "roles"),
        ("get", "hr-users"),
        ("get", "vehicle-portal-accounts"),
        ("post", "vehicle-portal-accounts"),
        ("get", "audit-logs"),
        ("get", "login-sessions"),
        ("get", "theme-settings"),
        ("get", "approval-summary"),
        ("get", "dashboard/mobile-home-summary"),
    )

    def test_a_representative_set_refuses_it(self):
        self.account()
        token = self.token()
        before = (Employee.objects.count(), VehicleAccount.objects.count())
        for method, path in self.REPRESENTATIVE:
            send = getattr(self.client, method)
            r = send(f"/api/{path}", {} if method == "get" else "{}", **bearer(token),
                     **({} if method == "get" else {"content_type": "application/json"}))  # fmt: skip
            self.assertIn(r.status_code, (401, 403), (method, path, r.status_code, r.content[:200]))
            self.assertIn("error", r.json(), (method, path))
        self.assertEqual((Employee.objects.count(), VehicleAccount.objects.count()), before)

    def test_no_get_endpoint_gives_it_more_than_no_token(self):
        """Every GET path Django serves outside /api/vehicles and the portal's own: the portal token never gets a 2xx where
        a caller with no token at all does not (public paths answer both the same; everything else refuses it)."""
        self.account()
        token = self.token()
        client = Client(raise_request_exception=False)
        leaks, refused = [], 0
        with mock.patch("requests.Session.request", side_effect=RuntimeError("no network in tests")):
            for path in api_paths():
                if path == "vehicles" or path.startswith(("vehicles/", "vehicle-portal/")):
                    continue
                url = f"/api/{path}"
                with_token = client.get(url, **bearer(token)).status_code
                if with_token in (401, 403):
                    refused += 1
                    continue
                anonymous = client.get(url).status_code
                if 200 <= with_token < 300 and not 200 <= anonymous < 300:
                    leaks.append((path, anonymous, with_token))
        self.assertEqual(leaks, [])
        self.assertGreater(refused, 500, "the sweep should see the application's guarded endpoints")


# ─────────────────────────── Account Management -> Vehicle portal logins ───────────────────────────


class AdminTests(PortalBase):
    def create(self, **body):
        data = {"name": "Fleet Manager", "username": "fleet.mgr", "password": PASSWORD, **body}
        return self.admin_call("post", "", data)

    def test_super_admin_only(self):
        a = self.account()
        role = Role.objects.create(
            name="VP everything", permissions={k: "edit" for k in ("employees", "vehicles", "settings")}
        )
        hr = hr_bearer(HRUser.objects.create(username="vp_hr", password_hash="x", role=role, category="admin"))
        employee = bearer(sign_token({"role": "employee", "employeeId": self.emp.pk}))
        portal = bearer(self.token())
        for headers in (hr, employee, portal):
            self.assertEqual(self.admin_call("get", headers=headers).status_code, 403)
            self.assertEqual(self.admin_call("post", "", {"name": "x"}, headers=headers).status_code, 403)
            self.assertEqual(self.admin_call("post", f"/{a.id}/reveal-password", headers=headers).status_code, 403)
            self.assertEqual(
                self.admin_call("patch", f"/{a.id}", {"isActive": False}, headers=headers).status_code, 403
            )
        self.assertEqual(self.client.get("/api/vehicle-portal-accounts").status_code, 401)
        a.refresh_from_db()
        self.assertTrue(a.is_active)

    def test_create_defaults_and_payload(self):
        r = self.create(username="Fleet.Mgr", phone="+91 98400 12345", email="fleet@example.test",
                        employeeId=self.emp.pk, branchId=self.branch.pk)  # fmt: skip
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual(body["username"], "fleet.mgr")  # stored lower case
        self.assertEqual(body["permissions"], {**FULL, "settings": "view"})  # the default
        self.assertEqual(body["permissionsSummary"], "6 edit, 1 view")
        self.assertEqual(body["employee"], {"id": self.emp.pk, "name": "Arun Kumar", "employeeCode": "VP100"})
        self.assertEqual(body["branch"]["id"], self.branch.pk)
        self.assertTrue(body["isActive"])
        self.assertTrue(body["passwordViewable"])
        self.assertTrue(body["canDelete"])
        self.assertEqual((body["openSessions"], body["lastLoginAt"]), (0, None))
        self.assertEqual(body["createdBy"], "vp_admin")
        text = r.content.decode()
        self.assertNotIn(PASSWORD, text)
        self.assertNotIn("password_hash", text)
        self.assertNotIn("Encrypted", text)
        a = VehicleAccount.objects.get()
        self.assertTrue(vpc.check_password(a, PASSWORD))
        log = AuditLog.objects.filter(module="user_management", action="create").latest("id")
        self.assertTrue(log.record_description.startswith("Vehicle portal login: created fleet.mgr"))
        self.assertNotIn(PASSWORD, str(log.new_values) + log.record_description)

    def test_validation(self):
        self.create()
        cases = (
            ({"username": "ab"}, 400, "invalid"),
            ({"username": "has space"}, 400, "invalid"),
            ({"username": "x" * 41}, 400, "invalid"),
            ({"username": "FLEET.MGR"}, 409, "username_taken"),
            ({"username": "VP_ADMIN"}, 409, "username_hr"),  # an HR login's username
            ({"username": "new.one", "password": "short1"}, 400, "invalid"),
            ({"username": "new.one", "password": "lettersonly"}, 400, "invalid"),
            ({"username": "new.one", "password": "12345678"}, 400, "invalid"),
            ({"username": "new.one", "name": " "}, 400, "invalid"),
            ({"username": "new.one", "email": "not-an-email"}, 400, "invalid"),
            ({"username": "new.one", "phone": "call me"}, 400, "invalid"),
            ({"username": "new.one", "employeeId": 999999}, 404, "employee_not_found"),
            ({"username": "new.one", "branchId": 999999}, 404, "branch_not_found"),
            ({"username": "new.one", "permissions": {"payroll": "edit"}}, 400, "invalid"),
            ({"username": "new.one", "permissions": {"fleet": "admin"}}, 400, "invalid"),
            ({"username": "new.one", "permissions": "edit"}, 400, "invalid"),
            ({"username": "new.one", "permissions": {t: "hidden" for t in FULL}}, 400, "no_access"),
        )
        for body, status, code in cases:
            r = self.create(**body)
            self.assertEqual((r.status_code, r.json().get("code")), (status, code), body)
        self.assertEqual(VehicleAccount.objects.count(), 1)

    def test_list_filters_and_numbers(self):
        a = self.account(branch=self.branch, phone="98400")
        self.account(username="night.shift", name="Night Desk", is_active=False)
        self.token()
        rows = self.admin_call("get").json()
        self.assertEqual([r["username"] for r in rows], ["fleet.mgr", "night.shift"])
        mine = rows[0]
        self.assertEqual((mine["openSessions"], mine["canDelete"]), (1, False))
        self.assertIsNotNone(mine["lastSeenAt"])
        self.assertEqual([r["id"] for r in self.admin_call("get", "", {"status": "active"}).json()], [a.id])
        self.assertEqual([r["username"] for r in self.admin_call("get", "", {"status": "inactive"}).json()],
                         ["night.shift"])  # fmt: skip
        self.assertEqual([r["id"] for r in self.admin_call("get", "", {"branchId": self.branch.pk}).json()], [a.id])
        self.assertEqual([r["username"] for r in self.admin_call("get", "", {"branchId": "all"}).json()],
                         ["night.shift"])  # fmt: skip
        self.assertEqual([r["id"] for r in self.admin_call("get", "", {"q": "98400"}).json()], [a.id])
        detail = self.admin_call("get", f"/{a.id}").json()
        self.assertEqual(len(detail["sessions"]), 1)
        self.assertEqual(detail["sessions"][0]["deviceLabel"], "Chrome on Windows")
        self.assertEqual(self.admin_call("get", "/999999").status_code, 404)

    def test_patch_changes_and_audits(self):
        a = self.account()
        r = self.admin_call("patch", f"/{a.id}", {"name": "Fleet Head", "branchId": self.other_branch.pk,
                                                   "permissions": {"settings": "edit"}})  # fmt: skip
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()["name"], r.json()["branch"]["id"]), ("Fleet Head", self.other_branch.pk))
        self.assertEqual(r.json()["permissionsSummary"], "Full access")
        log = AuditLog.objects.filter(module="user_management", action="update").latest("id")
        self.assertIn("name", log.record_description)
        self.assertEqual(log.old_values["name"], "Fleet Manager")
        # back to every branch
        r = self.admin_call("patch", f"/{a.id}", {"branchId": None})
        self.assertIsNone(r.json()["branch"])
        # a username change: same rules
        self.assertEqual(self.admin_call("patch", f"/{a.id}", {"username": "vp_admin"}).json()["code"], "username_hr")
        a.refresh_from_db()
        self.assertIsNotNone(a.updated_at)

    def test_delete_only_a_never_used_login_else_switch_it_off(self):
        fresh = self.account(username="never.used")
        r = self.admin_call("delete", f"/{fresh.id}")
        self.assertEqual(r.json(), {"deleted": True, "deactivated": False})
        self.assertFalse(VehicleAccount.objects.filter(pk=fresh.id).exists())
        used = self.account()
        token = self.token()
        r = self.admin_call("delete", f"/{used.id}")
        self.assertEqual((r.json()["deleted"], r.json()["deactivated"], r.json()["signedOut"]), (False, True, 1))
        self.assertFalse(r.json()["account"]["isActive"])
        self.assertTrue(VehicleAccount.objects.filter(pk=used.id).exists())
        self.assertEqual(self.client.get("/api/vehicle-portal/me", **bearer(token)).status_code, 401)

    def test_password_reset(self):
        a = self.account()
        self.assertEqual(self.admin_call("post", f"/{a.id}/password", {"password": "short"}).status_code, 400)
        r = self.admin_call("post", f"/{a.id}/password", {"password": "Brand9new"})
        self.assertEqual((r.status_code, r.json()["signedOut"]), (200, 0))
        self.assertEqual(self.login("fleet.mgr", PASSWORD).status_code, 401)
        self.assertEqual(self.login("fleet.mgr", "Brand9new").status_code, 200)
        log = AuditLog.objects.filter(module="user_management").latest("id")
        self.assertNotIn("Brand9new", str(log.new_values) + log.record_description)

    def test_reveal_is_audited_and_fails_closed(self):
        a = self.account()
        r = self.admin_call("post", f"/{a.id}/reveal-password")
        self.assertEqual((r.status_code, r.json()), (200, {"password": PASSWORD}))
        self.assertEqual(r["Cache-Control"], "no-store")
        log = AuditLog.objects.filter(action="view_password").latest("id")
        self.assertEqual(log.module, "user_management")
        self.assertNotIn(PASSWORD, log.record_description or "")
        # no copy, or a copy the current secret cannot read: 409, nothing shown, nothing logged
        for stored in ("gAAAAA-not-a-real-token", None):
            VehicleAccount.objects.filter(pk=a.pk).update(password_encrypted=stored)
            count = AuditLog.objects.filter(action="view_password").count()
            r = self.admin_call("post", f"/{a.id}/reveal-password")
            self.assertEqual((r.status_code, r.json()["code"]), (409, "not_stored"))
            self.assertEqual(AuditLog.objects.filter(action="view_password").count(), count)
        self.assertFalse(self.admin_call("get", f"/{a.id}").json()["passwordViewable"])

    def test_sessions_and_login_history(self):
        a = self.account()
        token = self.token()
        self.token()
        self.client.post("/api/vehicle-portal/logout", **bearer(token))
        self.login("fleet.mgr", "Wrong1234")
        sessions = self.admin_call("get", f"/{a.id}/sessions").json()
        self.assertEqual((len(sessions["items"]), sessions["openCount"]), (2, 1))
        self.assertEqual(sorted(s["isOpen"] for s in sessions["items"]), [False, True])
        self.assertEqual(len(self.admin_call("get", f"/{a.id}/sessions", {"open": "1"}).json()["items"]), 1)
        history = self.admin_call("get", f"/{a.id}/login-history").json()
        self.assertEqual(history["total"], 3)
        self.assertEqual([h["success"] for h in history["items"]], [False, True, True])
        self.assertEqual(self.admin_call("get", f"/{a.id}/login-history", {"page": "x"}).status_code, 400)


class HelperTests(TestCase):
    def test_permissions_cleaning_and_summary(self):
        self.assertEqual(clean_permissions(None)["settings"], "view")
        self.assertEqual(clean_permissions({"fleet": "view"}, FULL)["fleet"], "view")
        self.assertEqual(summary(FULL), "Full access")
        self.assertEqual(summary({t: "view" for t in FULL}), "View only")
        self.assertEqual(vpc.username_problem(" A.b-c_1 ")[0], "a.b-c_1")
        self.assertIsNone(vpc.password_problem("abcdefg1"))
