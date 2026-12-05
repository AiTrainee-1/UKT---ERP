import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Eye,
  FileClock,
  FilePen,
  History,
  Plus,
  RotateCw,
  Send,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import DataPagination from "@/components/ui/DataPagination";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import { FIRST, LAST, PersonCell, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { errorMessage } from "../../compensation/logic";
import { pageOf } from "../../career/common";
import { formatDate } from "../../career/dates";
import { EmptyState, ErrorState, ListSkeleton, SearchBox, StatCard } from "../../career/parts";
import {
  useCancelRevision,
  useKindOverview,
  useResendRevision,
  useRevisions,
  useSubmitRevision,
  type ListFilter,
  type Revision,
  type RevisionKind,
} from "./api";
import { ActionConfirm, CancelDialog } from "./ConfirmDialogs";
import DetailSheet from "./DetailSheet";
import { HISTORY_FILTERS, KIND_META, employeeFromSearch, matchesRevision, sortOpen } from "./logic";
import { AmountChange, StatusPill } from "./parts";
import RaiseDialog from "./RaiseDialog";

type Tab = "requests" | "history";

/**
 * /hr/increment/staff and /hr/increment/production (owner 2026-12-04): every salary change of that kind of employee is a
 * request its approver decides through a secure link. Requests = the open ones (drafts, waiting, approved but not in
 * effect yet); History = all of them. HR raises, sends, resends and cancels; nobody approves here.
 */
export default function RequestsPage({ kind }: { kind: RevisionKind }) {
  const meta = KIND_META[kind];
  const { toast } = useToast();
  const level = useLevel();
  const canEdit = level(meta.permission) === "edit";

  const [tab, setTab] = useState<Tab>("requests");
  const [query, setQuery] = useState("");
  const [historyFilter, setHistoryFilter] = useState<ListFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const overview = useKindOverview(kind);
  const open = useRevisions(kind, "open");
  const history = useRevisions(kind, historyFilter);
  const list = tab === "requests" ? open : history;

  // ?employee=12 (a "give an increment" jump from the hub, or the profile's "Change through Promotion & Increment")
  const [raising, setRaising] = useState<{ employeeId: number | null; draft: Revision | null } | null>(null);
  useEffect(() => {
    const id = employeeFromSearch(window.location.search);
    if (id != null && canEdit) setRaising({ employeeId: id, draft: null });
    // only once, for the address the page was opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [viewing, setViewing] = useState<Revision | null>(null);
  const [confirm, setConfirm] = useState<{ revision: Revision; action: "submit" | "resend" } | null>(null);
  const [cancelling, setCancelling] = useState<Revision | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const submit = useSubmitRevision(kind);
  const resend = useResendRevision(kind);
  const cancel = useCancelRevision(kind);
  const busy = submit.isPending || resend.isPending || cancel.isPending;

  const rows = useMemo(() => {
    const all = list.data?.results ?? [];
    const found = all.filter((r) => matchesRevision(r, query));
    return tab === "requests" ? sortOpen(found) : found;
  }, [list.data, query, tab]);
  const paged = pageOf(rows, page, pageSize);
  useEffect(() => setPage(1), [tab, query, historyFilter]);

  const counts = overview.data?.counts;
  const noFactoryManager = kind === "production" && overview.isSuccess && !overview.data.factoryManager;

  const afterWrite = (saved: Revision, title: string, description?: string) => {
    toast({ title, description });
    setViewing((v) => (v && v.id === saved.id ? saved : v));
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setActionError(null);
    try {
      if (confirm.action === "submit") {
        const saved = await submit.mutateAsync(confirm.revision.id);
        afterWrite(
          saved,
          `Sent to ${saved.approver?.name ?? "the approver"} for approval`,
          "The salary changes only after they approve it.",
        );
      } else {
        const saved = await resend.mutateAsync(confirm.revision.id);
        afterWrite(saved, "A new approval link was sent", "The earlier link no longer works.");
      }
      setConfirm(null);
    } catch (e) {
      setActionError(errorMessage(e, "That did not go through. Try again."));
    }
  };

  const runCancel = async (reason: string) => {
    if (!cancelling) return;
    setActionError(null);
    try {
      const saved = await cancel.mutateAsync({ id: cancelling.id, reason });
      afterWrite(saved, "Request cancelled", "The salary stays as it is.");
      setCancelling(null);
    } catch (e) {
      setActionError(errorMessage(e, "The request could not be cancelled. Try again."));
    }
  };

  const actions = (r: Revision) => (
    <RowActions>
      <RowAction
        label="View details"
        icon={<Eye size={15} />}
        color="blue"
        onClick={() => setViewing(r)}
        testId={`rev-view-${r.id}`}
        aria={`View the request of ${r.employee.name}`}
      />
      {canEdit && r.canSubmit && (
        <RowAction
          label="Send for approval"
          icon={<Send size={15} />}
          color="emerald"
          onClick={() => {
            setActionError(null);
            setConfirm({ revision: r, action: "submit" });
          }}
          testId={`rev-submit-${r.id}`}
          aria={`Send the request of ${r.employee.name} for approval`}
        />
      )}
      {canEdit && r.canEdit && (
        <RowAction
          label="Edit draft"
          icon={<FilePen size={15} />}
          color="violet"
          onClick={() => setRaising({ employeeId: r.employee.id, draft: r })}
          testId={`rev-edit-${r.id}`}
          aria={`Edit the draft of ${r.employee.name}`}
        />
      )}
      {canEdit && r.canResend && (
        <RowAction
          label="Send the link again"
          icon={<RotateCw size={15} />}
          color="amber"
          onClick={() => {
            setActionError(null);
            setConfirm({ revision: r, action: "resend" });
          }}
          testId={`rev-resend-${r.id}`}
          aria={`Send the approval link of ${r.employee.name} again`}
        />
      )}
      {canEdit && r.canCancel && (
        <RowAction
          label="Cancel request"
          icon={<XCircle size={15} />}
          color="red"
          onClick={() => {
            setActionError(null);
            setCancelling(r);
          }}
          testId={`rev-cancel-${r.id}`}
          aria={`Cancel the request of ${r.employee.name}`}
        />
      )}
    </RowActions>
  );

  return (
    <HrLayout>
      <div className="space-y-5" data-ui-area="payroll" data-testid={`increment-${kind}-page`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-80">
            <Link
              href="/hr/increment"
              className="mb-1 inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-slate-900"
            >
              <ArrowLeft size={13} aria-hidden /> Promotion &amp; Increment
            </Link>
            <h2 className="text-2xl font-black text-gray-900">{meta.title}</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {overview.data?.approverRule || meta.approverRule} A change takes effect only once approved.
            </p>
          </div>
          {canEdit && (
            <Button
              className="shrink-0 gap-1.5"
              onClick={() => setRaising({ employeeId: null, draft: null })}
              data-testid="raise-open"
            >
              <Plus size={15} aria-hidden /> Raise request
            </Button>
          )}
        </div>

        {noFactoryManager && (
          <div
            className="flex flex-wrap items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
            role="alert"
            data-testid="no-factory-manager"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              No Factory Manager is set, so nobody can approve production rate changes and no request can be sent.
            </span>
            <Link href="/hr/user-management?tab=approvals" className="font-semibold text-amber-900 underline">
              Set the Factory Manager
            </Link>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            testId="rev-stat-pending"
            label="Waiting for approval"
            value={counts?.pending ?? 0}
            icon={FileClock}
            tone="bg-amber-50 text-amber-800"
            loading={overview.isLoading}
          />
          <StatCard
            testId="rev-stat-approved"
            label="Approved, not in effect yet"
            value={counts?.approved ?? 0}
            icon={CheckCircle2}
            tone="bg-blue-50 text-blue-800"
            loading={overview.isLoading}
          />
          <StatCard
            testId="rev-stat-applied"
            label="Applied"
            value={counts?.applied ?? 0}
            icon={History}
            tone="bg-green-50 text-green-800"
            loading={overview.isLoading}
          />
          <StatCard
            testId="rev-stat-draft"
            label="Drafts"
            value={counts?.draft ?? 0}
            icon={FilePen}
            tone="bg-slate-100 text-slate-800"
            loading={overview.isLoading}
          />
        </div>

        <PillTabs
          items={[
            { value: "requests", label: "Requests", icon: <ClipboardList size={14} />, count: open.data?.total },
            { value: "history", label: "History", icon: <History size={14} /> },
          ]}
          value={tab}
          onChange={(v) => setTab(v as Tab)}
        />

        <Card className="overflow-hidden rounded-2xl">
          <CardContent className="space-y-3 px-0 pb-0 pt-4">
            <div className="flex flex-col gap-2 px-4 sm:flex-row sm:items-center">
              <SearchBox
                value={query}
                onChange={setQuery}
                placeholder="Search by employee, code, department or reason…"
                label="Search requests"
                testId="rev-search"
              />
              {tab === "history" && (
                <Select value={historyFilter} onValueChange={(v) => setHistoryFilter(v as ListFilter)}>
                  <SelectTrigger className="h-10 sm:w-56" aria-label="Status" data-testid="rev-status-filter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {HISTORY_FILTERS.map((f) => (
                      <SelectItem key={f.value} value={f.value}>
                        {f.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {list.isLoading ? (
              <ListSkeleton />
            ) : list.isError ? (
              <ErrorState what="the requests" onRetry={() => void list.refetch()} testId="rev-error" />
            ) : rows.length === 0 ? (
              <EmptyState
                testId="rev-empty"
                icon={tab === "requests" ? ClipboardList : History}
                tone="bg-slate-100 text-slate-600"
                title={
                  query.trim()
                    ? "No request matches"
                    : tab === "requests"
                      ? "Nothing open right now"
                      : "No request in this list"
                }
                text={
                  query.trim()
                    ? "Try fewer words."
                    : tab === "requests"
                      ? "Raise a request to change an employee's salary. It takes effect once approved."
                      : "Requests appear here once they are raised."
                }
              />
            ) : (
              <>
                <div className="hidden md:block">
                  <Table data-testid="rev-table">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className={FIRST}>Employee</TableHead>
                        <TableHead className="hidden whitespace-nowrap lg:table-cell">Type</TableHead>
                        <TableHead className="whitespace-nowrap text-right">{meta.amountLabel}</TableHead>
                        <TableHead className="whitespace-nowrap">Effective</TableHead>
                        <TableHead className="hidden whitespace-nowrap xl:table-cell">Approver</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className={cn("text-right", LAST)}>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paged.rows.map((r) => (
                        <TableRow
                          key={r.id}
                          className="cursor-pointer"
                          onClick={() => setViewing(r)}
                          data-testid={`rev-row-${r.id}`}
                        >
                          <TableCell className={cn("max-w-[16rem] py-3", FIRST)}>
                            <PersonCell
                              name={r.employee.name}
                              code={r.employee.code}
                              department={r.employee.department}
                            />
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap text-sm text-slate-700 lg:table-cell">
                            {r.typeLabel}
                          </TableCell>
                          <TableCell className="text-right">
                            <AmountChange
                              from={r.previousAmount}
                              to={r.newAmount}
                              unit={r.amountUnit}
                              changeAmount={r.changeAmount}
                              changePercent={r.changePercent}
                            />
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <p className="text-sm text-slate-800">{formatDate(r.effectiveDate)}</p>
                            {r.effectiveFromLabel && (
                              <p className="max-w-[13rem] truncate text-[11px] text-muted-foreground">
                                {r.effectiveFromLabel}
                              </p>
                            )}
                          </TableCell>
                          <TableCell className="hidden max-w-[12rem] truncate text-sm text-slate-700 xl:table-cell">
                            {r.approver?.name ?? <span className="text-muted-foreground">—</span>}
                          </TableCell>
                          <TableCell>
                            <StatusPill status={r.status} label={r.statusLabel} testId={`rev-status-${r.id}`} />
                          </TableCell>
                          <TableCell className={cn("text-right", LAST)}>{actions(r)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
                <div className="divide-y md:hidden" data-testid="rev-cards">
                  {paged.rows.map((r) => (
                    <div key={r.id} className="space-y-2 px-4 py-3" data-testid={`rev-card-${r.id}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <PersonCell
                            name={r.employee.name}
                            code={r.employee.code}
                            department={r.employee.department}
                          />
                        </div>
                        <StatusPill status={r.status} label={r.statusLabel} />
                      </div>
                      <div className="flex items-end justify-between gap-2">
                        <div className="min-w-0 text-xs text-muted-foreground">
                          <p className="truncate">{r.typeLabel}</p>
                          <p>From {formatDate(r.effectiveDate)}</p>
                        </div>
                        <AmountChange
                          from={r.previousAmount}
                          to={r.newAmount}
                          unit={r.amountUnit}
                          changeAmount={r.changeAmount}
                          changePercent={r.changePercent}
                        />
                      </div>
                      <div className="flex justify-end">{actions(r)}</div>
                    </div>
                  ))}
                </div>
                <div className="border-t px-4">
                  <DataPagination
                    page={paged.page}
                    totalPages={paged.totalPages}
                    onPageChange={setPage}
                    pageSize={pageSize}
                    onPageSizeChange={(n) => {
                      setPageSize(n);
                      setPage(1);
                    }}
                    totalItems={rows.length}
                  />
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <RaiseDialog
        kind={kind}
        open={raising !== null}
        onClose={() => setRaising(null)}
        employeeId={raising?.employeeId ?? null}
        draft={raising?.draft ?? null}
      />
      <DetailSheet
        revision={viewing}
        canEdit={canEdit}
        busy={busy}
        onClose={() => setViewing(null)}
        onEdit={(r) => {
          setViewing(null);
          setRaising({ employeeId: r.employee.id, draft: r });
        }}
        onSubmit={(r) => {
          setActionError(null);
          setConfirm({ revision: r, action: "submit" });
        }}
        onResend={(r) => {
          setActionError(null);
          setConfirm({ revision: r, action: "resend" });
        }}
        onCancel={(r) => {
          setActionError(null);
          setCancelling(r);
        }}
      />
      <ActionConfirm
        revision={confirm?.revision ?? null}
        action={confirm?.action ?? "submit"}
        busy={submit.isPending || resend.isPending}
        error={actionError}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runConfirm()}
      />
      <CancelDialog
        revision={cancelling}
        busy={cancel.isPending}
        error={actionError}
        onCancel={() => setCancelling(null)}
        onConfirm={(reason) => void runCancel(reason)}
      />
    </HrLayout>
  );
}
