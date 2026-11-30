import { useState, type ReactNode } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  CalendarPlus,
  Car,
  IdCard,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Route,
  Settings2,
  Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { isVehicleQuery, useVehicleDashboard } from "@/lib/api-client/custom-hooks";
import { ViewOnlyTabNote, useViewOnlyLock } from "@/lib/tab-access";
import { BookTripDialog } from "./dialogs/TripDialogs";
import { VehicleDialog } from "./dialogs/VehicleDialogs";
import { PRIMARY } from "./parts";
import VehicleProfile from "./profile/VehicleProfile";
import { VEHICLES_TITLE, VEHICLE_TABS, VEHICLE_TAB_LABEL, type VehicleTab } from "./routes";
import { useVehicleShell, useVehiclePaths } from "./shell";
import AssignmentsTab from "./tabs/AssignmentsTab";
import DashboardTab from "./tabs/DashboardTab";
import DriversTab from "./tabs/DriversTab";
import FleetTab from "./tabs/FleetTab";
import ReportsTab from "./tabs/ReportsTab";
import ServiceTab from "./tabs/ServiceTab";
import SettingsTab from "./tabs/SettingsTab";

const TAB_ICON: Record<VehicleTab, ReactNode> = {
  dashboard: <LayoutDashboard size={13} />,
  fleet: <Car size={13} />,
  assignments: <Route size={13} />,
  service: <Wrench size={13} />,
  drivers: <IdCard size={13} />,
  reports: <BarChart3 size={13} />,
  settings: <Settings2 size={13} />,
};

/** The address keys each tab's own filters use: they stay with their tab when another tab is opened. */
const OWN_KEYS = {
  dashboard: ["q", "category", "status", "branch", "date"],
  fleet: ["q", "category", "status", "branch", "new"],
  assignments: ["view", "status", "vehicle", "employee", "from", "to", "q", "holder"],
  service: ["show", "vehicle"],
  drivers: ["q", "show"],
  reports: ["report", "at", "from", "to", "category", "status", "employee", "type", "service", "branch", "group"],
  settings: ["section"],
} as const;

/**
 * Company Vehicle (/hr/vehicles, owner brief 2026-11-28): which company vehicles are free, which are out and with whom,
 * until when, and whether for a trip or for good. ONE row of tabs, each its own address: Dashboard | Vehicles |
 * Assignments | Service & maintenance | Drivers | Reports | Settings. A tab the role may not see is left out (its key under
 * `vehicles` follows the page until set); a tab it may only view is locked.
 */
function VehiclesHome() {
  const [location] = useLocation();
  const search = useSearch();
  const { levelOf, pageViewOnly, Layout } = useVehicleShell();
  const { base, tabPath, tabOf } = useVehiclePaths();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isVehicleQuery }) > 0;
  const visible = VEHICLE_TABS.filter((t) => levelOf(t) !== "hidden");
  const asked = tabOf(location);
  const tab = asked && visible.includes(asked) ? asked : null;
  const tabLevel = tab ? levelOf(tab) : "hidden";
  const tabViewOnly = !pageViewOnly && tabLevel === "view";
  useViewOnlyLock(tabViewOnly, tab);
  const editOf = (t: VehicleTab) => !pageViewOnly && levelOf(t) === "edit";
  const canEdit = !pageViewOnly && tabLevel === "edit";
  const dashboard = useVehicleDashboard(null, visible.includes("dashboard"));
  const counts = dashboard.data?.counts;
  const [booking, setBooking] = useState(false);
  const [adding, setAdding] = useState(false);

  if (visible.length === 0) {
    return (
      <Layout>
        <p
          className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
          data-testid="vehicles-nothing-open"
        >
          Nothing on this page is open to your role.
        </p>
      </Layout>
    );
  }
  if (!tab) {
    // the bare address, an unknown tab or a hidden one: the first tab the role may open (the query goes along)
    return <Redirect to={`${tabPath(visible[0])}${search && asked ? `?${search}` : ""}`} replace />;
  }

  const items = visible.map((t) => ({
    value: t,
    label: VEHICLE_TAB_LABEL[t],
    icon: TAB_ICON[t],
    ...(t === "assignments" && counts?.overdue ? { count: counts.overdue } : {}),
    ...(t === "service" && counts?.service ? { count: counts.service } : {}),
  }));

  return (
    <Layout>
      <div className="space-y-5" data-testid="vehicles-page">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
              <Car size={22} className="text-[#006496]" aria-hidden /> {VEHICLES_TITLE}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              See at a glance which vehicles are free, who has the others and until when, and keep their papers and
              service on time.
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => queryClient.invalidateQueries({ predicate: isVehicleQuery })}
              disabled={fetching}
              data-testid="vehicles-refresh"
            >
              <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
            </Button>
            {editOf("fleet") && tab !== "fleet" && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs"
                onClick={() => setAdding(true)}
                data-testid="header-add-vehicle"
              >
                <Plus size={13} /> Add vehicle
              </Button>
            )}
            {editOf("assignments") && (
              <Button
                size="sm"
                className={`${PRIMARY} text-xs`}
                onClick={() => setBooking(true)}
                data-testid="header-book"
              >
                <CalendarPlus size={13} /> Book a vehicle
              </Button>
            )}
          </div>
        </div>

        <SubtabBar base={base} items={items} value={tab} testId="vehicles-tabs" ownKeys={OWN_KEYS} />

        <ViewOnlyTabNote show={tabViewOnly} />

        {tab === "dashboard" && <DashboardTab canEdit={editOf("assignments") && canEdit} />}
        {tab === "fleet" && <FleetTab canEdit={canEdit} />}
        {tab === "assignments" && <AssignmentsTab canEdit={canEdit} />}
        {tab === "service" && <ServiceTab canEdit={canEdit} />}
        {tab === "drivers" && <DriversTab canEdit={canEdit} />}
        {tab === "reports" && <ReportsTab />}
        {tab === "settings" && <SettingsTab canEdit={canEdit} />}
      </div>
      <BookTripDialog open={booking} onClose={() => setBooking(false)} />
      <VehicleDialog open={adding} onClose={() => setAdding(false)} />
    </Layout>
  );
}

/**
 * Every address of the module (under /hr/vehicles, or /vehicle-portal in the vehicle portal): a vehicle's profile
 * (/fleet/<id>/<tab>) or the module's tabs. A profile address without a tab opens the Overview. The shell (./shell)
 * says where it runs, who may see which tab and which frame goes round it.
 */
export default function CompanyVehicles() {
  const [location] = useLocation();
  const search = useSearch();
  const { levelOf, pageViewOnly } = useVehicleShell();
  const { base, profileAddress, profilePath } = useVehiclePaths();
  const profile = profileAddress(location);
  if (profile) {
    if (levelOf("fleet") === "hidden") return <Redirect to={base} replace />;
    if (!profile.tab) return <Redirect to={`${profilePath(profile.id)}${search ? `?${search}` : ""}`} replace />;
    const canEdit = !pageViewOnly && levelOf("fleet") === "edit";
    return <VehicleProfile key={profile.id} id={profile.id} tab={profile.tab} canEdit={canEdit} />;
  }
  return <VehiclesHome />;
}
