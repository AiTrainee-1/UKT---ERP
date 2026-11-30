import { cloneElement, type ReactElement } from "react";
import { Route, Switch } from "wouter";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import VehicleLogin from "./VehicleLogin";
import VehiclePortal from "./VehiclePortal";
import { VEHICLE_SESSION_KEYS, accountLevel, openTabs, resetVehicleSessionEnd, sessionEndReason } from "./client";
import { DASHBOARD, LOOKUPS } from "@/pages/hr/vehicles/fixtures";
import {
  click,
  here,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// The Company Vehicle portal: its own sign-in (/vehicle-login), the SAME vehicle pages in its own frame (/vehicle-portal)
// with the tabs the account may use, every call with the portal token only (never the HR one, never customFetch), a
// sign-in that ends going back to /vehicle-login (never "/"), and Sign out.

const h = vi.hoisted(() => ({ customFetch: vi.fn(), toast: vi.fn() }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: null, token: null }),
}));
// the HR client: the portal must never call it
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.customFetch,
}));
vi.mock("@/components/HrLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div data-testid="hr-layout">{children}</div>,
}));
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactElement<{ width?: number; height?: number }> }) =>
      cloneElement(children, { width: 400, height: 200 }),
  };
});

vi.setConfig({ testTimeout: 20_000 });

const ACCOUNT = {
  id: 3,
  name: "Transport in-charge",
  username: "transport.ho",
  branch: { id: 1, name: "Head Office" },
  permissions: { dashboard: "edit", fleet: "view", assignments: "hidden", service: "hidden", drivers: "hidden" },
};

type Seen = { method: string; url: string; auth: string | null; credentials?: string; body: unknown };
let seen: Seen[];
let answers: Record<string, (s: Seen) => Response>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeAll(installBrowserStubs);

beforeEach(() => {
  seen = [];
  answers = {};
  localStorage.clear();
  resetVehicleSessionEnd();
  h.customFetch.mockReset();
  h.customFetch.mockImplementation(async () => {
    throw new Error("the portal must not use customFetch");
  });
  h.toast.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const s: Seen = {
        method: (init?.method ?? "GET").toUpperCase(),
        url: String(input),
        auth: headers.get("authorization"),
        credentials: init?.credentials,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      };
      seen.push(s);
      const path = s.url.replace(/^https?:\/\/[^/]+/, "").split("?")[0];
      const own = answers[`${s.method} ${path}`];
      if (own) return own(s);
      if (path === "/api/vehicle-portal/me") return json(200, { account: ACCOUNT, token: "vtok-2" });
      if (path === "/api/vehicle-portal/logout") return json(200, { ok: true });
      if (path === "/api/vehicles/dashboard") return json(200, DASHBOARD);
      if (path === "/api/vehicles/lookups") return json(200, LOOKUPS);
      if (path === "/api/vehicles") return json(200, { items: [], total: 0, page: 1, pageSize: 500, counts: {} });
      return json(404, { error: "Not found" });
    }),
  );
});

afterEach(() => {
  unmount();
  vi.unstubAllGlobals();
});

/** The two portal addresses as App.tsx routes them (so a session that ends really leaves the portal). */
function Portal() {
  return (
    <Switch>
      <Route path="/vehicle-login" component={VehicleLogin} />
      <Route path="/vehicle-portal/*?" component={VehiclePortal} />
    </Switch>
  );
}

const signIn = (account = ACCOUNT, token = "vtok") => {
  localStorage.setItem(VEHICLE_SESSION_KEYS.token, token);
  localStorage.setItem(VEHICLE_SESSION_KEYS.account, JSON.stringify(account));
};
const tabLabels = () =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((b) => text(b.querySelector(".ptab-label")));

describe("the vehicle portal's sign-in", () => {
  it("signs in with the portal's own keys, never touching the HR sign-in", async () => {
    localStorage.setItem("uk_textile_token", "hr-token");
    answers["POST /api/vehicle-portal/login"] = () => json(200, { token: "vtok", expiresAt: null, account: ACCOUNT });
    mount("/vehicle-login", Portal);
    await typeInto(must("vehicle-username") as HTMLInputElement, " transport.ho ");
    await typeInto(must("vehicle-password") as HTMLInputElement, "Secret123");
    await click(must("vehicle-signin-submit"));
    await waitFor(() => here().startsWith("/vehicle-portal"), "the portal");
    const login = seen.find((s) => s.url.endsWith("/api/vehicle-portal/login"))!;
    expect(login.auth).toBeNull();
    expect(login.credentials).toBe("omit");
    expect(login.body).toEqual({ username: "transport.ho", password: "Secret123" });
    // the portal opened and its GET me renewed the token: still the portal's own key
    expect(localStorage.getItem(VEHICLE_SESSION_KEYS.token)).toMatch(/^vtok/);
    expect(JSON.parse(localStorage.getItem(VEHICLE_SESSION_KEYS.account)!)).toMatchObject({
      name: "Transport in-charge",
    });
    expect(localStorage.getItem("uk_textile_token")).toBe("hr-token");
    expect(h.customFetch).not.toHaveBeenCalled();
  });

  it("says how long to wait after too many wrong tries, and why a sign-in ended", async () => {
    answers["POST /api/vehicle-portal/login"] = () => json(429, { error: "locked", code: "locked", retryAfter: 600 });
    mount("/vehicle-login", Portal);
    await typeInto(must("vehicle-username") as HTMLInputElement, "transport.ho");
    await typeInto(must("vehicle-password") as HTMLInputElement, "wrong");
    await click(must("vehicle-signin-submit"));
    await waitFor(() => !!q("vehicle-signin-error"), "the refusal");
    expect(text(must("vehicle-signin-error"))).toBe("Too many wrong tries. Try again in 10 minutes.");
    expect((must("vehicle-password") as HTMLInputElement).value).toBe("");
    unmount();

    signIn();
    mount("/vehicle-login?ended=switched_off", Portal);
    expect(text(must("vehicle-signin-ended"))).toContain("switched off by HR");
    await waitFor(() => localStorage.getItem(VEHICLE_SESSION_KEYS.token) === null, "the keys cleared");
  });

  it("sends a browser that is signed in straight to the portal", async () => {
    signIn();
    mount("/vehicle-login", Portal);
    await waitFor(() => here().startsWith("/vehicle-portal"), "the redirect");
  });
});

describe("the vehicle portal", () => {
  it("runs the vehicle pages in its own frame, with only the account's tabs and only the portal token", async () => {
    localStorage.setItem("uk_textile_token", "hr-token");
    signIn();
    mount("/vehicle-portal", Portal);
    await waitFor(() => !!q("vehicle-dashboard"), "the dashboard");
    expect(here()).toBe("/vehicle-portal/dashboard");
    // its own frame: the account and the unit, no HRMS layout
    expect(q("vehicle-portal")).not.toBeNull();
    expect(q("hr-layout")).toBeNull();
    expect(text(must("portal-account"))).toContain("Transport in-charge");
    expect(text(must("portal-branch"))).toBe("Head Office");
    // ONE row of tabs, only the ones the account may open
    expect(document.querySelectorAll('[role="tablist"]').length).toBe(1);
    expect(tabLabels()).toEqual(["Dashboard", "Vehicles"]);
    // every call: the portal token, no cookies, never the HR client
    await waitFor(() => seen.some((s) => s.url.includes("/api/vehicles/dashboard")), "the dashboard call");
    const vehicleCalls = seen.filter((s) => s.url.includes("/api/vehicles"));
    expect(vehicleCalls.length).toBeGreaterThan(0);
    for (const s of vehicleCalls) {
      expect(s.auth === "Bearer vtok" || s.auth === "Bearer vtok-2").toBe(true);
      expect(s.credentials).toBe("omit");
    }
    expect(seen.every((s) => s.auth !== "Bearer hr-token")).toBe(true);
    expect(h.customFetch).not.toHaveBeenCalled();
    // GET me renewed the token
    await waitFor(() => localStorage.getItem(VEHICLE_SESSION_KEYS.token) === "vtok-2", "the renewed token");
    // a card's link stays inside the portal
    await click(must("card-open-1"));
    await waitFor(() => here().startsWith("/vehicle-portal/fleet/1"), "the profile");
  });

  it("keeps a view-only tab view-only and leaves out a hidden one", async () => {
    signIn();
    mount("/vehicle-portal/fleet", Portal);
    await waitFor(() => !!q("fleet-tab"), "the fleet");
    expect(q("add-vehicle")).toBeNull();
    expect(text(must("tab-view-only"))).toContain("View only");
    unmount();
    signIn();
    mount("/vehicle-portal/assignments", Portal);
    await waitFor(() => here() === "/vehicle-portal/dashboard", "the first open tab");
  });

  it('goes back to the sign-in (never "/") when the server ends the sign-in', async () => {
    answers["GET /api/vehicles/dashboard"] = () => json(401, { error: "Signed out", code: "session_ended" });
    signIn();
    mount("/vehicle-portal/dashboard", Portal);
    await waitFor(() => here().startsWith("/vehicle-login"), "the sign-in");
    expect(here()).toBe("/vehicle-login?ended=signed_out");
    expect(localStorage.getItem(VEHICLE_SESSION_KEYS.token)).toBeNull();
  });

  it("signs out: the server is told, the keys are gone, the sign-in page says so", async () => {
    signIn();
    mount("/vehicle-portal/dashboard", Portal);
    await waitFor(() => !!q("portal-signout"), "the frame");
    await click(must("portal-signout"));
    await waitFor(() => here().startsWith("/vehicle-login"), "the sign-in");
    expect(here()).toBe("/vehicle-login?ended=signed_out");
    const out = seen.find((s) => s.url.endsWith("/api/vehicle-portal/logout"))!;
    expect(out.method).toBe("POST");
    expect(out.auth).toMatch(/^Bearer vtok/);
    expect(localStorage.getItem(VEHICLE_SESSION_KEYS.token)).toBeNull();
    expect(localStorage.getItem(VEHICLE_SESSION_KEYS.account)).toBeNull();
  });

  it("without a sign-in, goes to the sign-in page", async () => {
    mount("/vehicle-portal/dashboard", Portal);
    await waitFor(() => here() === "/vehicle-login", "the sign-in");
  });
});

describe("the portal client's rules", () => {
  it("reads the account's tabs (anything unnamed is hidden) and tells a session end from a tab refusal", () => {
    expect(accountLevel(ACCOUNT as never, "dashboard")).toBe("edit");
    expect(accountLevel(ACCOUNT as never, "settings")).toBe("hidden");
    expect(openTabs(ACCOUNT as never)).toEqual(["dashboard", "fleet"]);
    expect(sessionEndReason(401, { code: "session_ended" })).toBe("signed_out");
    expect(sessionEndReason(401, null)).toBe("expired");
    expect(sessionEndReason(401, { code: "account_disabled" })).toBe("switched_off");
    expect(sessionEndReason(401, { code: "account_revoked" })).toBe("switched_off");
    expect(sessionEndReason(403, { code: "permission_denied" })).toBeNull();
    expect(sessionEndReason(403, { code: "view_only" })).toBeNull();
    expect(sessionEndReason(403, { code: "branch_scope" })).toBeNull();
    expect(sessionEndReason(403, { error: "Your role may not do this." })).toBeNull();
  });
});
