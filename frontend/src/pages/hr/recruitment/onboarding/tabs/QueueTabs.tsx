import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { ClipboardCheck, Eye, FileSignature, RotateCcw, Search, ShieldCheck } from "lucide-react";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useDebounced } from "@/hooks/use-debounced";
import {
  onboardingErrorText,
  useOnboardingCandidate,
  useOnboardingCandidates,
  useOnboardingHistory,
  useReopenOnboarding,
  type OnboardingCandidateList,
  type OnboardingCandidateRow,
  type OnboardingHistoryStatus,
} from "@/lib/api-client/custom-hooks";
import { useToast } from "@/hooks/use-toast";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { CandidateTable, type CandidateTableVariant } from "../CandidateTable";
import { FinalApprovalDialog, IssueLettersDialog } from "../dialogs";
import {
  APPROVAL_STATUSES,
  LETTER_STATUSES,
  POST_VERIFY,
  STATUS_LABEL,
  VERIFICATION_STATUSES,
  candidateName,
} from "../logic";
import { NativeSelect } from "../parts";
import { candidatePath } from "../routes";

const PAGE_SIZE = 25;

/** The search box (and a dropdown, when the tab has one) over a tab's table; the search lives in the address. */
function QueueFilters({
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
            aria-label="Search candidates"
            data-testid="queue-search"
          />
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

/** A tab's address state: the search (debounced into ?q=), the page, and one dropdown value. */
function useQueueState(defaults: { q: string; page: string; status: string }) {
  const [params, setParams] = useUrlParams(defaults);
  const [query, setQuery] = useState(params.q);
  const search = useDebounced(query, 300);
  useEffect(() => {
    if (search !== params.q) setParams({ q: search, page: "1" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  return { params, setParams, query, setQuery, page: Math.max(1, Number(params.page) || 1), pageSize, setPageSize };
}

const QUEUE_DEFAULTS = { q: "", page: "1", status: "" };

function QueueTable({
  variant,
  list,
  state,
  emptyTitle,
  emptyHint,
  actions,
  testId,
}: {
  variant: CandidateTableVariant;
  list: { data?: OnboardingCandidateList; isLoading: boolean; isError: boolean; error: unknown };
  state: ReturnType<typeof useQueueState>;
  emptyTitle: string;
  emptyHint?: string;
  actions: (row: OnboardingCandidateRow) => ReactNode;
  testId: string;
}) {
  const [, navigate] = useLocation();
  return (
    <CandidateTable
      variant={variant}
      rows={list.data?.items ?? []}
      loading={list.isLoading}
      error={list.isError ? onboardingErrorText(list.error, "The list could not be loaded.") : null}
      total={list.data?.total ?? 0}
      page={state.page}
      pageSize={state.pageSize}
      onPage={(p) => state.setParams({ page: String(p) })}
      onPageSize={(s) => {
        state.setPageSize(s);
        state.setParams({ page: "1" });
      }}
      onOpen={(row) =>
        navigate(
          candidatePath(
            row.id,
            variant === "letters" ? "letters" : variant === "verification" ? "personal" : "timeline",
          ),
        )
      }
      emptyTitle={emptyTitle}
      emptyHint={emptyHint}
      actions={actions}
      testId={testId}
    />
  );
}

// ── Verification ──

const VERIFY_CHOICES = [
  { value: "", label: "Waiting review (submitted and resubmitted)" },
  { value: "submitted", label: "Submitted" },
  { value: "under_verification", label: "Under verification" },
  { value: "resubmitted", label: "Resubmitted after corrections" },
  { value: "correction_required", label: "Sent back for corrections" },
];

/** The verification queue: what candidates submitted (and resubmitted after corrections), oldest first. */
export function VerificationTab() {
  const [, navigate] = useLocation();
  const state = useQueueState(QUEUE_DEFAULTS);
  const list = useOnboardingCandidates({
    status: state.params.status || VERIFICATION_STATUSES,
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="verification-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search the verification queue">
        <NativeSelect
          value={state.params.status}
          onChange={(v) => state.setParams({ status: v, page: "1" })}
          label="Which candidates"
          className="w-full sm:w-72"
          testId="verification-status"
        >
          {VERIFY_CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </NativeSelect>
      </QueueFilters>
      <QueueTable
        variant="verification"
        list={list}
        state={state}
        emptyTitle="Nothing is waiting for verification"
        emptyHint="A candidate shows here as soon as they submit the form."
        testId="verification-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Verify details"
              icon={<ClipboardCheck size={15} />}
              color="emerald"
              onClick={() => navigate(candidatePath(row.id, "personal"))}
              testId={`verify-${row.id}`}
              aria={`Verify ${candidateName(row)}'s details`}
            />
            <RowAction
              label="Verify documents"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(candidatePath(row.id, "documents"))}
              testId={`documents-${row.id}`}
              aria={`Verify ${candidateName(row)}'s documents`}
            />
          </RowActions>
        )}
      />
    </div>
  );
}

// ── Company letters ──

/** Opens the Issue letters dialog for one row (it needs the candidate's details: salary confirmed, letters issued). */
function IssueLettersFor({ id, onClose }: { id: number; onClose: () => void }) {
  const detail = useOnboardingCandidate(id);
  if (!detail.data) return null;
  return <IssueLettersDialog open onClose={onClose} detail={detail.data} />;
}

/** Verified candidates and their company letters: issued, accepted, still to issue. */
export function LettersTab({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const state = useQueueState(QUEUE_DEFAULTS);
  const [issuing, setIssuing] = useState<number | null>(null);
  const list = useOnboardingCandidates({
    status: state.params.status || LETTER_STATUSES,
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="letters-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search candidates with letters">
        <NativeSelect
          value={state.params.status}
          onChange={(v) => state.setParams({ status: v, page: "1" })}
          label="Which candidates"
          className="w-full sm:w-64"
          testId="letters-status"
        >
          <option value="">Every verified candidate</option>
          {POST_VERIFY.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </NativeSelect>
      </QueueFilters>
      <QueueTable
        variant="letters"
        list={list}
        state={state}
        emptyTitle="No candidate is ready for letters"
        emptyHint="Letters are issued after every section and document is verified."
        testId="letters-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Open letters"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(candidatePath(row.id, "letters"))}
              testId={`letters-open-${row.id}`}
              aria={`Open ${candidateName(row)}'s letters`}
            />
            {canEdit && (
              <RowAction
                label="Issue letters"
                icon={<FileSignature size={15} />}
                color="emerald"
                onClick={() => setIssuing(row.id)}
                testId={`letters-issue-${row.id}`}
                aria={`Issue letters to ${candidateName(row)}`}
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

/** Candidates who joined: the final checks and "Approve & insert into HRMS". */
export function ApprovalTab() {
  const state = useQueueState(QUEUE_DEFAULTS);
  const [reviewing, setReviewing] = useState<number | null>(null);
  const list = useOnboardingCandidates({
    status: state.params.status || APPROVAL_STATUSES,
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="approval-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search candidates ready for approval">
        <NativeSelect
          value={state.params.status}
          onChange={(v) => state.setParams({ status: v, page: "1" })}
          label="Which candidates"
          className="w-full sm:w-64"
          testId="approval-status"
        >
          <option value="">Joined and ready for approval</option>
          <option value="ready_for_approval">Ready for final approval</option>
          <option value="joined">Joined, checks not complete</option>
        </NativeSelect>
      </QueueFilters>
      <QueueTable
        variant="approval"
        list={list}
        state={state}
        emptyTitle="No candidate is waiting for final approval"
        emptyHint="A candidate shows here once their joining is confirmed."
        testId="approval-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Review & insert"
              icon={<ShieldCheck size={15} />}
              color="emerald"
              onClick={() => setReviewing(row.id)}
              testId={`approve-${row.id}`}
              aria={`Review ${candidateName(row)} for insertion into HRMS`}
            />
          </RowActions>
        )}
      />
      {reviewing !== null && <FinalApprovalDialog open onClose={() => setReviewing(null)} candidateId={reviewing} />}
    </div>
  );
}

// ── History ──

const HISTORY_CHOICES: { value: OnboardingHistoryStatus | ""; label: string }[] = [
  { value: "", label: "Every closed onboarding" },
  { value: "inserted", label: "Onboarded (inserted into HRMS)" },
  { value: "cancelled", label: "Cancelled" },
  { value: "did_not_join", label: "Did not join" },
];

/** Closed onboardings: inserted into HRMS, cancelled, did not join (a cancelled one can be reopened). */
export function HistoryTab({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const state = useQueueState(QUEUE_DEFAULTS);
  const reopen = useReopenOnboarding();
  const list = useOnboardingHistory({
    status: (state.params.status as OnboardingHistoryStatus) || "",
    q: state.params.q,
    page: state.page,
    pageSize: state.pageSize,
  });
  return (
    <div className="space-y-4" data-testid="history-tab">
      <QueueFilters query={state.query} onQuery={state.setQuery} placeholder="Search closed onboardings">
        <NativeSelect
          value={state.params.status}
          onChange={(v) => state.setParams({ status: v, page: "1" })}
          label="Outcome"
          className="w-full sm:w-64"
          testId="history-status"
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
        emptyTitle="No closed onboarding yet"
        testId="history-table"
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Open"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(candidatePath(row.id))}
              testId={`history-open-${row.id}`}
              aria={`Open ${candidateName(row)}`}
            />
            {canEdit && (row.status === "cancelled" || row.status === "did_not_join") && (
              <RowAction
                label="Reopen"
                icon={<RotateCcw size={15} />}
                color="amber"
                busy={reopen.isPending && reopen.variables?.id === row.id}
                onClick={() =>
                  reopen.mutate(
                    { id: row.id },
                    {
                      onSuccess: () => toast({ title: "Onboarding reopened", description: candidateName(row) }),
                      onError: (err) =>
                        toast({
                          title: "Couldn't reopen",
                          description: onboardingErrorText(err, "Please try again."),
                          variant: "destructive",
                        }),
                    },
                  )
                }
                testId={`history-reopen-${row.id}`}
                aria={`Reopen ${candidateName(row)}'s onboarding`}
              />
            )}
          </RowActions>
        )}
      />
    </div>
  );
}
