import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CompDetailSummary, CompDetailToggle, CompensationDetailPanel } from "./CompensationDetailPanel";
import { parseCompDetail, type CompDetail } from "./comp-detail";
import { BIRTHDAY_DETAIL, OT_SHIFT_DETAIL } from "./fixtures";
import { BACKEND_SAMPLES } from "./samples";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(node: ReactElement) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

const detail = (raw: unknown): CompDetail => parseCompDetail(raw)!;
const q = (id: string) => host!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const click = (el: Element | null) => act(() => el!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
/** The headings of the parts, in the order they are drawn. */
const headings = () => Array.from(host!.querySelectorAll("h3")).map((h) => text(h));

describe("CompensationDetailPanel", () => {
  it("draws the parts in the brief's order: Earned, Requested date, Submitted, Reason, Attendance, Approval", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(OT_SHIFT_DETAIL) }));
    expect(headings()).toEqual(["Earned", "Requested date", "Submitted", "Reason", "Attendance & punches", "Approval"]);
  });

  it("heads it with the type, the value, the status and the stage it waits at, and the claim window", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(OT_SHIFT_DETAIL) }));
    expect(text(q("comp-detail-type"))).toBe("OT shift compensation (Type 2)");
    expect(text(q("comp-detail-value"))).toBe("0.50 shift");
    expect(text(q("comp-detail-status"))).toBe("Pending");
    expect(q("comp-detail-status")?.dataset.tone).toBe("indigo");
    expect(text(q("comp-detail-stage-chip"))).toBe("Waiting for HR");
    expect(text(q("comp-detail-expires"))).toBe("Claim window ends Wed 2 Dec 2026");
    expect(q("comp-detail")?.dataset.type).toBe("ot_shift");
  });

  it("says when it was earned and why, the day asked for, when it was sent and by whom, and the reason", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(OT_SHIFT_DETAIL) }));
    expect(text(q("comp-detail-earned"))).toContain("OT on Mon 16 Nov 2026");
    expect(text(q("comp-detail-why"))).toBe("Worked 2 h 40 min past the shift end 19:00 (last punch 21:40)");
    expect(text(q("comp-detail-requested"))).toContain("Thu 3 Dec 2026 · Full day");
    expect(text(q("comp-detail-submitted"))).toContain("25 Nov 2026, 10:00:08 am · by Asha K (Employee)");
    expect(text(q("comp-detail-reason"))).toContain("Stock count after the shift");
  });

  it("shows the earned day with its shift and every punch with its source, and the requested day still to come", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(OT_SHIFT_DETAIL) }));
    const earned = q("comp-detail-earned-day")!;
    expect(text(earned)).toContain("Earned day · Mon 16 Nov 2026");
    expect(text(earned)).toContain("General · 09:00 – 19:00");
    expect(text(earned)).toContain("2 h 40 min");
    expect(text(q("comp-detail-earned-day-status"))).toBe("Present");
    const chips = Array.from(q("comp-detail-earned-day-punches")!.querySelectorAll("li > span"));
    expect(chips.map((c) => c.getAttribute("aria-label"))).toEqual([
      "In 08:55, Biometric device",
      "Out 13:02, Geo punch (mobile)",
      "OT 21:40, OT Punch 1 (not counted on this day)",
    ]);
    expect(chips.map((c) => (c as HTMLElement).dataset.type)).toEqual(["in", "out", "ot"]);
    // the On-Duty OT punch does not count on the day: dimmed and dashed
    expect(chips.map((c) => (c as HTMLElement).dataset.counted ?? "")).toEqual(["", "", "false"]);
    expect(chips[2].className).toContain("border-dashed");
    expect(text(chips[1])).toContain("Geo punch (mobile)");
    const requested = q("comp-detail-requested-day")!;
    expect(text(requested)).toContain("Requested day · Thu 3 Dec 2026");
    expect(text(q("comp-detail-requested-day-note"))).toBe("Still to come");
    expect(q("comp-detail-requested-day-punches")).toBeNull();
  });

  it("lists the approval trail with the times and every remark, and where it waits now", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(OT_SHIFT_DETAIL) }));
    const lines = (id: string) => Array.from(q(id)!.querySelectorAll("p")).map((p) => text(p));
    expect(lines("comp-detail-trail-0")).toEqual(["Submitted · Employee: Asha K", "25 Nov 2026, 10:00 am"]);
    expect(lines("comp-detail-trail-1")).toEqual([
      "Approved · Department Head: Suresh Raj",
      "26 Nov 2026, 10:30 am",
      "“Count was needed”",
    ]);
    expect(text(q("comp-detail-stage"))).toBe("Now: Waiting for HR");
    // the latest remark is already in the trail: not said twice
    expect(q("comp-detail-remarks")).toBeNull();
  });

  it("puts a screen's own pipeline at the top of Approval", () => {
    mount(
      createElement(CompensationDetailPanel, {
        detail: detail(OT_SHIFT_DETAIL),
        approvalSlot: createElement("div", { "data-testid": "pipeline" }, "HOD → HR"),
      }),
    );
    const approval = q("comp-detail-approval")!;
    expect(approval.querySelector('[data-testid="pipeline"]')).not.toBeNull();
    // and still shows the slot when the block has no trail of its own
    act(() =>
      root!.render(
        createElement(CompensationDetailPanel, {
          detail: detail({ type: "ot_shift" }),
          approvalSlot: createElement("div", { "data-testid": "pipeline" }, "HOD → HR"),
        }),
      ),
    );
    expect(q("comp-detail-approval")?.querySelector('[data-testid="pipeline"]')).not.toBeNull();
  });

  it("leaves out what the request does not have: no reason, no attendance, a decided one's stage", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(BIRTHDAY_DETAIL) }));
    expect(headings()).toEqual(["Earned", "Requested date", "Submitted", "Approval"]);
    expect(text(q("comp-detail-requested"))).toContain("Fri 20 Nov 2026 · First half");
    expect(text(q("comp-detail-status"))).toBe("Rejected");
    expect(q("comp-detail-status")?.dataset.tone).toBe("rose");
    expect(q("comp-detail-stage-chip")).toBeNull();
    expect(q("comp-detail-stage")).toBeNull();
    expect(q("comp-detail-expires")).toBeNull();
    expect(text(q("comp-detail-trail-1"))).toContain("“Month end rush”");
  });

  it("shows a remark the trail does not have, and the decision time of a request with no trail", () => {
    mount(
      createElement(CompensationDetailPanel, {
        detail: detail({
          type: "holiday_work",
          status: "approved",
          remarks: "Approved for the audit",
          decidedAt: "2026-11-19T05:30:00Z",
        }),
      }),
    );
    expect(text(q("comp-detail-remarks"))).toBe("Remarks: “Approved for the audit”");
    expect(text(q("comp-detail-approval"))).toContain("Decided 19 Nov 2026, 11:00 am");
  });

  it("a bare block is a header alone; the status chip can be left to the screen", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail({ type: "sunday_work", status: "approved" }) }));
    expect(headings()).toEqual([]);
    expect(text(q("comp-detail-type"))).toBe("Sunday work");
    expect(text(q("comp-detail-status"))).toBe("Approved");
    expect(q("comp-detail-value")).toBeNull();
    act(() =>
      root!.render(
        createElement(CompensationDetailPanel, {
          detail: detail({ type: "sunday_work", status: "approved" }),
          hideStatus: true,
        }),
      ),
    );
    expect(q("comp-detail-status")).toBeNull();
  });

  it("compact (a reject dialog) keeps only what the request is", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(OT_SHIFT_DETAIL), compact: true, testId: "x" }));
    expect(headings()).toEqual(["Earned", "Requested date", "Reason"]);
    expect(q("x-attendance")).toBeNull();
    expect(q("x-approval")).toBeNull();
    expect(text(q("x-value"))).toBe("0.50 shift");
  });

  it("says a day without punches has none, shows late and what the day earns, and the credits a day off uses", () => {
    mount(
      createElement(CompensationDetailPanel, {
        detail: detail({
          type: "use_balance",
          earned: {
            label: "From the balance (earned on 22 Nov)",
            sources: [{ date: "2026-11-22", label: "Sunday worked on Sun 22 Nov 2026", shifts: 0.5 }],
          },
          evidence: {
            earnedDay: { date: "2026-11-22", status: "absent" },
            requestedDay: { date: "2026-11-30", isLate: true, lateMinutes: 12, earns: 0.5, firstPunch: "09:42" },
          },
        }),
      }),
    );
    const source = Array.from(q("comp-detail-sources")!.querySelectorAll("li span")).map((el) => text(el));
    expect(source).toEqual(["Sunday worked on Sun 22 Nov 2026", "0.50 shift"]);
    expect(text(q("comp-detail-earned-day"))).toContain("No punches recorded");
    expect(text(q("comp-detail-earned-day-status"))).toBe("Absent");
    const requested = text(q("comp-detail-requested-day"));
    expect(requested).toContain("Late by 12 min");
    expect(requested).toContain("0.50 shift");
    expect(requested).toContain("09:42");
    expect(requested).not.toContain("No punches recorded");
  });
});

describe("the backend's own blocks", () => {
  it("draws every kind, its parts in the brief's order", () => {
    const order = ["Earned", "Requested date", "Submitted", "Reason", "Attendance & punches", "Approval"];
    for (const [key, raw] of Object.entries(BACKEND_SAMPLES)) {
      if (root) act(() => root!.unmount());
      host?.remove();
      mount(createElement(CompensationDetailPanel, { detail: detail(raw) }));
      const shown = headings();
      expect(shown, key).toEqual(order.filter((h) => shown.includes(h)));
      expect(shown, key).toContain("Earned");
      expect(shown, key).toContain("Attendance & punches");
      expect(text(q("comp-detail-type")), key).toBe(detail(raw).typeLabel);
    }
  });

  it("Birthday Compensation: the requested day is absent, earns 0.00 shift, and is neither late nor on time", () => {
    mount(createElement(CompensationDetailPanel, { detail: detail(BACKEND_SAMPLES.birthday_compensation) }));
    const requested = q("comp-detail-requested-day")!;
    expect(text(q("comp-detail-requested-day-status"))).toBe("Absent");
    expect(text(requested)).toContain("Regular shift mens · 09:00 – 19:00");
    expect(text(requested)).toContain("0.00 shift");
    expect(text(requested)).not.toContain("On time");
    expect(text(requested)).toContain("No punches recorded");
    // the birthday worked: no "past the shift end" for a day with none
    expect(text(q("comp-detail-earned-day"))).not.toContain("Past the shift end");
    expect(text(q("comp-detail-value"))).toBe("1.00 day");
  });
});

describe("CompDetailSummary and CompDetailToggle", () => {
  it("a card's line: the day earned and the value; nothing for a row without details", () => {
    mount(createElement(CompDetailSummary, { row: { compDetail: OT_SHIFT_DETAIL }, testId: "summary" }));
    expect(text(q("summary"))).toBe("Earned: OT on Mon 16 Nov 2026 · 0.50 shift");
    act(() => root!.render(createElement(CompDetailSummary, { row: { id: 1 }, testId: "summary" })));
    expect(q("summary")).toBeNull();
    act(() =>
      root!.render(createElement(CompDetailSummary, { row: { compDetail: { type: "ot_shift" } }, testId: "summary" })),
    );
    expect(q("summary")).toBeNull();
  });

  it("Details opens the row's full details in place and Hide details closes them", () => {
    mount(createElement(CompDetailToggle, { row: { id: 4, compDetail: BIRTHDAY_DETAIL }, testId: "use-4" }));
    const toggle = q("use-4-toggle")!;
    expect(text(toggle)).toBe("Details");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(q("use-4")).toBeNull();
    click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(text(toggle)).toBe("Hide details");
    expect(text(q("use-4-type"))).toBe("Birthday Compensation");
    click(toggle);
    expect(q("use-4")).toBeNull();
  });

  it("draws nothing for a row from an older server", () => {
    mount(createElement(CompDetailToggle, { row: { id: 4 }, testId: "use-4" }));
    expect(host!.innerHTML).toBe("");
  });
});
