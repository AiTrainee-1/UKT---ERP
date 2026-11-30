import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Eye,
  FilePlus2,
  Hourglass,
  Layers,
  Megaphone,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { useAuth } from "@/contexts/AuthContext";
import { useDebounced } from "@/hooks/use-debounced";
import { departmentOptions, useOrgDepartments } from "@/lib/departments";
import {
  getListBranchesQueryKey,
  useListBranches,
  useRequisitionSuggestions,
  useRequisitions,
  workforceErrorText,
  type RequisitionRow,
  type RequisitionSuggestion,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { PRIORITIES, PRIORITY_LABEL, REQUIREMENT_TAB_STATUSES, isWorkforcePageQuery, requisitionMay } from "../logic";
import { NativeSelect, PageHeader } from "../parts";
import {
  REQUIREMENTS_BASE,
  REQUIREMENT_TABS,
  REQUIREMENT_TAB_LABEL,
  newOpeningPath,
  prefillOf,
  requirementAddress,
  requirementPath,
  requirementTabOf,
  requirementsTabPath,
  withoutPrefill,
  type RequirementPrefill,
  type RequirementTab,
} from "../routes";
import { DecisionDialog } from "./dialogs";
import { RequirementDialog } from "./RequirementDialog";
import RequirementPage from "./RequirementPage";
import { RequirementTable, SuggestionTable } from "./RequirementTable";
import { useRequirementRights } from "./rights";

const TAB_ICON: Record<RequirementTab, ReactNode> = {
  open: <ClipboardList size={13} />,
  waiting: <Hourglass size={13} />,
  filled: <ClipboardCheck size={13} />,
  all: <Layers size={13} />,
};

const URL_DEFAULTS = { q: "", department: "", branch: "", priority: "", show: "", page: "1" };
/** The address keys each tab's own list owns: they stay with their tab when another tab is opened. */
const OWN_KEYS = {
  open: ["page"],
  waiting: ["page"],
  filled: ["page"],
  all: ["page"],
} as const;

const PAGE_SIZE = 25;

function RequirementsHome() {
  const [location, navigate] = useLocation();
  const search = useSearch();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isWorkforcePageQuery }) > 0;
  const { user } = useAuth();
  const rights = useRequirementRights();
  const asked = requirementTabOf(location);
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(params.q);
  const typed = useDebounced(query, 300);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const page = Math.max(1, Number(params.page) || 1);
  const prefill = prefillOf(search);
  const [dialog, setDialog] = useState<
    | { kind: "new"; prefill?: RequirementPrefill | null }
    | { kind: "edit"; row: RequisitionRow }
    | { kind: "decide"; row: RequisitionRow; initial: "approve" | "reject" }
    | null
  >(null);

  useEffect(() => {
    if (typed !== params.q) setParams({ q: typed, page: "1" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  const branchScoped = !!user?.branchId;
  const branches = useListBranches({ enabled: !branchScoped, queryKey: getListBranchesQueryKey() });
  const departments = useOrgDepartments();
  const deptChoices = useMemo(
    () => departmentOptions(departments.all, { branchId: params.branch ? Number(params.branch) : null }),
    [departments.all, params.branch],
  );

  const tab = asked ?? null;
  const suggested = params.show === "suggested";
  const list = useRequisitions(
    {
      status: tab ? REQUIREMENT_TAB_STATUSES[tab].join(",") : undefined,
      q: params.q,
      department: params.department ? Number(params.department) : null,
      branch: params.branch ? Number(params.branch) : null,
      priority: params.priority || undefined,
      page,
      pageSize,
    },
    !!tab,
  );
  const suggestions = useRequisitionSuggestions(!!tab);
  const salaryVisible = list.data?.salaryVisible !== false;
  const counts = list.data?.counts ?? {};
  const suggestionCount = suggestions.data?.items?.length ?? 0;

  if (!tab) return <Redirect to={`${requirementsTabPath("open")}${search ? `?${search}` : ""}`} replace />;

  const closeDialog = () => {
    setDialog(null);
    if (prefill) {
      const rest = withoutPrefill(search);
      navigate(`${location}${rest ? `?${rest}` : ""}`, { replace: true });
    }
  };
  const formOpen = rights.canEdit && (dialog?.kind === "new" || (!!prefill && dialog === null));

  const items = REQUIREMENT_TABS.map((t) => ({
    value: t,
    label: REQUIREMENT_TAB_LABEL[t],
    icon: TAB_ICON[t],
    ...(counts[t] ? { count: counts[t] } : {}),
  }));

  // the server's own prefill when it sends one (a resignation's also carries its last working day)
  const raiseFrom = (s: RequisitionSuggestion) =>
    setDialog({
      kind: "new",
      prefill: s.prefill
        ? { ...s.prefill }
        : {
            departmentId: s.departmentId,
            designationId: s.designationId,
            branchId: s.branchId,
            employmentType: s.employmentType,
            count: s.count,
            reason: s.kind === "resignation" ? "replacement" : "new_position",
            replacementForId: s.resignation?.id ?? null,
          },
    });

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="requirements-page">
        <PageHeader
          icon={<ClipboardList size={22} className="text-[#006496]" aria-hidden />}
          title="Hiring Requirements"
          description="Departments ask for people here. HR approves (and the MD when Settings ask for it); an approved requirement becomes a job opening."
        >
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs"
            onClick={() => queryClient.invalidateQueries({ predicate: isWorkforcePageQuery })}
            disabled={fetching}
          >
            <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
          </Button>
          {rights.canEdit && (
            <Button
              size="sm"
              className="gap-1.5 bg-[#006496] text-xs text-white hover:bg-[#004f78]"
              onClick={() => setDialog({ kind: "new" })}
              data-testid="new-requirement"
            >
              <Plus size={13} /> New requirement
            </Button>
          )}
        </PageHeader>

        <SubtabBar base={REQUIREMENTS_BASE} items={items} value={tab} testId="requirement-tabs" ownKeys={OWN_KEYS} />

        <Card>
          <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
            <NativeSelect
              value={params.show}
              onChange={(v) => setParams({ show: v, page: "1" })}
              label="Show"
              className="w-full sm:w-48"
              testId="requirements-show"
            >
              <option value="">Requirements</option>
              <option value="suggested">Suggested{suggestionCount ? ` (${suggestionCount})` : ""}</option>
            </NativeSelect>
            {!suggested && (
              <>
                <div className="relative min-w-[12rem] flex-1">
                  <Search
                    size={15}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                  />
                  <Input
                    className="h-9 rounded-xl pl-9"
                    placeholder="Search by number, designation or department"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label="Search requirements"
                    data-testid="requirements-search"
                  />
                </div>
                <NativeSelect
                  value={params.department}
                  onChange={(v) => setParams({ department: v, page: "1" })}
                  label="Department"
                  className="w-full sm:w-44"
                  testId="requirements-department"
                >
                  <option value="">All departments</option>
                  {deptChoices.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label} ({d.group})
                    </option>
                  ))}
                </NativeSelect>
                {!branchScoped && (
                  <NativeSelect
                    value={params.branch}
                    onChange={(v) => setParams({ branch: v, department: "", page: "1" })}
                    label="Working unit"
                    className="w-full sm:w-36"
                    testId="requirements-branch"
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
                  value={params.priority}
                  onChange={(v) => setParams({ priority: v, page: "1" })}
                  label="Priority"
                  className="w-full sm:w-36"
                  testId="requirements-priority"
                >
                  <option value="">Any priority</option>
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABEL[p]}
                    </option>
                  ))}
                </NativeSelect>
              </>
            )}
          </CardContent>
        </Card>

        {suggested ? (
          <SuggestionTable
            items={suggestions.data?.items ?? []}
            loading={suggestions.isLoading}
            error={
              suggestions.isError ? workforceErrorText(suggestions.error, "The suggestions could not be loaded.") : null
            }
            actions={(s) =>
              rights.canEdit ? (
                <RowActions>
                  <RowAction
                    label="Raise requirement"
                    icon={<FilePlus2 size={15} />}
                    color="emerald"
                    onClick={() => raiseFrom(s)}
                    testId={`raise-${s.key}`}
                    aria={`Raise a requirement: ${s.title}`}
                  />
                </RowActions>
              ) : null
            }
          />
        ) : (
          <RequirementTable
            rows={list.data?.items ?? []}
            loading={list.isLoading}
            error={list.isError ? workforceErrorText(list.error, "The requirements could not be loaded.") : null}
            total={list.data?.total ?? 0}
            page={page}
            pageSize={pageSize}
            onPage={(p) => setParams({ page: String(p) })}
            onPageSize={(s) => {
              setPageSize(s);
              setParams({ page: "1" });
            }}
            onOpen={(row) => navigate(requirementPath(row.id))}
            emptyHint={
              tab === "waiting"
                ? "Nothing is waiting for a decision."
                : "Raise one with New requirement, or pick one from Show: Suggested."
            }
            actions={(row) => (
              <RowActions>
                <RowAction
                  label="Open"
                  icon={<Eye size={15} />}
                  color="blue"
                  onClick={() => navigate(requirementPath(row.id))}
                  testId={`req-open-${row.id}`}
                  aria={`Open ${row.ref}`}
                />
                {rights.canEdit && requisitionMay(row, "edit") && (
                  <RowAction
                    label="Edit"
                    icon={<Pencil size={15} />}
                    color="blue"
                    onClick={() => setDialog({ kind: "edit", row })}
                    testId={`req-edit-${row.id}`}
                    aria={`Edit ${row.ref}`}
                  />
                )}
                {rights.canDecide && requisitionMay(row, "decide") && (
                  <>
                    <RowAction
                      label="Approve"
                      icon={<CheckCircle2 size={15} />}
                      color="emerald"
                      onClick={() => setDialog({ kind: "decide", row, initial: "approve" })}
                      testId={`req-approve-${row.id}`}
                      aria={`Approve ${row.ref}`}
                    />
                    <RowAction
                      label="Reject"
                      icon={<XCircle size={15} />}
                      color="red"
                      onClick={() => setDialog({ kind: "decide", row, initial: "reject" })}
                      testId={`req-reject-${row.id}`}
                      aria={`Reject ${row.ref}`}
                    />
                  </>
                )}
                {rights.canOpenings && requisitionMay(row, "createOpening") && (
                  <RowAction
                    label="Create job opening"
                    icon={<Megaphone size={15} />}
                    color="violet"
                    onClick={() => navigate(newOpeningPath(row.id))}
                    testId={`req-opening-${row.id}`}
                    aria={`Create a job opening for ${row.ref}`}
                  />
                )}
              </RowActions>
            )}
          />
        )}
      </div>

      {formOpen && (
        <RequirementDialog
          onClose={closeDialog}
          prefill={dialog?.kind === "new" ? (dialog.prefill ?? prefill) : prefill}
          salaryVisible={salaryVisible}
        />
      )}
      {dialog?.kind === "edit" && (
        <RequirementDialog onClose={closeDialog} existing={dialog.row} salaryVisible={salaryVisible} />
      )}
      {dialog?.kind === "decide" && (
        <DecisionDialog
          row={dialog.row}
          initial={dialog.initial}
          requireMd={list.data?.requireMd}
          onClose={closeDialog}
        />
      )}
    </HrLayout>
  );
}

/**
 * Recruitment -> Hiring Requirements (/hr/recruitment/requirements, Phase 4): ONE row of tabs (Open | Waiting approval |
 * Filled | All), each its own address; "Show: Suggested" lists the departments short of people and the resignations
 * without a replacement. A requirement's own page is /requirements/<id>/<tab>.
 */
export default function HiringRequirements() {
  const [location] = useLocation();
  const search = useSearch();
  const record = requirementAddress(location);
  if (record) {
    if (!record.tab) return <Redirect to={`${requirementPath(record.id)}${search ? `?${search}` : ""}`} replace />;
    return <RequirementPage key={record.id} id={record.id} tab={record.tab} />;
  }
  return <RequirementsHome />;
}
