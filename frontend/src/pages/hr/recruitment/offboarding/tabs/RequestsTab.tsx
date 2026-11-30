import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { ClipboardCheck, Eye, Mail, Search } from "lucide-react";
import { ComposeEmailDialog } from "@/components/hr-automation/ComposeEmailDialog";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useDebounced } from "@/hooks/use-debounced";
import { departmentOptions, useOrgDepartments } from "@/lib/departments";
import {
  getListBranchesQueryKey,
  offboardingErrorText,
  useListBranches,
  useResignations,
  type ResignationRow,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { RequestTable } from "../RequestTable";
import { REQUEST_QUEUE, REVIEW, STAGE_LABEL, STAGE_ORDER, employeeName, isClosed } from "../logic";
import { NativeSelect } from "../parts";
import { requestPath } from "../routes";

const URL_DEFAULTS = { stage: "", q: "", department: "", branch: "", source: "", lwd: "", page: "1" };

/** The stage choices: the groups first (they read like the Overview), then every single stage. */
const STAGE_GROUPS: { value: string; label: string }[] = [
  { value: REQUEST_QUEUE, label: "Waiting for a decision" },
  { value: "open", label: "Every open resignation" },
  { value: "notice", label: "Accepted, not separated yet" },
  { value: "exited", label: "Exited" },
];

const PAGE_SIZE = 25;

/**
 * Every resignation (the owner's "Resignation Requests: review and approve employee resignations"): a search and the
 * filters (stage, department, unit, how it came in, overdue) in one row, the table, and per row Open / Review / Compose
 * email. The filters live in the address.
 */
export default function RequestsTab({ canEmail }: { canEmail: boolean }) {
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
  const [compose, setCompose] = useState<ResignationRow | null>(null);

  useEffect(() => {
    if (search !== params.q) setParams({ q: search, page: "1" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const list = useResignations({
    stage: params.stage || undefined,
    q: params.q,
    department: params.department ? Number(params.department) : null,
    branch: params.branch ? Number(params.branch) : null,
    source: (params.source as ResignationRow["source"]) || "",
    lwdReached: params.lwd === "1",
    page,
    pageSize,
  });
  const rows = list.data?.items ?? [];
  const known =
    !params.stage || STAGE_GROUPS.some((g) => g.value === params.stage) || STAGE_ORDER.includes(params.stage as never);

  return (
    <div className="space-y-4" data-testid="requests-tab">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
          <div className="relative min-w-[12rem] flex-1">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              className="h-9 rounded-xl pl-9"
              placeholder="Search by name, code or RES number"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search resignations"
              data-testid="requests-search"
            />
          </div>
          <NativeSelect
            value={params.stage}
            onChange={(v) => setParams({ stage: v, page: "1" })}
            label="Stage"
            className="w-full sm:w-48"
            testId="requests-stage"
          >
            <option value="">Every resignation</option>
            {STAGE_GROUPS.map((g) => (
              <option key={g.value} value={g.value}>
                {g.label}
              </option>
            ))}
            <optgroup label="One stage">
              {STAGE_ORDER.map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABEL[s]}
                </option>
              ))}
            </optgroup>
            {!known && <option value={params.stage}>{params.stage}</option>}
          </NativeSelect>
          <NativeSelect
            value={params.department}
            onChange={(v) => setParams({ department: v, page: "1" })}
            label="Department"
            className="w-full sm:w-40"
            testId="requests-department"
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
              testId="requests-branch"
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
            label="How it came in"
            className="w-full sm:w-44"
            testId="requests-source"
          >
            <option value="">From the apps and HR</option>
            <option value="employee">Submitted by the employee</option>
            <option value="hr_offline">Registered by HR</option>
          </NativeSelect>
          <label className="flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={params.lwd === "1"}
              onChange={(e) => setParams({ lwd: e.target.checked ? "1" : "", page: "1" })}
              className="h-4 w-4 accent-[#006496]"
              data-testid="requests-lwd"
            />
            Last working day reached
          </label>
        </CardContent>
      </Card>

      <RequestTable
        variant="requests"
        rows={rows}
        loading={list.isLoading}
        error={list.isError ? offboardingErrorText(list.error, "The resignations could not be loaded.") : null}
        total={list.data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        onPage={(p) => setParams({ page: String(p) })}
        onPageSize={(s) => {
          setPageSize(s);
          setParams({ page: "1" });
        }}
        onOpen={(row) => navigate(requestPath(row.id))}
        emptyTitle="No resignation matches"
        emptyHint="Resignations from the mobile app and the Employee Web App show here, and ones HR registers."
        actions={(row) => (
          <RowActions>
            <RowAction
              label="Open"
              icon={<Eye size={15} />}
              color="blue"
              onClick={() => navigate(requestPath(row.id))}
              testId={`open-${row.id}`}
              aria={`Open ${employeeName(row)}'s resignation`}
            />
            {(REVIEW.includes(row.stage) || row.stage === "withdrawal_requested") && (
              <RowAction
                label="Review"
                icon={<ClipboardCheck size={15} />}
                color="emerald"
                onClick={() => navigate(requestPath(row.id, "approval"))}
                testId={`review-${row.id}`}
                aria={`Review ${employeeName(row)}'s resignation`}
              />
            )}
            {!isClosed(row.stage) && (
              <RowAction
                label="Compose email"
                icon={<Mail size={15} />}
                color="violet"
                onClick={() => setCompose(row)}
                testId={`compose-${row.id}`}
                aria={`Email ${employeeName(row)}`}
              />
            )}
          </RowActions>
        )}
      />

      {compose && (
        <ComposeEmailDialog
          onClose={() => setCompose(null)}
          module="offboarding"
          refType="resignation"
          refId={compose.id}
          employeeId={compose.employee?.id ?? null}
          defaultTo={compose.employee?.email ? [compose.employee.email] : []}
          context={`${employeeName(compose)} · ${compose.refNo}`}
          readOnly={!canEmail}
        />
      )}
    </div>
  );
}
