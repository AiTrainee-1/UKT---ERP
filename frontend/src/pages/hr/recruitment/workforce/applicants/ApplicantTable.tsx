import type { ReactNode } from "react";
import { Users } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { FIRST, FROM, LAST, muted } from "@/pages/hr/settlement/table-kit";
import type { ApplicantRow } from "@/lib/api-client/custom-hooks";
import { experienceRange, formatDate } from "../logic";
import { ApplicantCell, ScoreChip, StagePill } from "../parts";

/**
 * The applicants as a list, as the All Employees table: a tick box per row (bulk actions), the applicant over their
 * contact and source, the opening, the AI score, the experience, when they applied and the stage; columns appear from a
 * width on (no sideways scroll at 1280-1920 px); icon actions with the shared tooltip. A row opens the applicant.
 */
export function ApplicantTable({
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
  selected,
  onSelect,
  emptyHint,
}: {
  rows: ApplicantRow[];
  loading: boolean;
  error?: string | null;
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  onOpen: (row: ApplicantRow) => void;
  actions: (row: ApplicantRow) => ReactNode;
  /** With a selection: a tick box column. */
  selected?: Set<number>;
  onSelect?: (ids: number[], on: boolean) => void;
  emptyHint?: string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectable = !!selected && !!onSelect;
  const allOn = selectable && rows.length > 0 && rows.every((r) => selected!.has(r.id));
  const columns = selectable ? 8 : 7;
  return (
    <Card data-testid="applicant-table">
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              {selectable && (
                <TableHead className="w-10 pl-4">
                  <input
                    type="checkbox"
                    checked={allOn}
                    onChange={(e) =>
                      onSelect!(
                        rows.map((r) => r.id),
                        e.target.checked,
                      )
                    }
                    aria-label="Select every applicant on this page"
                    className="h-4 w-4 accent-[#006496]"
                    data-testid="select-all"
                  />
                </TableHead>
              )}
              <TableHead className={selectable ? undefined : FIRST}>Applicant</TableHead>
              <TableHead className="hidden md:table-cell">Opening</TableHead>
              <TableHead className={FROM.lg}>AI score</TableHead>
              <TableHead className={FROM["2xl"]}>Experience</TableHead>
              <TableHead className={FROM["2xl"]}>Applied</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead className={`${LAST} text-right`}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && rows.length === 0 ? (
              Array.from({ length: 5 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={columns} className="px-4">
                    <Skeleton className="h-9 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : error ? (
              <TableRow>
                <TableCell colSpan={columns} className="px-4 py-8">
                  <p role="alert" className="text-center text-sm text-red-700" data-testid="applicant-table-error">
                    {error}
                  </p>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns} className="p-4">
                  <EmptyNote
                    icon={Users}
                    title="No applicant matches"
                    hint={emptyHint}
                    testId="applicant-table-empty"
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow
                  key={row.id}
                  className="cursor-pointer"
                  onClick={() => onOpen(row)}
                  data-state={selected?.has(row.id) ? "selected" : undefined}
                  data-testid={`applicant-row-${row.id}`}
                >
                  {selectable && (
                    <TableCell className="w-10 pl-4" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selected!.has(row.id)}
                        onChange={(e) => onSelect!([row.id], e.target.checked)}
                        aria-label={`Select ${row.name}`}
                        className="h-4 w-4 accent-[#006496]"
                        data-testid={`select-${row.id}`}
                      />
                    </TableCell>
                  )}
                  <TableCell className={`${selectable ? "" : FIRST} max-w-[16rem]`}>
                    <ApplicantCell row={row} />
                  </TableCell>
                  <TableCell className="hidden max-w-[12rem] md:table-cell">
                    <p className="truncate text-sm text-slate-700">{row.opening?.title ?? "—"}</p>
                    {row.currentDesignation || row.currentCompany ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {[row.currentDesignation, row.currentCompany].filter(Boolean).join(" at ")}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className={FROM.lg}>
                    <ScoreChip score={row.aiScore} testId={`score-${row.id}`} />
                  </TableCell>
                  <TableCell className={`${FROM["2xl"]} whitespace-nowrap text-sm text-slate-700`}>
                    {row.experienceYears != null ? experienceRange(row.experienceYears, row.experienceYears) : muted}
                  </TableCell>
                  <TableCell className={`${FROM["2xl"]} whitespace-nowrap text-sm text-slate-700`}>
                    {formatDate(row.createdAt)}
                  </TableCell>
                  <TableCell>
                    <StagePill stage={row.stage} testId={`stage-${row.id}`} />
                  </TableCell>
                  <TableCell className={`${LAST} text-right`}>{actions(row)}</TableCell>
                </TableRow>
              ))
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
