import { Fragment, useId, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, SearchX, Users } from "lucide-react";
import { plural } from "@/components/payroll/kit/format";
import { Avatar, Chip, EmptyNote } from "@/components/payroll/kit/parts";
import { NO_DEPARTMENT, departmentsOf, paginateRows } from "@/components/payroll/panels/issues/lists";
import { FilterSelect, SearchField, type FilterOption } from "@/components/payroll/panels/issues/panel-kit";
import { RuleGroupCard } from "@/components/payroll/panels/rules/RuleRows";
import {
  NO_RULE_FILTERS,
  chipKindLabel,
  countRuleProblems,
  countRules,
  filterEmployeeRules,
  flagLabel,
  flagTone,
  type RuleFilterState,
} from "@/components/payroll/panels/rules/rules-logic";
import { DataPagination } from "@/components/ui/DataPagination";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { EmployeeRules } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";

export const EMPLOYEE_RULES_PAGE_SIZE = 25;

/**
 * The rules of each employee with payroll in the month (shift, Saturday off, salary basis, PF / ESI, bank): the shared
 * Rules view's employee list, drawn as the All Employees table. A row opens to the employee's rules in full; a warning
 * marks an assignment to fix before payroll.
 */
export function EmployeeRulesSection({ employees, periodLabel }: { employees: EmployeeRules[]; periodLabel: string }) {
  const switchId = useId();
  const [rf, setRf] = useState<RuleFilterState>(NO_RULE_FILTERS);
  const shown = useMemo(() => filterEmployeeRules(employees, rf, "staff"), [employees, rf]);
  const departments = useMemo(() => departmentsOf(employees), [employees]);
  const problems = useMemo(() => countRuleProblems(employees), [employees]);
  const viewKey = `${rf.q}|${rf.dept}|${rf.problemsOnly}|${employees.length}`;
  const [pageState, setPageState] = useState({ key: viewKey, page: 1 });
  const page = paginateRows(shown, pageState.key === viewKey ? pageState.page : 1, EMPLOYEE_RULES_PAGE_SIZE);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = (id: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const patch = (change: Partial<RuleFilterState>) => setRf((prev) => ({ ...prev, ...change }));
  const departmentOptions: FilterOption[] = [
    ...departments.names.map((name) => ({ value: name, label: name })),
    ...(departments.hasNone ? [{ value: NO_DEPARTMENT, label: "No department" }] : []),
  ];

  if (employees.length === 0) {
    return (
      <EmptyNote
        icon={Users}
        title="No employees to show"
        hint={`The rules of each employee are listed once ${periodLabel} is generated.`}
        testId="rules-employees-empty"
      />
    );
  }

  return (
    <div className="space-y-3" data-testid="rules-employees">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center" role="search" aria-label="Filter employees">
        <SearchField
          value={rf.q}
          onChange={(q) => patch({ q })}
          placeholder="Search by name, code, department, shift or problem"
          label="Search employees"
          testId="rules-employees-search"
          className="lg:flex-1"
        />
        <FilterSelect
          value={rf.dept}
          onChange={(dept) => patch({ dept })}
          options={departmentOptions}
          allLabel="All departments"
          label="Filter by department"
          testId="rules-employees-dept"
          className="lg:w-52"
        />
        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
          <Switch
            id={switchId}
            checked={rf.problemsOnly}
            onCheckedChange={(on) => patch({ problemsOnly: on })}
            aria-label="Only employees with a rule problem"
            className="data-[state=checked]:bg-indigo-600"
            data-testid="rules-employees-problems"
          />
          <label htmlFor={switchId} className="cursor-pointer text-xs font-semibold text-slate-700">
            Only with a problem <span className="text-muted-foreground">({problems})</span>
          </label>
        </div>
      </div>

      <p className="px-1 text-xs text-muted-foreground" aria-live="polite">
        {page.total > 0
          ? `Showing ${page.from === page.to ? page.from : `${page.from}–${page.to}`} of ${plural(page.total, "employee")}`
          : "No employees match"}
        {problems > 0 ? ` · ${problems} with a rule problem` : ""}
      </p>

      {shown.length === 0 ? (
        <EmptyNote
          icon={SearchX}
          title="Nothing matches these filters"
          hint="Try a different search, or clear the filters."
          testId="rules-employees-no-match"
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-100">
          <Table data-testid="rules-employees-table">
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Employee</TableHead>
                <TableHead className="hidden 2xl:table-cell">Department</TableHead>
                <TableHead className="hidden md:table-cell">Rules</TableHead>
                <TableHead className="pr-4">Problems</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.rows.map((e) => {
                const opened = open.has(e.employeeId);
                const key = e.employeeCode || String(e.employeeId);
                const panelId = `${switchId}-${e.employeeId}`;
                return (
                  <Fragment key={e.employeeId}>
                    <TableRow
                      className={cn("align-top", opened && "bg-slate-50/70")}
                      data-testid={`rules-employee-${key}`}
                    >
                      <TableCell className="pl-4">
                        <button
                          type="button"
                          aria-expanded={opened}
                          aria-controls={panelId}
                          aria-label={`${opened ? "Hide" : "Show"} all rules of ${e.employeeName}`}
                          onClick={() => toggle(e.employeeId)}
                          className="flex min-w-0 items-center gap-2.5 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                        >
                          <ChevronRight
                            size={15}
                            aria-hidden
                            className={cn("shrink-0 text-slate-400 transition-transform", opened && "rotate-90")}
                          />
                          <Avatar name={e.employeeName} size={32} />
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-slate-900">{e.employeeName}</span>
                            <span className="block truncate text-xs text-muted-foreground">
                              <span className="font-mono">{e.employeeCode || "—"}</span>
                              <span className="2xl:hidden">{e.department ? ` · ${e.department}` : ""}</span>
                            </span>
                          </span>
                        </button>
                      </TableCell>
                      <TableCell className="hidden text-sm text-muted-foreground 2xl:table-cell">
                        <span className="block">{e.department ?? "—"}</span>
                        {e.designation && <span className="block text-xs">{e.designation}</span>}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        {e.chips.length === 0 ? (
                          <span className="text-muted-foreground/60">—</span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {e.chips.map((chip, i) => (
                              <Chip key={`${chip.key}-${i}`} tone={chip.tone} title={chipKindLabel(chip.key)}>
                                {chip.label}
                              </Chip>
                            ))}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="pr-4">
                        {e.flags.length === 0 ? (
                          <Chip tone="success" icon={CheckCircle2}>
                            All set
                          </Chip>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {e.flags.map((flag) => (
                              <Chip key={flag} tone={flagTone(flag)} icon={AlertTriangle}>
                                {flagLabel(flag, "staff")}
                              </Chip>
                            ))}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                    {opened && (
                      <TableRow className="bg-slate-50/40 hover:bg-slate-50/40">
                        <TableCell colSpan={4} className="px-4">
                          <div id={panelId}>
                            {countRules(e.groups) === 0 ? (
                              <p className="text-xs text-muted-foreground">No rules of their own are recorded.</p>
                            ) : (
                              <div className="grid gap-3 lg:grid-cols-2">
                                {e.groups.map((group, i) => (
                                  <RuleGroupCard
                                    key={`${group.group}-${i}`}
                                    group={group}
                                    employeeId={e.employeeId}
                                    accent="indigo"
                                  />
                                ))}
                              </div>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      <DataPagination
        page={page.page}
        totalPages={page.totalPages}
        totalItems={page.total}
        pageSize={EMPLOYEE_RULES_PAGE_SIZE}
        onPageChange={(next) => setPageState({ key: viewKey, page: next })}
      />
    </div>
  );
}
