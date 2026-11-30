// The vehicle portal's own API client (/vehicle-login, /vehicle-portal). A vehicle portal account is not an HR login: every
// call here sends the portal's token explicitly (`Authorization: Bearer <vehicle_portal_token>`) or no token at all (the
// sign-in), and never goes through customFetch, whose fallback would attach the HR token of whoever last signed in to the
// HRMS in this browser. Mirrors the gate monitor's client (pages/gate/monitor/client.ts) and the reception desk's
// (pages/gate/reception/desk-api.ts).
//
// `portalFetch` has customFetch's shape (a VehicleFetcher), so the Company Vehicle pages run unchanged inside the portal:
// a refusal is an ApiError with the server's body in `data`, exactly as on the HR pages.
//
// When the server says the sign-in is over (401; 403 with the account switched off) the portal's keys are cleared and the
// browser goes to /vehicle-login?ended=<reason>, where the sign-in page says what happened. Never to "/" or an HR page
// (Landing would send a browser that also holds an HR token to the HR dashboard).

import { ApiError, getApiOrigin, type CustomFetchOptions } from "@/lib/api-client/custom-fetch";
import type { PermissionLevel } from "@/lib/api-client/custom-hooks/accounts";
import type { VehicleFetcher } from "@/lib/api-client/custom-hooks/vehicles";
import { VEHICLE_LOGIN_PATH, VEHICLE_PORTAL_BASE, VEHICLE_TABS, type VehicleTab } from "@/pages/hr/vehicles/routes";

export const VEHICLE_PORTAL_API = {
  login: "/api/vehicle-portal/login",
  me: "/api/vehicle-portal/me",
  logout: "/api/vehicle-portal/logout",
} as const;

/** The portal's own keys in this browser (never the HR token's "uk_textile_token"). */
export const VEHICLE_SESSION_KEYS = {
  token: "vehicle_portal_token",
  account: "vehicle_portal_account",
} as const;

export { VEHICLE_LOGIN_PATH, VEHICLE_PORTAL_BASE };

export type VehiclePortalPermissions = Partial<Record<VehicleTab, PermissionLevel>>;

export type VehiclePortalAccount = {
  id: number;
  name: string;
  username: string;
  branch: { id: number; name: string; code?: string | null; unit?: string | null } | null;
  permissions: VehiclePortalPermissions;
  employee?: { id: number | null; name: string; employeeCode?: string | null } | null;
};

export type VehicleLoginResponse = { token: string; expiresAt?: string | null; account: VehiclePortalAccount };
/** GET me: the account now (its permissions may have changed) and, when the token was renewed, the new one. */
export type VehicleMeResponse = { account: VehiclePortalAccount; token?: string | null; expiresAt?: string | null };

/** Why the sign-in page was opened with `?ended=`: the words it shows. */
export type EndedReason = "signed_out" | "switched_off" | "expired" | "password_changed";

export const ENDED_MESSAGES: Record<EndedReason, string> = {
  signed_out: "You were signed out. Sign in again with your vehicle portal username and password.",
  switched_off: "This login was switched off by HR. Ask HR to switch it on, then sign in again.",
  expired: "Your sign-in ran out. Sign in again with your username and password.",
  password_changed: "The password of this login was changed. Sign in with the new password.",
};

export function endedMessage(reason: string | null | undefined): string | null {
  return reason && reason in ENDED_MESSAGES ? ENDED_MESSAGES[reason as EndedReason] : null;
}

export const NO_CONNECTION_MESSAGE = "Could not reach the server. Check the connection and try again.";

// ── the session in this browser ──────────────────────────────────────────────────────────────────────────────────

export type StoredVehicleSession = { token: string; account: VehiclePortalAccount | null };

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

/** The portal token, or null. The ONLY token this client ever sends. */
export function vehicleToken(): string | null {
  return storage()?.getItem(VEHICLE_SESSION_KEYS.token) || null;
}

function readAccount(raw: string | null): VehiclePortalAccount | null {
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as VehiclePortalAccount;
    return a && typeof a === "object" && typeof a.name === "string" ? { ...a, permissions: a.permissions ?? {} } : null;
  } catch {
    return null;
  }
}

export function readVehicleSession(): StoredVehicleSession | null {
  const s = storage();
  const token = s?.getItem(VEHICLE_SESSION_KEYS.token);
  if (!s || !token) return null;
  return { token, account: readAccount(s.getItem(VEHICLE_SESSION_KEYS.account)) };
}

export function saveVehicleSession(login: VehicleLoginResponse): void {
  resetVehicleSessionEnd();
  const s = storage();
  if (!s) return;
  s.setItem(VEHICLE_SESSION_KEYS.token, login.token);
  s.setItem(VEHICLE_SESSION_KEYS.account, JSON.stringify(login.account));
}

/** GET me: a renewed token and the account as it is now replace the stored ones. */
export function refreshVehicleSession(me: VehicleMeResponse): void {
  const s = storage();
  if (!s || !s.getItem(VEHICLE_SESSION_KEYS.token)) return;
  if (me.token) s.setItem(VEHICLE_SESSION_KEYS.token, me.token);
  if (me.account) s.setItem(VEHICLE_SESSION_KEYS.account, JSON.stringify(me.account));
}

export function clearVehicleSession(): void {
  const s = storage();
  if (!s) return;
  for (const key of Object.values(VEHICLE_SESSION_KEYS)) s.removeItem(key);
}

/** The level of a tab for the account (a tab its permissions do not name is hidden: fail closed). */
export function accountLevel(account: VehiclePortalAccount | null | undefined, tab: VehicleTab): PermissionLevel {
  const level = account?.permissions?.[tab];
  return level === "edit" || level === "view" ? level : "hidden";
}

/** The tabs the account may open, in the module's order. */
export const openTabs = (account: VehiclePortalAccount | null | undefined): VehicleTab[] =>
  VEHICLE_TABS.filter((t) => accountLevel(account, t) !== "hidden");

// ── where to go when the session ends ────────────────────────────────────────────────────────────────────────────

type Navigator = (to: string) => void;
const browserNavigate: Navigator = (to) => window.location.replace(to);
let navigateTo: Navigator = browserNavigate;

/** The portal hands in the router's navigate (no full reload); null puts the plain browser redirect back. */
export function setVehicleNavigator(fn: Navigator | null): void {
  navigateTo = fn ?? browserNavigate;
}

export class VehicleSessionEndedError extends Error {
  readonly reason: EndedReason;
  constructor(reason: EndedReason) {
    super(ENDED_MESSAGES[reason]);
    this.name = "VehicleSessionEndedError";
    this.reason = reason;
  }
}

// several requests can find out at once: the first decides the reason and redirects, the rest only say so
const END_SETTLE_MS = 5_000;
let lastEnd: { reason: EndedReason; at: number } | null = null;

export function endVehicleSession(reason: EndedReason): VehicleSessionEndedError {
  clearVehicleSession();
  const now = Date.now();
  if (lastEnd && now - lastEnd.at < END_SETTLE_MS) return new VehicleSessionEndedError(lastEnd.reason);
  lastEnd = { reason, at: now };
  navigateTo(`${VEHICLE_LOGIN_PATH}?ended=${reason}`);
  return new VehicleSessionEndedError(reason);
}

export function resetVehicleSessionEnd(): void {
  lastEnd = null;
}

type Body = { error?: unknown; message?: unknown; code?: unknown; detail?: unknown } | null;

/** Whether an answer to a portal-authenticated call means "this sign-in is over", and why. A 403 for a tab the account
 *  may not use is NOT an end (the page shows the refusal). */
export function sessionEndReason(status: number, body: Body): EndedReason | null {
  const code = typeof body?.code === "string" ? body.code : "";
  if (status === 401) {
    if (code === "password_changed") return "password_changed";
    if (
      code === "account_disabled" ||
      code === "account_revoked" ||
      code === "account_inactive" ||
      code === "switched_off"
    )
      return "switched_off";
    return code === "session_ended" || code === "signed_out" ? "signed_out" : "expired";
  }
  if (status === 403 && (code === "account_disabled" || code === "account_revoked" || code === "account_inactive"))
    return "switched_off";
  // a token that is not a vehicle portal token at all
  if (status === 403 && body?.error === "This token cannot be used here") return "signed_out";
  return null;
}

async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204 || response.status === 205) return null;
  const text = await response.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * customFetch's twin for the portal: same options (responseType "blob" for files), the portal token only, no cookies.
 * `auth: false` is the public sign-in (no token at all).
 */
async function request<T>(input: string, options: CustomFetchOptions & { auth?: boolean } = {}): Promise<T> {
  const { responseType = "auto", headers: headersInit, auth = true, ...init } = options;
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(headersInit);
  headers.delete("authorization");
  if (typeof init.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (!headers.has("accept") && responseType !== "blob") headers.set("accept", "application/json");
  if (auth) {
    const token = vehicleToken();
    if (!token) throw endVehicleSession("signed_out");
    headers.set("authorization", `Bearer ${token}`);
  }
  const url = input.startsWith("/") ? `${getApiOrigin()}${input}` : input;
  let response: Response;
  try {
    response = await fetch(url, { ...init, method, headers, credentials: "omit" });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new Error(NO_CONNECTION_MESSAGE);
  }
  if (!response.ok) {
    const data = await readBody(response);
    if (auth) {
      const ended = sessionEndReason(response.status, data && typeof data === "object" ? (data as Body) : null);
      if (ended) throw endVehicleSession(ended);
    }
    throw new ApiError(response, data, { method, url: input });
  }
  if (responseType === "blob") return (await response.blob()) as T;
  if (responseType === "text") return (await response.text()) as T;
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (responseType === "auto" && type && !type.includes("json") && !type.startsWith("text/"))
    return (await response.blob()) as T;
  return (await readBody(response)) as T;
}

/** The Company Vehicle pages' fetcher inside the portal (VehicleFetchContext). */
export const portalFetch: VehicleFetcher = <T = unknown>(input: string, options?: CustomFetchOptions) =>
  request<T>(input, options);

// ── the portal's own endpoints ───────────────────────────────────────────────────────────────────────────────────

export function vehicleLogin(username: string, password: string): Promise<VehicleLoginResponse> {
  return request<VehicleLoginResponse>(VEHICLE_PORTAL_API.login, {
    method: "POST",
    body: JSON.stringify({ username: username.trim(), password }),
    auth: false,
  });
}

/** Who is signed in now (and a renewed token when the old one is past half its life): stored here. */
export async function vehicleMe(): Promise<VehicleMeResponse> {
  const me = await request<VehicleMeResponse>(VEHICLE_PORTAL_API.me);
  refreshVehicleSession(me);
  return me;
}

/** Sign out: ends this browser's session on the server (best effort) and forgets it here whatever the answer. */
export async function vehicleLogout(): Promise<void> {
  const token = vehicleToken();
  clearVehicleSession();
  if (!token) return;
  try {
    await fetch(`${getApiOrigin()}${VEHICLE_PORTAL_API.logout}`, {
      method: "POST",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      credentials: "omit",
    });
  } catch {
    /* offline: the token is forgotten here, and HR can sign the login out everywhere */
  }
}

/** The words for a refused sign-in: the lockout with its wait, else the server's own sentence. */
export function loginErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown; message?: unknown; retryAfter?: unknown } | null;
    if (err.status === 429) {
      const seconds = Number(data?.retryAfter);
      const minutes = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : null;
      return minutes
        ? `Too many wrong tries. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`
        : "Too many wrong tries. Wait a few minutes and try again.";
    }
    for (const v of [data?.error, data?.message]) if (typeof v === "string" && v.trim()) return v.trim();
    if (err.status === 401 || err.status === 400) return "The username or password is not right.";
  }
  return err instanceof Error && err.message ? err.message : NO_CONNECTION_MESSAGE;
}
