// Compensation request details (owner brief 2026-12-02) in the Requests hub: a compensation request whose row carries the
// server's `compDetail` opens with the shared Compensation details panel (what it is worth, the day earned and why, every
// punch of both days) as its own details, under the sections every request has since 2026-12-02 (status, facts with the
// day asked for and the moment it was sent, the approval timeline, the reason); HR's Reject shows what is being rejected
// beside the reason. A row without `compDetail` (an older server) has the same view without the panel.

import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BIRTHDAY_DETAIL, OT_SHIFT_DETAIL } from "@/components/compensation-detail/fixtures";
import type { ApprovalProgress } from "@/lib/approval-workflow";
import ApprovedRequests from "../ApprovedRequests";
import { DetailDialog } from "./dialogs";
import { EMPTY_STATS, type HubItem, type HubKind, type HubResponse } from "./logic";
import type { ActionHandlers } from "./parts";

const h = vi.hoisted(() => ({ hub: null as unknown, fetch: vi.fn(), toast: vi.fn() }));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/PageRefreshBar", () => ({ RefreshButton: () => null }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: null }),
}));
vi.mock("@/components/ApprovalTrail", async (original) => ({
  ...(await original<typeof import("@/components/ApprovalTrail")>()),
  PipelineSummary: () => null,
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  useHubRequests: () => ({ data: h.hub, dataUpdatedAt: 1, isError: false, isPlaceholderData: false, refetch: vi.fn() }),
}));
vi.mock("./reminders", async (original) => ({
  ...(await original<typeof import("./reminders")>()),
  useHrReminders: () => ({ data: [] }),
}));
vi.mock("./hods/HodsTab", () => ({ default: () => null }));
vi.mock("./notify/NotifyTab", () => ({ default: () => null }));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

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

// what GET /api/hr-requests sends for the employee's Type 2 claim at HR's step, with its details
const ITEM: HubItem = {
  key: "compensation_placement-78",
  kind: "compensation_placement",
  id: 78,
  employee: {
    id: 5,
    code: "1001",
    name: "Asha K",
    department: "Cutting",
    departmentId: 2,
    designation: null,
    branch: "Head Office",
    branchId: 1,
    type: "staff",
    photoUrl: null,
  },
  label: "Shift compensation",
  summary: "2026-12-03 · 0.50 shift",
  reason: "Stock count after the shift",
  reasonLabel: "Reason",
  requested: { from: "2026-12-03", to: null, note: "0.50 shift", label: "Day off on", precision: "day" },
  date: "2026-12-03",
  details: [
    { label: "Day off on", value: "2026-12-03" },
    { label: "OT date", value: "2026-11-16" },
  ],
  status: "pending",
  rawStatus: "pending",
  statusLabel: "Approved by the Department Head, waiting for HR",
  queue: "hr",
  approval: hrTurn,
  submittedAt: "2026-11-25T04:30:08Z",
  decided: { by: "Suresh Raj", role: "hod", at: "2026-11-26T05:00:00Z", comment: "Count was needed" },
  extra: { claimKind: "ot_shift", raisedByRole: "employee" },
  compDetail: OT_SHIFT_DETAIL,
};

const KIND: HubKind = {
  key: "compensation_placement",
  label: "Compensation days (chosen dates)",
  group: "Compensation",
  access: "edit",
  canApprove: true,
  mode: "quick",
  openPath: "/hr/compensation/compensation-leave/holiday-work/claims",
  openLabel: "Compensation",
  pipeline: "HR → HOD → HR",
  enabled: true,
  waiting: 1,
  waitingHr: 1,
  waitingHod: 0,
  matched: 1,
  truncated: false,
};

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  vi.clearAllMocks();
  h.fetch.mockImplementation(async () => ({}));
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
});

function mount(node: React.ReactElement) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = (el: Element | null) => act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
const buttonNames = (el: Element) => Array.from(el.querySelectorAll("button")).map((b) => text(b));
const handlers = (): ActionHandlers => ({
  onApprove: vi.fn(),
  onReject: vi.fn(),
  onHandle: vi.fn(),
  onOpenPage: vi.fn(),
});

function openDetail(item: HubItem) {
  mount(
    createElement(DetailDialog, {
      item,
      kind: KIND,
      now: new Date("2026-11-27T06:00:00Z"),
      busy: false,
      handlers: handlers(),
      onClose: () => {},
    }),
  );
  return q("request-detail")!;
}

describe("the detail dialog of a compensation request", () => {
  it("shows the shared Compensation details: what it is, the day earned and why, every punch, the trail", () => {
    const dialog = openDetail(ITEM);
    expect(text(q("request-comp-detail-type"))).toBe("OT shift compensation (Type 2)");
    expect(text(q("request-comp-detail-value"))).toBe("0.50 shift");
    expect(text(q("request-comp-detail-why"))).toContain("2 h 40 min past the shift end");
    expect(q("request-comp-detail-earned-day-punches")!.querySelectorAll("li")).toHaveLength(3);
    expect(text(q("request-comp-detail-requested-day-note"))).toBe("Still to come");
    // where it stands, the date asked for, the moment it was sent and the reason: the dialog's own sections, the same for
    // every kind (2026-12-02), so the panel does not draw them twice
    expect(text(q("request-status-headline"))).toBe("Waiting for HR");
    expect(text(q("request-requested"))).toBe("3 Dec 2026 · 0.50 shift");
    expect(text(q("request-facts"))).toContain("by Asha K (Employee)");
    expect(text(q("request-reason"))).toBe("Stock count after the shift");
    for (const part of ["requested", "submitted", "reason", "approval", "status", "stage-chip"]) {
      expect(q(`request-comp-detail-${part}`), part).toBeNull();
    }
    // the approval timeline: the Department Head's approval with its remark, HR's step waiting now
    expect(q("request-timeline-hod")!.getAttribute("data-state")).toBe("approved");
    expect(text(q("request-timeline-hod"))).toContain("Suresh Raj");
    expect(text(q("request-timeline-hod"))).toContain("Count was needed");
    expect(q("request-timeline-hr")!.getAttribute("data-state")).toBe("pending");
    // and HR's buttons stay
    expect(buttonNames(dialog)).toEqual(expect.arrayContaining(["Approve", "Reject", "Open in Compensation"]));
  });

  it("reads the details from the row's extra too", () => {
    openDetail({ ...ITEM, compDetail: undefined, extra: { ...ITEM.extra, compDetail: BIRTHDAY_DETAIL } });
    expect(text(q("request-comp-detail-type"))).toBe("Birthday Compensation");
    // the status is the hub's own (the banner), not drawn again by the panel
    expect(q("request-comp-detail-status")).toBeNull();
    expect(text(q("request-status-headline"))).toBe("Waiting for HR");
  });

  it("keeps today's view for a row without details (an older server)", () => {
    openDetail({ ...ITEM, compDetail: undefined });
    expect(q("request-comp-detail")).toBeNull();
    expect(q("request-facts")).not.toBeNull();
    expect(text(q("request-requested"))).toBe("3 Dec 2026 · 0.50 shift");
    expect(q("decided-by")).not.toBeNull();
  });
});

describe("rejecting it on the Requests page", () => {
  const hub = (items: HubItem[]): HubResponse => ({
    kinds: [KIND],
    stats: { ...EMPTY_STATS, waiting: items.length, waitingHr: items.length },
    items,
    limit: 25,
    options: { branches: [], departments: [] },
    page: 1,
    pageSize: 25,
    total: items.length,
    pages: 1,
    focusItem: null,
  });

  function openPage() {
    window.history.replaceState(null, "", "/hr/requests?kind=compensation_placement");
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(ApprovedRequests))));
  }

  it("shows what is being rejected beside the reason, in short", async () => {
    h.hub = hub([ITEM]);
    openPage();
    click(q("reject-compensation_placement-78"));
    await settle();
    const details = q("request-reject-details")!;
    expect(details).not.toBeNull();
    expect(text(details.querySelector('[data-testid="request-reject-comp-type"]'))).toBe(
      "OT shift compensation (Type 2)",
    );
    expect(text(details)).toContain("OT on Mon 16 Nov 2026");
    expect(text(details)).toContain("Thu 3 Dec 2026 · Full day");
    expect(details.querySelector('[data-testid="request-reject-comp-attendance"]')).toBeNull();
    // the reason is still required and sent as before
    expect(q("request-reject-text")).not.toBeNull();
  });

  it("asks for the reason alone for a row without details", async () => {
    h.hub = hub([{ ...ITEM, compDetail: undefined }]);
    openPage();
    click(q("reject-compensation_placement-78"));
    await settle();
    expect(q("request-reject-dialog")).not.toBeNull();
    expect(q("request-reject-details")).toBeNull();
  });
});
