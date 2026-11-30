import { useMemo, useState, type ComponentType } from "react";
import { useLocation } from "wouter";
import {
  AlertTriangle,
  Archive,
  BellRing,
  CalendarClock,
  Car,
  CheckCircle2,
  ChevronRight,
  FileWarning,
  IdCard,
  Route,
  Search,
  UserRoundCheck,
  Wrench,
  X,
} from "lucide-react";
import { EmptyNote, KpiTile, SectionCard, SkeletonKpis } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useDebounced } from "@/hooks/use-debounced";
import {
  useVehicleDashboard,
  useVehicleLookups,
  vehicleErrorText,
  type DashboardCounts,
  type VehicleAlert,
  type VehicleCard as Card,
  type VehicleCardStatus,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { StatusDonut, WeekUsage } from "../dashboard/Charts";
import { TodayTimeline } from "../dashboard/TodayTimeline";
import { VehicleCard } from "../dashboard/VehicleCard";
import { BookTripDialog, ReturnTripDialog, type TripTarget } from "../dialogs/TripDialogs";
import { ServiceCreateDialog } from "../dialogs/ServiceDialogs";
import {
  CARD_STATUS_META,
  alertGroupLabel,
  filterCards,
  formatDate,
  sortAlerts,
  sortCards,
  todayIso,
  type CardFilters,
} from "../logic";
import { AlertChip, LoadProblem, NativeSelect, PlateChip } from "../parts";
import { useVehiclePaths } from "../shell";

type IconType = ComponentType<{ size?: number; className?: string }>;

/** The figures across the top, in the owner's colours; each (but "Booked today") filters the cards. */
const TILES: {
  key: keyof DashboardCounts;
  label: string;
  icon: IconType;
  tone: string;
  status: VehicleCardStatus | "" | null;
  sub: string;
}[] = [
  {
    key: "total",
    label: "All vehicles",
    icon: Car,
    tone: "bg-slate-100 text-slate-800",
    status: "",
    sub: "In the fleet",
  },
  {
    key: "available",
    label: "Available",
    icon: CheckCircle2,
    tone: CARD_STATUS_META.available.tile,
    status: "available",
    sub: "Free to book now",
  },
  {
    key: "inUse",
    label: "In use",
    icon: Route,
    tone: CARD_STATUS_META.in_use.tile,
    status: "in_use",
    sub: "Out now, overdue included",
  },
  {
    key: "permanent",
    label: "Permanently assigned",
    icon: UserRoundCheck,
    tone: CARD_STATUS_META.permanent.tile,
    status: "permanent",
    sub: "With one holder",
  },
  {
    key: "temporaryToday",
    label: "Booked today",
    icon: CalendarClock,
    tone: "bg-sky-50 text-sky-800",
    status: null,
    sub: "Trips out or due out today",
  },
  {
    key: "service",
    label: "Service / maintenance",
    icon: Wrench,
    tone: CARD_STATUS_META.service.tile,
    status: "service",
    sub: "In the workshop",
  },
  {
    key: "overdue",
    label: "Overdue returns",
    icon: AlertTriangle,
    tone: CARD_STATUS_META.overdue.tile,
    status: "overdue",
    sub: "Past the expected return",
  },
  {
    key: "retired",
    label: "Inactive / retired",
    icon: Archive,
    tone: CARD_STATUS_META.retired.tile,
    status: "retired",
    sub: "Out of use",
  },
];

const URL_DEFAULTS = { q: "", category: "", status: "", branch: "", date: "" };

const ALERT_ICON: Record<string, IconType> = { documents: FileWarning, licences: IdCard, service: Wrench };

/** Documents and licences about to expire, and services that are due. */
function AlertsPanel({
  alerts,
  loading,
  onOpen,
}: {
  alerts: VehicleAlert[];
  loading: boolean;
  onOpen: (a: VehicleAlert) => void;
}) {
  const list = sortAlerts(alerts);
  return (
    <SectionCard
      title="Alerts"
      description="Documents, driver licences and services coming due"
      icon={BellRing}
      testId="vehicle-alerts"
      className="min-w-0"
    >
      {loading ? (
        <Skeleton className="h-32 w-full rounded-xl" />
      ) : list.length === 0 ? (
        <EmptyNote icon={BellRing} title="Nothing is coming due" className="py-8" />
      ) : (
        <ul className="-mx-1 max-h-80 divide-y divide-slate-100 overflow-y-auto">
          {list.map((a, i) => {
            const Icon = ALERT_ICON[a.group ?? ""] ?? FileWarning;
            return (
              <li key={`${a.kind}-${a.vehicleId ?? a.driverId}-${i}`}>
                <button
                  type="button"
                  onClick={() => onOpen(a)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-1 py-2 text-left transition-colors hover:bg-slate-50"
                  data-testid={`alert-${i}`}
                >
                  <span className="rounded-lg bg-amber-50 p-1.5 text-amber-700">
                    <Icon size={13} aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      {a.registrationNo ? (
                        <PlateChip regNo={a.registrationNo} size="sm" />
                      ) : (
                        <span className="truncate text-xs font-semibold text-slate-900">
                          {a.driverName ?? "Driver"}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                      {alertGroupLabel(a)}
                      {a.dueDate ? ` · ${formatDate(a.dueDate)}` : ""}
                    </span>
                  </span>
                  <AlertChip alert={a} />
                  <ChevronRight size={14} className="shrink-0 text-slate-400" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

type Dialog =
  { kind: "book"; card: Card } | { kind: "return"; trip: TripTarget } | { kind: "service"; card: Card } | null;

/**
 * Company Vehicle -> Dashboard: the figures (each filters the cards), the filters, every vehicle as a card in its
 * colour with its quick actions, the status donut and the week's usage, the alerts, and the day's timeline.
 */
export default function DashboardTab({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const { profilePath, tabPath: vehicleTabPath } = useVehiclePaths();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(url.q);
  const q = useDebounced(query, 200);
  const date = url.date || todayIso();
  const dashboard = useVehicleDashboard(url.date || null);
  const lookups = useVehicleLookups();
  const [dialog, setDialog] = useState<Dialog>(null);

  const data = dashboard.data;
  const filters: CardFilters = { q, categoryId: url.category, status: url.status, branchId: url.branch };
  const cards = useMemo(
    () => sortCards(filterCards(data?.vehicles ?? [], filters)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data?.vehicles, q, url.category, url.status, url.branch],
  );
  const narrowed = !!(q.trim() || url.category || url.status || url.branch);
  const loading = dashboard.isLoading;

  const openCard = (c: Card) => navigate(profilePath(c.id));
  const pickStatus = (status: string) => setUrl({ status: url.status === status ? "" : status });

  if (dashboard.isError && !data)
    return (
      <LoadProblem
        text={vehicleErrorText(dashboard.error, "The dashboard could not be loaded.")}
        testId="dashboard-error"
      />
    );

  return (
    <div className="space-y-5" data-testid="vehicle-dashboard">
      {loading && !data ? (
        <SkeletonKpis count={8} className="xl:grid-cols-4 2xl:grid-cols-8" />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8">
          {TILES.map((t) => (
            <KpiTile
              key={t.key}
              label={t.label}
              value={data?.counts[t.key] ?? 0}
              sub={t.sub}
              icon={t.icon}
              tone={t.tone}
              active={t.status !== null && t.status !== "" && url.status === t.status}
              onClick={
                t.status === null
                  ? () =>
                      document.getElementById("today-timeline")?.scrollIntoView({ behavior: "smooth", block: "start" })
                  : () => (t.status === "" ? setUrl({ status: "" }) : pickStatus(t.status as string))
              }
              testId={`tile-${t.key}`}
            />
          ))}
        </div>
      )}

      <section
        className="clay-card min-w-0 rounded-2xl border border-slate-100 bg-white px-4 py-3"
        aria-label="Filters"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
              aria-hidden
            />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setUrl({ q: e.target.value });
              }}
              placeholder="Number, name, employee or driver"
              aria-label="Search the vehicles"
              className="h-9 rounded-xl pl-8 text-sm"
              data-testid="dash-search"
            />
          </div>
          <NativeSelect
            value={url.category}
            onChange={(v) => setUrl({ category: v })}
            label="Category"
            className="flex-1 basis-36 sm:flex-none sm:basis-auto"
            testId="dash-category"
          >
            <option value="">All categories</option>
            {(lookups.data?.categories ?? []).map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={url.status}
            onChange={(v) => setUrl({ status: v })}
            label="Status"
            className="flex-1 basis-36 sm:flex-none sm:basis-auto"
            testId="dash-status"
          >
            <option value="">All statuses</option>
            {(["available", "in_use", "permanent", "service", "overdue"] as const).map((s) => (
              <option key={s} value={s}>
                {CARD_STATUS_META[s].label}
              </option>
            ))}
            <option value="retired">Inactive / retired</option>
          </NativeSelect>
          {!lookups.data?.unitScoped && (
            <NativeSelect
              value={url.branch}
              onChange={(v) => setUrl({ branch: v })}
              label="Branch"
              className="flex-1 basis-36 sm:flex-none sm:basis-auto"
              testId="dash-branch"
            >
              <option value="">All branches</option>
              {(lookups.data?.branches ?? []).map((b) => (
                <option key={b.id} value={String(b.id)}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          )}
          <label className="flex flex-1 basis-40 items-center gap-1.5 text-xs font-semibold text-slate-600 sm:flex-none sm:basis-auto">
            Day
            <Input
              type="date"
              value={date}
              onChange={(e) => setUrl({ date: e.target.value === todayIso() ? "" : e.target.value })}
              className="h-9 w-full rounded-xl text-sm sm:w-40"
              aria-label="Day shown"
              data-testid="dash-date"
            />
          </label>
          {narrowed && (
            <Button
              variant="ghost"
              size="sm"
              className="h-9 gap-1 text-xs"
              onClick={() => {
                setQuery("");
                setUrl({ q: "", category: "", status: "", branch: "" });
              }}
              data-testid="dash-clear"
            >
              <X size={13} /> Clear
            </Button>
          )}
          <span className="ml-auto text-xs text-slate-500" data-testid="dash-count">
            {loading ? "Loading" : `${cards.length} of ${data?.vehicles.length ?? 0} vehicles`}
          </span>
        </div>
      </section>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_20rem] min-[1680px]:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0">
          {loading && !data ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-72 rounded-2xl" />
              ))}
            </div>
          ) : cards.length === 0 ? (
            <EmptyNote
              icon={Car}
              title={narrowed ? "No vehicle matches these filters" : "No vehicles yet"}
              hint={narrowed ? "Clear a filter to see more." : "Add the company's vehicles on the Vehicles tab."}
              action={
                !narrowed && canEdit ? (
                  <Button size="sm" variant="outline" onClick={() => navigate(`${vehicleTabPath("fleet")}?new=1`)}>
                    Add a vehicle
                  </Button>
                ) : undefined
              }
              testId="dash-empty"
            />
          ) : (
            <div
              className={cn(
                "grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3 min-[1800px]:grid-cols-4",
                dashboard.isFetching && !loading && "opacity-90",
              )}
              data-testid="vehicle-cards"
            >
              {cards.map((c) => (
                <VehicleCard
                  key={c.id}
                  card={c}
                  settings={lookups.data?.rules}
                  canEdit={canEdit}
                  onAssign={(card) => setDialog({ kind: "book", card })}
                  onReturn={(card) =>
                    card.currentTrip &&
                    setDialog({
                      kind: "return",
                      trip: {
                        ...card.currentTrip,
                        vehicle: {
                          id: card.id,
                          registrationNo: card.registrationNo,
                          name: card.name,
                          category: card.category,
                        },
                      },
                    })
                  }
                  onService={(card) => setDialog({ kind: "service", card })}
                  onOpen={openCard}
                />
              ))}
            </div>
          )}
        </div>

        <aside className="grid min-w-0 content-start gap-5 md:grid-cols-2 xl:grid-cols-1">
          <StatusDonut
            slices={data?.charts.byStatus ?? []}
            loading={loading}
            active={url.status}
            onPick={(s) => pickStatus(s === "inactive" ? "retired" : s)}
          />
          <WeekUsage days={data?.charts.tripsPerDay ?? []} loading={loading} />
          <div className="md:col-span-2 xl:col-span-1">
            <AlertsPanel
              alerts={data?.alerts ?? []}
              loading={loading}
              onOpen={(a) =>
                a.vehicleId
                  ? navigate(profilePath(a.vehicleId))
                  : navigate(vehicleTabPath(a.driverId ? "drivers" : "service"))
              }
            />
          </div>
        </aside>
      </div>

      <TodayTimeline
        rows={data?.today ?? []}
        cards={data?.vehicles ?? []}
        date={date}
        loading={loading}
        onOpen={(id) => navigate(profilePath(id))}
      />

      <BookTripDialog
        open={dialog?.kind === "book"}
        onClose={() => setDialog(null)}
        vehicle={
          dialog?.kind === "book"
            ? {
                id: dialog.card.id,
                registrationNo: dialog.card.registrationNo,
                name: dialog.card.name,
                category: dialog.card.category,
              }
            : null
        }
      />
      <ReturnTripDialog
        open={dialog?.kind === "return"}
        onClose={() => setDialog(null)}
        trip={dialog?.kind === "return" ? dialog.trip : null}
      />
      <ServiceCreateDialog
        open={dialog?.kind === "service"}
        onClose={() => setDialog(null)}
        vehicle={
          dialog?.kind === "service"
            ? {
                id: dialog.card.id,
                registrationNo: dialog.card.registrationNo,
                name: dialog.card.name,
                category: dialog.card.category,
              }
            : null
        }
      />
    </div>
  );
}
