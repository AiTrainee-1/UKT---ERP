import { describe, expect, it } from "vitest";
import {
  contractPresenceQueryString,
  contractWorkerQueryString,
  readContractDayStatus,
  readContractDevices,
  readContractLookups,
  readContractPresenceDays,
  readContractPresenceList,
  readContractRef,
  readContractSummary,
  readContractWorker,
  readContractWorkerList,
  readContractors,
} from "./contract-workforce";

// The readers of the Contractor Employees API against the shapes backend/api/contract_workforce/views.py sends
// (2026-12-01), and their tolerance for a different envelope or a missing part.

const WORKER = {
  id: 7,
  code: "CW-0007",
  deviceUserId: "900007",
  name: "MANI K",
  phone: "9876543210",
  gender: "male",
  contractor: { id: 2, name: "Sri Balaji Labour" },
  unit: { id: 1, name: "Unit 1" },
  workType: "Loading",
  joiningDate: "2026-11-02",
  status: "active",
  leftOn: null,
  idProofType: "Aadhaar",
  idProofMasked: "XXXXXXXX1234",
  notes: "",
  enrolled: true,
  enrolledDevices: [
    {
      id: 3,
      name: "Gate 1",
      enrolled: true,
      enrolledAt: "2026-11-02T10:00:00+05:30",
      enrolledBy: "Asha",
      firstPunchAt: "2026-11-03T08:12:40+05:30",
      lastPunchAt: "2026-12-01T18:02:00+05:30",
    },
  ],
  firstPunchAt: "2026-11-03T08:12:40+05:30",
  lastPunchAt: "2026-12-01T18:02:00+05:30",
  today: { status: "present", firstPunch: "08:12:40" },
  createdBy: "Asha",
  createdAt: "2026-11-02T10:00:00+05:30",
};

describe("readContractWorker", () => {
  it("reads a worker as the server sends it", () => {
    const w = readContractWorker(WORKER);
    expect(w).toMatchObject({
      id: 7,
      code: "CW-0007",
      deviceUserId: "900007",
      contractor: { id: 2, name: "Sri Balaji Labour" },
      unit: { id: 1, name: "Unit 1" },
      status: "active",
      idProofMasked: "XXXXXXXX1234",
      enrolled: true,
      today: { status: "present", firstPunch: "08:12:40" },
      notes: null,
    });
    expect(w.enrolledDevices).toEqual([
      {
        id: 3,
        label: "Gate 1",
        enrolledAt: "2026-11-02T10:00:00+05:30",
        firstPunchAt: "2026-11-03T08:12:40+05:30",
        lastPunchAt: "2026-12-01T18:02:00+05:30",
      },
    ]);
  });

  it("reads an 'any device' enrolment, flat names and a numeric device id", () => {
    const w = readContractWorker({
      id: 8,
      deviceUserId: 900008,
      contractorId: 4,
      contractorName: "Arun Agency",
      unitId: 2,
      unitName: "Unit 2",
      status: "LEFT",
      enrolled: false,
      enrolledDevices: [{ id: null, name: "Any device", enrolled: true }],
      today: { status: "left" },
    });
    expect(w.deviceUserId).toBe("900008");
    expect(w.contractor).toEqual({ id: 4, name: "Arun Agency" });
    expect(w.unit).toEqual({ id: 2, name: "Unit 2" });
    expect(w.status).toBe("left");
    // an enrolled device means enrolled, whatever the flag says
    expect(w.enrolled).toBe(true);
    expect(w.enrolledDevices[0]).toMatchObject({ id: null, label: "Any device" });
    expect(w.today).toEqual({ status: "left", firstPunch: null });
  });

  it("never fails on nothing", () => {
    const w = readContractWorker(null);
    expect(w).toMatchObject({ id: 0, code: "", contractor: null, unit: null, enrolled: false, status: "active" });
    expect(w.today.status).toBe("absent");
  });
});

describe("the lists", () => {
  it("reads the worker page: results, total, page and size", () => {
    const page = readContractWorkerList(
      { results: [WORKER], total: 41, page: 2, pageSize: 20, counts: { all: 50, active: 41, left: 9 } },
      { page: 2, pageSize: 20 },
    );
    expect(page.rows).toHaveLength(1);
    expect(page).toMatchObject({ total: 41, page: 2, pageSize: 20, canEdit: null });
    // a bare array, and a count instead of a total
    expect(readContractWorkerList([WORKER], { page: 1, pageSize: 10 })).toMatchObject({
      total: 1,
      page: 1,
      pageSize: 10,
    });
    expect(readContractWorkerList({ workers: [WORKER], count: 3 }).total).toBe(3);
  });

  it("reads the contractors with their units and today's figures", () => {
    const { rows } = readContractors({
      results: [
        {
          id: 2,
          name: "Sri Balaji Labour",
          firmName: "Sri Balaji Manpower",
          contactPerson: "Balaji",
          phone: "9000000001",
          email: "",
          gstin: "33ABCDE1234F1Z5",
          address: "Tiruppur",
          units: [{ id: 1, name: "Unit 1" }],
          unitIds: [1],
          status: "active",
          notes: "",
          workerCount: 12,
          activeCount: 10,
          presentToday: 8,
        },
        { id: 3, name: "Old Co", status: "inactive", unitIds: [2] },
      ],
      total: 2,
      counts: { all: 2, active: 1, inactive: 1 },
    });
    expect(rows[0]).toMatchObject({
      name: "Sri Balaji Labour",
      units: [{ id: 1, name: "Unit 1" }],
      workerCount: 12,
      activeCount: 10,
      presentToday: 8,
      email: null,
    });
    // only ids sent: names are looked up by the page
    expect(rows[1]).toMatchObject({ status: "inactive", units: [{ id: 2, name: "" }], workerCount: 0 });
  });

  it("reads the summary, by contractor and by unit (a unit-less group keeps a null id)", () => {
    const s = readContractSummary(
      {
        date: "2026-12-01",
        registered: 20,
        present: 15,
        absent: 5,
        notEnrolled: 2,
        enrolledNeverPunched: 1,
        byContractor: [{ id: 2, name: "Sri Balaji Labour", registered: 12, present: 9, absent: 3 }],
        byUnit: [
          { id: 1, name: "Unit 1", registered: 18, present: 14, absent: 4 },
          { id: null, name: "No unit", registered: 2, present: 1, absent: 1 },
        ],
        contractors: 3,
        asOf: "2026-12-01T10:42:00+05:30",
      },
      "2026-12-01",
    );
    expect(s).toMatchObject({ registered: 20, present: 15, absent: 5, notEnrolled: 2, enrolledNeverPunched: 1 });
    expect(s.byUnit[1]).toEqual({ id: null, name: "No unit", registered: 2, present: 1, absent: 1 });
    expect(s.contractors).toBe(3);
    expect(readContractSummary(undefined, "2026-11-30")).toMatchObject({ date: "2026-11-30", registered: 0 });
  });

  it("reads the day's presence list and its counts", () => {
    const list = readContractPresenceList({
      date: "2026-12-01",
      counts: { registered: 3, present: 2, absent: 1 },
      results: [
        {
          id: 7,
          code: "CW-0007",
          deviceUserId: "900007",
          name: "MANI K",
          workType: "Loading",
          unit: { id: 1, name: "Unit 1" },
          contractor: { id: 2, name: "Sri Balaji Labour" },
          status: "present",
          firstPunch: "08:12:40",
          lastPunch: "18:02:00",
          punchCount: 4,
          enrolled: true,
        },
      ],
    });
    expect(list.counts).toEqual({ registered: 3, present: 2, absent: 1 });
    expect(list.rows[0]).toMatchObject({ workerId: 7, status: "present", punchCount: 4, lastPunch: "18:02:00" });
    // counts worked out when the server sends none
    expect(readContractPresenceList([{ id: 1, status: "absent" }]).counts).toEqual({
      registered: 1,
      present: 0,
      absent: 1,
    });
  });

  it("reads a worker's month, keeping the days still to come apart", () => {
    const days = readContractPresenceDays({
      workerId: 7,
      month: "2026-12",
      days: [
        { date: "2026-12-01", status: "present", firstPunch: "08:12:40", lastPunch: "18:02:00", punchCount: 4 },
        { date: "2026-12-02", status: "upcoming", firstPunch: null, lastPunch: null, punchCount: 0 },
        { date: "2026-11-01", status: "not_joined" },
      ],
      totals: { present: 1, absent: 0 },
    });
    expect(days.map((d) => d.status)).toEqual(["present", "upcoming", "not_joined"]);
  });

  it("reads the lookups and the devices", () => {
    const l = readContractLookups({
      contractors: [
        { id: 2, name: "Sri Balaji Labour", status: "active" },
        { id: 3, name: "Old Co", status: "inactive" },
      ],
      units: [{ id: 1, name: "Unit 1", code: "U1" }],
      devices: [{ id: 3, label: "Gate 1", unit: null, isActive: true }],
      workTypes: ["Loading", "Housekeeping"],
      idProofTypes: ["Aadhaar", "PAN"],
      genders: ["male", "female", "other"],
      deviceIdStart: 900001,
    });
    expect(l.contractors[1]).toEqual({ id: 3, name: "Old Co", status: "inactive" });
    expect(l.units).toEqual([{ id: 1, name: "Unit 1" }]);
    expect(l.devices).toEqual([{ id: 3, label: "Gate 1", unit: null }]);
    expect(l.deviceIdStart).toBe(900001);
    expect(readContractLookups(null)).toMatchObject({ contractors: [], units: [], devices: [], deviceIdStart: null });
    expect(readContractDevices({ results: [{ id: 4, name: "Canteen" }] })).toEqual([
      { id: 4, label: "Canteen", unit: null },
    ]);
  });
});

describe("small readers and the query strings", () => {
  it("reads a reference and a day's status", () => {
    expect(readContractRef({ id: 2, name: "A" })).toEqual({ id: 2, name: "A" });
    expect(readContractRef(undefined, 5, "B")).toEqual({ id: 5, name: "B" });
    expect(readContractRef(null)).toBeNull();
    expect(readContractDayStatus("Not Joined")).toBe("not_joined");
    expect(readContractDayStatus("PRESENT")).toBe("present");
    expect(readContractDayStatus("weird")).toBe("absent");
  });

  it("leaves blank filters out of the requests", () => {
    expect(contractWorkerQueryString({ page: 1, pageSize: 10 })).toBe("page=1&pageSize=10");
    expect(
      contractWorkerQueryString({
        q: "  mani ",
        contractorId: 2,
        unitId: 1,
        status: "active",
        enrolled: "never_punched",
        today: "absent",
        page: 2,
        pageSize: 20,
      }),
    ).toBe("q=mani&contractorId=2&unitId=1&status=active&enrolled=never_punched&today=absent&page=2&pageSize=20");
    expect(contractPresenceQueryString({ date: "2026-12-01" })).toBe("date=2026-12-01");
    expect(contractPresenceQueryString({ date: "2026-12-01", unitId: 1, contractorId: 2, status: "present" })).toBe(
      "date=2026-12-01&unitId=1&contractorId=2&status=present",
    );
  });
});
