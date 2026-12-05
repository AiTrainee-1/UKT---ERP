import type { ReactNode } from "react";
import { Link } from "wouter";
import { AlertTriangle, ArrowUpRight, ChevronRight, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { BonusRulesSummary } from "./api";
import { rulesChips } from "./logic";
import { BONUS_BASE, BONUS_TITLE, PAGE_TITLE, SETTINGS_PATH, type BonusCategory, type BonusPage } from "./routes";

/**
 * The title row of every Bonus Management page: the breadcrumb (Bonus management › Staff bonus on a category's page), the
 * page's name, a line on what it is, and the page's buttons on the right. No tab row: the sidebar's sub-items choose the
 * page (as Loan & Advance).
 */
export function BonusHeading({
  page,
  children,
  actions,
}: {
  page: BonusPage;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const title = page === "overview" ? BONUS_TITLE : PAGE_TITLE[page];
  return (
    <div className="flex flex-wrap items-start justify-between gap-3" data-testid="bonus-heading">
      <div className="min-w-0">
        <nav aria-label="Breadcrumb" className="mb-0.5" data-testid="bonus-breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-500">
            {page === "overview" ? (
              <li aria-current="page">{BONUS_TITLE}</li>
            ) : (
              <>
                <li>
                  <Link href={BONUS_BASE} className="hover:text-slate-800 hover:underline">
                    {BONUS_TITLE}
                  </Link>
                </li>
                <li aria-hidden>
                  <ChevronRight size={12} />
                </li>
                <li aria-current="page" className="text-slate-700">
                  {title}
                </li>
              </>
            )}
          </ol>
        </nav>
        <h2 className="text-2xl font-black text-gray-900" data-testid="bonus-title">
          {title}
        </h2>
        <div className="mt-0.5 max-w-3xl text-sm text-muted-foreground">{children}</div>
      </div>
      {actions && <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">{actions}</div>}
    </div>
  );
}

/** The link to a category's own section of Settings -> Bonus, as a small outline button. */
export function SettingsLink({ category, className }: { category: BonusCategory; className?: string }) {
  return (
    <Link
      href={SETTINGS_PATH[category]}
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900",
        className,
      )}
      data-view-safe
      data-testid={`bonus-settings-link-${category}`}
    >
      <Settings2 size={15} aria-hidden /> Settings
    </Link>
  );
}

/**
 * The rules a category's figures follow, as quiet chips ("Rate 8.33%", "Wage ceiling ₹7,000 a payslip" ...), with the
 * months of the year shown and where to change them. A value this login's branch keeps for itself is marked.
 */
export function RulesStrip({
  category,
  rules,
  fyMonths,
  canOpenSettings = true,
  testId,
}: {
  category: BonusCategory;
  rules: BonusRulesSummary;
  fyMonths?: string | null;
  canOpenSettings?: boolean;
  testId?: string;
}) {
  const own = new Set<string>(rules.branchOwn);
  return (
    <div className="space-y-2" data-testid={testId ?? `bonus-rules-${category}`}>
      <ul className="flex flex-wrap items-center gap-1.5">
        {rulesChips(category, rules).map((chip) => (
          <li
            key={chip.key}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px]",
              own.has(chip.key)
                ? "border-amber-200 bg-amber-50 text-amber-900"
                : "border-slate-200 bg-white text-slate-600",
            )}
            title={own.has(chip.key) ? "Your branch's own value" : undefined}
            data-testid={`bonus-rule-${chip.key}`}
          >
            <span className="text-slate-500">{chip.label}</span>
            <span className="font-semibold tabular-nums text-slate-800">{chip.value}</span>
          </li>
        ))}
        {fyMonths && (
          <li className="text-[11.5px] text-slate-500" data-testid="bonus-fy-months">
            {fyMonths}
          </li>
        )}
        {canOpenSettings && (
          <li>
            <Link
              href={SETTINGS_PATH[category]}
              className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-[#006496] hover:underline"
            >
              Change in settings <ArrowUpRight size={11} aria-hidden />
            </Link>
          </li>
        )}
      </ul>
      {rules.warnings.map((w) => (
        <p
          key={w}
          className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 ring-1 ring-amber-200"
        >
          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> {w}
        </p>
      ))}
    </div>
  );
}
