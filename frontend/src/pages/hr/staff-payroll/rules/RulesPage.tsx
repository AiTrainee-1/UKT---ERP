import { useMemo, type ComponentType, type ReactNode } from "react";
import {
  AlarmClock,
  ArrowRight,
  Calculator,
  CalendarDays,
  CircleDot,
  HandCoins,
  Landmark,
  ListOrdered,
  PlusCircle,
  RefreshCw,
  ScrollText,
  Timer,
  UserCheck,
  Users,
} from "lucide-react";
import { ACCENT_UI } from "@/components/payroll/kit/accent-ui";
import { SkeletonRows } from "@/components/payroll/kit/parts";
import { StatutoryWhoNote } from "@/components/payroll/kit/StatutoryNote";
import { usePfEsiRulesSlice } from "@/components/payroll/kit/statutory-rules";
import { Button } from "@/components/ui/button";
import { usePayrollRules } from "@/lib/api-client/custom-hooks";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { VIEW_SAFE_ATTR } from "@/lib/view-only-lock";
import { staffScope } from "../logic";
import type { StaffSubPageProps } from "../pages/types";
import { AutoGenerationSection } from "./AutoGenerationSection";
import { EmployeeRulesSection } from "./EmployeeRulesSection";
import {
  blocksFor,
  monthStateText,
  resolveSection,
  serverMessage,
  visibleSections,
  workflowSteps,
  type RulesSectionDef,
  type RulesSectionId,
} from "./logic";
import { RuleBlockView, SectionShell } from "./RuleList";

const KEY = "payroll.rules";
const ui = ACCENT_UI.indigo;

type IconType = ComponentType<{ size?: number; className?: string }>;

const SECTION_ICON: Record<RulesSectionId, IconType> = {
  auto: RefreshCw,
  eligibility: Users,
  workflow: ListOrdered,
  pay_days: CalendarDays,
  attendance: AlarmClock,
  overtime: Timer,
  advances: HandCoins,
  statutory: Landmark,
  excess: PlusCircle,
  rounding: Calculator,
  employees: UserCheck,
  other: ScrollText,
};

/** The sections down the left on a wide screen, a dropdown below lg (never another row of tabs on the page). */
function SectionNav({
  sections,
  value,
  onChange,
}: {
  sections: RulesSectionDef[];
  value: RulesSectionId;
  onChange: (id: RulesSectionId) => void;
}) {
  return (
    <nav
      aria-label="Rules sections"
      className="clay-card min-w-0 rounded-2xl border border-slate-100 bg-white p-2 lg:sticky lg:top-4 lg:self-start"
      data-testid="rules-nav"
    >
      <label className="flex items-center gap-2 px-1 lg:hidden">
        <span className="shrink-0 text-xs font-medium text-muted-foreground">Section</span>
        <select
          value={value}
          onChange={(e) => onChange(e.target.value as RulesSectionId)}
          className="h-9 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
          aria-label="Rules section"
          data-testid="rules-nav-select"
        >
          {sections.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <ul className="hidden lg:flex lg:flex-col lg:gap-0.5">
        {sections.map((s) => {
          const active = s.id === value;
          const Icon = SECTION_ICON[s.id];
          return (
            <li key={s.id} className="shrink-0">
              <button
                id={`rules-nav-${s.id}`}
                type="button"
                onClick={() => onChange(s.id)}
                aria-current={active ? "true" : undefined}
                title={s.purpose}
                className={cn(
                  "flex w-full items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2 text-left text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-indigo-300",
                  active
                    ? "bg-indigo-50 text-indigo-800 ring-1 ring-indigo-100"
                    : "bg-slate-50 text-slate-600 hover:bg-slate-100 lg:bg-transparent",
                )}
                data-testid={`rules-nav-${s.id}`}
              >
                <Icon size={15} className={active ? "text-indigo-600" : "text-slate-400"} />
                {s.label}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Generate -> Confirm -> Finalize -> Paid, as far as the month has come. */
function WorkflowStrip({ status, periodLabel }: Pick<StaffSubPageProps, "status" | "periodLabel">) {
  const steps = workflowSteps(status);
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3" data-testid="rules-workflow-strip">
      <p className="text-xs font-medium text-muted-foreground">
        {periodLabel}: <span className="font-semibold text-slate-800">{monthStateText(status)}</span>
      </p>
      <ol className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-2">
        {steps.map((step, i) => (
          <li key={step.key} className="flex items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold",
                step.done
                  ? "border-indigo-200 bg-indigo-50 text-indigo-800"
                  : "border-slate-200 bg-white text-slate-500",
              )}
              data-done={step.done ? "true" : undefined}
            >
              <CircleDot size={12} aria-hidden className={step.done ? "text-indigo-600" : "text-slate-300"} />
              {step.label}
            </span>
            {i < steps.length - 1 && <ArrowRight size={13} className="text-slate-300" aria-hidden />}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A button that opens another part of the Staff Payroll page (it only navigates). */
function GoTo({ label, onClick, testId }: { label: string; onClick: () => void; testId: string }) {
  return (
    <Button type="button" variant="outline" size="sm" className="gap-1" onClick={onClick} data-testid={testId}>
      {label} <ArrowRight size={13} aria-hidden />
    </Button>
  );
}

/**
 * Rules (owner 2026-12-03): every rule Staff Payroll is worked out with - who is paid, the month's workflow, pay days,
 * attendance deductions, overtime, advances, PF / ESI / TDS, Excess / Detection, rounding and each employee's own rules -
 * each with its current value in plain words and a link to the Settings block (or page) that changes it, and Automatic
 * Payroll Generation first. The sections are a list on the left (never another row of tabs); the open one is in the
 * address (?rsec=).
 */
export function RulesPage({ month, year, periodLabel, status, url, setUrl }: StaffSubPageProps) {
  const level = useLevel();
  const viewOnly = level(KEY) === "view";
  const scope = useMemo(() => staffScope({ month, year }), [month, year]);
  const rules = usePayrollRules(scope);
  const statutoryRules = usePfEsiRulesSlice();
  const data = rules.data;

  const sections = visibleSections(data);
  const asked = resolveSection(url.rsec);
  const section: RulesSectionId = sections.some((s) => s.id === asked) ? asked : "auto";
  const def = sections.find((s) => s.id === section) ?? sections[0];
  const pick = (id: RulesSectionId) => setUrl({ rsec: id === "auto" ? "" : id });

  const blocks = blocksFor(section, data);

  let body: ReactNode;
  if (section === "auto") {
    body = <AutoGenerationSection viewOnly={viewOnly} />;
  } else {
    const loading = rules.isLoading || (!data && !rules.isError);
    body = (
      <SectionShell
        title={def.label}
        purpose={
          section === "employees"
            ? `${def.purpose} For the employees with payroll in ${periodLabel}.`
            : `${def.purpose} The values are the ones in force now; each one links to where it is changed.`
        }
        testId={`rules-section-${section}`}
        actions={
          section === "eligibility" ? (
            // these only open another part of this page, so a view-only login keeps them ("New" is not an edit here)
            <span className="flex flex-wrap items-center gap-2" {...{ [VIEW_SAFE_ATTR]: "" }}>
              <GoTo label="Hold" onClick={() => setUrl({ view: "hold" })} testId="rules-go-hold" />
              <GoTo label="New Joiners" onClick={() => setUrl({ view: "new_joiners" })} testId="rules-go-new-joiners" />
              <GoTo
                label="Not Included"
                onClick={() => setUrl({ view: "not_included" })}
                testId="rules-go-not-included"
              />
            </span>
          ) : section === "excess" ? (
            <GoTo label="Excess tab" onClick={() => setUrl({ tab: "salary", view: "" })} testId="rules-go-excess" />
          ) : null
        }
      >
        {loading ? (
          <SkeletonRows rows={4} />
        ) : !data ? (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
            <b>Could not load the rules.</b> {serverMessage(rules.error)}{" "}
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => void rules.refetch()}
              data-testid="rules-retry"
            >
              Try again
            </button>
          </div>
        ) : section === "employees" ? (
          <EmployeeRulesSection employees={data.employees} periodLabel={periodLabel} />
        ) : (
          <>
            {section === "workflow" && <WorkflowStrip status={status} periodLabel={periodLabel} />}
            {section === "statutory" && (
              <StatutoryWhoNote
                kind="staff"
                rules={statutoryRules}
                linkClassName={ui.link}
                className="rounded-xl border border-slate-100 bg-slate-50/70 p-3"
                testId="rules-statutory-note"
              />
            )}
            {blocks.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="rules-section-empty">
                No rules to show here for {periodLabel}.
              </p>
            ) : (
              blocks.map((block) => <RuleBlockView key={block.key} block={block} />)
            )}
          </>
        )}
      </SectionShell>
    );
  }

  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-5"
      data-testid="staff-rules"
    >
      <SectionNav sections={sections} value={section} onChange={pick} />
      <div className="min-w-0">{body}</div>
    </div>
  );
}
