import type { ReactNode } from "react";
import { UserMinus } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { FIRST, FROM, LAST, muted } from "@/pages/hr/settlement/table-kit";
import { formatWhen } from "@/components/hr-automation/shared";
import type { ResignationRow } from "@/lib/api-client/custom-hooks";
import {
  daysText,
  formatDate,
  handoverStatusOf,
  noticeOf,
  rowChips,
  rowClearance,
  rupees,
  sourceText,
  todayIso,
  wagesOverdue,
} from "./logic";
import {
  ClearanceChips,
  ClearancePill,
  EmployeeCell,
  HandoverPill,
  NoticeBar,
  OverduePill,
  SalaryHidden,
  SettlementPill,
  StagePill,
} from "./parts";

/** Which list the table draws: each tab shows the columns its work needs (never more than fit a laptop). */
export type RequestTableVariant =
  "requests" | "notice" | "clearance" | "settlement" | "interview" | "documents" | "approval" | "history";

function StageCell({ row, sub }: { row: ResignationRow; sub?: ReactNode }) {
  return (
    <div className="space-y-0.5">
      <div className="flex flex-wrap items-center gap-1">
        <StagePill stage={row.stage} testId={`stage-${row.id}`} />
        {row.settlement?.wagesOverdue && <OverduePill testId={`overdue-${row.id}`}>Wages overdue</OverduePill>}
      </div>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

/**
 * The resignations of a tab, as the All Employees table (the HRMS table reference): the shared Table in a Card, the avatar
 * with the name over the RES number and the employee code, a stage pill with the days in it, columns that appear only from
 * a width on (no sideways scroll at 1280-1920 px), the row actions as icon buttons with the shared tooltip. A row opens
 * the resignation.
 */
export function RequestTable({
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
  testId = "request-table",
  today = todayIso(),
  deptKey,
}: {
  variant: RequestTableVariant;
  rows: ResignationRow[];
  loading: boolean;
  error?: string | null;
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  onOpen: (row: ResignationRow) => void;
  actions: (row: ResignationRow) => ReactNode;
  emptyTitle: string;
  emptyHint?: string;
  testId?: string;
  today?: string;
  /** The Clearance board's one-department view: that department's answer instead of every chip. */
  deptKey?: string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const columns = variant === "history" || variant === "clearance" ? 5 : 6;

  return (
    <Card data-testid={testId}>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Employee</TableHead>
              <TableHead className="hidden md:table-cell">Department · designation</TableHead>
              {variant === "requests" && (
                <>
                  <TableHead className={FROM.lg}>Submitted</TableHead>
                  <TableHead className={FROM.xl}>Last working date</TableHead>
                </>
              )}
              {variant === "notice" && (
                <>
                  <TableHead className="hidden sm:table-cell">Notice served</TableHead>
                  <TableHead className={FROM.lg}>Last working date</TableHead>
                </>
              )}
              {variant === "clearance" && (
                <TableHead className={deptKey ? "hidden sm:table-cell" : FROM.lg}>
                  {deptKey ? "Answer" : "Departments"}
                </TableHead>
              )}
              {variant === "settlement" && (
                <>
                  <TableHead className={FROM.lg}>Wages due</TableHead>
                  <TableHead className={`${FROM.xl} text-right`}>Net payable</TableHead>
                </>
              )}
              {variant === "interview" && (
                <>
                  <TableHead className={FROM.lg}>Last working date</TableHead>
                  <TableHead className={FROM.xl}>Interview</TableHead>
                </>
              )}
              {variant === "documents" && (
                <>
                  <TableHead className={FROM.lg}>Documents issued</TableHead>
                  <TableHead className={FROM.xl}>Last working date</TableHead>
                </>
              )}
              {variant === "approval" && (
                <>
                  <TableHead className={FROM.lg}>Last working date</TableHead>
                  <TableHead className={FROM.xl}>Clearance</TableHead>
                </>
              )}
              {variant === "history" && <TableHead className={FROM.lg}>Closed on</TableHead>}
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
                  <p role="alert" className="text-center text-sm text-red-700" data-testid={`${testId}-error`}>
                    {error}
                  </p>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={columns} className="p-4">
                  <EmptyNote icon={UserMinus} title={emptyTitle} hint={emptyHint} testId={`${testId}-empty`} />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const notice = noticeOf(row, today);
                const clearance = rowClearance(row);
                return (
                  <TableRow
                    key={row.id}
                    className="cursor-pointer"
                    onClick={() => onOpen(row)}
                    data-testid={`row-${row.id}`}
                  >
                    <TableCell className={`${FIRST} max-w-[18rem]`}>
                      <EmployeeCell row={row} />
                    </TableCell>
                    <TableCell className="hidden max-w-[16rem] md:table-cell">
                      <p className="truncate text-sm text-slate-700">{row.employee?.department?.name || "—"}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {row.employee?.designation?.title || "—"}
                      </p>
                    </TableCell>
                    {variant === "requests" && (
                      <>
                        <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                          {row.submittedOn ? formatDate(row.submittedOn) : muted}
                          <p className="text-[11px] text-muted-foreground">{sourceText(row.source)}</p>
                        </TableCell>
                        <TableCell className={`${FROM.xl} whitespace-nowrap text-sm text-slate-700`}>
                          {formatDate(notice.lwd)}
                          {row.notice?.days != null && (
                            <p className="text-[11px] text-muted-foreground">{row.notice.days}-day notice</p>
                          )}
                        </TableCell>
                      </>
                    )}
                    {variant === "notice" && (
                      <>
                        <TableCell className="hidden w-48 sm:table-cell">
                          <NoticeBar
                            percent={notice.percent}
                            served={notice.served}
                            days={notice.days}
                            testId={`notice-${row.id}`}
                          />
                        </TableCell>
                        <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                          {formatDate(notice.lwd)}
                          <p className="text-[11px] text-muted-foreground" data-testid={`days-left-${row.id}`}>
                            {notice.left === 0 ? "Last day reached" : `${daysText(notice.left)} left`}
                          </p>
                          <div className="mt-1 hidden flex-wrap gap-1 xl:flex">
                            <HandoverPill status={handoverStatusOf(row)} testId={`handover-${row.id}`} />
                            <SettlementPill status={row.settlement?.status ?? null} testId={`settlement-${row.id}`} />
                          </div>
                        </TableCell>
                      </>
                    )}
                    {variant === "clearance" && deptKey && (
                      <TableCell className="hidden sm:table-cell">
                        {(() => {
                          const task = rowChips(row).find((t) => t.deptKey === deptKey);
                          return task ? (
                            <ClearancePill status={task.status} testId={`dept-status-${row.id}`} />
                          ) : (
                            <span className="text-xs text-muted-foreground">Not asked</span>
                          );
                        })()}
                      </TableCell>
                    )}
                    {variant === "clearance" && !deptKey && (
                      <TableCell className={`${FROM.lg} max-w-[26rem]`}>
                        <ClearanceChips tasks={rowChips(row)} testId={`chips-${row.id}`} />
                        {clearance && (
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            {clearance.done}/{clearance.total} cleared
                            {clearance.issues > 0 ? ` · ${clearance.issues} with an issue` : ""}
                          </p>
                        )}
                      </TableCell>
                    )}
                    {variant === "settlement" && (
                      <>
                        <TableCell className={`${FROM.lg} whitespace-nowrap text-sm`}>
                          <span
                            className={
                              wagesOverdue(row.settlement, today) ? "font-semibold text-red-700" : "text-slate-700"
                            }
                            data-testid={`wages-due-${row.id}`}
                          >
                            {formatDate(row.settlement?.wagesDueDate)}
                          </span>
                          {wagesOverdue(row.settlement, today) && (
                            <div className="mt-0.5">
                              <OverduePill testId={`wages-overdue-${row.id}`}>Wages overdue</OverduePill>
                            </div>
                          )}
                          {row.settlement?.gratuityDueDate && (
                            <p className="text-[11px] text-muted-foreground">
                              Gratuity by {formatDate(row.settlement.gratuityDueDate)}
                            </p>
                          )}
                        </TableCell>
                        <TableCell className={`${FROM.xl} whitespace-nowrap text-right text-sm tabular-nums`}>
                          {!row.settlement?.exists ? (
                            muted
                          ) : row.settlement.salaryHidden || row.settlement.net == null ? (
                            <SalaryHidden testId={`net-hidden-${row.id}`} />
                          ) : (
                            <span className="font-semibold text-slate-900">{rupees(row.settlement.net)}</span>
                          )}
                        </TableCell>
                      </>
                    )}
                    {variant === "interview" && (
                      <>
                        <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                          {formatDate(notice.lwd)}
                        </TableCell>
                        <TableCell className={`${FROM.xl} whitespace-nowrap text-sm text-slate-700`}>
                          {row.interview?.submitted
                            ? `Submitted ${formatDate(row.interview.submittedAt)}`
                            : "Not submitted"}
                        </TableCell>
                      </>
                    )}
                    {variant === "documents" && (
                      <>
                        <TableCell className={`${FROM.lg} whitespace-nowrap text-sm tabular-nums text-slate-700`}>
                          {row.documentsIssued ?? muted}
                        </TableCell>
                        <TableCell className={`${FROM.xl} whitespace-nowrap text-sm text-slate-700`}>
                          {formatDate(notice.lwd)}
                        </TableCell>
                      </>
                    )}
                    {variant === "approval" && (
                      <>
                        <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                          {formatDate(notice.lwd)}
                          {row.earlyRelease && <p className="text-[11px] text-muted-foreground">Early release</p>}
                        </TableCell>
                        <TableCell className={`${FROM.xl} whitespace-nowrap text-sm tabular-nums text-slate-700`}>
                          {clearance ? `${clearance.done}/${clearance.total} cleared` : muted}
                        </TableCell>
                      </>
                    )}
                    {variant === "history" && (
                      <TableCell className={`${FROM.lg} whitespace-nowrap text-sm text-slate-700`}>
                        {formatWhen(row.completedAt ?? row.separatedAt ?? row.stageChangedAt)}
                      </TableCell>
                    )}
                    <TableCell>
                      <StageCell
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

export default RequestTable;
