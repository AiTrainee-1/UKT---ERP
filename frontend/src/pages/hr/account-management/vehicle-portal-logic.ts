// Account Management -> Vehicle portal logins: the pure parts (no React), tested in vehicle-portal-logic.test.ts.

import type { PermissionLevel, VehiclePortalPermissionMap, VehiclePortalTabKey } from "@/lib/api-client/custom-hooks";
import { generatePassword as gatePassword } from "@/pages/hr/outpass-visitors/gates/logic";
import { VEHICLE_LOGIN_PATH } from "@/pages/hr/vehicles/routes";

/** The portal's tabs in the module's order, with the module's own names. */
export const PORTAL_TABS: { key: VehiclePortalTabKey; label: string }[] = [
  { key: "dashboard", label: "Dashboard" },
  { key: "fleet", label: "Vehicles" },
  { key: "assignments", label: "Assignments" },
  { key: "service", label: "Service & maintenance" },
  { key: "drivers", label: "Drivers" },
  { key: "reports", label: "Reports" },
  { key: "settings", label: "Settings" },
];

const every = (level: PermissionLevel): VehiclePortalPermissionMap =>
  Object.fromEntries(PORTAL_TABS.map((t) => [t.key, level])) as VehiclePortalPermissionMap;

/** A new login: every tab to edit, Settings to view (the server's default too). */
export const DEFAULT_PERMISSIONS: VehiclePortalPermissionMap = { ...every("edit"), settings: "view" };

export const PRESETS: { key: string; label: string; permissions: VehiclePortalPermissionMap }[] = [
  { key: "full", label: "Full access", permissions: every("edit") },
  { key: "view", label: "View only", permissions: every("view") },
];

/** The stored permissions read whole (a tab the server does not name is hidden). */
export function fullPermissions(p: Partial<VehiclePortalPermissionMap> | null | undefined): VehiclePortalPermissionMap {
  const out = every("hidden");
  for (const t of PORTAL_TABS) {
    const v = p?.[t.key];
    if (v === "edit" || v === "view" || v === "hidden") out[t.key] = v;
  }
  return out;
}

/** "5 edit · 2 view" / "View only" / "Full access" / "No tab open". */
export function permissionSummary(p: Partial<VehiclePortalPermissionMap> | null | undefined): string {
  const full = fullPermissions(p);
  const levels = PORTAL_TABS.map((t) => full[t.key]);
  if (levels.every((l) => l === "edit")) return "Full access";
  if (levels.every((l) => l === "view")) return "View only";
  if (levels.every((l) => l === "hidden")) return "No tab open";
  const edit = levels.filter((l) => l === "edit").length;
  const view = levels.filter((l) => l === "view").length;
  return [edit ? `${edit} edit` : "", view ? `${view} view` : ""].filter(Boolean).join(" · ");
}

/** The usernames the server takes: 3 to 40 of a-z, 0-9, dot, dash and underscore. */
export function usernameProblem(value: string): string | null {
  const v = value.trim();
  if (v.length < 3) return "At least 3 characters.";
  if (v.length > 40) return "At most 40 characters.";
  if (!/^[a-z0-9._-]+$/.test(v)) return "Small letters, digits, dot, dash or underscore only.";
  return null;
}

/** At least 8 characters with letters and digits (the server's rule). */
export function passwordProblem(value: string): string | null {
  if (value.length < 8) return "At least 8 characters.";
  if (value.length > 128) return "At most 128 characters.";
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return "Use letters and digits.";
  return null;
}

/** How strong a password looks: 0 (none) to 4, with its words. */
export function passwordStrength(value: string): { score: 0 | 1 | 2 | 3 | 4; label: string } {
  if (!value) return { score: 0, label: "" };
  let score = 0;
  if (value.length >= 8) score++;
  if (value.length >= 12) score++;
  if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score++;
  if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score++;
  else if (/\d/.test(value) && /[A-Za-z]/.test(value) && value.length >= 10) score++;
  const s = Math.min(4, Math.max(1, score)) as 1 | 2 | 3 | 4;
  return { score: s, label: ["", "Weak", "Fair", "Good", "Strong"][s] };
}

/** A random 12-character password with letters and digits, easy to read off a screen (no 0/O, 1/l/I). */
export function generatePassword(random?: (n: number) => Uint32Array): string {
  for (let i = 0; i < 20; i++) {
    const p = gatePassword(12, random);
    if (!passwordProblem(p)) return p;
  }
  return `${gatePassword(10, random)}a7`;
}

/** Where every vehicle login signs in. */
export const portalAddress = (origin: string): string => `${origin.replace(/\/+$/, "")}${VEHICLE_LOGIN_PATH}`;
