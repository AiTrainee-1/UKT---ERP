import { Fragment, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  History,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  X,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { departmentOptions, useOrgDepartments } from "@/lib/departments";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import {
  getListBranchesQueryKey,
  useHeadcount,
  useListBranches,
  useSaveHeadcount,
  workforceErrorText,
  type HeadcountPositionInput,
  type HeadcountRow,
  type WorkforceEmploymentType,
} from "@/lib/api-client/custom-hooks";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { FIRST, FROM, LAST, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  EMPLOYMENT_TYPE_LABEL,
  gapOf,
  groupHeadcount,
  isWorkforcePageQuery,
  joinParts,
  notConfigured,
  rowKey,
  sumFigures,
  type HeadcountGroup,
} from "../logic";
import { GapPill, NativeSelect, PageHeader, Tile } from "../parts";
import { raiseRequirementPath } from "../routes";
import { AddDesignationDialog, EditPositionDialog, HistoryDialog } from "./dialogs";

const URL_DEFAULTS = { branch: "", type: "", department: "", show: "" };

/** The prefilled "Raise requirement" address for a short row (the Hiring Requirements page opens its form from it). */
export const raiseFromRow = (row: HeadcountRow): string =>
  raiseRequirementPath({
    departmentId: row.departmentId,
    designationId: row.designationId,
    branchId: row.branchId,
    employmentType: row.employmentType,
    count: row.gap > 0 ? row.gap : 1,
    reason: "new_position",
  });

const SHOW_CHOICES = [
  { value: "", label: "Every department" },
  { value: "short", label: "Short only" },
  { value: "unset", label: "Not set yet" },
];

function Figure({ value, tone }: { value: number; tone?: "amber" | "emerald" | "muted" }) {
  return (
    <span
      className={cn(
        "text-sm tabular-nums",
        tone === "amber" && "font-semibold text-amber-700",
        tone === "emerald" && "font-semibold text-emerald-700",
        tone === "muted" ? "text-slate-400" : "text-slate-700",
      )}
    >
      {value}
    </span>
  );
}

/**
 * Recruitment -> Required Roles (/hr/recruitment/required-roles, the old address): headcount planning. The figures of
 * every department (and, opened, each of its designations): sanctioned (editable), active, joining (onboarding), leaving
 * (accepted resignations), open requirements and the gap, with Short / Balanced / Over. Unit, employment type and
 * department are dropdowns; Bulk edit turns the sanctioned column into inputs; History lists every change; a short row
 * raises a hiring requirement prefilled from it.
 */
export default function HeadcountPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [location, navigate] = useLocation();
  const level = useLevel();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isWorkforcePageQuery }) > 0;
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const branchScoped = !!user?.branchId;
  const branches = useListBranches({ enabled: !branchScoped, queryKey: getListBranchesQueryKey() });
  const departments = useOrgDepartments((params.type || null) as WorkforceEmploymentType | null);
  const deptChoices = useMemo(
    () =>
      departmentOptions(departments.all, {
        category: (params.type || null) as WorkforceEmploymentType | null,
        branchId: params.branch ? Number(params.branch) : null,
      }),
    [departments.all, params.type, params.branch],
  );

  const moduleKey = moduleForPath(location) ?? "recruitment.required_roles";
  const canEdit = !isRouteViewOnly(user, location, moduleKey) && level(moduleKey) === "edit";
  const canRaise = level("recruitment.requisitions") === "edit";

  const query = useHeadcount({
    branch: params.branch ? Number(params.branch) : null,
    employmentType: (params.type || "") as WorkforceEmploymentType | "",
    department: params.department ? Number(params.department) : null,
  });
  const save = useSaveHeadcount();
  const serverEdit = query.data?.canEdit !== false;
  const editable = canEdit && serverEdit;

  const [open, setOpen] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<HeadcountRow | null>(null);
  const [adding, setAdding] = useState<HeadcountGroup | null>(null);
  const [history, setHistory] = useState(false);

  const groups = useMemo(() => groupHeadcount(query.data?.departments ?? [], query.data?.rows ?? []), [query.data]);
  const shown = groups.filter((g) =>
    params.show === "short"
      ? g.department.gap > 0 || g.designations.some((d) => d.gap > 0)
      : params.show === "unset"
        ? notConfigured(g.department)
        : true,
  );
  const totals = query.data?.totals ?? sumFigures(groups.map((g) => g.department));
  const notSet = query.data?.totals?.departmentsNotSet ?? groups.filter((g) => notConfigured(g.department)).length;
  const shortDepartments = groups.filter((g) => !notConfigured(g.department) && g.department.gap > 0);

  const allRows = groups.flatMap((g) => [g.department, ...g.designations]);
  const changed = allRows.filter((r) => {
    const d = drafts[rowKey(r)];
    return d !== undefined && d.trim() !== "" && Number(d) !== r.sanctioned;
  });
  const badDraft = Object.values(drafts).some((d) => d.trim() !== "" && !/^\d+$/.test(d.trim()));

  const toggle = (k: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const saveBulk = () => {
    if (badDraft || changed.length === 0) return;
    const positions: HeadcountPositionInput[] = changed.map((r) => ({
      departmentId: r.departmentId,
      designationId: r.designationId,
      branchId: r.branchId,
      employmentType: r.employmentType,
      sanctioned: Number(drafts[rowKey(r)]),
    }));
    save.mutate(
      { positions },
      {
        onSuccess: () => {
          toast({ title: `${positions.length} ${positions.length === 1 ? "figure" : "figures"} saved` });
          setBulk(false);
          setDrafts({});
        },
        onError: (err) =>
          toast({
            title: "Couldn't save the headcount",
            description: workforceErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );
  };

  const sanctionedCell = (row: HeadcountRow) => {
    const k = rowKey(row);
    if (bulk && editable) {
      const value = drafts[k] ?? String(row.sanctioned ?? 0);
      const bad = value.trim() !== "" && !/^\d+$/.test(value.trim());
      return (
        <Input
          type="number"
          min={0}
          value={value}
          onChange={(e) => setDrafts((prev) => ({ ...prev, [k]: e.target.value }))}
          onClick={(e) => e.stopPropagation()}
          className={cn("ml-auto h-8 w-20 rounded-lg text-right tabular-nums", bad && "border-red-400")}
          aria-label={`Sanctioned for ${row.designationTitle ?? row.departmentName}`}
          data-testid={`bulk-${k}`}
        />
      );
    }
    return notConfigured(row) ? (
      <span className="text-sm text-slate-400">—</span>
    ) : (
      <span className="text-sm font-bold tabular-nums text-slate-900">{row.sanctioned}</span>
    );
  };

  /** The gap the row would have with its typed figure (bulk edit), else the server's. */
  const liveRow = (row: HeadcountRow): HeadcountRow => {
    const d = drafts[rowKey(row)];
    if (!bulk || d === undefined || !/^\d+$/.test(d.trim())) return row;
    const sanctioned = Number(d);
    const gap = gapOf({ ...row, sanctioned });
    return {
      ...row,
      sanctioned,
      gap,
      positionId: row.positionId ?? -1,
      status: gap > 0 ? "short" : gap < 0 ? "over" : "balanced",
    };
  };

  const actions = (row: HeadcountRow, group?: HeadcountGroup) => {
    const name = row.designationTitle ?? row.departmentName;
    return (
      <RowActions>
        {editable && !bulk && (
          <RowAction
            label={notConfigured(row) ? "Set headcount" : "Edit headcount"}
            icon={<Pencil size={15} />}
            color="blue"
            onClick={() => setEditing(row)}
            testId={`edit-${rowKey(row)}`}
            aria={`Edit the headcount of ${name}`}
          />
        )}
        {editable && !bulk && group && (
          <RowAction
            label="Plan a designation"
            icon={<Plus size={15} />}
            color="violet"
            onClick={() => setAdding(group)}
            testId={`add-${rowKey(row)}`}
            aria={`Plan a designation in ${name}`}
          />
        )}
        {canRaise && row.gap > 0 && !notConfigured(row) && (
          <RowAction
            label="Raise requirement"
            icon={<FilePlus2 size={15} />}
            color="emerald"
            onClick={() => navigate(raiseFromRow(row))}
            testId={`raise-${rowKey(row)}`}
            aria={`Raise a hiring requirement for ${name}`}
          />
        )}
      </RowActions>
    );
  };

  const figureCells = (row: HeadcountRow) => (
    <>
      <TableCell className="hidden text-right sm:table-cell">
        <Figure value={row.active} />
      </TableCell>
      <TableCell className={`${FROM.lg} text-right`}>
        <Figure value={row.joining} tone={row.joining ? "emerald" : "muted"} />
      </TableCell>
      <TableCell className={`${FROM.lg} text-right`}>
        <Figure value={row.leaving} tone={row.leaving ? "amber" : "muted"} />
      </TableCell>
      <TableCell className={`${FROM.xl} text-right`}>
        <Figure value={row.open} tone={row.open ? undefined : "muted"} />
      </TableCell>
    </>
  );

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="headcount-page">
        <PageHeader
          icon={<Building2 size={22} className="text-[#006496]" aria-hidden />}
          title="Required Roles"
          description="Plan the headcount of every department and designation: who works there, who is joining or leaving, and how many are still to be hired."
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
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs"
            onClick={() => setHistory(true)}
            data-testid="headcount-history-open"
          >
            <History size={13} /> History
          </Button>
          {editable && !bulk && !!query.data && (
            <Button
              size="sm"
              className="gap-1.5 bg-[#006496] text-xs text-white hover:bg-[#004f78]"
              onClick={() => {
                setDrafts({});
                setBulk(true);
              }}
              data-testid="bulk-edit"
            >
              <ListChecks size={13} /> Bulk edit
            </Button>
          )}
        </PageHeader>

        <Card>
          <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
            {!branchScoped && (
              <NativeSelect
                value={params.branch}
                onChange={(v) => setParams({ branch: v, department: "" })}
                label="Working unit"
                className="w-full sm:w-40"
                testId="headcount-branch"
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
              value={params.type}
              onChange={(v) => setParams({ type: v, department: "" })}
              label="Employment type"
              className="w-full sm:w-40"
              testId="headcount-type"
            >
              <option value="">Staff and production</option>
              <option value="staff">Staff</option>
              <option value="production">Production</option>
            </NativeSelect>
            <NativeSelect
              value={params.department}
              onChange={(v) => setParams({ department: v })}
              label="Department"
              className="w-full sm:w-48"
              testId="headcount-department"
            >
              <option value="">All departments</option>
              {deptChoices.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                  {!params.type ? ` (${d.group})` : ""}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect
              value={params.show}
              onChange={(v) => setParams({ show: v })}
              label="Show"
              className="w-full sm:w-44"
              testId="headcount-show"
            >
              {SHOW_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
          </CardContent>
        </Card>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6" data-testid="headcount-totals">
          <Tile
            label="Sanctioned"
            value={totals.sanctioned}
            sub={notSet ? `${notSet} ${notSet === 1 ? "department" : "departments"} not set` : undefined}
            tone="blue"
            testId="total-sanctioned"
          />
          <Tile label="Active" value={totals.active} testId="total-active" />
          <Tile label="Joining" value={totals.joining} sub="In onboarding" tone="emerald" testId="total-joining" />
          <Tile
            label="Leaving"
            value={totals.leaving}
            sub="Resignations accepted"
            tone="amber"
            testId="total-leaving"
          />
          <Tile label="Open requirements" value={totals.open} tone="violet" testId="total-open" />
          <Tile
            label="Still to hire"
            value={Math.max(0, totals.gap)}
            sub={totals.gap < 0 ? `Over by ${-totals.gap}` : undefined}
            tone={totals.gap > 0 ? "red" : "emerald"}
            testId="total-gap"
          />
        </div>

        {shortDepartments.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-2xl border border-orange-200 bg-orange-50 px-4 py-3"
            data-testid="short-alert"
          >
            <AlertTriangle size={15} className="shrink-0 text-orange-600" aria-hidden />
            <span className="text-sm font-bold text-orange-800">
              {shortDepartments.length} {shortDepartments.length === 1 ? "department is" : "departments are"} short:
            </span>
            {shortDepartments.slice(0, 8).map((g) => (
              <span
                key={rowKey(g.department)}
                className="rounded-xl border border-orange-100 bg-white px-2.5 py-1 text-xs font-semibold text-orange-800"
              >
                {g.department.departmentName} · {g.department.gap}
              </span>
            ))}
            {shortDepartments.length > 8 && (
              <span className="text-xs text-orange-700">and {shortDepartments.length - 8} more</span>
            )}
          </div>
        )}

        <Card data-testid="headcount-table">
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={FIRST}>Department · designation</TableHead>
                  <TableHead className="text-right">Sanctioned</TableHead>
                  <TableHead className="hidden text-right sm:table-cell">Active</TableHead>
                  <TableHead className={`${FROM.lg} text-right`}>Joining</TableHead>
                  <TableHead className={`${FROM.lg} text-right`}>Leaving</TableHead>
                  <TableHead className={`${FROM.xl} text-right`}>Open</TableHead>
                  <TableHead>Gap</TableHead>
                  <TableHead className={`${LAST} text-right`}>Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.isLoading ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <TableRow key={i}>
                      <TableCell colSpan={8} className="px-4">
                        <Skeleton className="h-9 w-full" />
                      </TableCell>
                    </TableRow>
                  ))
                ) : query.isError ? (
                  <TableRow>
                    <TableCell colSpan={8} className="px-4 py-8">
                      <p role="alert" className="text-center text-sm text-red-700" data-testid="headcount-error">
                        {workforceErrorText(query.error, "The headcount could not be loaded.")}
                      </p>
                    </TableCell>
                  </TableRow>
                ) : shown.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={8} className="p-4">
                      <EmptyNote
                        icon={Building2}
                        title="No department matches"
                        hint="Change the unit, the employment type or the Show filter."
                        testId="headcount-empty"
                      />
                    </TableCell>
                  </TableRow>
                ) : (
                  shown.map((g) => {
                    const dept = liveRow(g.department);
                    const k = rowKey(g.department);
                    // Bulk edit shows every designation (each has a figure to type)
                    const expanded = bulk || open.has(k);
                    return (
                      <Fragment key={k}>
                        <TableRow
                          className={cn("cursor-pointer", dept.gap > 0 && !notConfigured(dept) && "bg-orange-50/40")}
                          onClick={() => toggle(k)}
                          data-testid={`dept-${k}`}
                        >
                          <TableCell className={`${FIRST} max-w-[20rem]`}>
                            <div className="flex min-w-0 items-center gap-2">
                              <button
                                type="button"
                                className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-100"
                                aria-label={expanded ? "Hide designations" : "Show designations"}
                                aria-expanded={expanded}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggle(k);
                                }}
                                data-testid={`toggle-${k}`}
                              >
                                {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                              </button>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-semibold text-slate-900">
                                  {g.department.departmentName}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                  {joinParts(
                                    g.department.branchName,
                                    EMPLOYMENT_TYPE_LABEL[g.department.employmentType],
                                    g.designations.length
                                      ? `${g.designations.length} ${g.designations.length === 1 ? "designation" : "designations"}`
                                      : null,
                                  )}
                                </p>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell className="text-right">{sanctionedCell(g.department)}</TableCell>
                          {figureCells(dept)}
                          <TableCell>
                            <GapPill row={dept} testId={`gap-${k}`} />
                          </TableCell>
                          <TableCell className={`${LAST} text-right`}>{actions(g.department, g)}</TableCell>
                        </TableRow>
                        {expanded &&
                          (g.designations.length === 0 ? (
                            <TableRow className="hover:bg-transparent">
                              <TableCell colSpan={8} className="py-2 pl-12 text-xs text-slate-500">
                                No designation planned in this department
                                {editable ? ": use Plan a designation to add one." : "."}
                              </TableCell>
                            </TableRow>
                          ) : (
                            g.designations.map((d) => {
                              const row = liveRow(d);
                              const dk = rowKey(d);
                              return (
                                <TableRow key={dk} className="bg-slate-50/60" data-testid={`desig-${dk}`}>
                                  <TableCell className={`${FIRST} max-w-[20rem] pl-12`}>
                                    <p className="truncate text-sm text-slate-800">{d.designationTitle}</p>
                                    {d.notes && (
                                      <p className="truncate text-[11px] text-muted-foreground" title={d.notes}>
                                        {d.notes}
                                      </p>
                                    )}
                                  </TableCell>
                                  <TableCell className="text-right">{sanctionedCell(d)}</TableCell>
                                  {figureCells(row)}
                                  <TableCell>
                                    <GapPill row={row} testId={`gap-${dk}`} />
                                  </TableCell>
                                  <TableCell className={`${LAST} text-right`}>{actions(d)}</TableCell>
                                </TableRow>
                              );
                            })
                          ))}
                      </Fragment>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        {bulk && (
          <div
            className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-lg"
            data-testid="bulk-bar"
          >
            <p className="text-sm text-slate-700">
              {badDraft ? (
                <span className="font-semibold text-red-600">Every figure must be a whole number of 0 or more.</span>
              ) : changed.length === 0 ? (
                "Type the new sanctioned figures in the table."
              ) : (
                <>
                  <b>{changed.length}</b> {changed.length === 1 ? "figure" : "figures"} changed
                </>
              )}
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => {
                  setBulk(false);
                  setDrafts({});
                }}
                disabled={save.isPending}
                data-testid="bulk-cancel"
              >
                <X size={13} /> Discard
              </Button>
              <Button
                size="sm"
                className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
                onClick={saveBulk}
                disabled={save.isPending || badDraft || changed.length === 0}
                data-testid="bulk-save"
              >
                {save.isPending ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Save changes
              </Button>
            </div>
          </div>
        )}
      </div>

      {editing && <EditPositionDialog row={editing} onClose={() => setEditing(null)} />}
      {adding && (
        <AddDesignationDialog
          department={adding.department}
          taken={adding.designations.map((d) => d.designationId ?? 0)}
          onClose={() => setAdding(null)}
        />
      )}
      {history && (
        <HistoryDialog
          department={params.department ? Number(params.department) : null}
          onClose={() => setHistory(false)}
        />
      )}
    </HrLayout>
  );
}
