import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OvertimeClaim, OvertimeRow } from "@/lib/api-client/custom-hooks";
import { lockMutatingControls } from "@/lib/view-only-lock";
import { ot, placementCalendar, placementSource } from "../fixtures";
import {
  apiError,
  bodiesOf,
  click,
  freezeClock,
  installBrowserStubs,
  installWorld,
  mountPage,
  must,
  params,
  pickOption,
  q,
  settle,
  text,
  typeInto,
  unmountPage,
  waitFor,
  type World,
} from "../harness";
import { ASSIGN_RIGHT_NEEDED } from "./ot-assign-logic";

// OT compensation on a CHOSEN date (owner brief 2026-11-30), in jsdom with a fake server. From the OT claims date (5 Oct
// 2026 here) a Type 1 allowance is a balance item placed on a day (it moves that day's on-time limit by its minutes) and a
// Type 2 record's shift value is placed whole on one day. HR assigns either on a date and it applies at once: per row
// (Type 1 "Assign date", Type 2 "Choose date") or from an employee ("Assign compensation").

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  user: {
    current: null as {
      role: "hr";
      employeeId: null;
      permissions: Record<string, string>;
      approvalMode?: "explicit" | "legacy";
      approvals?: Record<string, boolean>;
    } | null,
  },
}));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: h.user.current }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

const FROM = "2026-10-05";
const OT_PAGE = "/hr/compensation/ot-detection";
const T1 = `${OT_PAGE}/type-1/allowance`;
const T2 = `${OT_PAGE}/type-2/waiting`;
const ASSIGN = "/api/compensation/ot/assign";
const CALENDAR = "/api/compensation/placements/calendar";

const claim = (over: Partial<OvertimeClaim>): OvertimeClaim => ({
  id: 700,
  kind: "ot_allowance",
  status: "pending",
  shifts: null,
  minutes: 30,
  raisedByRole: "hr",
  ...over,
});

const person = (id: number, name: string, over: Partial<OvertimeRow>): OvertimeRow =>
  ot(id, { employeeId: id, employeeCode: `E${id}`, employeeName: name, ...over });

const shiftRow = (over: Partial<OvertimeRow>): Partial<OvertimeRow> => ({
  otType: "shift",
  lastPunchOut: "21:30",
  otMinutes: 240,
  allowanceMinutes: 0,
  suggestedShifts: 0.5,
  creditShifts: 0.5,
  creditRule: "quarters",
  shiftMinutes: 480,
  status: "detected",
  statusLabel: "Detected",
  allowanceUsed: null,
  canAssign: true,
  claimable: true,
  claim: null,
  ...over,
});

/** October 2026 with the OT claims date on 5 Oct: every Type 1 row carries its standing (`claimStatus`). */
function month(): OvertimeRow[] {
  return [
    // earned before the OT claims date: the old automatic rule
    person(21, "Ravi Kumar", {
      date: "2026-10-01",
      claimStatus: "auto",
      allowanceStatus: "used",
      usedOn: "2026-10-02",
      usedMinutes: 15,
    }),
    person(22, "Sita Devi", { date: "2026-10-06", claimStatus: "available", canAssign: true, claim: null }),
    person(23, "Tara Singh", {
      date: "2026-10-08",
      claimStatus: "pending",
      useDate: "2026-10-16",
      stage: "hod",
      claimId: 701,
      claim: claim({ id: 701, raisedByRole: "employee", stage: "hod", useDate: "2026-10-16" }),
    }),
    person(24, "Uma Nair", {
      date: "2026-10-13",
      allowanceMinutes: 60,
      claimStatus: "used",
      useDate: "2026-10-15",
      claimId: 702,
      claim: claim({ id: 702, status: "approved", minutes: 60, useDate: "2026-10-15" }),
    }),
    // a rejected claim made it available again
    person(25, "Vel Murugan", {
      date: "2026-10-09",
      claimStatus: "available",
      canAssign: true,
      claim: claim({ id: 705, status: "rejected", raisedByRole: "employee" }),
    }),
    // Type 2: a whole shift by the quarters rule, claimable
    person(32, "Lokesh Rao", shiftRow({ date: "2026-10-09", otMinutes: 520, creditShifts: 1, suggestedShifts: 0.75 })),
    // Type 2: the employee's claim on a chosen day, approved by the Department Head, waiting for HR
    person(
      33,
      "Meera Pillai",
      shiftRow({
        date: "2026-10-10",
        claimable: false,
        claim: claim({
          id: 703,
          kind: "ot_shift",
          shifts: 0.5,
          minutes: null,
          raisedByRole: "employee",
          stage: "hr",
          useDate: "2026-10-15",
          useShifts: 0.5,
        }),
      }),
    ),
    // Sita's Type 2 record (for Assign compensation)
    ot(36, { employeeId: 22, employeeCode: "E22", employeeName: "Sita Devi", ...shiftRow({ date: "2026-10-12" }) }),
  ];
}

let world: World;

beforeAll(installBrowserStubs);

beforeEach(() => {
  vi.clearAllMocks();
  freezeClock();
  h.user.current = null;
  world = installWorld(h.fetch);
  world.ot = month();
  world.config.claims = { from: FROM };
  world.otConfig.otClaimsFrom = FROM;
});

afterEach(() => {
  expect(world.unexpected).toEqual([]);
  unmountPage();
  vi.useRealTimers();
});

async function open(url: string) {
  mountPage(url);
  await waitFor(() => !!q("ot-kpis"), "the OT tiles");
  await waitFor(() => text(q("ot-footnote")).includes("Claims apply from 5 Oct 2026"), "the claims date");
}

const button = (id: string) => must(id) as HTMLButtonElement;
const status = (id: string) => must(`ot-type1-use-${id}`);
const day = (date: string) => must(`pc-day-${date}`);
const calendarAsks = () =>
  world
    .requests()
    .filter((r) => r.split("?")[0] === CALENDAR)
    .map((r) => Object.fromEntries(new URLSearchParams(r.split("?")[1] ?? "")));
const testIds = (prefix: string) =>
  [...document.body.querySelectorAll(`[data-testid^="${prefix}"]`)].map((e) => e.getAttribute("data-testid"));

async function openAssignDate(id: string) {
  click(must(`ot1-assign-${id}`));
  await waitFor(() => !!q("pc-calendar"), "the allowance's calendar");
}

describe("Type 1: an allowance is placed on a chosen date", () => {
  it("lists every allowance with where it stands: automatic, available, waiting for the HOD for its day, used on its day", async () => {
    await open(T1);
    expect(status("E21-2026-10-01").getAttribute("data-status")).toBe("auto");
    expect(text(status("E21-2026-10-01"))).toBe("Automatic (before 5 Oct)");
    expect(text(must("ot-type1-sub-E21-2026-10-01"))).toBe("Used on 2 Oct 2026 (15 min)");
    expect(text(status("E22-2026-10-06"))).toBe("Available");
    expect(status("E25-2026-10-09").getAttribute("data-status")).toBe("available");
    expect(text(must("ot-type1-sub-E25-2026-10-09"))).toBe("Last claim rejected");
    expect(text(status("E23-2026-10-08"))).toBe("Waiting for HOD");
    expect(text(must("ot-type1-sub-E23-2026-10-08"))).toBe("For Fri 16 Oct");
    expect(text(status("E24-2026-10-13"))).toBe("Used on 15 Oct");
    // only an available allowance can be assigned; a claimed one links to its claim
    expect(testIds("ot1-assign-E")).toEqual(["ot1-assign-E22-2026-10-06", "ot1-assign-E25-2026-10-09"]);
    expect(must("ot1-claim-link-E23-2026-10-08").getAttribute("aria-label")).toContain("raised by the employee");
    // no tick boxes and no "Claim for employee": HR's assignment applies at once
    expect(must("ot-type1").querySelectorAll('button[role="checkbox"]')).toHaveLength(0);
    expect(q("ot1-claim")).toBeNull();
    expect(text(q("ot-type1"))).toContain("From 5 Oct 2026 an allowance is placed on a chosen day");
    expect(text(q("ot-kpi-earned"))).toContain("2 available · 1 with the HOD");
    expect(text(q("ot-kpi-used-value"))).toBe("2");
    expect(text(q("ot-footnote"))).toContain("OT is placed on a chosen day from 5 Oct 2026.");
  });

  it("filters by standing, keeps it in the address, and Reset clears it", async () => {
    await open(T1);
    pickOption(must("ot1-status"), "Waiting for HOD");
    expect(params().ot1status).toBe("hod");
    expect(testIds("ot-type1-row-")).toEqual(["ot-type1-row-E23-2026-10-08"]);
    pickOption(must("ot1-status"), "Available");
    expect(testIds("ot-type1-row-")).toEqual(["ot-type1-row-E22-2026-10-06", "ot-type1-row-E25-2026-10-09"]);
    pickOption(must("ot1-status"), "Automatic (old rule)");
    expect(testIds("ot-type1-row-")).toEqual(["ot-type1-row-E21-2026-10-01"]);
    click(must("ot-reset"));
    expect(params().ot1status).toBeUndefined();
    expect(testIds("ot-type1-row-")).toHaveLength(5);
  });

  it("Assign date opens the allowance's month: late days with their minutes, too late greyed with the reason, days to come open", async () => {
    await open(T1);
    await openAssignDate("E22-2026-10-06");
    expect(calendarAsks()).toEqual([{ employeeId: "22", source: "allowance:22" }]);
    expect(text(q("ota-title"))).toBe("Assign OT allowance to Sita Devi");
    expect(text(q("ota-source-title"))).toBe("OT allowance of Tue 6 Oct · 30 min");
    expect(text(q("ota-source-figures"))).toBe("30 min allowance");
    expect(text(q("ota-description"))).toContain("applies at once, with no Department Head step");
    // late within the allowance: open, with its minutes
    expect(day("2026-10-08").getAttribute("data-selectable")).toBe("true");
    expect(text(day("2026-10-08"))).toContain("+12m");
    expect(day("2026-10-08").getAttribute("aria-label")).toContain("late by 12 minutes");
    // late beyond it: greyed, with its minutes too
    expect(day("2026-10-09").getAttribute("data-selectable")).toBe("false");
    expect(text(day("2026-10-09"))).toContain("+45m");
    // on time, a Sunday: nothing to cover; today and the days to come: open
    expect(day("2026-10-12").getAttribute("data-selectable")).toBe("false");
    expect(day("2026-10-11").getAttribute("data-selectable")).toBe("false");
    expect(day("2026-10-14").getAttribute("data-selectable")).toBe("true");
    expect(day("2026-10-20").getAttribute("data-selectable")).toBe("true");
    expect(text(q("pc-calendar"))).toContain("Late, within the allowance");
    click(day("2026-10-09"));
    expect(text(q("pc-day-reason"))).toContain("more than the 30 min allowance covers");
    expect(button("ota-assign").disabled).toBe(true);
    click(day("2026-10-08"));
    expect(text(q("pc-day-note"))).toBe(
      "Late by 12 min (first punch 09:12): the 30 min allowance covers it, so the day is worked out again without the Late mark.",
    );
    expect(text(q("ota-summary"))).toBe(
      "Sita Devi's on-time limit on Thu 8 Oct moves by 30 min: arriving within it is not Late. Thu 8 Oct was late by 12 min: it is worked out again without the Late mark. It applies at once.",
    );
    expect(button("ota-assign").disabled).toBe(false);
  });

  it("Assign applies it at once: the employee, the source, the day and the reason go to the server, then the row reads Used", async () => {
    await open(T1);
    await openAssignDate("E22-2026-10-06");
    click(day("2026-10-20"));
    typeInto(must("ota-reason") as HTMLTextAreaElement, "  Asked by the employee ");
    click(must("ota-assign"));
    await waitFor(() => bodiesOf(world, "POST", ASSIGN).length === 1, "the request");
    expect(bodiesOf(world, "POST", ASSIGN)[0]).toEqual({
      employeeId: 22,
      source: "allowance:22",
      useDate: "2026-10-20",
      reason: "Asked by the employee",
    });
    await waitFor(() => !q("ota-dialog"), "the dialog to close");
    // the server's sentence, without its "Applied:" (the title says it)
    expect(h.toast).toHaveBeenCalledWith({
      title: "Applied",
      description: "The 30 min OT allowance of Sita Devi is placed on 2026-10-20.",
    });
    await waitFor(() => text(status("E22-2026-10-06")) === "Used on 20 Oct", "the row to read Used");
    expect(q("ot1-assign-E22-2026-10-06")).toBeNull();
  });

  it("stays open with the server's sentence when the day no longer fits, and reads the month again", async () => {
    world.on.set(`POST ${ASSIGN}`, () =>
      apiError(400, { error: "Thu 8 Oct is no longer late within the allowance.", code: "day_not_eligible" }),
    );
    await open(T1);
    await openAssignDate("E22-2026-10-06");
    click(day("2026-10-08"));
    click(must("ota-assign"));
    await waitFor(() => !!q("ota-error"), "the refusal");
    expect(text(q("ota-error"))).toBe("Thu 8 Oct is no longer late within the allowance.");
    await waitFor(() => calendarAsks().length === 2, "the month read again");
    expect(q("ota-dialog")).not.toBeNull();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it("is paused while Type 1 is switched off, with the reason and a link to the switch", async () => {
    world.otConfig.allowanceEnabled = false;
    await open(T1);
    expect(button("ot1-assign-E22-2026-10-06").disabled).toBe(true);
    expect(button("ot1-assign-E22-2026-10-06").getAttribute("aria-label")).toContain(
      "Type 1 (OT late-in allowance) is switched off in Settings → Compensation",
    );
    expect(must("ot1-pause").querySelector("a")!.getAttribute("href")).toBe(
      "/hr/settings?tab=compensation#allowance-enabled",
    );
    // a Type 2 value can still be assigned from an employee
    expect(button("ot1-assign-comp").disabled).toBe(false);
  });

  it("needs the OT shift compensation approval right (HR's assignment is an approval)", async () => {
    h.user.current = {
      role: "hr",
      employeeId: null,
      permissions: { compensation: "edit" },
      approvalMode: "explicit",
      approvals: {},
    };
    await open(T1);
    expect(button("ot1-assign-E22-2026-10-06").disabled).toBe(true);
    expect(button("ot1-assign-E22-2026-10-06").getAttribute("aria-label")).toContain(ASSIGN_RIGHT_NEEDED);
    expect(button("ot1-assign-comp").disabled).toBe(true);
    expect(button("ot1-assign-comp").title).toBe(ASSIGN_RIGHT_NEEDED);
    unmountPage();
    h.user.current = { ...h.user.current, approvals: { compensation_ot: true } };
    await open(T1);
    expect(button("ot1-assign-E22-2026-10-06").disabled).toBe(false);
  });

  it("is locked for a View Only role, and leaves the filters alone", async () => {
    await open(T1);
    lockMutatingControls(document.body);
    await settle();
    expect(button("ot1-assign-E22-2026-10-06").disabled).toBe(true);
    expect(button("ot1-assign-comp").disabled).toBe(true);
    expect((must("ot1-status") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("Type 2: Choose date sends the whole value for approval (the Department Head, then HR)", () => {
  it("opens the record's month beside Claim, takes only a day that holds the whole value, and never applies it", async () => {
    await open(T2);
    const place = button("ot2-place-E32-2026-10-09");
    // no dateless Claim for employee beside it any more (2026-12-02)
    expect(place.closest("td")).toBe(must("ot2-actions-E32-2026-10-09"));
    expect(q("ot2-claim-E32-2026-10-09")).toBeNull();
    expect(place.getAttribute("aria-label")).toBe(
      "Choose date: give Lokesh Rao this shift compensation (1 shift) on a day you pick. It is sent to the Department Head, then HR.",
    );
    click(place);
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    expect(calendarAsks()).toEqual([{ employeeId: "32", source: "overtime:32" }]);
    expect(text(q("ota-title"))).toBe("Send shift compensation of Lokesh Rao for approval");
    expect(text(q("ota-source-figures"))).toBe("1.00 shift, placed whole");
    expect(text(q("ota-description"))).toContain("Department Head, then HR");
    expect(text(q("ota-description"))).not.toContain("applies at once");
    expect(text(q("ota-approval-path"))).toBe("Approval: the Department Head, then HR.");
    // a half day holds only half of it
    expect(day("2026-10-06").getAttribute("data-selectable")).toBe("false");
    click(day("2026-10-06"));
    expect(text(q("pc-day-reason"))).toBe(
      "This day can take at most 0.50 shift: the 1.00 shift is placed whole on one day.",
    );
    // an absent day holds all of it
    expect(day("2026-10-05").getAttribute("data-selectable")).toBe("true");
    click(day("2026-10-05"));
    expect(text(q("ota-summary"))).toBe(
      "Lokesh Rao gets 1.00 shift off on Mon 5 Oct. It is sent to the Department Head, then HR: nothing is given until HR approves it.",
    );
    expect(text(must("ota-assign"))).toBe("Send for approval");
    expect(text(q("ota-footer-note"))).toBe("Send passes it to the Department Head, then HR.");
    click(must("ota-assign"));
    await waitFor(() => bodiesOf(world, "POST", ASSIGN).length === 1, "the request");
    expect(bodiesOf(world, "POST", ASSIGN)[0]).toEqual({
      employeeId: 32,
      source: "overtime:32",
      useDate: "2026-10-05",
    });
    await waitFor(() => !q("ota-dialog"), "the dialog to close");
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Sent for approval",
        description:
          "Sent to Suresh Raj for approval, then HR: 1.00 shift of OT compensation on 2026-10-05 for Lokesh Rao.",
      }),
    );
    expect(h.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Applied" }));
    // pending, not given: the record stays, waiting for the Department Head, then HR
    await waitFor(
      () => text(q("ot-type2-claim-E32-2026-10-09")).includes("Waiting for the Department Head"),
      "the record to show its pending claim",
    );
    expect(text(q("ot-type2-claim-E32-2026-10-09-day"))).toBe("Day off on Mon 5 Oct · 1.00 shift");
    expect(text(q("ot-type2-claim-E32-2026-10-09-hod"))).toBe("Department Head: Suresh Raj · then HR");
  });

  it("shows a record placed on a chosen date as Available to Choose date, with Choose date only (2026-12-02)", async () => {
    Object.assign(
      world.ot.find((r) => r.id === 32)!,
      {
        claimable: false,
        claimIn: "choose_date",
        claimProblem: "Use Choose date: HR picks the day; it goes to the Department Head, then HR.",
      },
    );
    await open(T2);
    const state = must("ot2-claim-state-E32-2026-10-09");
    expect(text(state)).toBe("Available to Choose date");
    expect(text(state)).not.toContain("Not claimable");
    expect(state.getAttribute("data-status")).toBe("available");
    expect(q("ot2-place-E32-2026-10-09")).not.toBeNull();
    expect(q("ot2-claim-E32-2026-10-09")).toBeNull();
  });

  it("shows an employee's claim waiting for HR with its day and value, and where to decide it", async () => {
    await open(T2);
    const cell = must("ot-type2-claim-E33-2026-10-10");
    expect(text(cell)).toContain("Waiting for HR");
    expect(text(must("ot-type2-claim-E33-2026-10-10-day"))).toBe("Day off on Thu 15 Oct · 0.50 shift");
    expect(must("ot-type2-claim-E33-2026-10-10-decide").getAttribute("href")).toBe(
      "/hr/requests?kind=compensation_placement&focus=703",
    );
    expect(q("ot2-place-E33-2026-10-10")).toBeNull();
  });
});

describe("Assign compensation: from an employee", () => {
  /** Opens the dialog from Type 1 and picks the employee by code. */
  async function pickEmployee(code: string) {
    click(must("ot1-assign-comp"));
    await waitFor(() => !!q("otac-dialog"), "the dialog");
    await waitFor(() => world.requests().some((r) => r.startsWith("/api/employees?")), "the staff list");
    await settle();
    click(must("otac-employee"));
    await waitFor(
      () => [...document.body.querySelectorAll("button")].some((b) => text(b).startsWith(code)),
      "the employee list",
    );
    click([...document.body.querySelectorAll("button")].find((b) => text(b).startsWith(code)));
    await waitFor(() => !!q("otac-balance") || !!q("otac-error"), "the employee's items");
  }

  it("lists staff only, shows what the employee has by type, and assigns the item picked on its calendar", async () => {
    await open(T1);
    await pickEmployee("E22");
    expect(world.requests()).toContain("/api/employees?status=active&employmentType=staff&lite=1");
    expect(world.requests()).toContain("/api/compensation/ot/balance?employeeId=22");
    expect(text(q("otac-figure-allowance"))).toContain("1 available · 30 min");
    expect(text(q("otac-figure-shift"))).toContain("1 available · 0.50 shift");
    // Type 1 first (the page it was opened from); the dropdown switches the type
    expect(text(q("otac-item-22"))).toContain("OT of Tue 6 Oct · 30 min");
    expect(q("otac-item-36")).toBeNull();
    pickOption(must("otac-type"), "OT shift (Type 2)");
    expect(text(q("otac-item-36"))).toContain("OT of Mon 12 Oct · 0.50 shift");
    expect(q("otac-item-22")).toBeNull();
    pickOption(must("otac-type"), "OT allowance (Type 1)");
    click(must("otac-item-22"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    expect(text(q("ota-title"))).toBe("Assign OT allowance to Sita Devi");
    // Back returns to the employee's items
    click(must("ota-back"));
    await waitFor(() => !!q("otac-items"), "the items");
    click(must("otac-item-22"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    click(day("2026-10-20"));
    click(must("ota-assign"));
    await waitFor(() => bodiesOf(world, "POST", ASSIGN).length === 1, "the request");
    expect(bodiesOf(world, "POST", ASSIGN)[0]).toEqual({
      employeeId: 22,
      source: "allowance:22",
      useDate: "2026-10-20",
    });
    await waitFor(() => !q("otac-dialog"), "the dialog to close");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Applied" }));
  });

  it("lists a worked Sunday among the Type 2 values and SENDS it to the Department Head, then HR (never applied)", async () => {
    const base = world.otBalance;
    world.otBalance = (employeeId) => {
      const balance = base(employeeId) as { shift: { available: number; items: unknown[] } };
      if (employeeId === 22) {
        balance.shift.items.push({
          type: "shift",
          recordId: 812,
          source: "overtime:812",
          workDate: "2026-10-11",
          shifts: 1,
          extraMinutes: null,
          lastPunch: "17:30",
          status: "available",
          statusLabel: "Sunday work",
          canClaim: true,
          offDay: true,
          workKind: "sunday",
          workLabel: "Sunday work",
          holidayName: null,
          compType: "sunday",
          suggestedShifts: 1,
        });
        balance.shift.available += 1;
      }
      return balance as Record<string, unknown>;
    };
    const ownPlacement = world.placement;
    world.placement = (qs) =>
      qs.get("source") === "overtime:812"
        ? placementCalendar(
            placementSource({
              type: "holiday_work",
              date: "2026-10-11",
              compType: "sunday",
              compTypeLabel: "Sunday compensation",
              title: "Sunday worked on Sun 11 Oct 2026",
              workDate: "2026-10-11",
              total: 1,
              left: 1,
              creditFixed: true,
              placesAtOnce: true,
              wholeValue: true,
              suggestedShifts: 1,
            }),
          )
        : ownPlacement(qs);
    world.on.set(`POST ${ASSIGN}`, () => ({
      claim: { id: 3700, kind: "holiday_work", status: "pending", stage: "hod", hrStep: true },
      message:
        "Sent to Suresh Raj for approval, then HR: 1.00 shift of Sunday / holiday work on 15 Oct 2026 for Sita Devi.",
    }));
    await open(T1);
    await pickEmployee("E22");
    pickOption(must("otac-type"), "OT shift (Type 2)");
    expect(text(q("otac-item-812"))).toContain("Sunday work of Sun 11 Oct · 1.00 shift");
    expect(text(q("otac-item-812"))).toContain("the Department Head, then HR");
    click(must("otac-item-812"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    expect(text(q("ota-title"))).toBe("Send sunday work of Sita Devi for approval");
    expect(text(q("ota-source-figures"))).toBe("System value 1.00 shift, placed whole");
    expect(text(q("ota-description"))).toContain("Department Head, then HR");
    click(day("2026-10-15"));
    expect(text(must("ota-assign"))).toBe("Send for approval");
    click(must("ota-assign"));
    await waitFor(() => bodiesOf(world, "POST", ASSIGN).length === 1, "the request");
    expect(bodiesOf(world, "POST", ASSIGN)[0]).toEqual({
      employeeId: 22,
      source: "overtime:812",
      useDate: "2026-10-15",
    });
    await waitFor(() => !q("otac-dialog"), "the dialog to close");
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Sent for approval",
        description:
          "Sent to Suresh Raj for approval, then HR: 1.00 shift of Sunday / holiday work on 15 Oct 2026 for Sita Devi.",
      }),
    );
    expect(h.toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Applied" }));
  });

  it("says so when the employee has nothing of that type to assign", async () => {
    await open(T1);
    await pickEmployee("E23");
    expect(text(q("otac-figure-allowance"))).toContain("None available");
    expect(text(q("otac-none"))).toBe(
      "No OT allowance of Tara Singh is available to assign. 1 waiting for the Department Head.",
    );
  });
});

describe("the claim window (2026-12-01)", () => {
  it("shows Claim by on an available allowance and Expired (grey) on one whose window ended, with no Assign date", async () => {
    Object.assign(
      world.ot.find((r) => r.id === 22)!,
      { expiresOn: "2026-11-08", usableFrom: "2026-10-01", usableUntil: "2026-10-31" },
    );
    world.ot.push(
      person(26, "Wasim Khan", {
        date: "2026-10-03",
        claimStatus: "expired",
        expiresOn: "2026-10-10",
        canAssign: false,
      }),
    );
    await open(T1);
    expect(text(must("ot-type1-sub-E22-2026-10-06"))).toBe("Claim by 8 Nov (for an October day)");
    expect(status("E26-2026-10-03").getAttribute("data-status")).toBe("expired");
    expect(text(status("E26-2026-10-03"))).toBe("Expired on 10 Oct");
    expect(status("E26-2026-10-03").querySelector('[data-tone="neutral"]')).not.toBeNull();
    expect(q("ot1-assign-E26-2026-10-03")).toBeNull();
    expect(text(q("ot-kpi-earned"))).toContain("1 expired");
    pickOption(must("ot1-status"), "Expired");
    expect(params().ot1status).toBe("expired");
    expect(testIds("ot-type1-row-")).toEqual(["ot-type1-row-E26-2026-10-03"]);
  });

  it("says in the Assign dialog until when the allowance can be used", async () => {
    Object.assign(
      world.ot.find((r) => r.id === 22)!,
      { expiresOn: "2026-11-08", usableFrom: "2026-10-01", usableUntil: "2026-10-31" },
    );
    await open(T1);
    await openAssignDate("E22-2026-10-06");
    expect(text(q("ota-use-by"))).toBe(
      "Claim by 8 Nov (for an October day): it can be used on a day from Thu 1 Oct to Sat 31 Oct.",
    );
  });

  it("shows Expired on a Type 2 record past its window, with no Claim or Choose date, and Claim by on an open one", async () => {
    Object.assign(
      world.ot.find((r) => r.id === 32)!,
      { expiresOn: "2026-11-08", usableFrom: "2026-10-01", usableUntil: "2026-10-31" },
    );
    world.ot.push(
      person(
        37,
        "Ravi Shankar",
        shiftRow({
          date: "2026-10-02",
          claimable: false,
          claimStatus: "expired",
          expiresOn: "2026-10-05",
          canAssignDate: false,
        }),
      ),
    );
    await open(T2);
    expect(text(must("ot2-claim-state-E37-2026-10-02"))).toBe("Expired on 5 Oct");
    expect(q("ot2-place-E37-2026-10-02")).toBeNull();
    expect(q("ot2-claim-E37-2026-10-02")).toBeNull();
    expect(text(must("ot2-use-by-E32-2026-10-09"))).toBe("Claim by 8 Nov (for an October day)");
  });

  it("will not assign a record whose window closed after the list was read: the server's sentence, Assign off", async () => {
    await open(T2);
    // the list on screen still offers it; the server now calls it expired
    Object.assign(
      world.ot.find((r) => r.id === 32)!,
      { claimStatus: "expired", expiresOn: "2026-10-13" },
    );
    click(must("ot2-place-E32-2026-10-09"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    expect(text(q("ota-refusal"))).toBe("The claim window of this overtime has closed, so it has expired.");
    click(day("2026-10-05"));
    expect(button("ota-assign").disabled).toBe(true);
    expect(bodiesOf(world, "POST", ASSIGN)).toEqual([]);
  });
});
