import { useMemo } from "react";
import { ArrowRight, BookOpenCheck, Info, Settings as SettingsIcon } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/payroll/kit/parts";
import { RulesPanel } from "@/components/payroll/panels/rules";
import { PAY_CYCLE_INFO } from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import { AutoGenerationSection } from "../../staff-payroll/rules/AutoGenerationSection";
import { cycleSettingsHref } from "../CycleNotices";
import { productionScope } from "../logic";
import type { ProductionSubPageProps } from "../pages/types";

const KEY = "production_payroll.payroll.rules";

/**
 * Rules (owner 2026-12-03; Weekly page only since 2026-12-04, the week's rules apply to every production worker): the
 * rules the week's payroll is worked out with - the settings in force and the rules
 * assigned to each worker (the production rules view, unchanged) - with "Change in Settings" opening Settings ->
 * Production Payroll on this cycle, then the shared Automatic generation section (the same one as Staff Payroll's Rules,
 * read / write as it is: its Production cycles switch belongs to it), and how production payroll works.
 */
export function RulesPage({ cycle, period, label }: ProductionSubPageProps) {
  const level = useLevel();
  const viewOnly = level(KEY) === "view";
  const info = PAY_CYCLE_INFO[cycle];
  const scope = useMemo(() => productionScope(cycle, period), [cycle, period]);
  const settingsHref = cycleSettingsHref(cycle);

  return (
    <div className="min-w-0 space-y-5" data-testid="pcp-rules-page">
      <section
        className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3 sm:px-5"
        data-testid="pcp-rules-head"
      >
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 hidden rounded-xl bg-amber-50 p-2 text-amber-600 ring-1 ring-amber-100 sm:inline-flex">
            <BookOpenCheck size={16} />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900">Rules of production payroll</h3>
            <p className="mt-0.5 text-xs leading-snug text-slate-500">
              What {label} is worked out with, for every production worker. The week, its start day and the late rules
              are changed in Settings; each rule below links to where it is changed.
            </p>
          </div>
        </div>
        {/* it only opens another page, so a view-only login keeps it */}
        <span {...{ [VIEW_SAFE_ATTR]: "" }}>
          <Button asChild variant="outline" size="sm" className="h-9 gap-2" data-testid="pcp-rules-settings">
            <Link href={settingsHref}>
              <SettingsIcon size={14} /> Change in Settings <ArrowRight size={13} aria-hidden />
            </Link>
          </Button>
        </span>
      </section>

      <RulesPanel scope={scope} accent="amber" />

      <AutoGenerationSection viewOnly={viewOnly} />

      <SectionCard
        title="How production payroll works"
        icon={Info}
        testId="pcp-how-it-works"
        bodyClassName="space-y-1.5 text-xs text-gray-600"
      >
        <p>
          <strong>{info.label}:</strong> {info.calculation.toLowerCase()}, a {info.days}-day week. Pay = total shifts
          earned × salary per shift, computed from the punch-time coverage of the shift segments set in Manage Shifts
          (Production).
        </p>
        <p>
          <strong>Each worker&apos;s pay category</strong> (Weekly, BiWeekly or Monthly) is set on{" "}
          <Link href="/hr/employees/productionEmployee" className="font-semibold text-amber-700 underline">
            Production Employees
          </Link>
          ; the week and the first week of the BiWeekly and Monthly windows are in{" "}
          <Link href={settingsHref} className="font-semibold text-amber-700 underline">
            Settings → Production Payroll
          </Link>{" "}
          and the late rules (one set for every production worker) are in{" "}
          <Link
            href="/hr/settings?tab=late_detection&view=production"
            className="font-semibold text-amber-700 underline"
          >
            Settings → Late Detection → Production
          </Link>
          .
        </p>
        <p>
          <strong>A week is generated only once it has ended</strong> (from the day after its last day), so the night
          shifts of its last day are complete. Workers who joined during the period or moved here from another pay cycle
          wait in <strong>New Joiners</strong> until you add them; a day already paid on another cycle is never paid
          again. A held salary waits on <strong>Hold</strong> until Unhold.
        </p>
        <p>
          <strong>Weekly payroll is the only place payroll is generated.</strong> Each week is generated for every
          production worker and each row is marked with the worker&apos;s pay category. <strong>Finalize</strong>{" "}
          (Payroll Done) locks the week for every category (Unlock opens it again, with a reason, until it is paid);{" "}
          <strong>Mark as Paid</strong> records the day the Weekly workers were paid and makes the week&apos;s numbered
          payment batch, with its own bank file. BiWeekly workers are paid every 2 weeks and Monthly workers every 4
          weeks, from their finalized weeks, on their own page. After Finalize, anyone left out can only be paid through
          Missed Payroll.
        </p>
      </SectionCard>
    </div>
  );
}
