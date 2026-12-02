// The request detail view and the list's status line (owner brief 2026-12-02): the employee with their phone and their
// Department Head's, a status banner that says who must act now and for how long, the facts, the approval timeline
// (submitted -> each step -> done, with approver, time, delay and remark), the kind's own details, the decision and its
// remarks, and HR's buttons as before. Built from the server's `contact` / `timeline` blocks, or from the item's own keys.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ApprovalProgress } from "@/lib/approval-workflow";
import { DetailDialog } from "./dialogs";
import type { HubItem, HubKind } from "./logic";
import type { ActionHandlers } from "./parts";
import RequestList from "./RequestList";

const phone = vi.hoisted(() => ({ value: false }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => phone.value }));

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

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  phone.value = false;
  document.body.innerHTML = "";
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
const buttonNames = (el: Element) => Array.from(el.querySelectorAll("button")).map((b) => text(b));

const NOW = new Date("2026-12-02T12:00:00+05:30");

const hrTurn: ApprovalProgress = {
  workflow: "leave",
  label: "Leave",
  enabled: true,
  steps: [
    { index: 0, roles: ["hod"], mandatory: true, state: "approved", label: "HOD" },
    { index: 1, roles: ["hr"], mandatory: true, state: "pending", label: "HR" },
  ],
  currentStep: 1,
  waitingFor: ["hr"],
  canAct: { hod: false, hr: true },
  canReject: { hod: false, hr: true },
};

const CONTACT = {
  employeePhone: "98765 43210",
  hod: { id: 7, name: "Suresh R", phone: "+91 90000 11111", designation: "Production Manager" },
};

// what the server sends for a leave the Department Head approved, now waiting for HR (spec "requests_hub_detail_spec")
const TIMELINE = {
  status: "pending",
  statusLabel: "Waiting for HR",
  submitted: { at: "2026-11-28T09:00:00+05:30", by: { name: "Asha Kumar", role: "employee" } },
  steps: [
    {
      key: "hod",
      label: "Department Head",
      state: "approved",
      actor: { name: "Suresh R", role: "hod" },
      expected: null,
      at: "2026-11-29T10:00:00+05:30",
      waitedSeconds: 90_000,
      waitedText: "1 day 1 h",
      comment: "Covered by Ravi",
    },
    {
      key: "hr",
      label: "HR",
      state: "pending",
      actor: null,
      expected: { name: "HR", phone: null },
      at: null,
      waitedSeconds: 266_400,
      waitedText: "3 days 2 h",
      comment: null,
    },
  ],
  current: {
    stepKey: "hr",
    label: "Waiting for HR",
    expected: { name: "HR", phone: null },
    since: "2026-11-29T10:00:00+05:30",
    pendingSeconds: 266_400,
    pendingText: "3 days 2 h",
    pendingDays: 3,
  },
  totalSeconds: null,
  totalText: null,
  remarks: "Covered by Ravi",
};

const make = (over: Partial<HubItem> = {}): HubItem => ({
  key: "leave-1",
  kind: "leave",
  id: 1,
  employee: {
    id: 1,
    code: "E001",
    name: "Asha Kumar",
    department: "Cutting",
    departmentId: 5,
    designation: "Operator",
    branch: "Unit1",
    branchId: 10,
    type: "staff",
    photoUrl: null,
  },
  label: "Sick Leave",
  summary: "2026-12-03 → 2026-12-04 · 2 days",
  reason: "Fever",
  reasonLabel: "Reason",
  requested: { from: "2026-12-03", to: "2026-12-04", note: "2 days", label: "Requested dates", precision: "day" },
  date: "2026-12-03",
  details: [{ label: "Leave type", value: "Sick Leave" }],
  status: "pending",
  rawStatus: "pending",
  statusLabel: null,
  queue: "hr",
  approval: hrTurn,
  submittedAt: "2026-11-28T09:00:00+05:30",
  decided: null,
  extra: {},
  contact: CONTACT,
  timeline: TIMELINE,
  ...over,
});

const KIND: HubKind = {
  key: "leave",
  label: "Leave",
  group: "Requests",
  access: "edit",
  mode: "quick",
  openPath: "/hr/leave?tab=leaves",
  openLabel: "Leave & Holiday",
  pipeline: "Employee → HOD → HR",
  enabled: true,
  waiting: 1,
  waitingHr: 1,
  waitingHod: 0,
  matched: 1,
  truncated: false,
};

const handlers = (): ActionHandlers & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    onApprove: (i) => calls.push(`approve:${i.key}`),
    onReject: (i) => calls.push(`reject:${i.key}`),
    onHandle: (i) => calls.push(`handle:${i.key}`),
    onOpenPage: (i, k) => calls.push(`open:${i.key}:${k.openPath}`),
  };
};

function openDetail(item: HubItem, h = handlers(), kind: HubKind = KIND) {
  mount(createElement(DetailDialog, { item, kind, now: NOW, busy: false, handlers: h, onClose: () => {} }));
  return { dialog: q("request-detail")!, h };
}

describe("the detail view", () => {
  it("heads with the employee, their phone and their Department Head's, each with copy and call", () => {
    openDetail(make());
    const person = q("request-person")!;
    expect(text(person)).toContain("Asha Kumar");
    expect(text(person)).toContain("E001");
    expect(text(person)).toContain("Cutting · Operator");
    expect(text(q("request-employee-phone-number"))).toBe("98765 43210");
    expect(q("request-employee-phone-call")!.getAttribute("href")).toBe("tel:9876543210");
    expect(q("request-employee-phone-copy")).not.toBeNull();
    const hod = q("request-hod")!;
    expect(text(hod)).toContain("Suresh R · Production Manager");
    expect(q("request-hod-call")!.getAttribute("href")).toBe("tel:+919000011111");
  });

  it("copies a number", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    openDetail(make());
    await act(async () => {
      q("request-hod-copy")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(writeText).toHaveBeenCalledWith("+91 90000 11111");
  });

  it("says whose approval is needed now and how long it has been pending, highlighted once overdue", () => {
    openDetail(make());
    const banner = q("request-status")!;
    expect(banner.getAttribute("data-tone")).toBe("overdue");
    expect(text(q("request-status-headline"))).toBe("Waiting for HR");
    expect(text(q("request-status-who"))).toBe("Approval needed from HR");
    expect(text(q("request-status-pending"))).toContain("Pending for 4 days 3 h");
    expect(text(q("request-status-stage"))).toContain("At this step for 3 days 2 h");
    expect(text(banner)).toContain("Waiting 4 days");
  });

  it("lists the facts: type, request date, the dates asked for, the moment sent and by whom, how long so far", () => {
    openDetail(make());
    const facts = text(q("request-facts"));
    expect(facts).toContain("Request type");
    expect(facts).toContain("Leave");
    expect(facts).toContain("Sick Leave");
    expect(text(q("request-requested"))).toBe("3 Dec 2026 to 4 Dec 2026 · 2 days");
    expect(facts).toContain("by Asha Kumar (Employee)");
    expect(facts).toContain("Pending for");
    expect(text(q("request-total"))).toBe("4 days 3 h");
  });

  it("draws the approval timeline: submitted, each step with its approver, time, delay and remark, then done", () => {
    openDetail(make());
    const timeline = q("request-timeline")!;
    expect(timeline.getAttribute("data-source")).toBe("server");
    const nodes = Array.from(timeline.querySelectorAll(":scope > li")).map((li) => [
      li.getAttribute("data-testid"),
      li.getAttribute("data-state"),
    ]);
    expect(nodes).toEqual([
      ["request-timeline-submitted", "done"],
      ["request-timeline-hod", "approved"],
      ["request-timeline-hr", "pending"],
      ["request-timeline-done", "pending"],
    ]);
    const hod = text(q("request-timeline-hod"));
    expect(hod).toContain("by Suresh R");
    expect(hod).toContain("Covered by Ravi");
    expect(text(q("request-timeline-hod-delay"))).toBe("1 day 1 h after it was submitted");
    expect(text(q("request-timeline-hr-delay"))).toBe("Waiting 3 days 2 h since the Department Head's decision");
    expect(text(q("request-timeline-done"))).toContain("Once HR decides");
  });

  it("keeps the kind's own details and HR's buttons, which act as before", () => {
    const { dialog, h } = openDetail(make());
    expect(text(q("request-reason"))).toBe("Fever");
    expect(text(q("request-kind-details"))).toContain("Leave type");
    expect(buttonNames(dialog)).toEqual(expect.arrayContaining(["Approve", "Reject", "Open in Leave & Holiday"]));
    click(q("approve-leave-1"));
    click(q("reject-leave-1"));
    click(Array.from(dialog.querySelectorAll("button")).find((b) => text(b) === "Open in Leave & Holiday") ?? null);
    expect(h.calls).toEqual(["approve:leave-1", "reject:leave-1", "open:leave-1:/hr/leave?tab=leaves"]);
  });

  it("a finished request: the total time, the decision and its remark; skipped and not-required steps said quietly", () => {
    openDetail(
      make({
        status: "approved",
        rawStatus: "approved",
        queue: null,
        approval: { ...hrTurn, currentStep: null, waitingFor: [], canAct: { hod: false, hr: false } },
        decided: { by: "Meena", role: "hr", at: "2026-11-28T14:30:00+05:30", comment: "Get well soon" },
        timeline: {
          status: "approved",
          statusLabel: "Approved",
          submitted: { at: "2026-11-28T09:00:00+05:30", by: { name: "Asha Kumar", role: "employee" } },
          steps: [
            { key: "hod", label: "Department Head", state: "skipped", comment: "HR decided directly" },
            {
              key: "hr",
              label: "HR",
              state: "approved",
              actor: { name: "Meena", role: "hr" },
              at: "2026-11-28T14:30:00+05:30",
              waitedSeconds: 19_800,
              waitedText: "5 h 30 min",
              comment: "Get well soon",
            },
            { key: "md", label: "Managing Director", state: "not_required" },
          ],
          current: null,
          totalSeconds: 19_800,
          totalText: "5 h 30 min",
          remarks: "Get well soon",
        },
      }),
    );
    expect(q("request-status")!.getAttribute("data-tone")).toBe("approved");
    expect(text(q("request-status-done"))).toContain("took 5 h 30 min in all");
    expect(text(q("request-total"))).toBe("5 h 30 min");
    expect(q("request-timeline-hod")!.getAttribute("data-state")).toBe("skipped");
    expect(text(q("request-timeline-hod"))).toContain("HR decided directly");
    expect(text(q("request-timeline-md"))).toContain("Not required");
    expect(text(q("request-timeline-total"))).toBe("Total time 5 h 30 min");
    expect(text(q("decided-by"))).toContain("Meena (HR)");
    expect(text(q("request-remark"))).toBe("“Get well soon”");
    // nothing to decide any more: only the way to the module
    expect(buttonNames(q("request-detail")!)).not.toContain("Approve");
  });

  it("an older server (no contact, no timeline): the same view, built from the approval and the decision", () => {
    openDetail(make({ contact: undefined, timeline: undefined }));
    expect(q("request-employee-phone")).toBeNull();
    expect(q("request-timeline")!.getAttribute("data-source")).toBe("derived");
    expect(text(q("request-status-headline"))).toBe("Waiting for HR");
    expect(q("request-timeline-hr")!.getAttribute("data-state")).toBe("pending");
  });

  it("says why there is no Department Head (the server's note, else in its own words)", () => {
    const note = "No Department Head is assigned to this employee.";
    openDetail(make({ contact: { employeePhone: null, hod: null, hodNote: note } }));
    expect(text(q("request-employee-phone-number"))).toBe("No phone number on record");
    expect(q("request-employee-phone-call")).toBeNull();
    expect(text(q("request-hod"))).toContain(note);
  });

  it("without the server's note it still says there is no head", () => {
    openDetail(make({ contact: { employeePhone: null, hod: null } }));
    expect(text(q("request-hod"))).toContain("No Department Head set for Cutting");
  });

  it("a shared 'Department Head or HR' step, an optional step, a record made by a correction, a step not reached", () => {
    const step = (over: Record<string, unknown>) => ({
      roles: [],
      mandatory: true,
      actor: null,
      expected: null,
      at: null,
      waitedSeconds: null,
      waitedText: null,
      comment: null,
      ...over,
    });
    openDetail(
      make({
        timeline: {
          status: "pending",
          statusLabel: "Waiting for the Department Head or HR",
          submitted: {
            at: "2026-12-02T09:00:00+05:30",
            by: { name: "HR", role: "hr", via: "attendance_correction" },
          },
          steps: [
            step({
              key: "hod_or_hr",
              label: "Department Head or HR",
              roles: ["hod", "hr"],
              mandatory: false,
              state: "pending",
              expected: { name: "Suresh R or HR", phone: "+91 90000 11111", role: "hod_or_hr" },
              waitedSeconds: 10_800,
              waitedText: "3 h",
              comment: "Optional step: HR can decide without waiting for it.",
            }),
            step({ key: "md", label: "Management", roles: ["md"], mandatory: false, state: "not_required" }),
          ],
          current: {
            stepKey: "hod_or_hr",
            label: "Waiting for the Department Head or HR",
            expected: { name: "Suresh R or HR", phone: "+91 90000 11111", role: "hod_or_hr" },
            since: "2026-12-02T09:00:00+05:30",
            pendingSeconds: 10_800,
            pendingText: "3 h",
            pendingDays: 0,
            openSeconds: 10_800,
            openText: "3 h",
            openDays: 0,
          },
        },
      }),
    );
    expect(text(q("request-status-who"))).toBe("Approval needed from Suresh R or HR");
    expect(q("request-status-call")!.getAttribute("href")).toBe("tel:+919000011111");
    expect(text(q("request-status-note"))).toBe("Optional step: HR can decide without waiting for it.");
    expect(text(q("request-status-pending"))).toContain("Pending for 3 h");
    expect(q("request-status-stage")).toBeNull();
    expect(text(q("request-timeline-hod_or_hr"))).toContain("Department Head or HR (optional)");
    expect(text(q("request-timeline-hod_or_hr-note"))).toBe("Optional step: HR can decide without waiting for it.");
    expect(text(q("request-timeline-submitted"))).toContain("by HR · via an attendance correction");
    expect(text(q("request-timeline-md"))).toContain("Not required");
  });

  it("a step nobody reached says so, not 'Skipped'; a system actor without a name reads 'System'", () => {
    openDetail(
      make({
        status: "rejected",
        rawStatus: "rejected",
        timeline: {
          status: "expired",
          statusLabel: "Expired (its claim window ended)",
          submitted: { at: "2026-11-28T09:00:00+05:30", by: { name: "Asha Kumar", role: "employee" } },
          steps: [
            {
              key: "hod",
              label: "Department Head",
              roles: ["hod"],
              mandatory: true,
              state: "skipped",
              comment: "Not reached: the request expired first.",
            },
            {
              key: "system",
              label: "System",
              roles: [],
              mandatory: false,
              state: "rejected",
              actor: { name: null, role: "system" },
              at: "2026-11-30T09:00:00+05:30",
              waitedSeconds: 172_800,
              waitedText: "2 days",
              comment: "Window ended",
            },
          ],
          current: null,
          totalSeconds: 172_800,
          totalText: "2 days",
          finishedAt: "2026-11-30T09:00:00+05:30",
          remarks: "Window ended",
        },
      }),
    );
    expect(text(q("request-status-headline"))).toBe("Expired (its claim window ended)");
    expect(q("request-status")!.getAttribute("data-tone")).toBe("closed");
    expect(text(q("request-timeline-hod"))).toContain("Not reached");
    expect(text(q("request-timeline-hod"))).not.toContain("Skipped");
    expect(text(q("request-timeline-system"))).toContain("by System");
    expect(text(q("request-timeline-system-remark"))).toBe("“Window ended”");
    expect(text(q("request-timeline-done"))).toContain("Expired (its claim window ended)");
  });

  it("names the Department Head a request waits for, with a way to call them", () => {
    openDetail(
      make({
        queue: "hod",
        approval: {
          ...hrTurn,
          steps: [
            { index: 0, roles: ["hod"], mandatory: true, state: "pending", label: "HOD" },
            { index: 1, roles: ["hr"], mandatory: true, state: "waiting", label: "HR" },
          ],
          currentStep: 0,
          waitingFor: ["hod"],
          canAct: { hod: true, hr: false },
          canReject: { hod: true, hr: false },
        },
        timeline: undefined,
      }),
    );
    expect(text(q("request-status-headline"))).toBe("Waiting for the Department Head");
    expect(text(q("request-status-who"))).toBe("Approval needed from Suresh R (Department Head)");
    expect(q("request-status-call")!.getAttribute("href")).toBe("tel:+919000011111");
    expect(text(q("request-timeline-hod"))).toContain("Needs Suresh R");
    // HR cannot decide it yet: no buttons, and the reason why
    expect(buttonNames(q("request-detail")!)).not.toContain("Approve");
    expect(text(q("request-detail-actions"))).toContain("HR cannot decide it until that step is done");
  });
});

describe("the list's status line", () => {
  const kinds = { leave: KIND } as Record<string, HubKind>;
  const render = (items: HubItem[]) =>
    mount(createElement(RequestList, { items, kinds, now: NOW, busyKey: null, handlers: handlers(), onOpen: vi.fn() }));

  it("one line per request from its timeline, the wait amber once overdue, the chips kept", () => {
    render([make()]);
    const line = q("status-line-leave-1")!;
    expect(line.getAttribute("data-tone")).toBe("overdue");
    const [main, done] = Array.from(line.querySelectorAll("p")).map(text);
    // this step 3 days, the request 4 in all (the Department Head took a day)
    expect(main).toBe("Waiting for HR · 3 days · 4 days in all");
    expect(done).toMatch(/^HOD approved 29 Nov/);
    expect(text(q("request-leave-1"))).toContain("pending");
  });

  it("a decided one: each step's time, or who rejected it and why", () => {
    render([
      make({
        key: "leave-2",
        id: 2,
        status: "rejected",
        rawStatus: "rejected",
        queue: null,
        timeline: undefined,
        approval: {
          ...hrTurn,
          steps: [
            { index: 0, roles: ["hod"], mandatory: true, state: "approved", label: "HOD", by: "Suresh R" },
            { index: 1, roles: ["hr"], mandatory: true, state: "rejected", label: "HR", by: "Meena" },
          ],
          currentStep: null,
          waitingFor: [],
          canAct: { hod: false, hr: false },
        },
        decided: { by: "Meena", role: "hr", at: "2026-12-02T11:24:00+05:30", comment: "Dates already taken" },
      }),
    ]);
    const line = q("status-line-leave-2")!;
    expect(line.getAttribute("data-tone")).toBe("rejected");
    expect(text(line)).toContain("Rejected by HR");
    expect(text(line)).toContain("HOD approved");
    expect(text(line)).toContain("“Dates already taken”");
  });

  it("is on the phone card too", () => {
    phone.value = true;
    render([make()]);
    expect(q("requests-cards")!.querySelector('[data-testid="status-line-leave-1"]')).not.toBeNull();
  });
});
