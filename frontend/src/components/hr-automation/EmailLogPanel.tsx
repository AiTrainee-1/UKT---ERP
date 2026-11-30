import { useEffect, useState } from "react";
import { Eye, Mail, Paperclip, RotateCcw, Search } from "lucide-react";
import { DataPagination } from "@/components/ui/DataPagination";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced } from "@/hooks/use-debounced";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { FIRST, LAST, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  hrAutomationErrorText,
  useHrEmails,
  type HrAutomationModuleFilter,
  type HrEmailRow,
  type HrEmailStatus,
} from "@/lib/api-client/custom-hooks";
import { EmailDetailSheet } from "./EmailDetailSheet";
import { EmailStatusPill, attachmentNamesOf, formatWhen, listOf, moduleLabel } from "./shared";

/** The permission key of everything the engine sends (View reads the log, Edit sends and resends). */
export const COMMUNICATION_KEY = "recruitment.communication";

const PAGE_SIZES = [10, 25, 50];

/** The page sizes offered: the panel's own first size among them. */
const sizesWith = (first: number) => Array.from(new Set([first, ...PAGE_SIZES])).sort((a, b) => a - b);

function KindTag({ row }: { row: HrEmailRow }) {
  const label = row.isManual ? "Manual" : row.automatic ? "Automatic" : "System";
  return (
    <span
      className={cn(
        "rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
        row.isManual
          ? "border-violet-200 bg-violet-50 text-violet-800"
          : row.automatic
            ? "border-sky-200 bg-sky-50 text-sky-800"
            : "border-slate-200 bg-slate-50 text-slate-600",
      )}
      data-testid="email-kind"
    >
      {label}
    </span>
  );
}

function Attachments({ row }: { row: HrEmailRow }) {
  if (!row.attachmentCount) return null;
  const names = attachmentNamesOf(row);
  return (
    <span
      className="inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums text-slate-500"
      title={names.length ? names.join(", ") : `${row.attachmentCount} attachment(s)`}
      aria-label={`${row.attachmentCount} attachment${row.attachmentCount === 1 ? "" : "s"}`}
      data-testid="email-attachments"
    >
      <Paperclip size={12} aria-hidden />
      {row.attachmentCount}
    </span>
  );
}

function recipientText(row: HrEmailRow): { main: string; more: number } {
  const to = listOf(row.to);
  // the name (or the first address) on top; the first address and how many more under it
  return { main: row.recipientName || to[0] || "—", more: Math.max(0, to.length - 1) };
}

/**
 * The email log of a module, or of one record (refType + refId): every email, manual or automatic, with its status, who it
 * went to, the subject, when, its attachments; filters for status, manual / automatic and a search; a row opens the email
 * in full (EmailDetailSheet) where it can be sent again. The columns follow the panel's own width (container queries), so
 * it fits a page or a dialog without a sideways scroll.
 */
export function EmailLogPanel({
  module,
  refType,
  refId,
  title = "Emails",
  description,
  pageSize: firstPageSize = 10,
  canResend,
  className,
  testId = "email-log",
}: {
  module: HrAutomationModuleFilter;
  refType?: string;
  refId?: number | null;
  title?: string;
  description?: string;
  pageSize?: number;
  /** Defaults to the role's Edit on "Emails & letters". */
  canResend?: boolean;
  className?: string;
  testId?: string;
}) {
  const level = useLevel()(COMMUNICATION_KEY);
  const mayResend = canResend ?? level === "edit";
  const [query, setQuery] = useState("");
  const search = useDebounced(query, 300);
  const [status, setStatus] = useState<HrEmailStatus | "">("");
  const [manual, setManual] = useState<"" | "true" | "false">("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(firstPageSize);
  const [openId, setOpenId] = useState<number | null>(null);
  const [resendFirst, setResendFirst] = useState(false);

  useEffect(() => setPage(1), [search, status, manual, pageSize, module, refType, refId]);

  const forRecord = refType !== undefined;
  const { data, isLoading, isError, error, isPlaceholderData } = useHrEmails(
    { module, refType, refId, status, manual, q: search, page, pageSize },
    !forRecord || refId != null,
  );
  const rows = Array.isArray(data?.items) ? data.items : [];
  const total = typeof data?.total === "number" ? data.total : rows.length;
  const summary = data?.summary;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const narrowed = !!search.trim() || !!status || !!manual;

  const open = (row: HrEmailRow, resend = false) => {
    setResendFirst(resend);
    setOpenId(row.id);
  };

  return (
    <section
      className={cn("@container clay-card min-w-0 rounded-2xl border border-slate-100 bg-white", className)}
      data-testid={testId}
    >
      <header className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          <p className="mt-0.5 text-xs text-slate-500" data-testid={`${testId}-count`}>
            {isLoading
              ? "Loading"
              : summary
                ? `${summary.total} email${summary.total === 1 ? "" : "s"}: ${summary.sent} sent, ${summary.failed} failed, ${summary.blocked} not sent`
                : `${total} email${total === 1 ? "" : "s"}`}
            {description ? ` · ${description}` : ""}
          </p>
        </div>
      </header>

      <div className="mt-3 flex flex-wrap items-center gap-2 px-4">
        <div className="relative w-full @lg:w-60">
          <Search
            size={14}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Subject or address"
            aria-label="Search the emails by subject or address"
            className="h-9 rounded-xl pl-8 text-sm"
            data-testid={`${testId}-search`}
          />
        </div>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as HrEmailStatus | "")}
          aria-label="Status"
          className="h-9 min-w-0 flex-1 basis-32 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 @lg:flex-none @lg:basis-auto"
          data-testid={`${testId}-status`}
        >
          <option value="">All statuses</option>
          <option value="sent">Sent</option>
          <option value="failed">Failed</option>
          <option value="blocked">Not sent</option>
        </select>
        <select
          value={manual}
          onChange={(e) => setManual(e.target.value as "" | "true" | "false")}
          aria-label="Manual or automatic"
          className="h-9 min-w-0 flex-1 basis-32 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 @lg:flex-none @lg:basis-auto"
          data-testid={`${testId}-kind`}
        >
          <option value="">Manual and automatic</option>
          <option value="true">Manual only</option>
          <option value="false">Automatic only</option>
        </select>
      </div>

      <div className="mt-3">
        {isLoading ? (
          <div className="space-y-2 px-4 pb-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-11 w-full" />
            ))}
          </div>
        ) : isError ? (
          <p
            role="alert"
            className="mx-4 mb-4 rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
            data-testid={`${testId}-error`}
          >
            {hrAutomationErrorText(error, "The emails could not be loaded.")}
          </p>
        ) : rows.length === 0 ? (
          <div
            className="mx-4 mb-4 flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-slate-200 px-6 py-8 text-center"
            data-testid={`${testId}-empty`}
          >
            <Mail size={22} className="text-slate-400" aria-hidden />
            <p className="text-sm font-semibold text-slate-700">
              {narrowed ? "No email matches these filters" : "No emails yet"}
            </p>
            <p className="max-w-sm text-xs text-slate-500">
              {narrowed
                ? "Clear the search or pick another status."
                : forRecord
                  ? "Emails written here or sent automatically for this record will be listed here."
                  : "Every onboarding, offboarding and recruitment email, written by HR or sent automatically, is listed here."}
            </p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Email</TableHead>
                <TableHead className="hidden @2xl:table-cell">To</TableHead>
                <TableHead className="hidden @xl:table-cell">Status</TableHead>
                <TableHead className="hidden @3xl:table-cell">Sent</TableHead>
                <TableHead className="hidden @4xl:table-cell">Kind</TableHead>
                <TableHead className={cn(LAST, "text-right")}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={isPlaceholderData ? "opacity-60 transition-opacity" : "transition-opacity"}>
              {rows.map((row) => {
                const who = recipientText(row);
                return (
                  <TableRow
                    key={row.id}
                    className="cursor-pointer"
                    onClick={() => open(row)}
                    data-testid={`email-row-${row.id}`}
                  >
                    <TableCell className={cn(FIRST, "w-full max-w-0")}>
                      <p className="truncate text-sm font-semibold text-slate-900" title={row.subject}>
                        {row.subject || "(no subject)"}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {row.emailTypeLabel || row.emailType}
                        {module === "all" && row.module ? ` · ${moduleLabel(row.module)}` : ""}
                        <span className="@3xl:hidden"> · {formatWhen(row.createdAt)}</span>
                      </p>
                      {/* narrow panels: the status, who it went to and the tags under the subject */}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 @4xl:hidden">
                        <span className="@xl:hidden">
                          <EmailStatusPill status={row.status} />
                        </span>
                        <span className="truncate text-xs text-slate-600 @2xl:hidden">
                          To {who.main}
                          {who.more > 0 ? ` +${who.more}` : ""}
                        </span>
                        <KindTag row={row} />
                        <Attachments row={row} />
                      </div>
                    </TableCell>
                    <TableCell className="hidden max-w-[14rem] @2xl:table-cell">
                      <p className="truncate text-sm text-slate-700" title={listOf(row.to).join(", ")}>
                        {who.main}
                      </p>
                      <p className="flex min-w-0 gap-1 text-xs text-muted-foreground">
                        {row.recipientName && <span className="truncate">{listOf(row.to)[0]}</span>}
                        {who.more > 0 && <span className="shrink-0">+{who.more} more</span>}
                      </p>
                    </TableCell>
                    <TableCell className="hidden @xl:table-cell">
                      <EmailStatusPill status={row.status} testId={`email-status-${row.id}`} />
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-xs text-slate-600 @3xl:table-cell">
                      {formatWhen(row.createdAt)}
                    </TableCell>
                    <TableCell className="hidden @4xl:table-cell">
                      <span className="inline-flex items-center gap-2">
                        <KindTag row={row} />
                        <Attachments row={row} />
                      </span>
                    </TableCell>
                    <TableCell className={LAST}>
                      <RowActions>
                        <RowAction
                          label="Open the email"
                          icon={<Eye size={15} />}
                          color="blue"
                          onClick={() => open(row)}
                          testId={`email-open-${row.id}`}
                          aria="Open the email"
                        />
                        {mayResend && (
                          <RowAction
                            label="Send again"
                            icon={<RotateCcw size={15} />}
                            color="emerald"
                            onClick={() => open(row, true)}
                            testId={`email-resend-${row.id}`}
                            aria="Send this email again"
                          />
                        )}
                      </RowActions>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>

      {!isLoading && !isError && (total > sizesWith(firstPageSize)[0] || page > 1) && (
        <DataPagination
          page={page}
          totalPages={totalPages}
          onPageChange={setPage}
          pageSize={pageSize}
          onPageSizeChange={setPageSize}
          pageSizes={sizesWith(firstPageSize)}
          totalItems={total}
          className="border-t px-4"
        />
      )}

      <EmailDetailSheet
        key={`${openId}-${resendFirst}`}
        emailId={openId}
        onClose={() => setOpenId(null)}
        canResend={mayResend}
        startResending={resendFirst}
        onOpenEmail={(id) => {
          setResendFirst(false);
          setOpenId(id);
        }}
      />
    </section>
  );
}

export default EmailLogPanel;
