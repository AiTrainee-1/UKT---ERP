import { describe, expect, it } from "vitest";
import { normalizeOtBalance, normalizeOtItem, otSourceOf } from "./compensation-ot-balance";

// OT compensation on a chosen date (2026-11-30): GET /api/compensation/ot/balance read loosely, so a key the server leaves
// out reads as empty and an unknown status keeps its own word.

describe("the sources", () => {
  it("are allowance:<id> for Type 1 and overtime:<id> for Type 2", () => {
    expect(otSourceOf("allowance", 12)).toBe("allowance:12");
    expect(otSourceOf("shift", 40)).toBe("overtime:40");
  });
});

describe("normalizeOtBalance", () => {
  it("reads the contract's shape", () => {
    const b = normalizeOtBalance({
      employee: { employeeId: 5, employeeCode: "1001", employeeName: "Asha K", department: "Cutting" },
      isStaff: true,
      enabled: true,
      otClaimsFrom: "2026-11-01",
      hod: { name: "Suresh", canApprove: true, problem: null },
      allowance: {
        available: 1,
        availableMinutes: 30,
        pending: 1,
        used: 0,
        items: [
          {
            recordId: 12,
            type: "allowance",
            workDate: "2026-11-12",
            extraMinutes: 75,
            lastPunch: "18:45",
            minutes: 30,
            status: "available",
            statusLabel: "Available",
            canClaim: true,
            canUseToday: true,
            claim: null,
          },
          {
            recordId: 13,
            type: "allowance",
            workDate: "2026-11-13",
            minutes: 30,
            status: "pending",
            claim: {
              id: 90,
              status: "pending",
              stage: "hod",
              useDate: "2026-12-03",
              raisedByRole: "employee",
              canWithdraw: true,
            },
          },
        ],
      },
      shift: { available: 0, availableShifts: 0, pending: 0, placed: 1, items: [] },
    });
    expect(b.employee).toEqual({ employeeId: 5, employeeCode: "1001", employeeName: "Asha K", department: "Cutting" });
    expect(b.otClaimsFrom).toBe("2026-11-01");
    expect(b.hod).toEqual({ name: "Suresh", canApprove: true, problem: null });
    expect(b.allowance.available).toBe(1);
    expect(b.allowance.items[0]).toEqual({
      recordId: 12,
      type: "allowance",
      workDate: "2026-11-12",
      extraMinutes: 75,
      lastPunch: "18:45",
      minutes: 30,
      shifts: null,
      status: "available",
      statusLabel: "Available",
      useDate: null,
      expiresOn: null,
      usableFrom: null,
      expiryLabel: null,
      claimBy: null,
      usableUntil: null,
      canClaim: true,
      canUseToday: true,
      claim: null,
      offDay: false,
      workKind: null,
      workLabel: null,
      holidayName: null,
      compType: null,
      suggestedShifts: null,
    });
    expect(b.allowance.items[1].claim).toEqual({
      id: 90,
      status: "pending",
      stage: "hod",
      useDate: "2026-12-03",
      raisedByRole: "employee",
      reviewComment: null,
      canWithdraw: true,
    });
    expect(b.shift.placed).toBe(1);
    // the day of a pending item comes from its claim when the item does not say it
    expect(b.allowance.items[1].useDate).toBe("2026-12-03");
    // the claim deadline (2026-12-02): claimBy, else expiresOn
    expect(normalizeOtItem({ expiresOn: "2026-12-08" }, "allowance").claimBy).toBe("2026-12-08");
    expect(
      normalizeOtItem({ claimBy: "2026-12-08", usableFrom: "2026-11-01", usableUntil: "2026-11-30" }, "shift"),
    ).toMatchObject({ claimBy: "2026-12-08", usableFrom: "2026-11-01", usableUntil: "2026-11-30" });
    // a worked Sunday / holiday served as a Type 2 item (2026-12-02): what it is, read as the server says it
    expect(
      normalizeOtItem(
        {
          type: "shift",
          recordId: 812,
          workDate: "2026-11-22",
          shifts: 1,
          status: "available",
          statusLabel: "Holiday work: Diwali",
          offDay: true,
          workKind: "holiday",
          workLabel: "Holiday work: Diwali",
          holidayName: "Diwali",
          compType: "holiday",
          suggestedShifts: 1,
        },
        "shift",
      ),
    ).toMatchObject({
      recordId: 812,
      shifts: 1,
      offDay: true,
      workKind: "holiday",
      workLabel: "Holiday work: Diwali",
      holidayName: "Diwali",
      compType: "holiday",
      suggestedShifts: 1,
    });
    expect(b.allowance.enabled).toBe(true);
    expect(normalizeOtBalance({ shift: { enabled: false } }).shift.enabled).toBe(false);
    expect(normalizeOtBalance({ isStaff: false, message: "A production employee." }).message).toBe(
      "A production employee.",
    );
  });

  it("fills in what an older or partial reply leaves out", () => {
    const b = normalizeOtBalance({
      allowance: { items: [{ id: 1, otDate: "2026-11-02", allowanceMinutes: 60, status: "available" }] },
      shift: { items: [{ overtimeRecordId: 2, date: "2026-11-03", creditShifts: "0.75", status: "available" }] },
    });
    expect(b.employee).toBeNull();
    expect(b.isStaff).toBe(true);
    expect(b.enabled).toBe(true);
    expect(b.hod).toBeNull();
    // the counts follow the items when the server sends none
    expect(b.allowance).toMatchObject({ available: 1, availableMinutes: 60, pending: 0, used: 0 });
    expect(b.allowance.items[0]).toMatchObject({ recordId: 1, type: "allowance", workDate: "2026-11-02", minutes: 60 });
    expect(b.shift).toMatchObject({ available: 1, availableShifts: 0.75 });
    expect(b.shift.items[0]).toMatchObject({ recordId: 2, type: "shift", shifts: 0.75 });
    expect(normalizeOtBalance(null).allowance.items).toEqual([]);
    expect(normalizeOtBalance({ isStaff: false }).isStaff).toBe(false);
  });

  it("keeps an unknown status and an unknown stage as nothing", () => {
    const item = normalizeOtItem({ recordId: 3, status: "frozen", claim: { id: 4, stage: "md" } }, "shift");
    expect(item.status).toBe("frozen");
    expect(item.type).toBe("shift");
    expect(item.claim).toMatchObject({ id: 4, status: "pending", stage: null, raisedByRole: "employee" });
  });
});
