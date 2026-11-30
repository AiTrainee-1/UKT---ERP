// The addresses of Company Vehicle (owner brief 2026-11-28). As Staff Onboarding and Geo Attendance, a tab is a PATH
// segment (each tab has an address of its own, the sidebar lists them) and the list filters stay in the query string:
//
//   /hr/vehicles/<tab>                       the module: Dashboard | Vehicles | Assignments | ... | Settings
//   /hr/vehicles/fleet/<id>/<tab>            one vehicle's profile: Overview | Assignments | Service | Activity
//
// The same pages also run in the vehicle portal (/vehicle-portal/<tab>, pages/vehicle-portal): every address helper takes
// the shell's base (the HR one by default; the pages ask ./shell for theirs).
//
// Pure (no imports), so the sidebar, the in-app links and the redirects read from one place.

export const VEHICLES_BASE = "/hr/vehicles";
export const VEHICLES_TITLE = "Company Vehicle";

export const VEHICLE_TABS = ["dashboard", "fleet", "assignments", "service", "drivers", "reports", "settings"] as const;
export type VehicleTab = (typeof VEHICLE_TABS)[number];

export const VEHICLE_TAB_LABEL: Record<VehicleTab, string> = {
  dashboard: "Dashboard",
  fleet: "Vehicles",
  assignments: "Assignments",
  service: "Service & maintenance",
  drivers: "Drivers",
  reports: "Reports",
  settings: "Settings",
};

/** The permission key of each tab (the tree's `vehicles` node and its parts); an unset part follows the page. */
export const VEHICLE_TAB_KEY: Record<VehicleTab, string> = {
  dashboard: "vehicles.dashboard",
  fleet: "vehicles.fleet",
  assignments: "vehicles.assignments",
  service: "vehicles.service",
  drivers: "vehicles.drivers",
  reports: "vehicles.reports",
  settings: "vehicles.settings",
};

/** The vehicle portal's base (its own sign-in is VEHICLE_LOGIN_PATH). */
export const VEHICLE_PORTAL_BASE = "/vehicle-portal";
export const VEHICLE_LOGIN_PATH = "/vehicle-login";

export const vehicleTabPath = (tab: VehicleTab, base: string = VEHICLES_BASE): string => `${base}/${tab}`;

export const PROFILE_TABS = ["overview", "assignments", "service", "activity"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

export const PROFILE_TAB_LABEL: Record<ProfileTab, string> = {
  overview: "Overview",
  assignments: "Assignments",
  service: "Service",
  activity: "Activity",
};

export const profileBase = (id: number, base: string = VEHICLES_BASE): string => `${base}/fleet/${id}`;
export const profilePath = (id: number, tab: ProfileTab = "overview", base: string = VEHICLES_BASE): string =>
  `${profileBase(id, base)}/${tab}`;

/** `/hr/vehicles/fleet/12/service` -> {id: 12, tab: "service"}; null when it is not a profile's address. `tab` is null
 *  when the address names none (or an unknown one): the page then opens the Overview. */
export function profileAddress(
  path: string,
  base: string = VEHICLES_BASE,
): { id: number; tab: ProfileTab | null } | null {
  const where = path.toLowerCase().replace(/\/+$/, "");
  const prefix = `${base}/fleet/`;
  if (!where.startsWith(prefix)) return null;
  const [idPart, tabPart] = where.slice(prefix.length).split("/");
  if (!/^\d+$/.test(idPart ?? "")) return null;
  const tab = (PROFILE_TABS as readonly string[]).includes(tabPart ?? "") ? (tabPart as ProfileTab) : null;
  return { id: Number(idPart), tab };
}

/** The module tab an address names, or null (missing / unknown: the page redirects to the first open tab). */
export function vehicleTabOf(path: string, base: string = VEHICLES_BASE): VehicleTab | null {
  const where = path.toLowerCase().replace(/\/+$/, "");
  if (!where.startsWith(`${base}/`)) return null;
  const segment = where.slice(base.length + 1).split("/")[0];
  return (VEHICLE_TABS as readonly string[]).includes(segment) ? (segment as VehicleTab) : null;
}
