import { AlertTriangle, CalendarClock, CalendarDays, CalendarRange, RefreshCcw, UserX } from "lucide-react";
import { Link } from "wouter";
import { inr, plural } from "@/components/payroll/kit/format";
import { KpiTile } from "@/components/payroll/kit/parts";
import {
  PAY_CYCLE_INFO,
  useListProductionPayroll,
  type CyclePeriod,
  type PayCategory,
  type ProductionWeekStatus,
} from "@/lib/api-client/custom-hooks";
import { PAY_CATEGORY_LABEL, PAY_CATEGORY_ORDER, categoryPaidWhere, unassignedInWeek } from "./logic";

const TILE_TONE: Record<PayCategory, string> = {
  weekly: "bg-amber-50 text-amber-900",
  biweekly: "bg-sky-50 text-sky-900",
  monthly: "bg-violet-50 text-violet-900",
  unassigned: "bg-red-50 text-red-900",
};

const TILE_ICON: Record<PayCategory, typeof CalendarDays> = {
  weekly: CalendarDays,
  biweekly: CalendarRange,
  monthly: CalendarClock,
  unassigned: UserX,
};

/**
 * The week by pay category (owner 2026-12-04): payroll is generated here for EVERY production worker, and each row is
 * marked with the worker's category. One tile per category: how many are in This Period, their net, and which page pays
 * them (only Weekly is paid here). A tile filters the records to that category (pressing it again shows every category).
 */
export function WeekCategoryStrip({
  status,
  active,
  onPick,
}: {
  status: ProductionWeekStatus | undefined;
  /** The category the records are filtered to ("all" = none). */
  active: string;
  onPick: (category: PayCategory | "all") => void;
}) {
  const cats = status?.categories;
  if (status && !cats) return null;
  return (
    <section className="min-w-0 space-y-2" aria-label="This Period by pay category" data-testid="pcp-categories">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        {PAY_CATEGORY_ORDER.map((category) => {
          const c = cats?.[category];
          const count = c?.inPayroll ?? 0;
          const quiet = category === "unassigned" && count === 0;
          const paid = category === "weekly" && c ? ` · ${c.paid} paid` : "";
          return (
            <KpiTile
              key={category}
              label={`${PAY_CATEGORY_LABEL[category]} workers`}
              value={count}
              sub={c ? `Net ${inr(c.net)}${paid} · ${categoryPaidWhere(category)}` : categoryPaidWhere(category)}
              icon={TILE_ICON[category]}
              tone={quiet ? "bg-slate-50 text-slate-700" : TILE_TONE[category]}
              loading={!status}
              active={active === category}
              onClick={() => onPick(active === category ? "all" : category)}
              testId={`pcp-category-${category}`}
            />
          );
        })}
      </div>
      <p className="px-1 text-xs text-muted-foreground" data-testid="pcp-categories-note">
        This week is generated for every production worker. Mark as Paid, the payment batch, the bank file and the
        Salary Statement on this page cover the Weekly workers only; BiWeekly and Monthly workers are paid with their
        window on{" "}
        <Link href={PAY_CYCLE_INFO.biweekly.path} className="font-semibold text-amber-800 underline">
          BiWeekly payroll
        </Link>{" "}
        and{" "}
        <Link href={PAY_CYCLE_INFO.monthly.path} className="font-semibold text-amber-800 underline">
          Monthly payroll
        </Link>
        .
      </p>
    </section>
  );
}

/**
 * Workers of This Period with no pay category (owner 2026-12-04): nobody pays them, and the week cannot be finalized while
 * they are in it. Lists them by name and says the two ways out: give them a category and generate the week again, or hold
 * them. Nothing when there are none.
 */
export function UnassignedWarning({
  status,
  period,
}: {
  status: ProductionWeekStatus | undefined;
  period: CyclePeriod;
}) {
  const count = unassignedInWeek(status);
  const blocked = !!status?.unassignedBlocked || count > 0;
  const list = useListProductionPayroll(
    { cycle: "weekly", periodStart: period.periodStart, periodEnd: period.periodEnd, category: "unassigned" },
    { enabled: blocked },
  );
  if (!status || !blocked) return null;
  const people = list.data ?? [];
  const shown = people.slice(0, 12);
  return (
    <div
      role="alert"
      className="space-y-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
      data-testid="pcp-unassigned-warning"
    >
      <p className="flex items-start gap-2 font-semibold">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-red-600" aria-hidden />
        <span>
          {count > 0 ? plural(count, "worker") : "Some workers"} in This Period {count === 1 ? "has" : "have"} no pay
          category, so no page pays them. Finalize stays off until they are sorted out.
        </span>
      </p>
      {list.isLoading ? (
        <p className="pl-6 text-xs text-red-800">Loading their names…</p>
      ) : shown.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5 pl-6" data-testid="pcp-unassigned-people">
          {shown.map((p) => (
            <li
              key={p.id}
              className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-red-900 ring-1 ring-red-200"
            >
              {p.employeeName} <span className="font-mono text-[11px] text-red-700/70">{p.employeeCode}</span>
            </li>
          ))}
          {people.length > shown.length && (
            <li className="px-1 py-0.5 text-xs text-red-800">and {people.length - shown.length} more</li>
          )}
        </ul>
      ) : null}
      <p className="pl-6 text-xs text-red-800">
        Give each a pay category on{" "}
        <Link
          href="/hr/employees/productionEmployee"
          className="font-semibold underline"
          data-testid="pcp-unassigned-assign"
        >
          Production Employees
        </Link>{" "}
        and press Generate Payroll again (their rows are then marked with the new category), or hold them from their row
        below.
      </p>
    </div>
  );
}

/**
 * Rows marked with another category than the worker has now (they moved after the week was generated). A draft week
 * generated again takes the new category; a finalized week keeps the category it was finalized with, and that page pays it.
 */
export function StampChangesNote({ status }: { status: ProductionWeekStatus | undefined }) {
  const changes = status?.stampChanges ?? [];
  if (changes.length === 0) return null;
  const locked = !!status?.locked;
  const shown = changes.slice(0, 8);
  return (
    <div
      className="space-y-1.5 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-950"
      data-testid="pcp-stamp-changes"
    >
      <p className="flex items-start gap-2 text-sm font-semibold">
        <RefreshCcw size={15} className="mt-0.5 shrink-0 text-sky-600" aria-hidden />
        <span>
          {plural(changes.length, "worker")} changed pay category after this week was generated.{" "}
          {locked
            ? "The week is finalized, so each row keeps the category it was finalized with and that page pays it."
            : "Press Generate Payroll again to mark their rows with the new category."}
        </span>
      </p>
      <ul className="space-y-0.5 pl-6">
        {shown.map((c) => (
          <li key={c.payrollId}>
            <span className="font-medium">{c.name}</span>{" "}
            <span className="font-mono text-sky-800">{c.employeeCode}</span>: row marked {c.stampedLabel}, now{" "}
            {c.currentLabel}
          </li>
        ))}
        {changes.length > shown.length && <li>and {changes.length - shown.length} more</li>}
      </ul>
    </div>
  );
}
