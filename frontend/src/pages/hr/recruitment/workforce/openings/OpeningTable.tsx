import type { ReactNode } from "react";
import { Megaphone } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { cn } from "@/lib/utils";
import { FIRST, FROM, LAST, muted } from "@/pages/hr/settlement/table-kit";
import type { ApplicantStage, OpeningRow } from "@/lib/api-client/custom-hooks";
import {
  CHANNEL_LABEL,
  EMPLOYMENT_TYPE_LABEL,
  PIPELINE_STAGES,
  STAGE_LABEL,
  formatDate,
  isPast,
  joinParts,
} from "../logic";
import { OpeningStatusPill } from "../parts";

const STAGE_DOT: Partial<Record<ApplicantStage, string>> = {
  applied: "bg-slate-400",
  screening: "bg-sky-400",
  shortlisted: "bg-violet-500",
  interview: "bg-blue-500",
  selected: "bg-emerald-500",
  offered: "bg-orange-400",
  hired: "bg-emerald-700",
};

/** The applicants of an opening per stage: the total over a thin stacked bar, the stages with people as small chips. */
export function StageCounts({
  row,
  testId,
}: {
  row: Pick<OpeningRow, "applicantsCount" | "stageCounts">;
  testId?: string;
}) {
  const counts = row.stageCounts ?? {};
  const onRoad = PIPELINE_STAGES.filter((s) => (counts[s] ?? 0) > 0);
  const roadTotal = onRoad.reduce((n, s) => n + (counts[s] ?? 0), 0);
  return (
    <div className="min-w-0 max-w-[12rem]" data-testid={testId}>
      <p className="text-sm text-slate-800">
        <b className="tabular-nums">{row.applicantsCount ?? 0}</b>{" "}
        <span className="text-slate-500">{row.applicantsCount === 1 ? "applicant" : "applicants"}</span>
      </p>
      {roadTotal > 0 && (
        <>
          <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
            {onRoad.map((s) => (
              <span
                key={s}
                className={cn("h-full", STAGE_DOT[s])}
                style={{ width: `${((counts[s] ?? 0) / roadTotal) * 100}%` }}
              />
            ))}
          </div>
          <p
            className="mt-0.5 truncate text-[11px] text-muted-foreground"
            title={onRoad.map((s) => `${STAGE_LABEL[s]} ${counts[s]}`).join(", ")}
          >
            {onRoad.map((s) => `${STAGE_LABEL[s]} ${counts[s]}`).join(" · ")}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * Job openings, as the All Employees table: the opening's title over its number and department, the applicants per stage,
 * columns that appear only from a width on (no sideways scroll at 1280-1920 px), icon actions with the shared tooltip. A
 * row opens the editor.
 */
export function OpeningTable({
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
  rows: OpeningRow[];
  loading: boolean;
  error?: string | null;
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  onOpen: (row: OpeningRow) => void;
  actions: (row: OpeningRow) => ReactNode;
  emptyHint?: string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <Card data-testid="opening-table">
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Opening</TableHead>
              <TableHead className="hidden lg:table-cell">Unit · location</TableHead>
              <TableHead className={FROM.lg}>Applicants</TableHead>
              <TableHead className={FROM["2xl"]}>Closing</TableHead>
              <TableHead className={FROM.wide}>Published on</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className={`${LAST} text-right`}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && rows.length === 0 ? (
              Array.from({ length: 4 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={7} className="px-4">
                    <Skeleton className="h-9 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : error ? (
              <TableRow>
                <TableCell colSpan={7} className="px-4 py-8">
                  <p role="alert" className="text-center text-sm text-red-700" data-testid="opening-table-error">
                    {error}
                  </p>
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7} className="p-4">
                  <EmptyNote
                    icon={Megaphone}
                    title="No job opening here"
                    hint={emptyHint}
                    testId="opening-table-empty"
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const closingPast = isPast(row.closingDate) && row.status === "published";
                return (
                  <TableRow
                    key={row.id}
                    className="cursor-pointer"
                    onClick={() => onOpen(row)}
                    data-testid={`opening-row-${row.id}`}
                  >
                    <TableCell className={`${FIRST} max-w-[16rem]`}>
                      <p className="truncate text-sm font-semibold text-slate-900">{row.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        <span className="font-mono">{row.ref}</span>
                        {row.department?.name ? <span> · {row.department.name}</span> : null}
                        <span>
                          {" "}
                          · {row.openings} {row.openings === 1 ? "post" : "posts"}
                        </span>
                        {row.requisition ? <span> · {row.requisition.ref}</span> : null}
                      </p>
                    </TableCell>
                    <TableCell className="hidden max-w-[10rem] lg:table-cell">
                      <p className="truncate text-sm text-slate-700">{row.branch?.name || row.location || "—"}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {joinParts(row.branch?.name ? row.location : null, EMPLOYMENT_TYPE_LABEL[row.employmentType])}
                      </p>
                    </TableCell>
                    <TableCell className={FROM.lg}>
                      <StageCounts row={row} testId={`opening-stages-${row.id}`} />
                    </TableCell>
                    <TableCell
                      className={cn(
                        FROM["2xl"],
                        "whitespace-nowrap text-sm",
                        closingPast ? "font-semibold text-red-600" : "text-slate-700",
                      )}
                    >
                      {row.closingDate ? formatDate(row.closingDate) : muted}
                    </TableCell>
                    <TableCell className={`${FROM.wide} max-w-[12rem] text-sm text-slate-700`}>
                      {row.publishedAt ? formatDate(row.publishedAt) : muted}
                      {row.channels?.length > 0 && (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {row.channels.map((c) => CHANNEL_LABEL[c] ?? c).join(", ")}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>
                      <OpeningStatusPill status={row.status} testId={`opening-status-${row.id}`} />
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
