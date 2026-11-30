// vehicle-portal-accounts: Account Management -> Vehicle portal logins (2026-11-28), see ./index.ts.
//
// The logins of the Company Vehicle portal (/vehicle-login, /vehicle-portal): HR (Account Management, Super Admin) creates
// them, sets each one's tabs (hidden / view / edit) and unit, resets or looks up the password (fail-closed), signs a login
// out everywhere, and reads its sessions and sign-in history. backend: /api/vehicle-portal-accounts (the shapes are in
// api-database-reference.md "Company Vehicle — dedicated portal"); the portal's own sign-in is pages/vehicle-portal.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";
import type { PermissionLevel } from "./accounts";

const BASE = "/api/vehicle-portal-accounts";

/** The portal's tabs (the Company Vehicle module's, pages/hr/vehicles/routes.ts VEHICLE_TABS). */
export type VehiclePortalTabKey =
  "dashboard" | "fleet" | "assignments" | "service" | "drivers" | "reports" | "settings";
export type VehiclePortalPermissionMap = Record<VehiclePortalTabKey, PermissionLevel>;

export type VehiclePortalLogin = {
  id: number;
  name: string;
  username: string;
  phone: string;
  email: string;
  employee: { id: number | null; name: string; employeeCode?: string | null } | null;
  branch: { id: number; name: string; code?: string | null; unit?: string | null } | null;
  isActive: boolean;
  permissions: Partial<VehiclePortalPermissionMap>;
  createdBy?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  lastLoginAt: string | null;
  /** Sessions still open (signed in somewhere). */
  openSessions: number;
  /** Never signed in: it may be deleted (else only switched off). */
  canDelete?: boolean;
  /** A readable copy of the password is kept (View password can show it). */
  passwordViewable?: boolean;
  /** "Full access" | "View only" | "6 edit, 1 view" (the server's words). */
  permissionsSummary?: string | null;
  lastSeenAt?: string | null;
};

export type VehiclePortalSession = {
  id: number;
  deviceLabel?: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedReason?: string | null;
  isOpen?: boolean;
};

export type VehiclePortalLoginAttempt = { id?: number; at: string; ipAddress: string | null; success: boolean };

export type VehiclePortalLoginInput = {
  name: string;
  username: string;
  password?: string;
  phone: string;
  email: string;
  employeeId: number | null;
  branchId: number | null;
  isActive?: boolean;
  permissions: VehiclePortalPermissionMap;
};

type Loose = Record<string, unknown>;
const listOf = <T>(data: unknown): T[] =>
  Array.isArray(data)
    ? (data as T[])
    : Array.isArray((data as Loose | null)?.items)
      ? ((data as Loose).items as T[])
      : [];

const readLogin = (raw: unknown): VehiclePortalLogin => {
  const o = (raw ?? {}) as Loose;
  return {
    ...(o as unknown as VehiclePortalLogin),
    phone: typeof o.phone === "string" ? o.phone : "",
    email: typeof o.email === "string" ? o.email : "",
    permissions: (o.permissions as VehiclePortalLogin["permissions"]) ?? {},
    openSessions: Number(o.openSessions ?? o.activeSessions ?? 0) || 0,
    lastLoginAt: typeof o.lastLoginAt === "string" ? o.lastLoginAt : null,
    isActive: o.isActive !== false,
  };
};

export const VEHICLE_PORTAL_ACCOUNTS_KEY = [BASE] as const;
const isMine = (q: { queryKey: readonly unknown[] }) => q.queryKey[0] === BASE;

export const useVehiclePortalLogins = (enabled = true) =>
  useQuery<VehiclePortalLogin[]>({
    queryKey: [BASE],
    queryFn: async () => listOf<unknown>(await customFetch<unknown>(BASE)).map(readLogin),
    enabled,
  });

export const useVehiclePortalSessions = (id: number | null) =>
  useQuery<VehiclePortalSession[]>({
    queryKey: [BASE, id, "sessions"],
    queryFn: async () => listOf<VehiclePortalSession>(await customFetch<unknown>(`${BASE}/${id}/sessions`)),
    enabled: id != null,
  });

export const useVehiclePortalLoginHistory = (id: number | null) =>
  useQuery<VehiclePortalLoginAttempt[]>({
    queryKey: [BASE, id, "history"],
    queryFn: async () => listOf<VehiclePortalLoginAttempt>(await customFetch<unknown>(`${BASE}/${id}/login-history`)),
    enabled: id != null,
  });

function useLoginMutation<TVars, TResult>(fn: (vars: TVars) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => client.invalidateQueries({ predicate: isMine }) });
}

export const useCreateVehiclePortalLogin = () =>
  useLoginMutation((input: VehiclePortalLoginInput) =>
    customFetch<unknown>(BASE, { method: "POST", body: JSON.stringify(input) }).then(readLogin),
  );

export const useUpdateVehiclePortalLogin = () =>
  useLoginMutation(({ id, input }: { id: number; input: Partial<VehiclePortalLoginInput> }) =>
    customFetch<unknown>(`${BASE}/${id}`, { method: "PATCH", body: JSON.stringify(input) }).then(readLogin),
  );

/** Deletes a login that never signed in; one that did is switched off instead ({deleted: false, deactivated: true}). */
export const useDeleteVehiclePortalLogin = () =>
  useLoginMutation((id: number) =>
    customFetch<{ deleted?: boolean; deactivated?: boolean }>(`${BASE}/${id}`, { method: "DELETE" }),
  );

/** A new password (every open session of the login ends). */
export const useResetVehiclePortalPassword = () =>
  useLoginMutation(({ id, password }: { id: number; password: string }) =>
    customFetch<unknown>(`${BASE}/${id}/password`, { method: "POST", body: JSON.stringify({ password }) }),
  );

export const useSignOutVehiclePortalLogin = () =>
  useLoginMutation((id: number) =>
    customFetch<{ signedOut?: number }>(`${BASE}/${id}/sign-out-everywhere`, { method: "POST" }),
  );

/** The stored password (audited on the server; fail-closed: a refusal when no copy is kept or the key is missing). */
export const revealVehiclePortalPassword = (id: number) =>
  customFetch<{ password: string }>(`${BASE}/${id}/reveal-password`, { method: "POST" });
