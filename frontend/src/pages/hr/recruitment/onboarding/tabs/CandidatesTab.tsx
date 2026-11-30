import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Eye, Mail, Search, Send, XCircle } from "lucide-react";
import { ComposeEmailDialog } from "@/components/hr-automation/ComposeEmailDialog";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useDebounced } from "@/hooks/use-debounced";
import { departmentOptions, useOrgDepartments } from "@/lib/departments";
import {
  getListBranchesQueryKey,
  onboardingErrorText,
  useListBranches,
  useOnboardingCandidates,
  type OnboardingCandidateRow,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { CandidateTable } from "../CandidateTable";
import { CancelDialog, ResendInvitationDialog } from "../dialogs";
import {
  PRE_SUBMIT,
  SOURCES,
  SOURCE_LABEL,
  STATUS_LABEL,
  STATUS_ORDER,
  TILE_STATUSES,
  candidateName,
  isClosed,
} from "../logic";
import { NativeSelect } from "../parts";
import { candidatePath } from "../routes";

const URL_DEFAULTS = { status: "", q: "", department: "", branch: "", source: "", overdue: "", page: "1" };

/** The status choices: the Overview's groups first (they read the same), then every single status. */
const STATUS_GROUPS: { value: string; label: string }[] = [
  { value: TILE_STATUSES.awaitingSubmission.join(","), label: "Awaiting submission" },
  { value: TILE_STATUSES.underVerification.join(","), label: "Under verification" },
  { value: "correction_required", label: "Correction required" },
  { value: "ready_for_approval", label: "Ready to insert" },
];

const PAGE_SIZE = 25;

/**
 * Every candidate in onboarding: a search and the filters (status, department, unit, source, overdue) in one row, the
 * table, and per row View / Compose email / Resend invitation / Cancel. The filters live in the address.
 */
export default function CandidatesTab({ canEdit }: { canEdit: boolean }) {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(params.q);
  const search = useDebounced(query, 300);
  const branchScoped = !!user?.branchId;
  const branches = useListBranches({ enabled: !branchScoped, queryKey: getListBranchesQueryKey() });
  const departments = useOrgDepartments("staff");
  const deptOptions = useMemo(
    () =>
      departmentOptions(departments.all, {
        category: "staff",
        branchId: params.branch ? Number(params.branch) : null,
      }),
    [departments.all, params.branch],
  );
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const page = Math.max(1, Number(params.page) || 1);
  const [compose, setCompose] = useState<OnboardingCandidateRow | null>(null);
  const [resend, setResend] = useState<OnboardingCandidateRow | null>(null);
  const [cancel, setCancel] = useState<OnboardingCandidateRow | null>(null);

  // the search box writes the address a beat after typing stops
  useEffect(() => {
    if (search !== params.q) setParams({ q: search, page: "1" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const list = useOnboardingCandidates({
    status: params.status || undefined,
    q: params.q,
    department: params.department ? Number(params.department) : null,
    branch: params.branch ? Number(params.branch) : null,
    source: params.source || undefined,
    overdue: params.overdue === "1",
    page,
    pageSize,
  });
  const rows = list.data?.items ?? [];
  const statusIsGroup = STATUS_GROUPS.some((g) => g.value === params.status);
  const statusIsKnown = statusIsGroup || STATUS_ORDER.includes(params.status as never) || !params.status;

  return (
    <div className="space-y-4" data-testid="candidates-tab">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
          <div className="relative min-w-[12rem] flex-1">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              className="h-9 rounded-xl pl-9"
              placeholder="Search by name, email, phone, code or ONB number"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search candidates"
              data-testid="candidates-search"
            />
          </div>
          <NativeSelect
            value={params.status}
            onChange={(v) => setParams({ status: v, page: "1" })}
            label="Status"
            className="w-full sm:w-44"
            testId="candidates-status"
          >
            <option value="">Every candidate</option>
            {STATUS_GROUPS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
            <optgroup label="One status">
              {STATUS_ORDER.filter((s) => !isClosed(s)).map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </optgroup>
            {!statusIsKnown && <option value={params.status}>{params.status}</option>}
          </NativeSelect>
          <NativeSelect
            value={params.department}
            onChange={(v) => setParams({ department: v, page: "1" })}
            label="Department"
            className="w-full sm:w-40"
            testId="candidates-department"
          >
            <option value="">All departments</option>
            {deptOptions.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </NativeSelect>
          {!branchScoped && (
            <NativeSelect
              value={params.branch}
              onChange={(v) => setParams({ branch: v, department: "", page: "1" })}
              label="Working unit"
              className="w-full sm:w-36"
              testId="candidates-branch"
            >
              <option value="">All units</option>
              {(branches.data ?? []).map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          )}
          <NativeSelect
            value={params.source}
            onChange={(v) => setParams({ source: v, page: "1" })}
            label="Recruitment source"
            className="w-full sm:w-32"
            testId="candidates-source"
          >
            <option value="">All sources</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABEL[s]}
              </option>
            ))}
          </NativeSelect>
          <label className="flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={params.overdue === "1"}
              onChange={(e) => setParams({ overdue: e.target.checked ? "1" : "", page: "1" })}
              className="h-4 w-4 accent-red-600"
              data-testid="candidates-overdue"
            />
            Overdue only
          </label>
        </CardContent>
      </Card>

      <CandidateTable
        variant="candidates"
        rows={rows}
        loading={list.isLoading}
        error={list.isError ? onboardingErrorText(list.error, "The candidates could not be loaded.") : null}
        total={list.data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        onPage={(p) => setParams({ page: String(p) })}
        onPageSize={(s) => {
          setPageSize(s);
          setParams({ page: "1" });
        }}
        onOpen={(row) => navigate(candidatePath(row.id))}
        emptyTitle="No candidate matches"
        emptyHint="Register a selected candidate with New candidate, or change the filters."
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Open"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(candidatePath(row.id))}
              testId={`open-${row.id}`}
              aria={`Open ${candidateName(row)}`}
            />
            <RowAction
              label="Compose email"
              icon={<Mail size={15} />}
              color="violet"
              onClick={() => setCompose(row)}
              testId={`compose-${row.id}`}
              aria={`Email ${candidateName(row)}`}
            />
            {canEdit && PRE_SUBMIT.includes(row.status) && (
              <RowAction
                label="Resend invitation"
                icon={<Send size={15} />}
                color="emerald"
                onClick={() => setResend(row)}
                testId={`resend-${row.id}`}
                aria={`Resend the invitation to ${candidateName(row)}`}
              />
            )}
            {canEdit && !isClosed(row.status) && (
              <RowAction
                label="Cancel onboarding"
                icon={<XCircle size={15} />}
                color="red"
                onClick={() => setCancel(row)}
                testId={`cancel-${row.id}`}
                aria={`Cancel ${candidateName(row)}'s onboarding`}
              />
            )}
          </RowActions>
        )}
      />

      {compose && (
        <ComposeEmailDialog
          onClose={() => setCompose(null)}
          module="onboarding"
          refType="onboarding_candidate"
          refId={compose.id}
          defaultTo={compose.email ? [compose.email] : []}
          context={`${candidateName(compose)} · ${compose.refNo}`}
          readOnly={!canEdit}
        />
      )}
      {resend && (
        <ResendInvitationDialog open onClose={() => setResend(null)} candidateId={resend.id} email={resend.email} />
      )}
      {cancel && (
        <CancelDialog open onClose={() => setCancel(null)} candidateId={cancel.id} name={candidateName(cancel)} />
      )}
    </div>
  );
}
