// compensation-ot-balance: OT compensation on a CHOSEN date (owner brief 2026-11-30, "OT claims v2"). From the OT claims
// date (CompensationConfig.ot_claims_from, 1 Nov 2026) a Type 1 allowance (30 / 60 min earned by extra work) is no longer
// applied automatically: it is a balance item placed on a day, where it moves that day's on-time limit by its minutes. A
// Type 2 record's detected shift value is placed WHOLE on one day. The employee claims either in the apps (Type 1: the
// Department Head approves; Type 2: the Department Head, then HR); HR assigns either here, and HR's assignment applies at
// once (HR is the approver) and shows in the employee's claim history.
//
// HR reads one employee's items (GET /api/compensation/ot/balance), the month's calendar for one item (the placement
// calendar, source `allowance:<id>` or `overtime:<id>`) and assigns it (POST /api/compensation/ot/assign with a `source`).
// Every read here is tolerant: a key the server leaves out reads as empty, an unknown status keeps its own words.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "../custom-fetch";
import { invalidateCompensation } from "./compensation";
import { normalizeClaim, type CompensationClaim } from "./compensation-claims";

type Raw = Record<string, unknown>;

const obj = (value: unknown): Raw => (value && typeof value === "object" ? (value as Raw) : {});
const num = (value: unknown, fallback = 0): number => {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
};
const numOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const n = num(value, NaN);
  return Number.isNaN(n) ? null : n;
};
const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const bool = (value: unknown): boolean => value === true;

// ── the sources ───────────────────────────────────────────────────────────────

/** Type 1 = an OT late-in allowance (minutes), Type 2 = an OT shift value (shifts). */
export type OtItemType = "allowance" | "shift";

/** The calendar / assign source of an item: "allowance:12" (Type 1) or "overtime:40" (Type 2). */
export const otSourceOf = (type: OtItemType, recordId: number): string =>
  `${type === "allowance" ? "allowance" : "overtime"}:${recordId}`;

// ── the balance ───────────────────────────────────────────────────────────────

/**
 * Where an item stands. Type 1: available | pending (the Department Head decides) | used (placed, `claim.useDate`) | auto
 * (before the OT claims date: the old automatic rule, history only). Type 2: available | pending_hod | pending_hr | placed
 * | paid | assigned. A rejected claim returns the item to available. Any other word the server sends is kept as it is.
 */
export type OtItemStatus =
  | "available"
  | "pending"
  | "pending_hod"
  | "pending_hr"
  | "used"
  | "placed"
  | "paid"
  | "assigned"
  | "auto"
  | "expired"
  | (string & {});

/** The open or decided claim of an item (null when nobody claimed it). */
export type OtItemClaim = {
  id: number;
  status: string;
  /** "hod" = waiting for the Department Head, "hr" = waiting for HR; null once decided. */
  stage: "hod" | "hr" | null;
  /** The day it is placed on. */
  useDate: string | null;
  raisedByRole: "hr" | "employee" | string;
  reviewComment: string | null;
  canWithdraw: boolean;
};

/** One OT record of the employee as a balance item. */
export type OtBalanceItem = {
  recordId: number;
  type: OtItemType;
  /** The OT day. */
  workDate: string;
  extraMinutes: number | null;
  lastPunch: string | null;
  /** Type 1: the allowance minutes. */
  minutes: number | null;
  /** Type 2: the detected shift value (placed whole). */
  shifts: number | null;
  status: OtItemStatus;
  statusLabel: string | null;
  /** The day it is placed on (used / pending / placed), else null. */
  useDate: string | null;
  /** The claim window (2026-12-01): the last day it can be requested / used (null = never expires), the first day it may
   *  be used on, and the server's "Use by 30 Nov". Status "expired" once it has passed. */
  expiresOn: string | null;
  usableFrom: string | null;
  expiryLabel: string | null;
  /** The claim deadline (2026-12-02; the same day as `expiresOn`) and the last day it may be used on. */
  claimBy: string | null;
  usableUntil: string | null;
  canClaim: boolean;
  /** Type 1: today can take it (the employee's "Use it today"). */
  canUseToday: boolean;
  claim: OtItemClaim | null;
};

export type OtAllowanceBlock = {
  /** Type 1 is switched on (for HR: can be assigned; for the employee: can be claimed). */
  enabled: boolean;
  available: number;
  availableMinutes: number;
  pending: number;
  used: number;
  /** Expired without being placed (2026-12-01). */
  expired: number;
  items: OtBalanceItem[];
};

export type OtShiftBlock = {
  enabled: boolean;
  available: number;
  availableShifts: number;
  pending: number;
  placed: number;
  expired: number;
  items: OtBalanceItem[];
};

/** GET /api/compensation/ot/balance?employeeId= (and the employee's own GET /api/employee/compensation/ot). */
export type OtBalance = {
  employee: {
    employeeId: number;
    employeeCode: string;
    employeeName: string;
    department: string | null;
  } | null;
  isStaff: boolean;
  enabled: boolean;
  otClaimsFrom: string | null;
  hod: { name: string | null; canApprove: boolean; problem: string | null } | null;
  allowance: OtAllowanceBlock;
  shift: OtShiftBlock;
  /** The server's sentence when nothing applies ("... is a production employee: OT compensation is for staff only."). */
  message: string | null;
};

function claimOf(value: unknown): OtItemClaim | null {
  if (!value || typeof value !== "object") return null;
  const raw = obj(value);
  return {
    id: num(raw.id),
    status: str(raw.status) ?? "pending",
    stage: raw.stage === "hod" || raw.stage === "hr" ? raw.stage : null,
    useDate: str(raw.useDate),
    raisedByRole: str(raw.raisedByRole) ?? "employee",
    reviewComment: str(raw.reviewComment),
    canWithdraw: bool(raw.canWithdraw),
  };
}

/** One item, read loosely: the type comes from the item, else from the block it is in. */
export function normalizeOtItem(value: unknown, blockType: OtItemType): OtBalanceItem {
  const raw = obj(value);
  const type: OtItemType = raw.type === "allowance" || raw.type === "shift" ? raw.type : blockType;
  return {
    recordId: num(raw.recordId ?? raw.overtimeRecordId ?? raw.id),
    type,
    workDate: str(raw.workDate ?? raw.otDate ?? raw.date) ?? "",
    extraMinutes: numOrNull(raw.extraMinutes ?? raw.otMinutes),
    lastPunch: str(raw.lastPunch ?? raw.lastPunchOut),
    minutes: numOrNull(raw.minutes ?? raw.allowanceMinutes),
    shifts: numOrNull(raw.shifts ?? raw.creditShifts),
    status: str(raw.status) ?? "available",
    statusLabel: str(raw.statusLabel),
    useDate: str(raw.useDate) ?? claimOf(raw.claim)?.useDate ?? null,
    expiresOn: str(raw.expiresOn),
    usableFrom: str(raw.usableFrom),
    expiryLabel: str(raw.expiryLabel),
    claimBy: str(raw.claimBy) ?? str(raw.expiresOn),
    usableUntil: str(raw.usableUntil),
    canClaim: bool(raw.canClaim),
    canUseToday: bool(raw.canUseToday),
    claim: claimOf(raw.claim),
  };
}

const itemsOf = (block: Raw, type: OtItemType): OtBalanceItem[] =>
  (Array.isArray(block.items) ? block.items : []).map((i) => normalizeOtItem(i, type));

export function normalizeOtBalance(value: unknown): OtBalance {
  const raw = obj(value);
  const a = obj(raw.allowance);
  const s = obj(raw.shift);
  const allowanceItems = itemsOf(a, "allowance");
  const shiftItems = itemsOf(s, "shift");
  const avail = (items: OtBalanceItem[]) => items.filter((i) => i.status === "available");
  const e = obj(raw.employee);
  const hod = raw.hod && typeof raw.hod === "object" ? obj(raw.hod) : null;
  return {
    employee:
      Object.keys(e).length > 0
        ? {
            employeeId: num(e.employeeId ?? e.id),
            employeeCode: str(e.employeeCode ?? e.code) ?? "",
            employeeName: str(e.employeeName ?? e.name) ?? "",
            department: str(e.department),
          }
        : null,
    // an older reply without the flag is a staff employee (production never has OT items)
    isStaff: raw.isStaff !== false,
    enabled: raw.enabled !== false,
    otClaimsFrom: str(raw.otClaimsFrom),
    hod: hod ? { name: str(hod.name), canApprove: hod.canApprove !== false, problem: str(hod.problem) } : null,
    message: str(raw.message),
    allowance: {
      enabled: a.enabled !== false,
      available: num(a.available, avail(allowanceItems).length),
      availableMinutes: num(
        a.availableMinutes,
        avail(allowanceItems).reduce((t, i) => t + (i.minutes ?? 0), 0),
      ),
      pending: num(a.pending),
      used: num(a.used),
      expired: num(a.expired, allowanceItems.filter((i) => i.status === "expired").length),
      items: allowanceItems,
    },
    shift: {
      enabled: s.enabled !== false,
      available: num(s.available, avail(shiftItems).length),
      availableShifts: num(
        s.availableShifts,
        Math.round(avail(shiftItems).reduce((t, i) => t + (i.shifts ?? 0), 0) * 100) / 100,
      ),
      pending: num(s.pending),
      placed: num(s.placed),
      expired: num(s.expired, shiftItems.filter((i) => i.status === "expired").length),
      items: shiftItems,
    },
  };
}

export const OT_BALANCE_PATH = "/api/compensation/ot/balance";

export const getOtBalanceQueryKey = (employeeId: number | null) => [OT_BALANCE_PATH, employeeId] as const;

/** One staff employee's Type 1 allowances and Type 2 shift values as balance items. Idle until there is an employee. */
export const useOtBalance = (employeeId: number | null, options: { enabled?: boolean } = {}) =>
  useQuery<OtBalance>({
    queryKey: getOtBalanceQueryKey(employeeId),
    enabled: (options.enabled ?? true) && employeeId !== null,
    queryFn: async () =>
      normalizeOtBalance(await customFetch<unknown>(`${OT_BALANCE_PATH}?employeeId=${String(employeeId)}`)),
  });

// ── HR assigns ────────────────────────────────────────────────────────────────

/** The same address as Type 2's Assign (Relaxation / Payment): a body with a `source` is an assignment on a date. */
export const OT_ASSIGN_PATH = "/api/compensation/ot/assign";

export type AssignOtInput = {
  employeeId: number;
  /** "allowance:<recordId>" or "overtime:<recordId>". */
  source: string;
  useDate: string;
  /** Optional; the server writes a sentence when it is empty. */
  reason?: string;
};

export type AssignOtResult = { claim: CompensationClaim; message: string | null };

/**
 * HR assigns an OT item on a date: 201 {claim, message}. It applies at once (approved by HR, no Department Head step) and
 * the employee is told in the app. A refusal is `{error, code}` (day_not_eligible, already_claimed 409, locked,
 * switched_off 403, not_eligible). Compensation, the Requests hub and the attendance re-read on success (a Type 1 day in
 * the past is worked out again; a Type 2 day is topped up).
 */
export const useAssignOtCompensation = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ reason, ...rest }: AssignOtInput): Promise<AssignOtResult> => {
      const body: Record<string, unknown> = { ...rest };
      if (reason?.trim()) body.reason = reason.trim();
      const raw = await customFetch<{ claim?: unknown; message?: unknown }>(OT_ASSIGN_PATH, {
        method: "POST",
        body: JSON.stringify(body),
      });
      return {
        claim: normalizeClaim(raw?.claim),
        message: typeof raw?.message === "string" && raw.message.trim() ? raw.message.trim() : null,
      };
    },
    onSuccess: () => {
      void invalidateCompensation(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["/api/hr-requests"] });
      void queryClient.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("/api/attendance"),
      });
    },
  });
};
