import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BIRTHDAY_DETAIL, OT_SHIFT_DETAIL } from "@/components/compensation-detail/fixtures";
import type { ApprovalProgress } from "@/lib/approval-workflow";
import { claim, compUse, malaEntitlement, placementCalendar, placementSource } from "../fixtures";
import {
  bodiesOf,
  click,
  freezeClock,
  installBrowserStubs,
  installWorld,
  mountPage,
  must,
  params,
  q,
  text,
  typeInto,
  unmountPage,
  waitFor,
  type World,
} from "../harness";
import { rowKeys } from "./leave-test-utils";

// Compensation request details (owner brief 2026-12-02) on the Compensation pages: the Claims drawer shows the shared
// Compensation details panel (the day earned and why, the day asked for, every punch, the trail) when the server sends
// `compDetail`, with HR's Approve / Reject of a date HR chose right there; the reject dialog shows what is being rejected;
// the open compensation days of Choose date and the Birthday Compensation placements open the same details in place. A
// row without `compDetail` (an older server) keeps today's view.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn() }));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: null }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

let world: World;

beforeAll(installBrowserStubs);

beforeEach(() => {
  vi.clearAllMocks();
  freezeClock();
  world = installWorld(h.fetch);
});

afterEach(() => {
  expect(world.unexpected).toEqual([]);
  unmountPage();
  vi.useRealTimers();
});

const HOLIDAY = "/hr/compensation/compensation-leave/holiday-work";
const PLACE = "/api/compensation/placements";

const hrTurn: ApprovalProgress = {
  workflow: "compensation_placement",
  label: "Compensation days (chosen dates)",
  enabled: true,
  steps: [
    { index: 0, roles: ["hod"], mandatory: true, state: "approved", label: "HOD" },
    { index: 1, roles: ["hr"], mandatory: true, state: "pending", label: "HR" },
  ],
  currentStep: 1,
  waitingFor: ["hr"],
  canAct: { hod: false, hr: true },
  canReject: { hod: false, hr: true },
  hrTurn: true,
  hrPermitted: true,
};

/** The employee's own Type 2 claim on a chosen date, approved by the Department Head, now at HR's step. */
const withDetail = () =>
  claim(3011, {
    employeeId: 22,
    employeeCode: "E22",
    employeeName: "Gopal Das",
    kind: "ot_shift",
    workDate: "2026-10-05",
    useDate: "2026-10-20",
    useShifts: 0.5,
    hrStep: true,
    stage: "hr",
    statusLabel: "Approved by the Department Head, waiting for HR",
    raisedByRole: "employee",
    approval: hrTurn,
    compDetail: OT_SHIFT_DETAIL,
  });

async function openClaims(url = `${HOLIDAY}/claims`) {
  // every kind: Applied lists Sunday / holiday work by default (2026-12-02)
  mountPage(url.includes("hkind=") ? url : `${url}${url.includes("?") ? "&" : "?"}hkind=all`);
  await waitFor(() => rowKeys("claims-table").length > 0, "the claims");
}

describe("the Claims drawer", () => {
  beforeEach(() => {
    world.claims.push(withDetail());
  });

  it("shows the claim's full details: what it is, the day earned and why, the day asked for, every punch, the trail", async () => {
    await openClaims(`${HOLIDAY}/claims?hclaim=3011`);
    await waitFor(() => !!q("claim-drawer-detail"), "the details");
    expect(text(q("claim-drawer-meta"))).toBe("Claim #3011 · Cutting · Head Office");
    expect(text(q("claim-drawer-detail-type"))).toBe("OT shift compensation (Type 2)");
    expect(text(q("claim-drawer-detail-value"))).toBe("0.50 shift");
    expect(text(q("claim-drawer-detail-why"))).toContain("2 h 40 min past the shift end");
    expect(text(q("claim-drawer-detail-requested"))).toContain("Thu 3 Dec 2026 · Full day");
    expect(text(q("claim-drawer-detail-submitted"))).toContain("by Asha K (Employee)");
    expect(must("claim-drawer-detail-earned-day-punches").querySelectorAll("li")).toHaveLength(3);
    expect(text(q("claim-drawer-detail-trail-1"))).toContain("Suresh Raj");
    // the pipeline graphic heads the Approval part; the old parts are not drawn twice
    expect(must("claim-drawer-detail-approval").querySelector('[data-testid="approval-trail"]')).not.toBeNull();
    expect(q("claim-drawer-claim")).toBeNull();
    expect(q("claim-drawer-source")).toBeNull();
    // the balance and the way to the OT record stay
    expect(q("claim-drawer-ledger")).not.toBeNull();
    expect(must("claim-drawer-source-link").getAttribute("href")).toBe(
      "/hr/compensation/ot-detection/type-2?month=10&year=2026",
    );
  });

  it("offers HR's Approve with the details in view, and sends it to the placement's decision endpoint", async () => {
    await openClaims(`${HOLIDAY}/claims?hclaim=3011`);
    await waitFor(() => !!q("claim-drawer-approve-3011"), "the drawer's Approve");
    expect(must("claim-drawer-approve-3011").querySelector("svg")).not.toBeNull();
    expect(text(q("claim-drawer-reject-3011"))).toBe("Reject");
    // the claim is with HR: nothing to withdraw
    expect(q("claim-drawer-withdraw")).toBeNull();
    click(must("claim-drawer-approve-3011"));
    await waitFor(() => bodiesOf(world, "PATCH", `${PLACE}/3011/decision`).length === 1, "the decision");
    expect(bodiesOf(world, "PATCH", `${PLACE}/3011/decision`)[0]).toEqual({ status: "approved" });
  });

  it("Reject from the drawer closes it and asks for the reason beside what is being rejected", async () => {
    await openClaims(`${HOLIDAY}/claims?hclaim=3011`);
    await waitFor(() => !!q("claim-drawer-reject-3011"), "the drawer's Reject");
    click(must("claim-drawer-reject-3011"));
    await waitFor(() => !!q("claim-reject-dialog"), "the reason dialog");
    expect(params().hclaim ?? "").toBe("");
    const details = must("claim-reject-details");
    expect(text(details.querySelector('[data-testid="claim-reject-comp-type"]'))).toBe(
      "OT shift compensation (Type 2)",
    );
    expect(text(details)).toContain("OT on Mon 16 Nov 2026");
    // compact: what the request is, not the punches or the trail
    expect(details.querySelector('[data-testid="claim-reject-comp-attendance"]')).toBeNull();
    expect(details.querySelector('[data-testid="claim-reject-comp-approval"]')).toBeNull();
    typeInto(must("claim-reject-text") as HTMLTextAreaElement, "The day is needed for dispatch");
    click(must("claim-reject-confirm"));
    await waitFor(() => bodiesOf(world, "PATCH", `${PLACE}/3011/decision`).length === 1, "the decision");
    expect(bodiesOf(world, "PATCH", `${PLACE}/3011/decision`)[0]).toEqual({
      status: "rejected",
      comment: "The day is needed for dispatch",
    });
  });

  it("the row's Reject shows the same details", async () => {
    await openClaims();
    click(must("claim-reject-3011"));
    await waitFor(() => !!q("claim-reject-dialog"), "the reason dialog");
    expect(q("claim-reject-details")).not.toBeNull();
  });

  it("a claim without details (an older server) keeps today's drawer", async () => {
    // an approved claim is listed under Redeemed (2026-12-02)
    await openClaims(`${HOLIDAY}/redeemed?hclaim=3005`);
    await waitFor(() => !!q("claim-drawer-claim"), "the drawer");
    expect(q("claim-drawer-detail")).toBeNull();
    expect(q("claim-drawer-source")).not.toBeNull();
    expect(q("claim-drawer-approval")).not.toBeNull();
  });
});

describe("the open compensation days of Choose date", () => {
  it("open a day's full details in place; a day without them has no Details", async () => {
    world.placement = () => {
      const cal = placementCalendar(placementSource(), "2026-10");
      return {
        ...cal,
        placements: cal.placements.map((p) => (p.id === 77 ? { ...p, compDetail: OT_SHIFT_DETAIL } : p)),
      };
    };
    mountPage(`${HOLIDAY}/balance`);
    await waitFor(() => rowKeys("balance-table").length > 0, "the balances");
    click(must("balance-use-E21"));
    await waitFor(() => !!q("pc-placements"), "the open days");
    expect(q("pc-placement-detail-78-toggle")).toBeNull();
    click(must("pc-placement-detail-77-toggle"));
    expect(text(q("pc-placement-detail-77-type"))).toBe("OT shift compensation (Type 2)");
    expect(q("pc-placement-detail-77-attendance")).not.toBeNull();
  });
});

describe("the Birthday Compensation placements", () => {
  it("open a use's full details in place", async () => {
    world.birthdayComp[36] = malaEntitlement({
      employeeId: 36,
      employeeName: "Kavya Rao",
      birthday: "2026-10-12",
      state: "placed",
      canPlace: false,
      eligibleDates: [],
      uses: [
        compUse(42, {
          employeeId: 36,
          useDate: "2026-10-20",
          statusKey: "pending_hr",
          statusLabel: "Approved by the Department Head, waiting for HR",
          raisedByRole: "employee",
          canWithdraw: false,
          compDetail: BIRTHDAY_DETAIL,
        }),
        compUse(43, { employeeId: 36, useDate: "2026-10-21", canWithdraw: false }),
      ],
    });
    // every birthday: Available opens on the ones still to place (2026-12-02)
    mountPage("/hr/compensation/compensation-leave/birthdays/list?bperiod=week&boutcome=all");
    await waitFor(() => rowKeys("birthday-table").length > 0, "the birthdays");
    click(must("birthday-view-button-E36"));
    await waitFor(() => !!q("bc-uses"), "the placements");
    expect(q("bc-use-detail-43-toggle")).toBeNull();
    click(must("bc-use-detail-42-toggle"));
    expect(text(q("bc-use-detail-42-type"))).toBe("Birthday Compensation");
    expect(text(q("bc-use-detail-42-requested"))).toContain("Fri 20 Nov 2026 · First half");
  });
});
