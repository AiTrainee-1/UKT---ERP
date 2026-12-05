import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Eye, SearchX, UserRoundSearch, Users } from "lucide-react";
import { EmptyNote, SectionCard, SkeletonRows } from "@/components/payroll/kit/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FROM, RowAction } from "@/pages/hr/settlement/table-kit";
import { cn } from "@/lib/utils";
import {
  DEFAULT_SORT,
  FIRST_DIR,
  LEVEL_FILTERS,
  dayMonth,
  flagChips,
  inLevel,
  levelCounts,
  matchesQuery,
  num1,
  pageOf,
  sortEmployees,
  type LevelFilter,
  type Sort,
  type SortKey,
} from "./logic";
import { CategoryChip, LevelChip, Pager, PersonAvatar, SortHeader } from "./parts";
import type { CategoryMeta, EmployeeHit } from "./types";

const SORT_CHOICES: { key: SortKey; label: string }[] = [
  { key: "score", label: "Score" },
  { key: "level", label: "Level" },
  { key: "flags", label: "Categories over the limit" },
  { key: "lastDate", label: "Last record" },
  { key: "name", label: "Name" },
  { key: "department", label: "Department" },
];

const selectClass =
  "h-9 min-w-0 rounded-md border border-input bg-white px-2.5 text-sm shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300";

/** The people with an issue in the period, most serious first: the shared table on a wide screen (All Employees' look, a
 *  ghost Open action per row), cards on a phone, 25 per page. The page's search narrows it at once (the server narrows it
 *  again a moment later); the level select chooses who is listed. */
export function AttentionList({
  employees,
  categories,
  query,
  levelFilter,
  onLevel,
  loading,
  onOpenEmployee,
  onOpenCategory,
}: {
  employees: EmployeeHit[];
  categories: CategoryMeta[];
  query: string;
  levelFilter: LevelFilter;
  onLevel: (level: LevelFilter) => void;
  loading: boolean;
  onOpenEmployee: (id: number) => void;
  onOpenCategory: (key: string) => void;
}) {
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT);
  const [page, setPage] = useState(1);
  const searched = useMemo(() => employees.filter((e) => matchesQuery(e, query)), [employees, query]);
  const counts = useMemo(() => levelCounts(searched), [searched]);
  const shown = useMemo(
    () =>
      sortEmployees(
        searched.filter((e) => inLevel(e, levelFilter)),
        sort,
      ),
    [searched, levelFilter, sort],
  );
  const view = pageOf(shown, page);
  useEffect(() => setPage(1), [levelFilter, query, sort, employees]);

  const onSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: FIRST_DIR[key] }));
  const label = LEVEL_FILTERS.find((l) => l.value === levelFilter)?.label ?? "";

  return (
    <SectionCard
      id="attention-list"
      title="Employees needing attention"
      description="Everyone with an issue in the period, worst first. Score = each category's count over its limit, added up."
      icon={Users}
      testId="attention-list"
      actions={
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
          <select
            aria-label="Show employees by level"
            className={cn(selectClass, "flex-1 sm:w-52 sm:flex-none")}
            value={levelFilter}
            onChange={(e) => onLevel(e.target.value as LevelFilter)}
            data-testid="level-filter"
          >
            {LEVEL_FILTERS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label} ({counts[l.value]})
              </option>
            ))}
          </select>
          <select
            aria-label="Sort employees"
            className={cn(selectClass, "flex-1 md:hidden")}
            value={sort.key}
            onChange={(e) => {
              const key = e.target.value as SortKey;
              setSort({ key, dir: FIRST_DIR[key] });
            }}
          >
            {SORT_CHOICES.map((c) => (
              <option key={c.key} value={c.key}>
                Sort: {c.label}
              </option>
            ))}
          </select>
        </div>
      }
    >
      <p className="sr-only" aria-live="polite" data-testid="attention-count">
        {loading ? "Loading employees" : `${shown.length} ${label.toLowerCase()} listed`}
      </p>

      {loading ? (
        <SkeletonRows rows={6} />
      ) : employees.length === 0 ? (
        <EmptyNote
          icon={UserRoundSearch}
          title="Nobody has an issue in this period"
          hint="Only employees with records in the period are listed. Try another month, or clear the department, employee and search filters."
        />
      ) : shown.length === 0 ? (
        <EmptyNote
          icon={SearchX}
          title={searched.length === 0 ? "Nobody matches the search" : `Nobody in "${label}"`}
          hint={
            searched.length > 0 && counts.all > 0
              ? `${counts.all} employees have an issue under other levels.`
              : undefined
          }
          action={
            searched.length > 0 ? (
              <Button variant="outline" size="sm" onClick={() => onLevel("all")}>
                Show everyone with an issue
              </Button>
            ) : undefined
          }
          testId="attention-empty"
        />
      ) : (
        <>
          {/* wide screens: the shared table, fitting the card (the categories wrap, extra columns come in with width) */}
          <div className="hidden overflow-hidden rounded-xl border border-slate-100 md:block">
            <Table data-testid="attention-table">
              <caption className="sr-only">Employees with an issue, {label}</caption>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <SortHeader label="Employee" column="name" sort={sort} onSort={onSort} className="pl-4" />
                  <SortHeader label="Department" column="department" sort={sort} onSort={onSort} className={FROM.xl} />
                  <SortHeader label="Level" column="level" sort={sort} onSort={onSort} />
                  <SortHeader label="Categories" column="flags" sort={sort} onSort={onSort} />
                  <SortHeader label="Score" column="score" sort={sort} onSort={onSort} align="right" />
                  <SortHeader
                    label="Last"
                    column="lastDate"
                    sort={sort}
                    onSort={onSort}
                    align="right"
                    className={FROM.lg}
                  />
                  <TableHead className="pr-4 text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {view.rows.map((e) => (
                  <TableRow
                    key={e.id}
                    className="cursor-pointer"
                    onClick={() => onOpenEmployee(e.id)}
                    data-testid={`attention-row-${e.id}`}
                  >
                    <TableCell className="pl-4">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <PersonAvatar name={e.name} photoUrl={e.photoUrl} size={32} />
                        <div className="min-w-0">
                          <p className="max-w-[13rem] truncate text-sm font-semibold text-slate-900">{e.name}</p>
                          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                            <Badge variant="outline" className="px-1.5 py-0 font-mono text-[11px]">
                              {e.code}
                            </Badge>
                            <span className="max-w-[10rem] truncate">
                              {/* the department column comes in from 1280 px; under it the department is here */}
                              <span className="xl:hidden">{e.department ?? e.designation ?? ""}</span>
                              <span className="hidden xl:inline">{e.designation ?? ""}</span>
                            </span>
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className={cn(FROM.xl, "max-w-[10rem] truncate text-sm text-muted-foreground")}>
                      {e.department ?? "—"}
                    </TableCell>
                    <TableCell>
                      <LevelChip level={e.level} />
                    </TableCell>
                    <TableCell>
                      <Chips e={e} categories={categories} onOpenCategory={onOpenCategory} />
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums text-slate-800">
                      {num1(e.score)}
                    </TableCell>
                    <TableCell
                      className={cn(FROM.lg, "whitespace-nowrap text-right text-xs tabular-nums text-slate-500")}
                    >
                      {dayMonth(e.lastDate)}
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <RowAction
                        label="Open records"
                        icon={<Eye size={15} />}
                        color="blue"
                        onClick={() => onOpenEmployee(e.id)}
                        aria={`Open ${e.name}, ${e.code}`}
                        testId={`attention-open-${e.id}`}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {/* phones: one card per person */}
          <ul className="space-y-2 md:hidden" data-testid="attention-cards">
            {view.rows.map((e) => (
              <li key={e.id} className="rounded-xl border border-slate-100 bg-white p-3">
                <button
                  type="button"
                  onClick={() => onOpenEmployee(e.id)}
                  className="flex w-full min-w-0 items-center gap-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-300"
                  aria-label={`Open ${e.name}, ${e.code}`}
                >
                  <PersonAvatar name={e.name} photoUrl={e.photoUrl} size={38} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-slate-900">{e.name}</p>
                    <p className="truncate text-[11px] text-slate-500">
                      <span className="font-mono">{e.code}</span>
                      {e.department ? ` · ${e.department}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <LevelChip level={e.level} />
                    <span className="text-[11px] tabular-nums text-slate-500">score {num1(e.score)}</span>
                  </div>
                  <ChevronRight size={15} className="shrink-0 text-slate-300" />
                </button>
                <div className="mt-2 border-t border-slate-50 pt-2">
                  <Chips e={e} categories={categories} onOpenCategory={onOpenCategory} />
                </div>
              </li>
            ))}
          </ul>

          <Pager {...view} onPage={setPage} testId="attention-pager" />
        </>
      )}
    </SectionCard>
  );
}

function Chips({
  e,
  categories,
  onOpenCategory,
}: {
  e: EmployeeHit;
  categories: CategoryMeta[];
  onOpenCategory: (key: string) => void;
}) {
  const chips = flagChips(e, categories);
  const shown = chips.slice(0, 3);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" onClick={(ev) => ev.stopPropagation()}>
      {shown.map((c) => (
        <CategoryChip
          key={c.key}
          categoryKey={c.key}
          label={c.label}
          count={c.count}
          flagged={c.flagged}
          informational={c.informational}
          onClick={() => onOpenCategory(c.key)}
        />
      ))}
      {chips.length > shown.length && (
        <span className="text-[11px] font-semibold text-slate-400">+{chips.length - shown.length}</span>
      )}
    </div>
  );
}
