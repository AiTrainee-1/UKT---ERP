import { describe, expect, it } from "vitest";
import { makeRules } from "@/components/payroll/panels/rules/fixtures";
import type { PayrollMonthStatus, PolicyGroup, RuleGroup } from "@/lib/api-client/custom-hooks";
import {
  blocksFor,
  changedFields,
  durationText,
  isRunAt,
  istDateTime,
  nextRunText,
  resolveSection,
  ruleLink,
  runByText,
  runMonthText,
  runStatusMeta,
  twelveHour,
  visibleSections,
  workflowSteps,
} from "./logic";

const SETTINGS: RuleGroup[] = [
  {
    group: "Attendance & late detection",
    items: [rule("attendance_mode", "/hr/settings?tab=attendance#attendance-mode")],
  },
  {
    group: "Half day & permissions",
    items: [rule("permission_cap", "/hr/settings?tab=late_detection#permission-cap")],
  },
  { group: "Statutory (PF / ESI)", items: [rule("pf_rules", "/hr/settings?tab=pf_esi#staff-pf-rules")] },
  { group: "Pay basis", items: [rule("pay_basis", null)] },
  { group: "Overtime / Compensation switch", items: [rule("compensation_features", null)] },
];

const POLICIES: PolicyGroup[] = [
  { key: "eligibility", group: "Who is paid", items: [rule("eligible_staff", null, "/hr/employees")] },
  { key: "pay_days", group: "Pay days & salary", items: [rule("company_month_days", null)] },
  { key: "early_exit", group: "Leaving early", items: [rule("early_out_half_day", null)] },
  { key: "leave", group: "Paid leave", items: [rule("casual_leave", null)] },
];

function rule(key: string, settingsPath: string | null, pagePath: string | null = null) {
  return {
    key,
    label: key,
    value: "v",
    detail: null,
    source: "settings" as const,
    settingsPath,
    pagePath,
    pageLabel: pagePath ? "Open Employees" : null,
  };
}

describe("sections", () => {
  it("opens the section the address names, else Automatic generation", () => {
    expect(resolveSection("advances")).toBe("advances");
    expect(resolveSection("nope")).toBe("auto");
    expect(resolveSection(undefined)).toBe("auto");
  });

  it("puts every group of the rules endpoint in its section, the page's own groups first", () => {
    const data = makeRules({ settings: SETTINGS, policies: POLICIES });
    expect(blocksFor("attendance", data).map((b) => b.title)).toEqual([
      "Attendance & late detection",
      "Half day & permissions",
      "Leaving early",
    ]);
    expect(blocksFor("pay_days", data).map((b) => b.title)).toEqual(["Pay days & salary", "Paid leave", "Pay basis"]);
    expect(blocksFor("statutory", data).map((b) => b.title)).toEqual(["Statutory (PF / ESI)"]);
    expect(blocksFor("overtime", data).map((b) => b.title)).toEqual(["Overtime / Compensation switch"]);
    expect(blocksFor("eligibility", data).map((b) => b.title)).toEqual(["Who is paid"]);
    expect(blocksFor("other", data)).toEqual([]);
    expect(blocksFor("attendance", undefined)).toEqual([]);
  });

  it("shows a group it does not know under Other rules, and only then lists that section", () => {
    const known = makeRules({ settings: SETTINGS, policies: POLICIES });
    expect(visibleSections(known).map((s) => s.id)).not.toContain("other");
    const more = makeRules({ settings: [...SETTINGS, { group: "Something new", items: [rule("x", null)] }] });
    expect(blocksFor("other", more).map((b) => b.title)).toEqual(["Something new"]);
    expect(visibleSections(more).map((s) => s.id)).toContain("other");
    expect(visibleSections(more)[0].id).toBe("auto");
  });
});

describe("where a rule is changed", () => {
  it("links the Settings block, else the page that manages it, else nothing", () => {
    expect(ruleLink(rule("a", "/hr/settings?tab=settlement#sl-sa-amount"))).toEqual({
      href: "/hr/settings?tab=settlement#sl-sa-amount",
      label: "Change in Settings",
    });
    expect(ruleLink(rule("b", null, "/hr/employees"))).toEqual({ href: "/hr/employees", label: "Open Employees" });
    expect(ruleLink(rule("c", null))).toBeNull();
    expect(ruleLink(rule("d", "https://elsewhere.example/x"))).toBeNull();
  });
});

describe("the month's workflow", () => {
  const status = (state: string, firstGeneratedAt: string | null = "2026-10-31T10:00:00Z") =>
    ({ state, firstGeneratedAt }) as unknown as PayrollMonthStatus;

  it("marks each step done as far as the month has come", () => {
    const done = (s: PayrollMonthStatus | undefined) =>
      workflowSteps(s)
        .filter((x) => x.done)
        .map((x) => x.key);
    expect(done(status("open", null))).toEqual([]);
    expect(done(status("open"))).toEqual(["generate"]);
    expect(done(status("confirmed"))).toEqual(["generate", "confirm"]);
    expect(done(status("finalized"))).toEqual(["generate", "confirm", "finalize"]);
    expect(done(status("paid"))).toEqual(["generate", "confirm", "finalize", "paid"]);
    expect(done(undefined)).toEqual([]);
  });
});

describe("automatic generation", () => {
  it("reads times in India whatever the viewer's clock", () => {
    // 18:00 UTC = 23:30 IST
    expect(istDateTime("2026-12-03T18:00:00Z")).toBe("3 Dec 2026, 23:30");
    expect(istDateTime(null)).toBe("—");
    expect(istDateTime("not a date")).toBe("—");
  });

  it("says when the next run is", () => {
    const now = new Date("2026-12-03T04:30:00Z"); // 10:00 IST
    expect(nextRunText({ enabled: false, nextRunAt: null }, now)).toBe("Switched off");
    expect(nextRunText({ enabled: true, nextRunAt: "2026-12-03T18:00:00Z" }, now)).toBe("Today at 23:30");
    expect(nextRunText({ enabled: true, nextRunAt: "2026-12-04T18:00:00Z" }, now)).toBe("Tomorrow at 23:30");
    expect(nextRunText({ enabled: true, nextRunAt: "2026-12-03T04:30:30Z" }, now)).toBe("Within a minute");
    expect(nextRunText({ enabled: true, nextRunAt: "2026-12-07T18:00:00Z" }, now)).toBe("7 Dec 2026, 23:30");
    // 23:45 IST on the 3rd: 23:30 on the 4th is tomorrow in India (the UTC dates differ)
    expect(nextRunText({ enabled: true, nextRunAt: "2026-12-04T18:00:00Z" }, new Date("2026-12-03T18:15:00Z"))).toBe(
      "Tomorrow at 23:30",
    );
  });

  it("takes a 24-hour HH:MM time and says it in 12-hour words", () => {
    expect(isRunAt("23:30")).toBe(true);
    expect(isRunAt("00:00")).toBe(true);
    expect(isRunAt("24:00")).toBe(false);
    expect(isRunAt("7:30")).toBe(false);
    expect(isRunAt("")).toBe(false);
    expect(twelveHour("23:30")).toBe("11:30 PM");
    expect(twelveHour("00:05")).toBe("12:05 AM");
    expect(twelveHour("12:00")).toBe("12:00 PM");
    expect(twelveHour("bad")).toBe("");
  });

  it("saves only what changed", () => {
    const saved = { enabled: false, runAt: "23:30" };
    expect(changedFields({ enabled: false, runAt: "23:30" }, saved)).toEqual({});
    expect(changedFields({ enabled: true, runAt: "23:30" }, saved)).toEqual({ enabled: true });
    expect(changedFields({ enabled: true, runAt: "22:00" }, saved)).toEqual({ enabled: true, runAt: "22:00" });
  });

  it("describes a run", () => {
    expect(runStatusMeta("partial").label).toBe("Done, some skipped");
    expect(runStatusMeta("failed").tone).toBe("danger");
    expect(runStatusMeta("weird").label).toBe("weird");
    expect(runByText({ trigger: "schedule", runBy: "Automatic payroll generation" })).toBe("Scheduled");
    expect(runByText({ trigger: "manual", runBy: "Meena" })).toBe("Run now by Meena");
    const month = {
      month: 11,
      year: 2026,
      label: "November 2026",
      action: "generated" as const,
      generated: 140,
      skipped: 2,
      reason: "",
      skippedDetails: [],
    };
    expect(runMonthText(month)).toBe("140 worked out, 2 skipped");
    expect(runMonthText({ ...month, skipped: 0 })).toBe("140 worked out");
    expect(runMonthText({ ...month, action: "skipped" })).toBe("Left alone");
    expect(durationText(45)).toBe("45 s");
    expect(durationText(125)).toBe("2 min 5 s");
    expect(durationText(3780)).toBe("1 h 3 min");
    expect(durationText(null)).toBe("");
  });
});
