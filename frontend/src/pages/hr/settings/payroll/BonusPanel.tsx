import { Link } from "wouter";
import { ArrowUpRight, Gift } from "lucide-react";
import { SettingBlock, SettingsSection } from "../kit/SettingBlock";
import { PAYROLL_SECTIONS, payrollText } from "../PayrollTab.meta";

/**
 * Settings -> Staff Payroll -> "Bonus": where the staff bonus went (owner 2026-12-04). The staff and the production bonus
 * have their own settings on the Bonus tab (Staff bonus settings / Production bonus settings); this sub-tab keeps the old
 * address (?tab=payroll#bonus-percent) and its permission key, and says where to go.
 */
export function BonusPanel() {
  return (
    <SettingsSection
      icon={Gift}
      title={PAYROLL_SECTIONS.bonus}
      usedBy={[{ label: "Staff bonus", to: "/hr/bonus/staff" }]}
      testId="staff-bonus-moved"
    >
      <SettingBlock id="bonus-percent" {...payrollText("bonus-percent")}>
        <Link
          href="/hr/settings?tab=bonus#staff-bonus-percent"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900"
          data-view-safe
          data-testid="staff-bonus-moved-link"
        >
          Open Staff bonus settings <ArrowUpRight size={13} />
        </Link>
      </SettingBlock>
    </SettingsSection>
  );
}
