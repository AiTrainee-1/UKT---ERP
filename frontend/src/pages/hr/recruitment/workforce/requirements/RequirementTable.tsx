import type { ReactNode } from "react";
import { ClipboardList, Lightbulb } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { cn } from "@/lib/utils";
import { FIRST, FROM, LAST, muted } from "@/pages/hr/settlement/table-kit";
import type { RequisitionRow, RequisitionSuggestion } from "@/lib/api-client/custom-hooks";
import { EMPLOYMENT_TYPE_LABEL, RAISED_ROLE_LABEL, formatDate, isPast, joinParts } from "../logic";
import { PriorityPill, RequisitionStatusPill } from "../parts";

const CLOSED = ["filled", "cancelled", "rejected"];

/** Filled of needed, with a thin bar (green when done). */
export function PeopleCell({ row }: { row: RequisitionRow }) {
  const pct = row.count > 0 ? Math.min(100, Math.round((row.filledCount / row.count) * 100)) : 0;
  return (
    <div className="w-20" data-testid={`people-${row.id}`}>
      <p className="text-sm tabular-nums text-slate-800">
        <b>{row.filledCount}</b>
        <span className="text-slate-500"> / {row.count}</span>
      </p>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
        <div
          className={cn("h-full rounded-full", pct >= 100 ? "bg-emerald-500" : "bg-[#006496]")}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/**
 * The hiring requirements of a tab, as the All Employees table (the HRMS table reference): the shared Table in a Card,
 * the requirement's number over its designation and department, columns that appear only from a width on (no sideways
 * scroll at 1280-1920 px), the row actions as icon buttons with the shared tooltip. A row opens the requirement.
 */
export function RequirementTable({
  rows,
  loading,
  error,
  total,
  page,
  pageSize,
  onPage,
  onPageSize,
  onOpen,
  actions,
  emptyHint,
}: {
  rows: RequisitionRow[];
  loading: boolean;
  error?: string | null;
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  onOpen: (row: RequisitionRow) => void;
  actions: (row: RequisitionRow) => ReactNode;
  emptyHint?: string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <Card data-testid="requirement-table">
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Requirement</TableHead>
              <TableHead className="hidden md:table-cell">Unit · type</TableHead>
              <TableHead>People</TableHead>
              <TableHead className={FROM.lg}>Priority</TableHead>
              <TableHead className={FROM["2xl"]}>Required by</TableHead>
              <TableHead className={FROM.wide}>Raised by</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className={`${LAST} text-right`}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && rows.length === 0 ? (
              Array.from({ length: 5 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={8} className="px-4">
                    <Skeleton className="h-9 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : error ? (
              <TableRow>
                <TableCell colSpan={8} className="px-4 py-8">
                  <p role="alert" className="text-center text-sm text-red-700" data-testid="requirement-table-error">
                    {error}
                  </p>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={8} className="p-4">
                  <EmptyNote
                    icon={ClipboardList}
                    title="No requirement here"
                    hint={emptyHint}
                    testId="requirement-table-empty"
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const late = isPast(row.requiredBy) && !CLOSED.includes(row.status);
                return (
                  <TableRow
                    key={row.id}
                    className="cursor-pointer"
                    onClick={() => onOpen(row)}
                    data-testid={`req-row-${row.id}`}
                  >
                    <TableCell className={`${FIRST} max-w-[16rem]`}>
                      <p className="truncate text-sm font-semibold text-slate-900">
                        {row.title || row.designation?.title || "Any designation"}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        <span className="font-mono">{row.ref}</span>
                        {row.department?.name ? <span> · {row.department.name}</span> : null}
                      </p>
                    </TableCell>
                    <TableCell className="hidden max-w-[10rem] md:table-cell">
                      <p className="truncate text-sm text-slate-700">{row.branch?.name || "Any unit"}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {EMPLOYMENT_TYPE_LABEL[row.employmentType]}
                      </p>
                    </TableCell>
                    <TableCell>
                      <PeopleCell row={row} />
                    </TableCell>
                    <TableCell className={FROM.lg}>
                      <PriorityPill priority={row.priority} testId={`priority-${row.id}`} />
                    </TableCell>
                    <TableCell
                      className={cn(
                        FROM["2xl"],
                        "whitespace-nowrap text-sm",
                        late ? "font-semibold text-red-600" : "text-slate-700",
                      )}
                    >
                      {row.requiredBy ? formatDate(row.requiredBy) : muted}
                      {late && <p className="text-[11px] font-medium">Past the date</p>}
                    </TableCell>
                    <TableCell className={`${FROM.wide} max-w-[10rem] text-sm text-slate-700`}>
                      <p className="truncate">{row.raisedBy || "—"}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {RAISED_ROLE_LABEL[row.raisedRole] ?? row.raisedRole}
                      </p>
                    </TableCell>
                    <TableCell>
                      <RequisitionStatusPill status={row.status} testId={`req-status-${row.id}`} />
                    </TableCell>
                    <TableCell className={`${LAST} text-right`}>{actions(row)}</TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        {total > pageSize && (
          <div className="border-t border-slate-100 px-3 py-2">
            <DataPagination
              page={page}
              totalPages={totalPages}
              onPageChange={onPage}
              pageSize={pageSize}
              onPageSizeChange={onPageSize}
              totalItems={total}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** "Suggested": departments short of people and accepted resignations without a replacement, each one click away from
 *  a prefilled requirement. */
export function SuggestionTable({
  items,
  loading,
  error,
  actions,
}: {
  items: RequisitionSuggestion[];
  loading: boolean;
  error?: string | null;
  actions: (s: RequisitionSuggestion) => ReactNode;
}) {
  return (
    <Card data-testid="suggestion-table">
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Suggestion</TableHead>
              <TableHead className="hidden md:table-cell">Department · unit</TableHead>
              <TableHead className="text-right">People</TableHead>
              <TableHead className={`${LAST} text-right`}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={4} className="px-4">
                    <Skeleton className="h-9 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : error ? (
              <TableRow>
                <TableCell colSpan={4} className="px-4 py-8 text-center text-sm text-red-700">
                  {error}
                </TableCell>
              </TableRow>
            ) : items.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="p-4">
                  <EmptyNote
                    icon={Lightbulb}
                    title="Nothing to suggest"
                    hint="No department is short and every accepted resignation has a replacement."
                    testId="suggestion-empty"
                  />
                </TableCell>
              </TableRow>
            ) : (
              items.map((s) => (
                <TableRow key={s.key} data-testid={`suggestion-${s.key}`}>
                  <TableCell className={`${FIRST} max-w-[22rem]`}>
                    <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900">
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-1.5 text-[10px] font-bold",
                          s.kind === "gap" ? "bg-orange-100 text-orange-800" : "bg-violet-100 text-violet-800",
                        )}
                      >
                        {s.kind === "gap" ? "Short" : "Resignation"}
                      </span>
                      <span className="truncate">{s.title}</span>
                    </p>
                    <p className="truncate text-xs text-muted-foreground" title={s.detail}>
                      {s.detail}
                    </p>
                  </TableCell>
                  <TableCell className="hidden max-w-[14rem] md:table-cell">
                    <p className="truncate text-sm text-slate-700">{joinParts(s.departmentName, s.designationTitle)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {joinParts(s.branchName, EMPLOYMENT_TYPE_LABEL[s.employmentType])}
                    </p>
                  </TableCell>
                  <TableCell className="text-right text-sm font-bold tabular-nums">{s.count}</TableCell>
                  <TableCell className={`${LAST} text-right`}>{actions(s)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
