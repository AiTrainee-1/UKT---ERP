import type { ReactNode } from "react";
import { Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { FIRST, FROM, LAST, muted } from "@/pages/hr/settlement/table-kit";
import { formatWhen } from "@/components/hr-automation/shared";
import type { OnboardingCandidateRow } from "@/lib/api-client/custom-hooks";
import { daysText, formatDate, sourceLabel } from "./logic";
import { CandidateCell, OverduePill, StatusPill } from "./parts";

/** Which list the table draws: each tab shows the columns its work needs (never more than fit a laptop). */
export type CandidateTableVariant = "candidates" | "verification" | "letters" | "approval" | "history";

const ratio = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? null : `${a}/${b}`;

function StatusCell({ row, sub }: { row: OnboardingCandidateRow; sub?: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-1">
        <StatusPill status={row.status} testId={`status-${row.id}`} />
        {row.overdue && <OverduePill testId={`overdue-${row.id}`} />}
      </div>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

/**
 * The candidates of a tab, as the All Employees table (the HRMS table reference): the shared Table in a Card, the avatar
 * with the name over the onboarding number and email, the code as an outline badge, a status pill with the days in its
 * stage, columns that appear only from a width on (no sideways scroll at 1280-1920 px), the row actions as icon buttons
 * with the shared tooltip. A row opens the candidate.
 */
export function CandidateTable({
  variant,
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
  emptyTitle,
  emptyHint,
  testId = "candidate-table",
}: {
  variant: CandidateTableVariant;
  rows: OnboardingCandidateRow[];
  loading: boolean;
  error?: string | null;
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  onOpen: (row: OnboardingCandidateRow) => void;
  actions: (row: OnboardingCandidateRow) => ReactNode;
  emptyTitle: string;
  emptyHint?: string;
  testId?: string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const columns = variant === "candidates" ? 7 : 6;

  return (
    <Card data-testid={testId}>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Candidate</TableHead>
              <TableHead className="hidden sm:table-cell">Code</TableHead>
              <TableHead className="hidden md:table-cell">Department · designation</TableHead>
              {variant === "candidates" && (
                <>
                  <TableHead className={FROM.lg}>Joining</TableHead>
                  <TableHead className={FROM.xl}>Source</TableHead>
                </>
              )}
              {variant === "verification" && <TableHead className={FROM.lg}>Submitted</TableHead>}
              {variant === "letters" && <TableHead className={FROM.lg}>Letters accepted</TableHead>}
              {variant === "approval" && <TableHead className={FROM.lg}>Joining</TableHead>}
              {variant === "history" && <TableHead className={FROM.lg}>Closed on</TableHead>}
              <TableHead>Status</TableHead>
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
                  <p role="alert" className="text-center text-sm text-red-700" data-testid={`${testId}-error`}>
                    {error}
                  </p>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns} className="p-4">
                  <EmptyNote icon={Users} title={emptyTitle} hint={emptyHint} testId={`${testId}-empty`} />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => (
                <TableRow
                  key={row.id}
                  className="cursor-pointer"
                  onClick={() => onOpen(row)}
                  data-testid={`row-${row.id}`}
                >
                  <TableCell className={`${FIRST} max-w-[18rem]`}>
                    <CandidateCell row={row} />
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Badge variant="outline" className="font-mono text-xs">
                      {row.proposedEmployeeCode || "—"}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden max-w-[16rem] md:table-cell">
                    <p className="truncate text-sm text-slate-700">{row.department?.name || "—"}</p>
                    <p className="truncate text-xs text-muted-foreground">{row.designation?.title || "—"}</p>
                  </TableCell>
                  {variant === "candidates" && (
                    <>
                      <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                        {formatDate(row.expectedJoiningDate)}
                        <p className="text-[11px] text-muted-foreground">
                          Submit by {formatDate(row.submissionDeadline)}
                        </p>
                      </TableCell>
                      <TableCell className={`${FROM.xl} text-sm text-muted-foreground`}>
                        {sourceLabel(row.recruitmentSource)}
                      </TableCell>
                    </>
                  )}
                  {variant === "verification" && (
                    <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                      {row.submittedAt ? formatWhen(row.submittedAt) : muted}
                      {row.progress && (
                        <p className="text-[11px] text-muted-foreground">
                          Documents verified {ratio(row.progress.documentsVerified, row.progress.documentsTotal)}
                        </p>
                      )}
                    </TableCell>
                  )}
                  {variant === "letters" && (
                    <TableCell className={`${FROM.lg} whitespace-nowrap text-sm tabular-nums text-slate-700`}>
                      {row.progress ? ratio(row.progress.lettersAccepted, row.progress.lettersTotal) : muted}
                    </TableCell>
                  )}
                  {variant === "approval" && (
                    <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                      {formatDate(row.expectedJoiningDate)}
                    </TableCell>
                  )}
                  {variant === "history" && (
                    <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                      {formatWhen(row.closedAt ?? row.insertedAt ?? row.cancelledAt ?? row.statusChangedAt)}
                      {row.employeeCode && (
                        <p className="text-[11px] text-muted-foreground">
                          Employee <span className="font-mono">{row.employeeCode}</span>
                        </p>
                      )}
                      {row.cancelReason && (
                        <p
                          className="max-w-[14rem] truncate text-[11px] text-muted-foreground"
                          title={row.cancelReason}
                        >
                          {row.cancelReason}
                        </p>
                      )}
                    </TableCell>
                  )}
                  <TableCell>
                    <StatusCell
                      row={row}
                      sub={
                        variant === "history"
                          ? undefined
                          : row.daysInStage != null
                            ? `${daysText(row.daysInStage)} in this stage`
                            : undefined
                      }
                    />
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

export default CandidateTable;
