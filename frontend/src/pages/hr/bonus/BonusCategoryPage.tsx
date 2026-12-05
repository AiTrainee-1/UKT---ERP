import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useSearch } from "wouter";
import {
  BadgeCheck,
  Banknote,
  CheckCircle2,
  Download,
  Gift,
  History as HistoryIcon,
  IndianRupee,
  Info,
  Percent,
  RefreshCw,
  RotateCcw,
  Search,
  UserMinus,
  Users,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { Avatar, EmptyNote, KpiTile } from "@/components/payroll/kit/parts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DataPagination } from "@/components/ui/DataPagination";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { canApprove, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { downloadAuthedFile } from "@/lib/api-client/custom-hooks";
import { Gate } from "@/lib/tab-access";
import { cn } from "@/lib/utils";
import {
  CardField,
  FIRST,
  FROM,
  HEAD,
  LAST,
  muted,
  PersonCell,
  Pill,
  RowAction,
  RowActions,
} from "../settlement/table-kit";
import {
  useBonusHistory,
  useBonusPreview,
  useBonusRegister,
  useGenerateBonus,
  useUpdateBonusRow,
  type BonusPreviewRow,
  type BonusRow,
  type BonusStatus,
} from "./api";
import {
  days,
  departmentsOf,
  EMPTY_FILTER,
  filterPreview,
  filterRegister,
  fyLabelFor,
  money,
  pageOf,
  percent,
  registerTotals,
  rowActions,
  STATUS_LABEL,
  STATUS_TONE,
  STATUSES,
  yearChoices,
  type RowAction as RowActionDef,
  type RowFilter,
} from "./logic";
import { BonusHeading, RulesStrip, SettingsLink } from "./parts";
import { bonusPageOf, PAGE_TITLE, type BonusCategory } from "./routes";

const PAGE_SIZES = [25, 50, 100];
const ACTION_ICON: Record<BonusStatus, typeof CheckCircle2> = {
  approved: CheckCircle2,
  paid: Banknote,
  calculated: RotateCcw,
};

const formatWhen = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

/**
 * /hr/bonus/staff and /hr/bonus/production (owner 2026-12-04): one category's statutory bonus register. The year's live
 * preview until it is generated (every employee of the category, eligible or not, with the reason), Generate, then the
 * register with Approve / Mark as paid (each change audited, with its history), filters, Excel export and the rules the
 * figures follow, linked to the category's own settings. The other category is never shown or touched here.
 */
export default function BonusCategoryPage() {
  const [location, navigate] = useLocation();
  const category: BonusCategory = bonusPageOf(location) === "production" ? "production" : "staff";
  return <CategoryRegister key={category} category={category} navigate={navigate} />;
}

function CategoryRegister({
  category,
  navigate,
}: {
  category: BonusCategory;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}) {
  const { toast } = useToast();
  const { token, user } = useAuth();
  const search = useSearch();
  // Setting a row Approved or Paid is an approval right of its own (Account Management -> Approvals -> "bonus_status").
  const canSetStatus = canApprove(user, "bonus_status");

  // the year: ?fy= in the address, else the category's current one (the server's, once known)
  const askedFy = new URLSearchParams(search).get("fy") ?? "";
  const [fy, setFyState] = useState(askedFy || fyLabelFor(new Date(), 4));
  const setFy = (next: string) => {
    setFyState(next);
    navigate(`${window.location.pathname}?fy=${encodeURIComponent(next)}`, { replace: true });
  };

  const register = useBonusRegister(category, fy);
  const rows = useMemo(() => register.data?.results ?? [], [register.data]);
  const hasRegister = rows.length > 0;
  const preview = useBonusPreview(category, fy, register.isSuccess && !hasRegister);
  const [adjusted, setAdjusted] = useState(!!askedFy);
  useEffect(() => {
    // the category's year may start in another month than April: open on its own current year once it is known
    if (adjusted || !register.data) return;
    setAdjusted(true);
    if (register.data.currentYear !== fy) setFyState(register.data.currentYear);
  }, [adjusted, register.data, fy]);

  const generate = useGenerateBonus(category);
  const update = useUpdateBonusRow(category);

  const [filter, setFilter] = useState<RowFilter>(EMPTY_FILTER);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
  useEffect(() => {
    setFilter(EMPTY_FILTER);
    setPage(1);
  }, [fy]);
  const setFilterKey = (key: keyof RowFilter, value: string) => {
    setFilter((f) => ({ ...f, [key]: value }));
    setPage(1);
  };

  const [confirm, setConfirm] = useState<{ row: BonusRow; action: RowActionDef } | null>(null);
  const [note, setNote] = useState("");
  const [historyOf, setHistoryOf] = useState<BonusRow | null>(null);

  const rules = register.data?.rules ?? preview.data?.rules;
  const fyMonths = preview.data?.fyMonths ?? register.data?.fyMonths;
  const years = yearChoices(register.data?.fyOptions ?? [fy], fy);
  const loading = register.isLoading || (!hasRegister && preview.isLoading);
  const previewRows = preview.data?.results ?? [];
  const deptChoices = departmentsOf(hasRegister ? rows : previewRows);
  const shownRegister = filterRegister(rows, filter);
  const shownPreview = filterPreview(previewRows, filter);
  const paged = hasRegister ? pageOf(shownRegister, page, pageSize) : pageOf(shownPreview, page, pageSize);
  const totals = registerTotals(rows);
  const title = PAGE_TITLE[category];

  const handleGenerate = async () => {
    try {
      const result = await generate.mutateAsync(fy);
      toast({
        title: `Generated the ${title.toLowerCase()} for ${result.generated} employee(s)`,
        description:
          `Financial year ${fy}.` + (result.keptPaid ? ` ${result.keptPaid} paid row(s) were kept as they were.` : ""),
      });
    } catch (err) {
      toast({ title: (err as Error)?.message ?? "Failed to generate the bonus", variant: "destructive" });
    }
  };

  const handleStatus = async () => {
    if (!confirm) return;
    const { row, action } = confirm;
    try {
      await update.mutateAsync({ id: row.id, data: { status: action.to, note: note.trim() || undefined } });
      toast({ title: `${row.employeeName}: ${STATUS_LABEL[action.to]}` });
      setConfirm(null);
      setNote("");
    } catch (err) {
      toast({ title: (err as Error)?.message ?? "Failed to update", variant: "destructive" });
    }
  };

  const handleExport = async () => {
    try {
      await downloadAuthedFile(
        `/api/bonus/${category}/export?financialYear=${encodeURIComponent(fy)}`,
        `${category}-bonus-register-${fy}.xlsx`,
        () => token,
      );
    } catch (err) {
      toast({ title: (err as Error)?.message ?? "Export failed", variant: "destructive" });
    }
  };

  const actionsOf = (b: BonusRow) => (
    <RowActions>
      {canSetStatus &&
        rowActions(b.status).map((a) => {
          const Icon = ACTION_ICON[a.to];
          return (
            <RowAction
              key={a.to}
              label={a.label}
              icon={<Icon size={15} />}
              color={a.color}
              onClick={() => {
                setNote("");
                setConfirm({ row: b, action: a });
              }}
              aria={`${a.label}: ${b.employeeName}`}
              testId={`bonus-action-${a.to}-${b.id}`}
            />
          );
        })}
      <RowAction
        label="Status history"
        icon={<HistoryIcon size={15} />}
        color="blue"
        onClick={() => setHistoryOf(b)}
        aria={`Status history of ${b.employeeName}'s bonus`}
        testId={`bonus-history-${b.id}`}
      />
    </RowActions>
  );

  const leftBadge = (left: boolean) => (left ? <Pill tone="caution">Left</Pill> : undefined);

  return (
    <HrLayout>
      <div className="space-y-5" data-ui-area="payroll" data-testid={`bonus-page-${category}`}>
        <BonusHeading
          page={category}
          actions={
            <>
              <Select value={fy} onValueChange={setFy}>
                <SelectTrigger className="h-9 w-full sm:w-36" aria-label="Financial year" data-testid="bonus-fy">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {years.map((y) => (
                    <SelectItem key={y} value={y}>
                      FY {y}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <SettingsLink category={category} />
              {hasRegister && (
                <Gate k={`bonus.${category}.export`}>
                  <Button variant="outline" className="h-9" onClick={handleExport} data-testid="bonus-export">
                    <Download size={15} className="mr-2" aria-hidden /> Export
                  </Button>
                </Gate>
              )}
              <Gate k={`bonus.${category}.generate`}>
                <GenerateButton
                  fy={fy}
                  again={hasRegister}
                  pending={generate.isPending}
                  title={title}
                  onConfirm={() => void handleGenerate()}
                />
              </Gate>
            </>
          }
        >
          {category === "staff"
            ? "The statutory bonus of staff, worked out from their payslips with the staff bonus settings."
            : "The statutory bonus of production workers, worked out from their payslips with the production bonus settings."}
        </BonusHeading>

        {rules && <RulesStrip category={category} rules={rules} fyMonths={fyMonths} />}

        {!hasRegister && !loading && preview.data && (
          <div
            className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
            data-testid="bonus-preview-note"
          >
            <Info size={14} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              FY {fy} has not been generated yet: showing a <strong>live preview</strong>. Nothing is saved until you
              click Generate.
            </span>
          </div>
        )}

        {loading ? (
          <div className="space-y-3" data-testid="bonus-loading">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-20 rounded-2xl" />
              ))}
            </div>
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        ) : register.isError || (!hasRegister && preview.isError) ? (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800">
            The bonus figures could not be loaded.
            <Button
              size="sm"
              variant="outline"
              onClick={() => void (hasRegister ? register.refetch() : preview.refetch())}
            >
              Try again
            </Button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="bonus-kpis">
              {hasRegister ? (
                <>
                  <KpiTile
                    label="Employees"
                    value={totals.employees}
                    icon={Users}
                    tone="bg-blue-50 text-blue-800"
                    testId="bonus-kpi-employees"
                  />
                  <KpiTile
                    label="Total bonus"
                    value={money(totals.total)}
                    sub={`Average ${money(totals.average)}`}
                    icon={IndianRupee}
                    tone="bg-emerald-50 text-emerald-800"
                    testId="bonus-kpi-total"
                  />
                  <KpiTile
                    label="Approved"
                    value={totals.byStatus.approved.count}
                    sub={money(totals.byStatus.approved.amount)}
                    icon={BadgeCheck}
                    tone="bg-sky-50 text-sky-800"
                    testId="bonus-kpi-approved"
                  />
                  <KpiTile
                    label="Paid"
                    value={totals.byStatus.paid.count}
                    sub={money(totals.byStatus.paid.amount)}
                    icon={Banknote}
                    tone="bg-violet-50 text-violet-800"
                    testId="bonus-kpi-paid"
                  />
                </>
              ) : preview.data ? (
                <>
                  <KpiTile
                    label="Eligible employees"
                    value={preview.data.totalEligible}
                    sub={`of ${preview.data.totalEmployees}`}
                    icon={Users}
                    tone="bg-blue-50 text-blue-800"
                    testId="bonus-kpi-eligible"
                  />
                  <KpiTile
                    label="Total bonus payable"
                    value={money(preview.data.totalBonusAmount)}
                    icon={IndianRupee}
                    tone="bg-emerald-50 text-emerald-800"
                    testId="bonus-kpi-total"
                  />
                  <KpiTile
                    label="Average bonus"
                    value={money(preview.data.avgBonusAmount)}
                    icon={Percent}
                    tone="bg-violet-50 text-violet-800"
                    testId="bonus-kpi-average"
                  />
                  <KpiTile
                    label="Left during the year"
                    value={preview.data.leavers}
                    sub={preview.data.rules.includeLeavers ? "Included" : "Left out by the settings"}
                    icon={UserMinus}
                    tone="bg-amber-50 text-amber-800"
                    testId="bonus-kpi-leavers"
                  />
                </>
              ) : null}
            </div>

            <Card>
              <CardContent className="flex flex-wrap gap-3 p-3.5 sm:flex-nowrap sm:p-4">
                <div className="relative min-w-0 flex-1 max-sm:basis-full">
                  <Search
                    size={15}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                  />
                  <Input
                    className="pl-9"
                    placeholder="Search by name or code..."
                    value={filter.search}
                    onChange={(e) => setFilterKey("search", e.target.value)}
                    data-testid="bonus-search"
                  />
                </div>
                <Select value={filter.department} onValueChange={(v) => setFilterKey("department", v)}>
                  <SelectTrigger className="w-full sm:w-48" aria-label="Department" data-testid="bonus-department">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All departments</SelectItem>
                    {deptChoices.map((d) => (
                      <SelectItem key={d || "none"} value={d}>
                        {d || "No department"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={filter.state} onValueChange={(v) => setFilterKey("state", v)}>
                  <SelectTrigger
                    className="w-full sm:w-40"
                    aria-label={hasRegister ? "Status" : "Eligibility"}
                    data-testid="bonus-state"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {hasRegister ? (
                      <>
                        <SelectItem value="all">All statuses</SelectItem>
                        {STATUSES.map((s) => (
                          <SelectItem key={s} value={s}>
                            {STATUS_LABEL[s]}
                          </SelectItem>
                        ))}
                      </>
                    ) : (
                      <>
                        <SelectItem value="all">Everyone</SelectItem>
                        <SelectItem value="eligible">Eligible</SelectItem>
                        <SelectItem value="ineligible">Not eligible</SelectItem>
                      </>
                    )}
                  </SelectContent>
                </Select>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-0">
                {paged.rows.length === 0 ? (
                  <EmptyNote
                    icon={Gift}
                    title={
                      (hasRegister ? rows : previewRows).length ? "No one matches the filters" : "No employees found"
                    }
                    className="m-4"
                    testId="bonus-empty"
                  />
                ) : hasRegister ? (
                  <RegisterTable rows={paged.rows as BonusRow[]} actionsOf={actionsOf} leftBadge={leftBadge} />
                ) : (
                  <PreviewTable rows={paged.rows as BonusPreviewRow[]} leftBadge={leftBadge} />
                )}
              </CardContent>
            </Card>

            <DataPagination
              page={paged.page}
              totalPages={paged.pages}
              onPageChange={setPage}
              pageSize={pageSize}
              pageSizes={PAGE_SIZES}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
              totalItems={hasRegister ? shownRegister.length : shownPreview.length}
              className="rounded-lg border-t bg-card px-4 shadow-sm"
            />
          </>
        )}
      </div>

      <AlertDialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm ? `${confirm.action.label}: ${confirm.row.employeeName}?` : ""}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                {confirm && (
                  <p>
                    FY {confirm.row.financialYear}, bonus {money(confirm.row.bonusAmount)}:{" "}
                    {STATUS_LABEL[confirm.row.status]} -&gt; <strong>{STATUS_LABEL[confirm.action.to]}</strong>. The
                    change is recorded in the row's status history with your name.
                  </p>
                )}
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-slate-700">Note (optional)</span>
                  <Textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={500}
                    rows={2}
                    placeholder="Paid with the October salary, cheque number ..."
                    data-testid="bonus-status-note"
                  />
                </label>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Go back</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleStatus();
              }}
              disabled={update.isPending}
              data-testid="bonus-status-confirm"
            >
              {confirm?.action.label ?? "Save"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <HistoryDialog category={category} row={historyOf} onClose={() => setHistoryOf(null)} />
    </HrLayout>
  );
}

function GenerateButton({
  fy,
  again,
  pending,
  title,
  onConfirm,
}: {
  fy: string;
  again: boolean;
  pending: boolean;
  title: string;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button className="h-9" disabled={pending} onClick={() => setOpen(true)} data-testid="bonus-generate">
        <RefreshCw size={15} className={cn("mr-2", pending && "animate-spin")} aria-hidden />
        {pending ? "Generating…" : again ? "Generate again" : `Generate for FY ${fy}`}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {again ? "Generate" : "Generate the"} {title.toLowerCase()} register for FY {fy}
              {again ? " again" : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This works out and saves a bonus record for every eligible employee of this category from their payslips
              for the year, with today's settings. Running it again updates the year's records in place (they keep their
              status); a record already marked Paid is never changed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onConfirm} data-testid="bonus-generate-confirm">
              Generate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function StatusCell({ b }: { b: BonusRow }) {
  return (
    <div className="space-y-0.5">
      <Pill tone={STATUS_TONE[b.status]} testId={`bonus-status-${b.id}`}>
        {STATUS_LABEL[b.status]}
      </Pill>
      {b.statusChangedAt && (
        <p className="whitespace-nowrap text-[11px] text-muted-foreground">
          {formatWhen(b.statusChangedAt)} · {b.statusChangedBy}
        </p>
      )}
    </div>
  );
}

function EligibilityCell({ r }: { r: BonusPreviewRow }) {
  return (
    <div className="max-w-[16rem] space-y-0.5">
      <Pill tone={r.eligible ? "success" : "neutral"}>{r.eligible ? "Eligible" : "Not eligible"}</Pill>
      {(r.reason || r.notes.length > 0) && (
        <p className="text-[11px] leading-snug text-muted-foreground">{r.reason ?? r.notes.join(". ")}</p>
      )}
    </div>
  );
}

function RegisterTable({
  rows,
  actionsOf,
  leftBadge,
}: {
  rows: BonusRow[];
  actionsOf: (b: BonusRow) => ReactNode;
  leftBadge: (left: boolean) => ReactNode;
}) {
  return (
    <>
      <div className="hidden md:block">
        <Table data-testid="bonus-register-table">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={cn(FIRST, HEAD)}>Employee</TableHead>
              <TableHead className={cn(HEAD, "text-right", FROM["2xl"])}>Payslips</TableHead>
              <TableHead className={cn(HEAD, "text-right", FROM.lg)}>Days worked</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Bonus wage</TableHead>
              <TableHead className={cn(HEAD, "text-right", FROM.xl)}>Rate</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Bonus</TableHead>
              <TableHead className={HEAD}>Status</TableHead>
              <TableHead className={cn(HEAD, "text-right", LAST)}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((b) => (
              <TableRow key={b.id} data-testid={`bonus-row-${b.id}`}>
                <TableCell className={cn(FIRST, "max-w-[15rem] py-3")}>
                  <PersonCell
                    name={b.employeeName}
                    code={b.employeeCode}
                    department={b.department}
                    badge={leftBadge(b.leftDuringYear)}
                  />
                </TableCell>
                <TableCell className={cn("text-right text-sm tabular-nums", FROM["2xl"])}>
                  {b.recordsConsidered}
                </TableCell>
                <TableCell className={cn("text-right text-sm tabular-nums", FROM.lg)}>
                  {b.daysWorked === null ? muted : days(b.daysWorked)}
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">{money(b.calculationBase)}</TableCell>
                <TableCell className={cn("text-right text-sm tabular-nums", FROM.xl)}>
                  {percent(b.bonusPercentApplied)}
                </TableCell>
                <TableCell className="text-right text-sm font-semibold tabular-nums text-slate-900">
                  {money(b.bonusAmount)}
                </TableCell>
                <TableCell>
                  <StatusCell b={b} />
                </TableCell>
                <TableCell className={cn("text-right", LAST)}>{actionsOf(b)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y md:hidden" data-testid="bonus-register-cards">
        {rows.map((b) => (
          <li key={b.id} className="space-y-3 p-4" data-testid={`bonus-card-row-${b.id}`}>
            <div className="flex items-start justify-between gap-3">
              <PersonCell
                name={b.employeeName}
                code={b.employeeCode}
                department={b.department}
                badge={leftBadge(b.leftDuringYear)}
              />
              {actionsOf(b)}
            </div>
            <dl className="grid grid-cols-2 gap-3">
              <CardField label="Bonus">
                <span className="font-semibold tabular-nums">{money(b.bonusAmount)}</span>
              </CardField>
              <CardField label="Status">
                <StatusCell b={b} />
              </CardField>
              <CardField label="Bonus wage">
                <span className="tabular-nums">{money(b.calculationBase)}</span>
              </CardField>
              <CardField label="Rate · days">
                <span className="tabular-nums">
                  {percent(b.bonusPercentApplied)} · {b.daysWorked === null ? "—" : days(b.daysWorked)}
                </span>
              </CardField>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function PreviewTable({ rows, leftBadge }: { rows: BonusPreviewRow[]; leftBadge: (left: boolean) => ReactNode }) {
  return (
    <>
      <div className="hidden md:block">
        <Table data-testid="bonus-preview-table">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={cn(FIRST, HEAD)}>Employee</TableHead>
              <TableHead className={cn(HEAD, "text-right", FROM["2xl"])}>Payslips</TableHead>
              <TableHead className={cn(HEAD, "text-right", FROM.lg)}>Days worked</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Bonus wage</TableHead>
              <TableHead className={cn(HEAD, "text-right", FROM.xl)}>Rate</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Bonus</TableHead>
              <TableHead className={cn(HEAD, LAST)}>Eligibility</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow
                key={r.employeeId}
                className={r.eligible ? undefined : "text-muted-foreground"}
                data-testid={`bonus-preview-row-${r.employeeCode}`}
              >
                <TableCell className={cn(FIRST, "max-w-[15rem] py-3")}>
                  <PersonCell
                    name={r.employeeName}
                    code={r.employeeCode}
                    department={r.department}
                    badge={leftBadge(r.leftDuringYear)}
                  />
                </TableCell>
                <TableCell className={cn("text-right text-sm tabular-nums", FROM["2xl"])}>
                  {r.recordsConsidered}
                </TableCell>
                <TableCell className={cn("text-right text-sm tabular-nums", FROM.lg)}>
                  <span
                    className={r.meetsMinDays ? undefined : "font-semibold text-amber-700"}
                    title={r.meetsMinDays ? undefined : `Fewer than ${r.minDaysWorked} days`}
                  >
                    {days(r.daysWorked)}
                  </span>
                </TableCell>
                <TableCell className="text-right text-sm tabular-nums">{money(r.calculationBase)}</TableCell>
                <TableCell className={cn("text-right text-sm tabular-nums", FROM.xl)}>
                  {percent(r.bonusPercent)}
                </TableCell>
                <TableCell className="text-right text-sm font-semibold tabular-nums text-slate-900">
                  {money(r.bonusAmount)}
                </TableCell>
                <TableCell className={LAST}>
                  <EligibilityCell r={r} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y md:hidden" data-testid="bonus-preview-cards">
        {rows.map((r) => (
          <li key={r.employeeId} className="space-y-3 p-4">
            <PersonCell
              name={r.employeeName}
              code={r.employeeCode}
              department={r.department}
              badge={leftBadge(r.leftDuringYear)}
            />
            <dl className="grid grid-cols-2 gap-3">
              <CardField label="Bonus">
                <span className="font-semibold tabular-nums">{money(r.bonusAmount)}</span>
              </CardField>
              <CardField label="Eligibility">
                <EligibilityCell r={r} />
              </CardField>
              <CardField label="Bonus wage">
                <span className="tabular-nums">{money(r.calculationBase)}</span>
              </CardField>
              <CardField label="Rate · days">
                <span className="tabular-nums">
                  {percent(r.bonusPercent)} · {days(r.daysWorked)}
                </span>
              </CardField>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A row's status history: when it was generated and by whom, then every change with who, when and the note. */
function HistoryDialog({
  category,
  row,
  onClose,
}: {
  category: BonusCategory;
  row: BonusRow | null;
  onClose: () => void;
}) {
  const { data, isLoading } = useBonusHistory(category, row?.id ?? null);
  return (
    <Dialog open={!!row} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md" data-testid="bonus-history-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {row && <Avatar name={row.employeeName} size={28} />} Status history
          </DialogTitle>
          <DialogDescription>
            {row
              ? `${row.employeeName} (${row.employeeCode}), FY ${row.financialYear}, bonus ${money(row.bonusAmount)}`
              : ""}
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <Skeleton className="h-24 w-full rounded-xl" />
        ) : (
          <ol className="space-y-2" data-testid="bonus-history-list">
            <li className="rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-700">
              Generated{data?.computedBy ? ` by ${data.computedBy}` : ""}
              {data?.createdAt ? `, ${formatWhen(data.createdAt)}` : ""}
            </li>
            {(data?.results ?? []).map((c) => (
              <li key={c.id} className="rounded-lg border px-3 py-2 text-[13px]" data-testid={`bonus-history-${c.id}`}>
                <p className="font-semibold text-slate-800">
                  {STATUS_LABEL[c.fromStatus]} -&gt; {STATUS_LABEL[c.toStatus]}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {formatWhen(c.changedAt)} · {c.changedBy}
                </p>
                {c.note && <p className="mt-1 text-slate-600">{c.note}</p>}
              </li>
            ))}
            {data && data.results.length === 0 && (
              <li className="text-[13px] text-muted-foreground">No status change yet.</li>
            )}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
