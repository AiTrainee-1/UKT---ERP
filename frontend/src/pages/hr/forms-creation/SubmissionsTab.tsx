import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { Eye, FileSpreadsheet, FileText, Inbox, Link2, Search, UserCheck } from "lucide-react";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import { ExportMenu, type ExportItem } from "@/components/payroll/kit/ExportMenu";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { CircleLoader } from "@/components/ui/CircleLoader";
import { DataPagination } from "@/components/ui/DataPagination";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useDebounced } from "@/hooks/use-debounced";
import { usePayrollSettings } from "@/lib/api-client/custom-hooks";
import {
  SUBMISSION_STATUSES,
  fetchAllNotResponded,
  useNotResponded,
  useSubmissions,
  type FormDefinition,
  type FormEmployeeRef,
} from "@/lib/api-client/custom-hooks/forms";
import { getApiOrigin } from "@/lib/api-client/custom-fetch";
import { FROM, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { cn } from "@/lib/utils";
import { SUBMISSION_STATUS_META, dateTimeText } from "./logic";
import { exportNotRespondedExcel, exportNotRespondedPdf, numbered } from "./not-responded-export";
import { FormPicker, SubmissionStatusPill, useCopyLink } from "./parts";
import { publicFormUrl, reviewPath } from "./routes";

const photo = (url: string | null) => (url && url.startsWith("/") ? `${getApiOrigin()}${url}` : url);

/** The employee as All Employees shows one: photo or initials, the name, then code and department on one muted line. */
export function EmployeeCell({ employee, extra }: { employee: FormEmployeeRef; extra?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <EmployeeAvatar photoUrl={photo(employee.photoUrl) ?? undefined} name={employee.name} size={32} />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-slate-900">{employee.name || "—"}</p>
        <p className="truncate text-xs text-muted-foreground">
          <span className="font-mono">{employee.code}</span>
          {employee.department ? <span> · {employee.department}</span> : null}
        </p>
        {extra}
      </div>
    </div>
  );
}

type Filters = { status: string; q: string; page: number };

/** Submissions of one form: the form picker, status and search as dropdown / box, then the house table. */
export function SubmissionsTab({
  forms,
  formId,
  onForm,
  filters,
  onFilters,
}: {
  forms: FormDefinition[];
  formId: number | null;
  onForm: (id: number) => void;
  filters: Filters;
  onFilters: (patch: Partial<Filters>) => void;
}) {
  const [, navigate] = useLocation();
  const [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState(filters.q);
  const q = useDebounced(search.trim(), 300);
  useEffect(() => {
    if (q !== filters.q) onFilters({ q, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const list = useSubmissions(formId, { status: filters.status, q: filters.q, page: filters.page, pageSize });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4" data-testid="submissions-tab">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4 lg:flex-nowrap">
          <FormPicker forms={forms} value={formId} onChange={onForm} />
          <div className="relative min-w-0 flex-1 max-sm:basis-full">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Search by name or employee code..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="submissions-search"
            />
          </div>
          <Select
            value={filters.status || "all"}
            onValueChange={(v) => onFilters({ status: v === "all" ? "" : v, page: 1 })}
          >
            <SelectTrigger className="w-full sm:w-48" aria-label="Status" data-testid="submissions-status">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              {SUBMISSION_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {SUBMISSION_STATUS_META[s].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Employee</TableHead>
                <TableHead className="hidden md:table-cell">Submitted</TableHead>
                <TableHead className={FROM.lg}>Changes</TableHead>
                <TableHead className={FROM.xl}>Reviewed</TableHead>
                <TableHead className="hidden sm:table-cell">Status</TableHead>
                <TableHead className="pr-4 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={list.isPlaceholderData ? "opacity-60 transition-opacity" : "transition-opacity"}>
              {!formId ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="p-4">
                    <EmptyNote icon={Inbox} title="No form yet" hint="Make a form on the Forms tab first." />
                  </TableCell>
                </TableRow>
              ) : list.isLoading ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-16">
                    <CircleLoader />
                  </TableCell>
                </TableRow>
              ) : list.isError ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="py-12 text-center text-sm text-red-600">
                    The submissions could not be loaded.
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="p-4">
                    <EmptyNote
                      icon={Inbox}
                      title={filters.status || filters.q ? "No submission matches" : "No submissions yet"}
                      hint={
                        filters.status || filters.q
                          ? "Change the status or the search."
                          : "Share the form's link: each employee's answers appear here for review."
                      }
                      testId="submissions-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((s) => (
                  <TableRow
                    key={s.id}
                    className="cursor-pointer"
                    onClick={() => navigate(reviewPath(s.id))}
                    data-testid={`submission-row-${s.id}`}
                  >
                    <TableCell className="pl-4">
                      <EmployeeCell
                        employee={s.employee}
                        extra={
                          <div className="mt-1 sm:hidden">
                            <SubmissionStatusPill status={s.status} />
                          </div>
                        }
                      />
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                      <span className="whitespace-nowrap">{dateTimeText(s.submittedAt) || "—"}</span>
                      {s.version > 1 && (
                        <Badge
                          variant="outline"
                          className="ml-1.5 font-mono text-[10px]"
                          title="A corrected submission"
                        >
                          v{s.version}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className={cn(FROM.lg, "text-sm")}>
                      {s.changedCount === null ? (
                        <span className="text-muted-foreground">—</span>
                      ) : (
                        <span className="tabular-nums text-slate-800">
                          {s.changedCount} {s.changedCount === 1 ? "new value" : "new values"}
                        </span>
                      )}
                      {(s.approvedCount ?? 0) + (s.rejectedCount ?? 0) > 0 && (
                        <p className="text-[11px] text-muted-foreground">
                          {s.approvedCount ?? 0} approved · {s.rejectedCount ?? 0} rejected
                        </p>
                      )}
                    </TableCell>
                    <TableCell className={cn(FROM.xl, "text-sm text-muted-foreground")}>
                      {s.reviewedAt ? (
                        <>
                          <span className="whitespace-nowrap">{dateTimeText(s.reviewedAt)}</span>
                          {s.reviewedBy && <p className="text-[11px]">by {s.reviewedBy.name}</p>}
                        </>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <SubmissionStatusPill status={s.status} testId={`submission-status-${s.id}`} />
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <RowActions>
                        <RowAction
                          label="Review"
                          icon={<Eye size={15} />}
                          color="blue"
                          aria={`Review the submission of ${s.employee.name}`}
                          onClick={() => navigate(reviewPath(s.id))}
                          testId={`submission-review-${s.id}`}
                        />
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {formId && total > 0 && (
        <DataPagination
          page={filters.page}
          totalPages={totalPages}
          onPageChange={(page) => onFilters({ page })}
          pageSize={pageSize}
          onPageSizeChange={(size) => {
            setPageSize(size);
            onFilters({ page: 1 });
          }}
          pageSizes={[25, 50, 100]}
          totalItems={total}
          className="rounded-lg border-t bg-card px-4 shadow-sm"
        />
      )}
    </div>
  );
}

/** The audience members who have not sent anything yet: the form picker, a search, the house table. */
export function NotRespondedTab({
  forms,
  formId,
  onForm,
  filters,
  onFilters,
}: {
  forms: FormDefinition[];
  formId: number | null;
  onForm: (id: number) => void;
  filters: Omit<Filters, "status">;
  onFilters: (patch: Partial<Filters>) => void;
}) {
  const [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState(filters.q);
  const q = useDebounced(search.trim(), 300);
  useEffect(() => {
    if (q !== filters.q) onFilters({ q, page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const list = useNotResponded(formId, { q: filters.q, page: filters.page, pageSize });
  const rows = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const copy = useCopyLink();
  const form = forms.find((f) => f.id === formId) ?? null;
  const url = form ? publicFormUrl(form, typeof window === "undefined" ? "" : window.location.origin) : "";
  const { data: settings } = usePayrollSettings();

  // The whole list under the search (every page), not only the rows on screen.
  const exportAs = (format: "xlsx" | "pdf") => async () => {
    if (!formId || !form) return;
    const rows = numbered(await fetchAllNotResponded(formId, filters.q || undefined));
    const meta = {
      formTitle: form.title,
      company: settings?.companyName || "UKTextiles",
      search: filters.q,
      now: new Date(),
    };
    await (format === "xlsx" ? exportNotRespondedExcel(rows, meta) : exportNotRespondedPdf(rows, meta));
  };
  const noRows = !formId || total === 0;
  const exportItems: ExportItem[] = [
    {
      key: "xlsx",
      label: "Excel",
      hint: `Everyone who has not responded${filters.q ? " (matching the search)" : ""}: code, name, department, designation, unit, phone`,
      icon: FileSpreadsheet,
      disabled: noRows,
      run: exportAs("xlsx"),
    },
    {
      key: "pdf",
      label: "PDF",
      hint: "The same list as a printable A4 page",
      icon: FileText,
      disabled: noRows,
      run: exportAs("pdf"),
    },
  ];

  return (
    <div className="space-y-4" data-testid="not-responded-tab">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4 lg:flex-nowrap">
          <FormPicker forms={forms} value={formId} onChange={onForm} testId="not-responded-form-picker" />
          <div className="relative min-w-0 flex-1 max-sm:basis-full">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Search by name or employee code..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="not-responded-search"
            />
          </div>
          <ExportMenu
            items={exportItems}
            label="Export"
            heading={form ? `Not responded: ${form.title}` : "Not responded"}
            disabled={noRows}
            testId="not-responded-export"
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Employee</TableHead>
                <TableHead className="hidden md:table-cell">Designation</TableHead>
                <TableHead className={FROM.lg}>Unit</TableHead>
                <TableHead className={FROM.xl}>Phone</TableHead>
                <TableHead className="pr-4 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={list.isPlaceholderData ? "opacity-60 transition-opacity" : "transition-opacity"}>
              {!formId ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="p-4">
                    <EmptyNote icon={UserCheck} title="No form yet" hint="Make a form on the Forms tab first." />
                  </TableCell>
                </TableRow>
              ) : list.isLoading ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-16">
                    <CircleLoader />
                  </TableCell>
                </TableRow>
              ) : list.isError ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="py-12 text-center text-sm text-red-600">
                    The list could not be loaded.
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="p-4">
                    <EmptyNote
                      icon={UserCheck}
                      title={filters.q ? "Nobody matches" : "Everyone has responded"}
                      hint={filters.q ? "Change the search." : "Every employee the form is for has sent it."}
                      testId="not-responded-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((e, i) => (
                  <TableRow key={e.id ?? `${e.code}-${i}`} data-testid={`not-responded-row-${e.id ?? i}`}>
                    <TableCell className="pl-4">
                      <EmployeeCell employee={e} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                      {e.designation ?? "—"}
                    </TableCell>
                    <TableCell className={cn(FROM.lg, "text-sm text-muted-foreground")}>{e.branch ?? "—"}</TableCell>
                    <TableCell className={cn(FROM.xl, "text-sm text-muted-foreground")}>{e.phone ?? "—"}</TableCell>
                    <TableCell className="pr-4 text-right">
                      <RowActions>
                        <RowAction
                          label="Copy form link"
                          icon={<Link2 size={15} />}
                          color="blue"
                          aria={`Copy the form's link to send to ${e.name}`}
                          onClick={() => copy(url)}
                          disabled={!url}
                          testId={`not-responded-copy-${e.id ?? i}`}
                        />
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {formId && total > 0 && (
        <DataPagination
          page={filters.page}
          totalPages={totalPages}
          onPageChange={(page) => onFilters({ page })}
          pageSize={pageSize}
          onPageSizeChange={(size) => {
            setPageSize(size);
            onFilters({ page: 1 });
          }}
          pageSizes={[25, 50, 100]}
          totalItems={total}
          className="rounded-lg border-t bg-card px-4 shadow-sm"
        />
      )}
    </div>
  );
}
