import { describe, expect, it } from "vitest";
import type { OtBalance } from "@/lib/api-client/custom-hooks";
import { ot } from "./fixtures";
import { claimByLabel, expiredOnText, hasExpired, usableText } from "./expiry-text";
import { LEDGER_SOURCE_OPTIONS, ledgerSourceText } from "./leave/claims-logic";
import { balanceRest, canAssignRow, canPlaceShiftRow, type1V2State } from "./ot/ot-assign-logic";
import { TYPE1_V2_STATUSES, filterType1, isType1Filter, otKpis, type1V2Key, type2ClaimState } from "./ot/ot-logic";

// The claim window on the Compensation pages (owner briefs 2026-12-01 / 2026-12-02): "Claim by 8 Dec (for a November day)"
// on what can still be claimed,
// "Expired on 30 Nov" (grey) on what can no longer be, and the nightly expiry's debit in the ledger.

describe("the words", () => {
  it("says until when, or that it expired", () => {
    const nov = { usableFrom: "2026-11-01", usableUntil: "2026-11-30" };
    expect(claimByLabel({ claimBy: "2026-12-08", ...nov })).toBe("Claim by 8 Dec (for a November day)");
    // the claim deadline is expiresOn when the server sends no claimBy
    expect(claimByLabel({ expiresOn: "2026-12-08", ...nov })).toBe("Claim by 8 Dec (for a November day)");
    expect(claimByLabel({ claimBy: "2026-11-08", usableFrom: "2026-10-01", usableUntil: "2026-10-31" })).toBe(
      "Claim by 8 Nov (for an October day)",
    );
    // a carried month-end earning: the days across two months
    expect(claimByLabel({ claimBy: "2026-12-08", usableFrom: "2026-11-01", usableUntil: "2026-12-02" })).toBe(
      "Claim by 8 Dec (for a day from 1 Nov to 2 Dec)",
    );
    expect(claimByLabel({ expiresOn: "2026-12-08" })).toBe("Claim by 8 Dec");
    // the server's own label wins
    expect(claimByLabel({ expiresOn: "2026-12-08", expiryLabel: "Claim by 8 Dec (for a November day)" })).toBe(
      "Claim by 8 Dec (for a November day)",
    );
    expect(claimByLabel({ expiresOn: null })).toBeNull();
    expect(claimByLabel({ expiryLabel: "  " })).toBeNull();
    expect(usableText({ usableFrom: null, usableUntil: "2026-11-30" })).toBeNull();
    expect(expiredOnText("2026-11-30")).toBe("Expired on 30 Nov");
    expect(expiredOnText(null)).toBe("Expired");
    expect(hasExpired("2026-11-30", "2026-12-01")).toBe(true);
    expect(hasExpired("2026-12-02", "2026-12-01")).toBe(false);
    expect(hasExpired(null, "2026-12-01")).toBe(false);
  });
});

describe("Type 1 rows", () => {
  it("shows Use by on an available allowance and Expired (grey) once its window ended, which cannot be assigned", () => {
    const open = ot(1, {
      claimStatus: "available",
      canAssign: true,
      canAssignDate: true,
      expiresOn: "2026-12-08",
      usableFrom: "2026-11-01",
      usableUntil: "2026-11-30",
    });
    expect(type1V2State(open, "2026-11-01")).toMatchObject({
      text: "Available",
      sub: "Claim by 8 Dec (for a November day)",
    });
    const rejected = ot(2, {
      claimStatus: "available",
      expiresOn: "2026-12-08",
      claim: { id: 9, kind: "ot_allowance", status: "rejected", shifts: null, minutes: 30, raisedByRole: "employee" },
    });
    expect(type1V2State(rejected, null).sub).toBe("Claim by 8 Dec · Last claim rejected");
    const expired = ot(3, { claimStatus: "expired", expiresOn: "2026-11-30", canAssign: false, canAssignDate: false });
    expect(type1V2Key(expired)).toBe("expired");
    expect(type1V2State(expired, null)).toMatchObject({
      status: "expired",
      text: "Expired on 30 Nov",
      tone: "neutral",
    });
    expect(canAssignRow(expired)).toBe(false);
  });

  it("filters by Expired and counts it apart on the tiles", () => {
    expect(TYPE1_V2_STATUSES.map((s) => s.label)).toContain("Expired");
    expect(isType1Filter("expired")).toBe(true);
    const rows = [
      ot(1, { claimStatus: "available" }),
      ot(2, { claimStatus: "expired" }),
      ot(3, { claimStatus: "used" }),
    ];
    expect(filterType1(rows, "expired", null).map((r) => r.id)).toEqual([2]);
    const k = otKpis(rows);
    expect(k.allowanceExpired).toBe(1);
    expect(k.allowanceUsed).toBe(1);
    expect(k.allowanceClaimable).toBe(1);
  });
});

describe("Type 2 rows", () => {
  it("shows Expired instead of where the claim stands, and offers no Choose date", () => {
    const expired = ot(4, {
      otType: "shift",
      status: "detected",
      claimStatus: "expired",
      expiresOn: "2026-11-30",
      claimable: false,
      canAssignDate: false,
    });
    expect(type2ClaimState(expired, "2026-10-05")).toMatchObject({
      status: "expired",
      text: "Expired on 30 Nov",
      tone: "neutral",
    });
    expect(canPlaceShiftRow(expired, false)).toBe(false);
  });
});

describe("the balance of Assign compensation", () => {
  it("counts the expired items with the rest", () => {
    const empty = { available: 0, pending: 0, items: [], enabled: true };
    const balance: Pick<OtBalance, "allowance" | "shift"> = {
      allowance: { ...empty, availableMinutes: 0, used: 1, expired: 3 },
      shift: { ...empty, availableShifts: 0, placed: 0, expired: 1 },
    };
    expect(balanceRest(balance, "allowance")).toBe("1 used · 3 expired");
    expect(balanceRest(balance, "shift")).toBe("1 expired");
  });
});

describe("the ledger", () => {
  it("names the nightly expiry's debit and lets the Credits list filter by it", () => {
    expect(ledgerSourceText({ source: "expired", type: "debit", sourceLabel: "Expired" })).toBe(
      "Expired: not used in its claim window",
    );
    expect(LEDGER_SOURCE_OPTIONS).toContainEqual({ value: "expired", label: "Expired" });
  });
});
