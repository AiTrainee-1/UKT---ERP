import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { Eye, FileSignature, Flag, Search, Send, ShieldCheck, UserX, Wallet } from "lucide-react";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { useDebounced } from "@/hooks/use-debounced";
import {
  offboardingErrorText,
  useOffboardingHistory,
  useResendClearanceTask,
  useResignation,
  useResignations,
  type OffboardingClearanceChip,
  type OffboardingHistoryStatus,
  type ResignationList,
  type ResignationRow,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { RequestTable, type RequestTableVariant } from "../RequestTable";
import { ClearanceAnswerDialog, CompleteDialog, IssueLettersDialog, SeparationDialog } from "../dialogs";
import {
  APPROVAL_QUEUE,
  CLEARANCE_QUEUE,
  DOCUMENT_QUEUE,
  NOTICE_QUEUE,
  SETTLEMENT_QUEUE,
  STAGE_LABEL,
  clearanceDepartments,
  employeeName,
  rowChips,
} from "../logic";
import { NativeSelect } from "../parts";
import { requestPath, type RequestTab } from "../routes";

const PAGE_SIZE = 25;

/** The search box (and the dropdowns a tab has) over a tab's table; the search lives in the address. */
export function QueueFilters({
  query,
  onQuery,
  placeholder,
  children,
}: {
  query: string;
  onQuery: (q: string) => void;
  placeholder: string;
  children?: ReactNode;
}) {
  return (
    <Card>
      <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
        <div className="relative min-w-[14rem] flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            className="h-9 rounded-xl pl-9"
            placeholder={placeholder}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            aria-label="Search resignations"
            data-testid="queue-search"
          />
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

/** A tab's address state: the search (debounced into ?q=), the page, and its dropdown values. */
export function useQueueState<T extends { q: string; page: string }>(defaults: T) {
  const [params, setParams] = useUrlParams(defaults);
  const [query, setQuery] = useState(params.q);
  const search = useDebounced(query, 300);
  useEffect(() => {
    if (search !== params.q) setParams({ q: search, page: "1" } as Partial<T>);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  return { params, setParams, query, setQuery, page: Math.max(1, Number(params.page) || 1), pageSize, setPageSize };
}

type QueueState = ReturnType<typeof useQueueState<{ q: string; page: string }>>;

function QueueTable({
  variant,
  list,
  state,
  open,
  emptyTitle,
  emptyHint,
  actions,
  testId,
  deptKey,
}: {
  variant: RequestTableVariant;
  list: { data?: ResignationList; isLoading: boolean; isError: boolean; error: unknown };
  state: QueueState;
  open: RequestTab;
  emptyTitle: string;
  emptyHint?: string;
  actions: (row: ResignationRow) => ReactNode;
  testId: string;
  deptKey?: string;
}) {
  const [, navigate] = useLocation();
  return (
    <RequestTable
      variant={variant}
      rows={list.data?.items ?? []}
      loading={list.isLoading}
      error={list.isError ? offboardingErrorText(list.error, "The list could not be loaded.") : null}
      total={list.data?.total ?? 0}
      page={state.page}
      pageSize={state.pageSize}
      onPage={(p) => state.setParams({ page: String(p) })}
      onPageSize={(s) => {
        state.setPageSize(s);
        state.setParams({ page: "1" });
      }}
      onOpen={(row) => navigate(requestPath(row.id, open))}
      emptyTitle={emptyTitle}
      emptyHint={emptyHint}
      actions={actions}
      testId={testId}
      deptKey={deptKey}
    />
  );
}

/** A Choice dropdown of stages for a queue ("" is the tab's own queue). */
function StageChoice({
  state,
  all,
  stages,
  testId,
}: {
  state: QueueState & { params: { stage?: string } };
  all: string;
  stages: readonly string[];
  testId: string;
}) {
  return (
    <NativeSelect
      value={state.params.stage ?? ""}
      onChange={(v) => state.setParams({ stage: v, page: "1" } as never)}
      label="Which resignations"
      className="w-full sm:w-60"
      testId={testId}
    >
      <option value="">{all}</option>
      {stages.map((s) => (
        <option key={s} value={s}>
          {STAGE_LABEL[s as keyof typeof STAGE_LABEL] ?? s}
        </option>
      ))}
    </NativeSelect>
  );
}

const STAGE_DEFAULTS = { q: "", page: "1", stage: "" };

// ── Notice period ──

/** Everyone serving notice: the progress bar, the days left, the last working date, handover and settlement. */
export function NoticeTab() {
  const [, navigate] = useLocation();
  const state = useQueueState(STAGE_DEFAULTS);
  const list = useResignations({
    stage: state.params.stage || NOTICE_QUEUE,
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="notice-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search employees serving notice">
        <StageChoice
          state={state}
          all="Everyone serving notice"
          stages={NOTICE_QUEUE.split(",")}
          testId="notice-stage"
        />
      </QueueFilters>
      <QueueTable
        variant="notice"
        list={list}
        state={state}
        open="notice"
        emptyTitle="Nobody is serving notice"
        emptyHint="An accepted resignation shows here until the last working date."
        testId="notice-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Notice & handover"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(requestPath(row.id, "notice"))}
              testId={`notice-open-${row.id}`}
              aria={`Open ${employeeName(row)}'s notice and handover`}
            />
          </RowActions>
        )}
      />
    </div>
  );
}

// ── Clearance ──

const CLEARANCE_DEFAULTS = { q: "", page: "1", dept: "" };

/**
 * The Clearance board: each employee with a chip per department coloured by its answer, or (the "Department" dropdown,
 * never a second row of tabs) one department's view: its answer per employee, with Record the answer and Resend the link.
 */
export function ClearanceTab({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const state = useQueueState(CLEARANCE_DEFAULTS);
  const resend = useResendClearanceTask();
  const [answering, setAnswering] = useState<{ row: ResignationRow; task: OffboardingClearanceChip } | null>(null);
  const list = useResignations({
    stage: CLEARANCE_QUEUE,
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  const departments = useMemo(() => clearanceDepartments(list.data?.items ?? []), [list.data]);
  const dept = state.params.dept;
  const taskOf = (row: ResignationRow) => rowChips(row).find((t) => t.deptKey === dept);
  return (
    <div className="space-y-4" data-testid="clearance-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search employees in clearance">
        <NativeSelect
          value={dept}
          onChange={(v) => state.setParams({ dept: v, page: "1" })}
          label="Department"
          className="w-full sm:w-56"
          testId="clearance-dept"
        >
          <option value="">Every department (board)</option>
          {departments.map((d) => (
            <option key={d.key} value={d.key}>
              {d.label}
            </option>
          ))}
          {dept && !departments.some((d) => d.key === dept) && <option value={dept}>{dept}</option>}
        </NativeSelect>
      </QueueFilters>
      <QueueTable
        variant="clearance"
        list={list}
        state={state}
        open="clearance"
        deptKey={dept || undefined}
        emptyTitle="No clearance is open"
        emptyHint="The departments' tasks are made when a resignation is accepted."
        testId="clearance-table"
        actions={(row) => {
          const task = dept ? taskOf(row) : undefined;
          return (
            <RowActions>
              <RowAction
                label="Open clearance"
                icon={<Eye size={15} />}
                color="blue"
                onClick={() => navigate(requestPath(row.id, "clearance"))}
                testId={`clearance-open-${row.id}`}
                aria={`Open ${employeeName(row)}'s clearance`}
              />
              {canEdit && task && (
                <>
                  <RowAction
                    label="Record the answer"
                    icon={<ShieldCheck size={15} />}
                    color="emerald"
                    onClick={() => setAnswering({ row, task })}
                    testId={`clearance-answer-${row.id}`}
                    aria={`Record ${task.label}'s clearance for ${employeeName(row)}`}
                  />
                  {task.status === "pending" && (
                    <RowAction
                      label="Resend the link"
                      icon={<Send size={15} />}
                      color="violet"
                      busy={resend.isPending && resend.variables?.taskId === task.id}
                      onClick={() =>
                        resend.mutate(
                          { id: row.id, taskId: task.id },
                          {
                            onSuccess: () => toast({ title: `${task.label}: a new link went out` }),
                            onError: (err) =>
                              toast({
                                title: "Couldn't send the link",
                                description: offboardingErrorText(err, "Please try again."),
                                variant: "destructive",
                              }),
                          },
                        )
                      }
                      testId={`clearance-resend-${row.id}`}
                      aria={`Send ${task.label} a new clearance link for ${employeeName(row)}`}
                    />
                  )}
                </>
              )}
            </RowActions>
          );
        }}
      />
      {answering && (
        <ClearanceAnswerDialog
          open
          onClose={() => setAnswering(null)}
          requestId={answering.row.id}
          employee={employeeName(answering.row)}
          task={answering.task}
        />
      )}
    </div>
  );
}

// ── Settlement ──

const SETTLEMENT_DEFAULTS = { q: "", page: "1", status: "pending" };

/** Full & final settlements: the status along the chain and the due dates (wages within 2 working days of the last
 *  working day, highlighted when overdue; gratuity within 30 days). */
export function SettlementTab() {
  const [, navigate] = useLocation();
  const state = useQueueState(SETTLEMENT_DEFAULTS);
  const list = useResignations({
    stage: SETTLEMENT_QUEUE,
    settlement: (state.params.status as "pending" | "prepared" | "") || "",
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="settlement-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search settlements">
        <NativeSelect
          value={state.params.status}
          onChange={(v) => state.setParams({ status: v, page: "1" })}
          label="Settlement status"
          className="w-full sm:w-56"
          testId="settlement-status"
        >
          <option value="pending">Not paid yet</option>
          <option value="prepared">Prepared (every status)</option>
          <option value="">Every resignation in settlement</option>
        </NativeSelect>
      </QueueFilters>
      <QueueTable
        variant="settlement"
        list={list}
        state={state}
        open="settlement"
        emptyTitle="No settlement is open"
        emptyHint="A settlement is prepared from the employee's page once the last working date is known."
        testId="settlement-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Open settlement"
              icon={<Wallet size={15} />}
              color="blue"
              onClick={() => navigate(requestPath(row.id, "settlement"))}
              testId={`settlement-open-${row.id}`}
              aria={`Open ${employeeName(row)}'s settlement`}
            />
          </RowActions>
        )}
      />
    </div>
  );
}

// ── Exit documents ──

/** Opens the Issue documents dialog for one row (it needs the resignation's details: issued letters, salary access). */
function IssueLettersFor({ id, onClose }: { id: number; onClose: () => void }) {
  const detail = useResignation(id);
  if (!detail.data) return null;
  return <IssueLettersDialog open onClose={onClose} detail={detail.data} />;
}

/** Accepted resignations and their exit documents: issued so far, and Issue documents. */
export function DocumentsTab({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const state = useQueueState(STAGE_DEFAULTS);
  const [issuing, setIssuing] = useState<number | null>(null);
  const list = useResignations({
    stage: state.params.stage || DOCUMENT_QUEUE,
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="documents-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search exit documents">
        <StageChoice
          state={state}
          all="Every accepted resignation"
          stages={DOCUMENT_QUEUE.split(",")}
          testId="documents-stage"
        />
      </QueueFilters>
      <QueueTable
        variant="documents"
        list={list}
        state={state}
        open="documents"
        emptyTitle="No exit documents to issue"
        emptyHint="Documents are issued once a resignation is accepted."
        testId="documents-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Open documents"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(requestPath(row.id, "documents"))}
              testId={`documents-open-${row.id}`}
              aria={`Open ${employeeName(row)}'s documents`}
            />
            {canEdit && (
              <RowAction
                label="Issue documents"
                icon={<FileSignature size={15} />}
                color="emerald"
                onClick={() => setIssuing(row.id)}
                testId={`documents-issue-${row.id}`}
                aria={`Issue documents to ${employeeName(row)}`}
              />
            )}
          </RowActions>
        )}
      />
      {issuing !== null && <IssueLettersFor id={issuing} onClose={() => setIssuing(null)} />}
    </div>
  );
}

// ── Final approval ──

function CompleteFor({ id, onClose }: { id: number; onClose: () => void }) {
  const detail = useResignation(id);
  if (!detail.data) return null;
  return <CompleteDialog open onClose={onClose} detail={detail.data} />;
}

/** Ready for separation: the checks and "Confirm Employee Separation"; separated ones still open can be completed. */
export function ApprovalTab({ canEdit }: { canEdit: boolean }) {
  const state = useQueueState(STAGE_DEFAULTS);
  const [reviewing, setReviewing] = useState<number | null>(null);
  const [completing, setCompleting] = useState<number | null>(null);
  const list = useResignations({
    stage: state.params.stage || APPROVAL_QUEUE,
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="approval-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search resignations ready for separation">
        <NativeSelect
          value={state.params.stage}
          onChange={(v) => state.setParams({ stage: v, page: "1" })}
          label="Which resignations"
          className="w-full sm:w-72"
          testId="approval-stage"
        >
          <option value="">Ready for separation</option>
          <option value="separated">Separated, offboarding still open</option>
        </NativeSelect>
      </QueueFilters>
      <QueueTable
        variant="approval"
        list={list}
        state={state}
        open="timeline"
        emptyTitle="Nobody is waiting for the final approval"
        emptyHint="HR is reminded on the last working day; the employee shows here when every step is done."
        testId="approval-table"
        actions={(row) => (
          <RowActions>
            {row.stage === "separated" ? (
              canEdit && (
                <RowAction
                  label="Complete offboarding"
                  icon={<Flag size={15} />}
                  color="emerald"
                  onClick={() => setCompleting(row.id)}
                  testId={`complete-${row.id}`}
                  aria={`Complete ${employeeName(row)}'s offboarding`}
                />
              )
            ) : (
              <RowAction
                label="Review & confirm separation"
                icon={<UserX size={15} />}
                color="emerald"
                onClick={() => setReviewing(row.id)}
                testId={`separate-${row.id}`}
                aria={`Review ${employeeName(row)} for separation`}
              />
            )}
          </RowActions>
        )}
      />
      {reviewing !== null && <SeparationDialog open onClose={() => setReviewing(null)} requestId={reviewing} />}
      {completing !== null && <CompleteFor id={completing} onClose={() => setCompleting(null)} />}
    </div>
  );
}

// ── History ──

const HISTORY_CHOICES: { value: OffboardingHistoryStatus | ""; label: string }[] = [
  { value: "", label: "Every closed resignation" },
  { value: "separated", label: "Separated" },
  { value: "completed", label: "Offboarding completed" },
  { value: "rejected", label: "Rejected" },
  { value: "withdrawn", label: "Withdrawn" },
];

/** Former employees and closed resignations: separated, completed, rejected, withdrawn. */
export function HistoryTab() {
  const [, navigate] = useLocation();
  const state = useQueueState(STAGE_DEFAULTS);
  const list = useOffboardingHistory({
    stage: (state.params.stage as OffboardingHistoryStatus) || "",
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="history-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search former employees">
        <NativeSelect
          value={state.params.stage}
          onChange={(v) => state.setParams({ stage: v, page: "1" })}
          label="Outcome"
          className="w-full sm:w-60"
          testId="history-stage"
        >
          {HISTORY_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </NativeSelect>
      </QueueFilters>
      <QueueTable
        variant="history"
        list={list}
        state={state}
        open="timeline"
        emptyTitle="No closed resignation yet"
        testId="history-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Open"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(requestPath(row.id))}
              testId={`history-open-${row.id}`}
              aria={`Open ${employeeName(row)}'s resignation`}
            />
          </RowActions>
        )}
      />
    </div>
  );
}
