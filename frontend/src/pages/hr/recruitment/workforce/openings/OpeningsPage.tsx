import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Copy,
  FilePen,
  Link2,
  Megaphone,
  PauseCircle,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Users,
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
  useOpenings,
  workforceErrorText,
  type OpeningRow,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { OPENING_TAB_STATUSES, isWorkforcePageQuery, openingStatusOf } from "../logic";
import { NativeSelect, PageHeader } from "../parts";
import {
  APPLICANTS_BASE,
  OPENINGS_BASE,
  OPENING_TABS,
  OPENING_TAB_LABEL,
  newOpeningPath,
  openingEditPath,
  openingEditorAddress,
  openingTabOf,
  openingsTabPath,
  type OpeningTab,
} from "../routes";
import { CloseOpeningDialog, useOpeningActions, useOpeningRights } from "./actions";
import OpeningEditor from "./OpeningEditor";
import { OpeningTable } from "./OpeningTable";

const TAB_ICON: Record<OpeningTab, ReactNode> = {
  published: <Megaphone size={13} />,
  drafts: <FilePen size={13} />,
  closed: <Archive size={13} />,
};

const URL_DEFAULTS = { q: "", department: "", branch: "", page: "1" };
const OWN_KEYS = { published: ["page"], drafts: ["page"], closed: ["page"] } as const;
const PAGE_SIZE = 25;

function OpeningsHome() {
  const [location, navigate] = useLocation();
  const search = useSearch();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isWorkforcePageQuery }) > 0;
  const { canEdit } = useOpeningRights();
  const actions = useOpeningActions();
  const tab = openingTabOf(location);
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(params.q);
  const typed = useDebounced(query, 300);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const page = Math.max(1, Number(params.page) || 1);
  const [closing, setClosing] = useState<OpeningRow | null>(null);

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
  const list = useOpenings(
    {
      status: tab ? OPENING_TAB_STATUSES[tab].join(",") : undefined,
      q: params.q,
      department: params.department ? Number(params.department) : null,
      branch: params.branch ? Number(params.branch) : null,
      page,
      pageSize,
    },
    !!tab,
  );

  if (!tab) return <Redirect to={`${openingsTabPath("published")}${search ? `?${search}` : ""}`} replace />;

  const counts = list.data?.counts ?? {};
  const items = OPENING_TABS.map((t) => ({
    value: t,
    label: OPENING_TAB_LABEL[t],
    icon: TAB_ICON[t],
    ...(counts[t] ? { count: counts[t] } : {}),
  }));

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="openings-page">
        <PageHeader
          icon={<Megaphone size={22} className="text-[#006496]" aria-hidden />}
          title="Job Openings"
          description="Publish openings from approved requirements (or on their own), share the careers link and follow the applicants of each."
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
          {canEdit && (
            <Button
              size="sm"
              className="gap-1.5 bg-[#006496] text-xs text-white hover:bg-[#004f78]"
              onClick={() => navigate(newOpeningPath())}
              data-testid="new-opening"
            >
              <Plus size={13} /> New opening
            </Button>
          )}
        </PageHeader>

        <SubtabBar base={OPENINGS_BASE} items={items} value={tab} testId="opening-tabs" ownKeys={OWN_KEYS} />

        {list.data?.careersEnabled === false && tab === "published" && (
          <p className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800" data-testid="careers-off">
            The public careers page is switched off in Settings, so published openings are not on it. Applicants can
            still be added here.
          </p>
        )}

        <Card>
          <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
            <div className="relative min-w-[12rem] flex-1">
              <Search
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                className="h-9 rounded-xl pl-9"
                placeholder="Search by title, number or location"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search openings"
                data-testid="openings-search"
              />
            </div>
            <NativeSelect
              value={params.department}
              onChange={(v) => setParams({ department: v, page: "1" })}
              label="Department"
              className="w-full sm:w-44"
              testId="openings-department"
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
                testId="openings-branch"
              >
                <option value="">All units</option>
                {(branches.data ?? []).map((b) => (
                  <option key={b.id} value={String(b.id)}>
                    {b.name}
                  </option>
                ))}
              </NativeSelect>
            )}
          </CardContent>
        </Card>

        <OpeningTable
          rows={list.data?.items ?? []}
          loading={list.isLoading}
          error={list.isError ? workforceErrorText(list.error, "The openings could not be loaded.") : null}
          total={list.data?.total ?? 0}
          page={page}
          pageSize={pageSize}
          onPage={(p) => setParams({ page: String(p) })}
          onPageSize={(s) => {
            setPageSize(s);
            setParams({ page: "1" });
          }}
          onOpen={(row) => navigate(openingEditPath(row.id))}
          emptyHint={
            tab === "drafts"
              ? "Start one with New opening, or from an approved hiring requirement."
              : tab === "published"
                ? "Publish a draft to show it on the careers page."
                : "Closed and filled openings land here."
          }
          actions={(row) => {
            const status = openingStatusOf(row.status);
            const busy = actions.busyId === row.id;
            return (
              <RowActions>
                <RowAction
                  label={canEdit ? "Edit" : "Open"}
                  icon={<Pencil size={15} />}
                  color="blue"
                  onClick={() => navigate(openingEditPath(row.id))}
                  testId={`opening-edit-${row.id}`}
                  aria={`Open ${row.title}`}
                />
                <RowAction
                  label="Applicants"
                  icon={<Users size={15} />}
                  color="violet"
                  onClick={() => navigate(`${APPLICANTS_BASE}/board?opening=${row.id}`)}
                  testId={`opening-applicants-${row.id}`}
                  aria={`Applicants of ${row.title}`}
                />
                {status === "published" && (
                  <RowAction
                    label="Copy careers link"
                    icon={<Link2 size={15} />}
                    color="blue"
                    onClick={() => void actions.copyLink(row)}
                    testId={`opening-copy-${row.id}`}
                    aria={`Copy the careers link of ${row.title}`}
                  />
                )}
                {canEdit && (status === "draft" || status === "paused") && (
                  <RowAction
                    label="Publish"
                    icon={<Send size={15} />}
                    color="emerald"
                    onClick={() => actions.run(row, "publish")}
                    busy={busy}
                    testId={`opening-publish-${row.id}`}
                    aria={`Publish ${row.title}`}
                  />
                )}
                {canEdit && status === "published" && (
                  <RowAction
                    label="Pause"
                    icon={<PauseCircle size={15} />}
                    color="amber"
                    onClick={() => actions.run(row, "pause")}
                    busy={busy}
                    testId={`opening-pause-${row.id}`}
                    aria={`Pause ${row.title}`}
                  />
                )}
                {canEdit && (status === "published" || status === "paused" || status === "draft") && (
                  <RowAction
                    label="Close"
                    icon={<XCircle size={15} />}
                    color="red"
                    onClick={() => setClosing(row)}
                    testId={`opening-close-${row.id}`}
                    aria={`Close ${row.title}`}
                  />
                )}
                {canEdit && (
                  <RowAction
                    label="Duplicate"
                    icon={<Copy size={15} />}
                    color="blue"
                    onClick={() => actions.run(row, "duplicate")}
                    testId={`opening-duplicate-${row.id}`}
                    aria={`Duplicate ${row.title}`}
                  />
                )}
              </RowActions>
            );
          }}
        />
      </div>
      {closing && (
        <CloseOpeningDialog
          row={closing}
          busy={actions.pending}
          onClose={() => setClosing(null)}
          onConfirm={() => {
            actions.run(closing, "close");
            setClosing(null);
          }}
        />
      )}
    </HrLayout>
  );
}

/**
 * Recruitment -> Job Openings (/hr/recruitment/openings, Phase 4): ONE row of tabs (Published | Drafts | Closed), each
 * its own address; the editor is /openings/new (?requirement=<id> starts from a hiring requirement) and /openings/<id>/edit.
 */
export default function JobOpenings() {
  const [location] = useLocation();
  const editor = openingEditorAddress(location);
  if (editor) return <OpeningEditor key={editor.id ?? "new"} id={editor.id} />;
  return <OpeningsHome />;
}
