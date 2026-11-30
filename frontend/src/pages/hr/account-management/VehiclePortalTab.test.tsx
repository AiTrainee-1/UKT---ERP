import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import AccountManagement from "@/pages/hr/AccountManagement";
import {
  apiError,
  click,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// Account Management -> Vehicle portal logins: the table (All Employees style, icon actions), create with the permission
// grid and its presets, edit, reset / view password (fail-closed), switch on / off, sign out everywhere, delete only a
// login that never signed in, and the sign-in history.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn() }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: null, token: "tok" }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("@/components/HrLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.setConfig({ testTimeout: 20_000 });

const perms = (level: string, settings = level) => ({
  dashboard: level,
  fleet: level,
  assignments: level,
  service: level,
  drivers: level,
  reports: level,
  settings,
});

const LOGINS = [
  {
    id: 1,
    name: "Transport in-charge",
    username: "transport.ho",
    phone: "9000000001",
    email: "",
    employee: { id: 7, name: "Arun Kumar", employeeCode: "30085" },
    branch: { id: 1, name: "Head Office", code: "HO", unit: "HO" },
    isActive: true,
    permissions: perms("edit", "view"),
    permissionsSummary: "6 edit, 1 view",
    passwordViewable: true,
    openSessions: 2,
    lastSeenAt: null,
    lastLoginAt: "2026-11-28T09:00:00+05:30",
    canDelete: false,
  },
  {
    id: 2,
    name: "Unit 2 driver desk",
    username: "u2.vehicles",
    phone: "",
    email: "desk@uktextiles.in",
    employee: null,
    branch: null,
    isActive: false,
    permissions: perms("view"),
    permissionsSummary: "View only",
    passwordViewable: false,
    openSessions: 0,
    lastSeenAt: null,
    lastLoginAt: null,
    canDelete: true,
  },
];

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[];
let overrides: Record<string, (c: Call) => unknown>;

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  overrides = {};
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const call = { method, url, body };
    calls.push(call);
    const [path] = url.split("?");
    const own = overrides[`${method} ${path}`];
    if (own) return own(call);
    if (method === "GET") {
      if (path === "/api/vehicle-portal-accounts") return JSON.parse(JSON.stringify(LOGINS));
      if (path === "/api/vehicle-portal-accounts/1/sessions")
        return {
          items: [
            {
              id: 11,
              deviceLabel: "Chrome on Windows",
              userAgent: "Mozilla",
              ipAddress: "10.0.0.5",
              createdAt: "2026-11-28T09:00:00+05:30",
              lastSeenAt: "2026-11-28T11:00:00+05:30",
              expiresAt: null,
              revokedAt: null,
              isOpen: true,
            },
          ],
          openCount: 1,
        };
      if (path === "/api/vehicle-portal-accounts/1/login-history")
        return {
          items: [
            { id: 1, at: "2026-11-28T09:00:00+05:30", success: true, ipAddress: "10.0.0.5" },
            { id: 2, at: "2026-11-28T08:59:00+05:30", success: false, ipAddress: "10.0.0.5" },
          ],
          total: 2,
        };
      if (path === "/api/branches") return [{ id: 1, name: "Head Office", isActive: true }];
      if (path === "/api/employees") return [];
      if (path === "/api/hr-users" || path === "/api/roles") return [];
      return [];
    }
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const writes = () => calls.filter((c) => c.method !== "GET");

async function openTab() {
  mount("/hr/account-management", AccountManagement);
  const tab = await (async () => {
    await waitFor(
      () => [...document.querySelectorAll('[role="tab"]')].some((b) => text(b).includes("Vehicle portal logins")),
      "the tab",
    );
    return [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((b) =>
      text(b).includes("Vehicle portal logins"),
    );
  })();
  await click(tab);
  await waitFor(() => !!q("vp-row-1"), "the logins");
}

describe("Account Management -> Vehicle portal logins", () => {
  it("is a tab of the page's one tab row, listing each login with its unit, employee, tabs and status", async () => {
    await openTab();
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(q("create-vehicle-login")).not.toBeNull();
    const first = must("vp-row-1");
    expect(text(first)).toContain("Transport in-charge");
    expect(text(first)).toContain("transport.ho");
    expect(text(first)).toContain("Head Office");
    expect(text(first)).toContain("Arun Kumar");
    expect(text(must("vp-tabs-1"))).toBe("6 edit, 1 view");
    expect(text(must("vp-status-1"))).toBe("Switched on");
    expect(text(first)).toContain("Signed in on 2 browsers");
    expect(text(must("vp-row-2"))).toContain("Every branch");
    expect(text(must("vp-status-2"))).toBe("Switched off");
    expect(text(must("vp-row-2"))).toContain("Never signed in");
    // the actions that fit each one
    expect(q("vp-signout-1")).not.toBeNull();
    expect(q("vp-signout-2")).toBeNull();
    expect(q("vp-delete-1")).toBeNull();
    expect(q("vp-delete-2")).not.toBeNull();
    expect(q("vp-reveal-1")).not.toBeNull();
    expect(q("vp-reveal-2")).toBeNull();
    expect(text(must("vehicle-portal-tab"))).toContain("/vehicle-login");
  });

  it("creates a login with a suggested password and the View only preset", async () => {
    overrides["POST /api/vehicle-portal-accounts"] = (c) => ({ ...LOGINS[1], id: 9, ...c.body });
    await openTab();
    await click(must("create-vehicle-login"));
    await waitFor(() => !!q("vp-login-dialog"), "the dialog");
    // the default: every tab edit, Settings view
    expect(must("vp-perm-settings-view").getAttribute("aria-checked")).toBe("true");
    expect(must("vp-perm-fleet-edit").getAttribute("aria-checked")).toBe("true");
    await click(must("vp-login-save"));
    expect(text(must("vp-login-dialog"))).toContain("Enter the name.");
    expect(text(must("vp-login-dialog"))).toContain("At least 3 characters.");
    expect(text(must("vp-login-dialog"))).toContain("At least 8 characters.");
    expect(writes()).toHaveLength(0);

    await typeInto(must("vp-name") as HTMLInputElement, "Transport HO");
    await typeInto(must("vp-username") as HTMLInputElement, "Transport.HO");
    expect((must("vp-username") as HTMLInputElement).value).toBe("transport.ho");
    await click(must("vp-password-generate"));
    const password = (must("vp-password-input") as HTMLInputElement).value;
    expect(password).toHaveLength(12);
    expect(q("vp-password-strength")).not.toBeNull();
    await click(must("vp-preset-view"));
    expect(must("vp-perm-dashboard-view").getAttribute("aria-checked")).toBe("true");
    await click(must("vp-perm-reports-hidden"));
    await click(must("vp-login-save"));
    await waitFor(() => writes().length === 1, "the create");
    expect(writes()[0]).toMatchObject({ method: "POST", url: "/api/vehicle-portal-accounts" });
    expect(writes()[0].body).toMatchObject({
      name: "Transport HO",
      username: "transport.ho",
      password,
      employeeId: null,
      branchId: null,
      permissions: { ...perms("view"), reports: "hidden" },
    });
  });

  it("shows a taken username on its field", async () => {
    overrides["POST /api/vehicle-portal-accounts"] = () => {
      throw apiError(409, { error: "An HR login already uses this username.", code: "username_hr" });
    };
    await openTab();
    await click(must("create-vehicle-login"));
    await waitFor(() => !!q("vp-login-dialog"), "the dialog");
    await typeInto(must("vp-name") as HTMLInputElement, "Admin copy");
    await typeInto(must("vp-username") as HTMLInputElement, "admin");
    await typeInto(must("vp-password-input") as HTMLInputElement, "Vehicle2026");
    await click(must("vp-login-save"));
    await waitFor(() => !!q("vp-login-error"), "the refusal");
    expect(text(must("vp-login-dialog"))).toContain("An HR login already uses this username.");
  });

  it("edits a login without touching its password", async () => {
    overrides["PATCH /api/vehicle-portal-accounts/1"] = (c) => ({ ...LOGINS[0], ...c.body });
    await openTab();
    await click(must("vp-edit-1"));
    await waitFor(() => !!q("vp-login-dialog"), "the dialog");
    expect(q("vp-password-input")).toBeNull();
    expect((must("vp-name") as HTMLInputElement).value).toBe("Transport in-charge");
    await click(must("vp-perm-settings-edit"));
    await click(must("vp-login-save"));
    await waitFor(() => writes().length === 1, "the save");
    expect(writes()[0]).toMatchObject({ method: "PATCH", url: "/api/vehicle-portal-accounts/1" });
    expect(writes()[0].body).not.toHaveProperty("password");
    expect(writes()[0].body).toMatchObject({ branchId: 1, employeeId: 7, permissions: perms("edit") });
  });

  it("resets and shows the password (and says when it cannot be shown)", async () => {
    overrides["POST /api/vehicle-portal-accounts/1/password"] = () => ({ account: LOGINS[0], signedOut: 2 });
    overrides["POST /api/vehicle-portal-accounts/1/reveal-password"] = () => ({ password: "Vehicle2026" });
    await openTab();
    await click(must("vp-reset-1"));
    await waitFor(() => !!q("vp-reset-dialog"), "the reset dialog");
    await typeInto(must("vp-reset-input") as HTMLInputElement, "short");
    await click(must("vp-reset-save"));
    expect(text(must("vp-reset-dialog"))).toContain("At least 8 characters.");
    await typeInto(must("vp-reset-input") as HTMLInputElement, "NewPass2026");
    await click(must("vp-reset-save"));
    await waitFor(() => writes().length === 1, "the reset");
    expect(writes()[0]).toMatchObject({
      url: "/api/vehicle-portal-accounts/1/password",
      body: { password: "NewPass2026" },
    });
    await waitFor(() => !q("vp-reset-dialog"), "the dialog to close");

    await click(must("vp-reveal-1"));
    await waitFor(() => !!q("vp-reveal-password"), "the password");
    expect(text(must("vp-reveal-password"))).toBe("Vehicle2026");
  });

  it("fails closed when no copy of the password is kept", async () => {
    overrides["POST /api/vehicle-portal-accounts/1/reveal-password"] = () => {
      throw apiError(409, { error: "No readable copy of this password is kept.", code: "not_stored" });
    };
    await openTab();
    await click(must("vp-reveal-1"));
    await waitFor(() => !!q("vp-reveal-error"), "the refusal");
    expect(text(must("vp-reveal-error"))).toBe("Not stored: reset the password to set a viewable one.");
    expect(q("vp-reveal-password")).toBeNull();
  });

  it("switches off, signs out everywhere, deletes a never-used login, and shows the sign-in history", async () => {
    overrides["PATCH /api/vehicle-portal-accounts/1"] = () => ({ ...LOGINS[0], isActive: false });
    overrides["POST /api/vehicle-portal-accounts/1/sign-out-everywhere"] = () => ({ signedOut: 2 });
    overrides["DELETE /api/vehicle-portal-accounts/2"] = () => ({ deleted: true, deactivated: false });
    await openTab();
    await click(must("vp-toggle-1"));
    await waitFor(() => writes().length === 1, "the switch");
    expect(writes()[0]).toMatchObject({ method: "PATCH", body: { isActive: false } });

    await click(must("vp-signout-1"));
    await waitFor(() => !!q("vp-confirm"), "the confirm");
    await click(must("vp-confirm-yes"));
    await waitFor(() => writes().length === 2, "the sign-out");
    expect(writes()[1].url).toBe("/api/vehicle-portal-accounts/1/sign-out-everywhere");
    await waitFor(() => !q("vp-confirm"), "the confirm to close");

    await click(must("vp-delete-2"));
    await waitFor(() => !!q("vp-confirm"), "the confirm");
    expect(text(must("vp-confirm"))).toContain("never signed in");
    await click(must("vp-confirm-yes"));
    await waitFor(() => writes().length === 3, "the delete");
    expect(writes()[2]).toMatchObject({ method: "DELETE", url: "/api/vehicle-portal-accounts/2" });
    await waitFor(() => !q("vp-confirm"), "the confirm to close");

    await click(must("vp-history-1"));
    await waitFor(() => !!q("vp-session-11"), "the sessions");
    expect(text(must("vp-session-11"))).toContain("Chrome on Windows");
    expect(text(must("vp-history-dialog"))).toContain("Wrong password");
  });
});
