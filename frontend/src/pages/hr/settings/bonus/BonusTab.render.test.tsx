import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderMdPage, type RenderedPage } from "@/pages/md/testing/renderMdPage";
import type { BonusRules, BonusSettingsResponse } from "@/pages/hr/bonus/api";
import BonusTab from "../BonusTab";

// Settings -> Bonus (2026-12-04): two pages, "Staff bonus settings" and "Production bonus settings", each reading and
// saving only its own category (/api/bonus-settings/<category>), opened from a #setting address, asking before a save
// with the changes in words, and following each sub-tab's permission (it follows the old bonus sub-tab it came from).

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }), toast }));

const RULES: Record<"staff" | "production", BonusRules> = {
  staff: {
    percent: 8.33,
    minPercent: 8.33,
    maxPercent: 20,
    wageCeiling: 7000,
    eligibilityCeiling: 21000,
    minDaysWorked: 30,
    enforceMinDays: false,
    fyStartMonth: 4,
    base: "basic",
    includeLeavers: false,
    rounding: "paise",
  },
  production: {
    percent: 10,
    minPercent: 8.33,
    maxPercent: 20,
    wageCeiling: 8000,
    eligibilityCeiling: 25000,
    minDaysWorked: 30,
    enforceMinDays: false,
    fyStartMonth: 4,
    base: "gross",
    includeLeavers: false,
    rounding: "paise",
  },
};

const response = (
  category: "staff" | "production",
  over: Partial<BonusSettingsResponse> = {},
): BonusSettingsResponse => ({
  category,
  label: category === "staff" ? "Staff" : "Production",
  scope: "company",
  branchName: null,
  settings: RULES[category],
  company: RULES[category],
  defaults: RULES[category],
  branchOwn: [],
  warnings: [],
  fyMonths: "Apr 2026 - Mar 2027",
  updatedAt: null,
  updatedBy: "hr.admin",
  ...over,
});

const hr = (permissions: Record<string, string>) => ({
  role: "hr",
  employeeId: null,
  name: "Test HR",
  isSuperAdmin: false,
  permissions,
});

let page: RenderedPage | undefined;
/** Every PUT: [category, body]. */
let puts: [string, Record<string, unknown>][] = [];

const settingsOf =
  (category: "staff" | "production", over: Partial<BonusSettingsResponse> = {}) =>
  (_params: URLSearchParams, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      puts.push([category, body]);
      return response(category, { ...over, settings: { ...RULES[category], ...body } as BonusRules });
    }
    return response(category, over);
  };

beforeEach(() => {
  toast.mockClear();
  puts = [];
});
afterEach(() => {
  page?.unmount();
  page = undefined;
  window.history.replaceState(null, "", "/");
});

async function open(
  options: { permissions?: Record<string, string>; address?: string; production?: Partial<BonusSettingsResponse> } = {},
) {
  window.history.replaceState(null, "", options.address ?? "/hr/settings?tab=bonus");
  page = await renderMdPage(
    () => <BonusTab />,
    {
      "/api/auth/me": hr(options.permissions ?? { settings: "edit" }),
      "/api/bonus-settings/staff": settingsOf("staff"),
      "/api/bonus-settings/production": settingsOf("production", options.production),
    },
    { path: "/hr/settings?tab=bonus" },
  );
}

const q = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const text = (selector: string) => (q(selector)?.textContent ?? "").replace(/\s+/g, " ").trim();
const input = (selector: string) => q(selector) as HTMLInputElement;
const pills = () =>
  [...document.body.querySelectorAll<HTMLElement>('[role="tab"] .ptab-label')].map((l) => l.textContent?.trim());
const buttonNamed = (name: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);
const asked = () => page!.requests().filter((r) => r.startsWith("/api/bonus-settings"));

async function press(name: string) {
  const b = buttonNamed(name);
  if (!b) throw new Error(`no button "${name}"`);
  await act(async () => b.click());
  await page!.settle();
}
async function openPill(name: string) {
  const b = [...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (t) => t.querySelector(".ptab-label")?.textContent?.trim() === name,
  );
  if (!b) throw new Error(`no sub-tab "${name}"`);
  await act(async () => b.click());
  await page!.settle();
}
async function choose(selector: string, value: string) {
  await act(async () => {
    const select = q(selector) as HTMLSelectElement;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page!.settle();
}

describe("Settings -> Bonus", () => {
  it("opens on the staff page with every staff rule, asking only for the staff settings", async () => {
    await open();
    expect(pills()).toEqual(["Staff bonus settings", "Production bonus settings"]);
    expect(q('[data-testid="bonus-section-staff"]')).not.toBeNull();
    expect(q('[data-testid="bonus-section-production"]')).toBeNull();
    for (const name of [
      "percent",
      "band",
      "wage-ceiling",
      "eligibility",
      "min-days",
      "base",
      "leavers",
      "fy-start",
      "rounding",
    ]) {
      expect(q(`[data-setting-id="staff-bonus-${name}"]`), name).not.toBeNull();
    }
    expect(input("#staff-bonus-percent-input").value).toBe("8.33");
    expect(input("#staff-bonus-wage-ceiling-input").value).toBe("7000");
    expect((q("#staff-bonus-base-input") as HTMLSelectElement).value).toBe("basic");
    expect(text('[data-testid="bonus-settings-used-on-staff"]')).toContain("Used on Staff bonus");
    expect(text('[data-testid="bonus-settings-used-on-staff"]')).toContain("Last changed by hr.admin");
    expect(asked()).toEqual(["/api/bonus-settings/staff"]);
    expect(buttonNamed("Save staff bonus settings")?.disabled).toBe(true);
  });

  it("opens the page of the setting named in the address, with its own values", async () => {
    await open({ address: "/hr/settings?tab=bonus#production-bonus-percent" });
    expect(q('[data-testid="bonus-section-production"]')).not.toBeNull();
    expect(input("#production-bonus-percent-input").value).toBe("10");
    expect(input("#production-bonus-eligibility-input").value).toBe("25000");
    expect((q("#production-bonus-base-input") as HTMLSelectElement).value).toBe("gross");
    expect(asked()).toEqual(["/api/bonus-settings/production"]);
  });

  it("asks before it saves, lists the changes in words and sends only the changed keys of that category", async () => {
    await open();
    await page!.type("#staff-bonus-percent-input", "12.5");
    await act(async () => q('[data-testid="staff-bonus-leavers-switch"]')!.click());
    await choose("#staff-bonus-rounding-input", "rupee");
    await press("Save staff bonus settings");
    const dialog = text('[role="alertdialog"]');
    expect(dialog).toContain("Save the new staff bonus rules?");
    expect(dialog).toContain("Bonus rate");
    expect(dialog).toContain("8.33% -> 12.5%");
    expect(dialog).toContain("Include employees who left during the year");
    expect(dialog).toContain("To the paisa -> To the nearest rupee");
    expect(dialog).toContain("Production workers are not affected");
    expect(puts).toEqual([]);
    await press("Save changes");
    expect(puts).toEqual([["staff", { percent: 12.5, includeLeavers: true, rounding: "rupee" }]]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Staff bonus settings saved" }));
  });

  it("refuses a rate outside the band before sending, and warns about a band beyond the Act", async () => {
    await open();
    await page!.type("#staff-bonus-percent-input", "25");
    expect(text('[data-setting-id="staff-bonus-percent"]')).toContain("Must be between the lowest (8.33%)");
    expect(buttonNamed("Save staff bonus settings")?.disabled).toBe(true);
    await page!.type("#staff-bonus-band-max", "30");
    expect(buttonNamed("Save staff bonus settings")?.disabled).toBe(false);
    expect(text('[data-testid="staff-bonus-act-warning"]')).toContain("8.33% to 20%");
    expect(puts).toEqual([]);
  });

  it("keeps the production page apart: its save sends production values only", async () => {
    await open();
    await openPill("Production bonus settings");
    await choose("#production-bonus-base-input", "basic");
    await press("Save production bonus settings");
    expect(text('[role="alertdialog"]')).toContain(
      "Whole period pay on each payslip -> Basic share of the pay (rate split)",
    );
    await press("Save changes");
    expect(puts).toEqual([["production", { base: "basic" }]]);
  });

  it("says the first values were copied from the old settings, without naming the upgrade", async () => {
    await open({
      address: "/hr/settings?tab=bonus#production-bonus-percent",
      production: { updatedBy: "migration 0216", updatedAt: "2026-12-04T06:30:00Z" },
    });
    const line = text('[data-testid="bonus-settings-used-on-production"]');
    expect(line).toContain("Copied from the old bonus settings on 4 Dec 2026.");
    expect(line).not.toContain("migration");
    // the production example is a worker paid weekly (every production payslip is one week since 4 Dec 2026)
    expect(page!.text()).toContain("A worker paid weekly, 52 payslips of ₹3,600.00");
    expect(page!.text()).not.toContain("BiWeekly");
  });

  it("shows a branch login which values are its own", async () => {
    await open({
      address: "/hr/settings?tab=bonus#production-bonus-percent",
      production: {
        scope: "branch",
        branchName: "Unit 2",
        settings: { ...RULES.production, percent: 11.5 },
        branchOwn: ["percent"],
      },
    });
    expect(page!.text()).toContain("You are signed in to Unit 2");
    expect(input("#production-bonus-percent-input").value).toBe("11.5");
    expect(text('[data-testid="bonus-own-percent"]')).toContain("the company's is 10");
  });

  it("follows each page's permission: a hidden page is not offered, a View-only one is read-only", async () => {
    await open({ permissions: { settings: "edit", "settings.payroll.bonus": "hidden" } });
    expect(pills()).toEqual(["Production bonus settings"]);
    expect(q('[data-testid="bonus-section-production"]')).not.toBeNull();
    expect(q('[data-testid="bonus-section-staff"]')).toBeNull();
    page!.unmount();
    page = undefined;
    await open({ permissions: { settings: "edit", "settings.bonus.staff": "view" } });
    expect(q('[data-testid="settings-subtab-view-only"]')).not.toBeNull();
    expect(input("#staff-bonus-percent-input").disabled).toBe(true);
    expect(buttonNamed("Save staff bonus settings")?.disabled).toBe(true);
  });
});
