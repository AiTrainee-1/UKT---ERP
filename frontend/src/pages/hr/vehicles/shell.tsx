import { createContext, useContext, useMemo, type ComponentType, type ReactNode } from "react";
import { useLocation } from "wouter";
import HrLayout from "@/components/HrLayout";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import type { PermissionLevel } from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import {
  VEHICLES_BASE,
  VEHICLE_TAB_KEY,
  profileAddress,
  profileBase,
  profilePath,
  vehicleTabOf,
  vehicleTabPath,
  type ProfileTab,
  type VehicleTab,
} from "./routes";

/**
 * Where the Company Vehicle pages run. The same pages serve two shells and are never copied:
 *   - the HRMS (/hr/vehicles): HrLayout, the HR role's levels on the `vehicles.*` keys, customFetch (the HR login);
 *   - the vehicle portal (/vehicle-portal, pages/vehicle-portal): its own frame, the portal account's permissions JSON,
 *     its own client (the vehicle token only), set with <VehicleShellContext.Provider> + <VehicleFetchContext.Provider>.
 * Without a provider the pages are the HRMS ones, exactly as before.
 */
export type VehicleShell = {
  kind: "hr" | "portal";
  /** The base of every address of the module ("/hr/vehicles" or "/vehicle-portal"). */
  base: string;
  /** The level of a tab for whoever is signed in. */
  levelOf: (tab: VehicleTab) => PermissionLevel;
  /** The whole page is view-only (the HR page key set to View; the portal decides per tab). */
  pageViewOnly: boolean;
  /** The frame around a page (HrLayout, or the portal's own). */
  Layout: ComponentType<{ children: ReactNode }>;
};

export const VehicleShellContext = createContext<VehicleShell | null>(null);

export function useVehicleShell(): VehicleShell {
  const portal = useContext(VehicleShellContext);
  // the HRMS default (the hooks run in both shells: their order never changes)
  const level = useLevel();
  const { user } = useAuth();
  const [location] = useLocation();
  const pageViewOnly = isRouteViewOnly(user, location, moduleForPath(location));
  return useMemo<VehicleShell>(
    () =>
      portal ?? {
        kind: "hr",
        base: VEHICLES_BASE,
        levelOf: (tab) => level(VEHICLE_TAB_KEY[tab]),
        pageViewOnly,
        Layout: HrLayout,
      },
    // `level` is a new function each render; what it answers follows the user
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [portal, user, pageViewOnly],
  );
}

/** The module's addresses in the current shell. */
export function useVehiclePaths() {
  const { base } = useVehicleShell();
  return useMemo(
    () => ({
      base,
      tabPath: (tab: VehicleTab) => vehicleTabPath(tab, base),
      profileBase: (id: number) => profileBase(id, base),
      profilePath: (id: number, tab: ProfileTab = "overview") => profilePath(id, tab, base),
      profileAddress: (path: string) => profileAddress(path, base),
      tabOf: (path: string) => vehicleTabOf(path, base),
    }),
    [base],
  );
}
