import { useMemo, useState } from "react";
import { useLocation } from "wouter";
import { Building2, Handshake, Plus } from "lucide-react";
import { RefreshButton } from "@/components/PageRefreshBar";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useDebounced } from "@/hooks/use-debounced";
import { useToast } from "@/hooks/use-toast";
import {
  downloadContractPresenceExcel,
  useContractDevices,
  useContractLookups,
  useContractPresence,
  useContractSummary,
  useContractWorker,
  useContractWorkers,
  useContractors,
  type ContractRef,
  type ContractWorker,
  type Contractor,
} from "@/lib/api-client/custom-hooks";
import { downloadBlob } from "@/lib/exportUtils";
import { moduleForPath } from "@/lib/permission-modules";
import { ViewOnlyTabNote, pickVisible, useLevel, useViewOnlyLock, visibleItems } from "@/lib/tab-access";
import { ContractorStatusDialog, EnrolDialog, LeaveDialog, RejoinDialog } from "./ActionDialogs";
import { ContractorDialog } from "./ContractorDialog";
import { ContractorsTab } from "./ContractorsTab";
import {
  NO_PRESENCE_FILTERS,
  NO_WORKER_FILTERS,
  TABS,
  TAB_KEY,
  TAB_LABEL,
  URL_DEFAULTS,
  asTab,
  contractorOptions,
  dayOrToday,
  errorText,
  filterContractors,
  filterPresence,
  idProofOptions,
  isTab,
  presenceRequest,
  rightsFor,
  sortPresence,
  todayIst,
  unitOptions,
  workerFiltersActive,
  workerRequest,
  type ContractorStatusFilter,
  type PresenceFilters,
  type Tab,
  type WorkerFilters,
} from "./logic";
import { OverviewTab, type OverviewJump } from "./OverviewTab";
import { PresenceTab } from "./PresenceTab";
import { WorkerDialog } from "./WorkerDialog";
import { WorkerSheet } from "./WorkerSheet";
import { WorkersTab, type WorkerActions } from "./WorkersTab";

// Employees -> Contractor Employees (owner brief 2026-12-01, /hr/Contracters-emp): contractors, their workers (NOT
// employees: no payroll, attendance engine, leave or apps), the workers' biometric enrolment, and headcount + daily
// present / absent only. One row of tabs (owner rule): Overview | Contract Employees | Contractors | Daily Presence; the
// tab and the day live in the address (?tab=presence&date=2026-12-01). Permission key employees.contract with a key per
// tab (employees.contract.overview / .workers / .contractors / .presence): a hidden tab is never shown or fetched, a
// View-only tab is locked. Backend: api/contract_workforce/ (/api/contract-workforce/...).

const SEARCH_DELAY_MS = 250;
const DEFAULT_PAGE_SIZE = 10;

export default function ContractWorkforcePage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [location] = useLocation();
  const level = useLevel();
  const today = useMemo(() => todayIst(), []);
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  // Only the tabs this role may see: a hidden tab is never shown (or fetched), also when ?tab= asks for it.
  const visibleTabs = visibleItems(TABS, (t) => TAB_KEY[t], level);
  const noTabOpen = visibleTabs.length === 0;
  const tab: Tab = pickVisible(asTab(url.tab), visibleTabs);
  const date = dayOrToday(url.date, today);
  // A tab this role may only VIEW on a page it may edit: its change buttons are locked (HrLayout locks a View-only page).
  const tabViewOnly =
    !noTabOpen && !isRouteViewOnly(user, location, moduleForPath(location)) && level(TAB_KEY[tab]) === "view";
  useViewOnlyLock(tabViewOnly, tab);
  const ownUnitId = user?.branchId ?? null;
  const showUnit = !ownUnitId;

  const [workerFilters, setWorkerFilters] = useState<WorkerFilters>(NO_WORKER_FILTERS);
  const workerSearch = useDebounced(workerFilters.search, SEARCH_DELAY_MS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [presenceFilters, setPresenceFilters] = useState<PresenceFilters>(NO_PRESENCE_FILTERS);
  const [contractorSearch, setContractorSearch] = useState("");
  const [contractorStatus, setContractorStatus] = useState<ContractorStatusFilter>("active");

  const [workerDialog, setWorkerDialog] = useState<{ worker: ContractWorker | null } | null>(null);
  const [contractorDialog, setContractorDialog] = useState<{ contractor: Contractor | null } | null>(null);
  const [enrolTarget, setEnrolTarget] = useState<{ worker: ContractWorker; mode: "enrol" | "unenrol" } | null>(null);
  const [leaving, setLeaving] = useState<ContractWorker | null>(null);
  const [rejoining, setRejoining] = useState<ContractWorker | null>(null);
  const [statusTarget, setStatusTarget] = useState<Contractor | null>(null);
  const [viewingId, setViewingId] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);

  // ── reads: each tab asks only for its own; the pickers (contractors, units, devices...) come from /lookups ──
  const open = !noTabOpen;
  const summary = useContractSummary(date, { enabled: open && tab === "overview" });
  const contractors = useContractors({ enabled: open && tab === "contractors" });
  const workerReq = workerRequest(workerFilters, workerSearch, page, pageSize);
  const workers = useContractWorkers(workerReq, { enabled: open && tab === "workers" });
  const presenceReq = presenceRequest(date, presenceFilters);
  const presence = useContractPresence(presenceReq, { enabled: open && tab === "presence" });
  const lookups = useContractLookups({ enabled: open });
  const devices = useContractDevices({ enabled: enrolTarget?.mode === "enrol" && !lookups.data?.devices.length });
  const rights = rightsFor(level);
  const one = useContractWorker(rights.openWorkers ? viewingId : null);

  const allContractors = useMemo(() => contractors.data?.rows ?? [], [contractors.data]);
  const workerRows = useMemo(() => workers.data?.rows ?? [], [workers.data]);
  const pickContractors = useMemo(
    () => (lookups.data?.contractors.length ? lookups.data.contractors : allContractors),
    [lookups.data, allContractors],
  );

  const units = useMemo(() => {
    const refs: (ContractRef | null)[] = [
      ...(summary.data?.byUnit ?? []).map((u) => (u.id ? { id: u.id, name: u.name } : null)),
      ...allContractors.flatMap((c) => c.units),
      ...workerRows.map((w) => w.unit),
    ];
    return unitOptions(lookups.data?.units, refs);
  }, [lookups.data, summary.data, allContractors, workerRows]);
  const unitNames = useMemo(() => new Map(units.map((u) => [Number(u.value), u.label])), [units]);
  const contractorFilterChoices = useMemo(
    () =>
      [...pickContractors]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => ({ value: String(c.id), label: c.status === "active" ? c.name : `${c.name} (inactive)` })),
    [pickContractors],
  );
  const workTypes = useMemo(
    () =>
      [...new Set([...(lookups.data?.workTypes ?? []), ...workerRows.map((w) => w.workType ?? "")])]
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b)),
    [lookups.data, workerRows],
  );
  const shownContractors = useMemo(
    () => filterContractors(allContractors, contractorSearch, contractorStatus),
    [allContractors, contractorSearch, contractorStatus],
  );
  const presenceRows = useMemo(
    () => sortPresence(filterPresence(presence.data?.rows ?? [], presenceFilters)),
    [presence.data, presenceFilters],
  );
  const viewing = one.data ?? workerRows.find((w) => w.id === viewingId) ?? null;
  const deviceChoices = lookups.data?.devices.length ? lookups.data.devices : (devices.data ?? []);

  // ── navigation ──
  const openTab = (t: Tab) => setUrl({ tab: t });
  const canOpen = { workers: visibleTabs.includes("workers"), presence: visibleTabs.includes("presence") };
  const setDate = (d: string) => setUrl({ date: d === today ? "" : d });
  const patchWorkerFilters = (patch: Partial<WorkerFilters>) => {
    setWorkerFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const jump = (j: OverviewJump) => {
    if (j.to === "workers") {
      setWorkerFilters({ ...NO_WORKER_FILTERS, ...(j.enrolled ? { enrolled: j.enrolled } : {}) });
      setPage(1);
      openTab("workers");
      return;
    }
    setPresenceFilters({
      ...NO_PRESENCE_FILTERS,
      ...(j.status ? { status: j.status } : {}),
      ...(j.contractorId ? { contractorId: String(j.contractorId) } : {}),
      ...(j.unitId ? { unitId: String(j.unitId) } : {}),
    });
    openTab("presence");
  };

  const workerActions: WorkerActions = {
    onView: (w) => setViewingId(w.id),
    onEdit: (w) => setWorkerDialog({ worker: w }),
    onEnrol: (w) => setEnrolTarget({ worker: w, mode: "enrol" }),
    onUnenrol: (w) => setEnrolTarget({ worker: w, mode: "unenrol" }),
    onLeave: (w) => setLeaving(w),
    onRejoin: (w) => setRejoining(w),
  };

  const exportDay = async () => {
    setExporting(true);
    try {
      const blob = await downloadContractPresenceExcel(presenceReq);
      downloadBlob(blob, `contract-presence-${date}.xlsx`);
    } catch (e) {
      toast({ title: "The Excel file was not made", description: errorText(e), variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  const addWorkerButton =
    rights.editWorkers && canOpen.workers ? (
      <Button className="gap-1.5" onClick={() => setWorkerDialog({ worker: null })} data-testid="cw-add-worker">
        <Plus size={15} /> New contract employee
      </Button>
    ) : null;
  const addContractorButton =
    rights.editContractors && visibleTabs.includes("contractors") ? (
      <Button
        variant="outline"
        className="gap-1.5"
        onClick={() => setContractorDialog({ contractor: null })}
        data-testid="cw-add-contractor"
      >
        <Building2 size={15} /> New contractor
      </Button>
    ) : null;

  return (
    <div className="space-y-5" data-testid="contract-workforce-page">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
            <Handshake size={22} className="text-teal-600" /> Contractor Employees
          </h2>
          <p className="mt-0.5 max-w-3xl text-sm text-muted-foreground">
            Contractors and their workers, enrolled on the biometric devices. Only headcount and daily present / absent:
            they are not employees, so no payroll, leave or apps.
          </p>
        </div>
        {/* phones: the buttons fill the width (two a row, as All Employees) */}
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto [&>*]:max-sm:grow">
          <RefreshButton className="h-10" />
          {addContractorButton}
          {addWorkerButton}
        </div>
      </div>

      {noTabOpen ? (
        <p
          className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
          data-testid="cw-nothing-open"
        >
          Nothing on this page is open to your role.
        </p>
      ) : (
        <div className="max-w-full overflow-x-auto" data-testid="cw-tabs">
          <PillTabs
            size="sm"
            items={visibleTabs.map((t) => ({
              value: t,
              label: <span data-testid={`cw-tab-${t}`}>{TAB_LABEL[t]}</span>,
            }))}
            value={tab}
            onChange={(v) => isTab(v) && openTab(v)}
          />
        </div>
      )}

      <ViewOnlyTabNote show={tabViewOnly} />

      {open && tab === "overview" && (
        <OverviewTab
          date={date}
          today={today}
          onDate={setDate}
          summary={summary.data}
          loading={summary.isLoading}
          failed={summary.isError && !summary.data}
          onRetry={() => void summary.refetch()}
          stale={summary.isPlaceholderData}
          canOpen={canOpen}
          onJump={jump}
        />
      )}

      {open && tab === "workers" && (
        <WorkersTab
          filters={workerFilters}
          onFilters={patchWorkerFilters}
          onClear={() => {
            setWorkerFilters(NO_WORKER_FILTERS);
            setPage(1);
          }}
          filtered={workerFiltersActive(workerFilters)}
          contractorOptions={contractorFilterChoices}
          unitOptions={units}
          showUnit={showUnit}
          rows={workerRows}
          total={workers.data?.total ?? 0}
          loading={workers.isLoading}
          failed={workers.isError && !workers.data}
          onRetry={() => void workers.refetch()}
          stale={workers.isPlaceholderData}
          page={page}
          pageSize={pageSize}
          onPage={setPage}
          onPageSize={(size) => {
            setPageSize(size);
            setPage(1);
          }}
          rights={rights}
          actions={workerActions}
          addButton={addWorkerButton}
        />
      )}

      {open && tab === "contractors" && (
        <ContractorsTab
          search={contractorSearch}
          onSearch={setContractorSearch}
          status={contractorStatus}
          onStatus={setContractorStatus}
          rows={shownContractors}
          all={allContractors}
          unitNames={unitNames}
          showUnits={showUnit}
          loading={contractors.isLoading}
          failed={contractors.isError && !contractors.data}
          onRetry={() => void contractors.refetch()}
          rights={rights}
          onEdit={(c) => setContractorDialog({ contractor: c })}
          canShowWorkers={canOpen.workers}
          onShowWorkers={(c) => {
            setWorkerFilters({ ...NO_WORKER_FILTERS, contractorId: String(c.id), status: "all" });
            setPage(1);
            openTab("workers");
          }}
          onToggleStatus={(c) => setStatusTarget(c)}
          addButton={addContractorButton}
        />
      )}

      {open && tab === "presence" && (
        <PresenceTab
          date={date}
          today={today}
          onDate={setDate}
          filters={presenceFilters}
          onFilters={(patch) => setPresenceFilters((f) => ({ ...f, ...patch }))}
          contractorOptions={contractorFilterChoices}
          unitOptions={units}
          showUnit={showUnit}
          data={presence.data}
          rows={presenceRows}
          loading={presence.isLoading}
          failed={presence.isError && !presence.data}
          onRetry={() => void presence.refetch()}
          stale={presence.isPlaceholderData}
          onOpen={rights.openWorkers ? (id) => setViewingId(id) : null}
          onExport={() => void exportDay()}
          exporting={exporting}
        />
      )}

      {workerDialog && (
        <WorkerDialog
          worker={workerDialog.worker}
          contractors={contractorOptions(pickContractors, workerDialog.worker?.contractor?.id)}
          units={units}
          needsUnit={showUnit}
          ownUnitId={ownUnitId}
          defaults={{ contractorId: workerFilters.contractorId, unitId: workerFilters.unitId }}
          workTypes={workTypes}
          idProofTypes={idProofOptions(lookups.data?.idProofTypes, workerDialog.worker?.idProofType)}
          today={today}
          onClose={() => setWorkerDialog(null)}
          onEnrolNow={(w) => {
            setWorkerDialog(null);
            setEnrolTarget({ worker: w, mode: "enrol" });
          }}
        />
      )}
      {contractorDialog && (
        <ContractorDialog
          contractor={contractorDialog.contractor}
          units={units}
          showUnits={showUnit}
          ownUnitId={ownUnitId}
          onClose={() => setContractorDialog(null)}
        />
      )}
      <EnrolDialog
        target={enrolTarget}
        devices={deviceChoices}
        devicesLoading={lookups.isLoading || devices.isLoading}
        onClose={() => setEnrolTarget(null)}
      />
      <LeaveDialog worker={leaving} today={today} onClose={() => setLeaving(null)} />
      <RejoinDialog worker={rejoining} onClose={() => setRejoining(null)} />
      <ContractorStatusDialog contractor={statusTarget} onClose={() => setStatusTarget(null)} />
      <WorkerSheet
        worker={viewingId === null || !rights.openWorkers ? null : viewing}
        today={today}
        rights={rights}
        onClose={() => setViewingId(null)}
        onEdit={(w) => {
          setViewingId(null);
          setWorkerDialog({ worker: w });
        }}
        onEnrol={(w) => setEnrolTarget({ worker: w, mode: "enrol" })}
        onUnenrol={(w) => setEnrolTarget({ worker: w, mode: "unenrol" })}
        onLeave={(w) => setLeaving(w)}
        onRejoin={(w) => setRejoining(w)}
      />
    </div>
  );
}
