import { describe, expect, it } from "vitest";
import type { ContractPresenceRow, ContractWorker, Contractor, PermissionLevel } from "@/lib/api-client/custom-hooks";
import {
  NO_PRESENCE_FILTERS,
  NO_WORKER_FILTERS,
  TAB_KEY,
  asTab,
  cellTitle,
  contractorBody,
  contractorFormFrom,
  contractorOptions,
  contractorPatchBody,
  contractorProblems,
  dayChip,
  dayOrToday,
  emptyContractorForm,
  emptyWorkerForm,
  enrolMessage,
  enrolmentChip,
  enrolmentOf,
  filterContractors,
  filterPresence,
  firstProblemField,
  idProofOptions,
  idProofProblem,
  isGstin,
  longDate,
  monthCounts,
  monthGrid,
  monthTitle,
  phoneProblem,
  presenceRequest,
  presentRate,
  rightsFor,
  shiftMonth,
  showingText,
  sortPresence,
  stampText,
  timeText,
  todayIst,
  toggleUnit,
  unitOptions,
  unitsText,
  workerCreateBody,
  workerFiltersActive,
  workerFormFrom,
  workerPatchBody,
  workerProblems,
  workerRequest,
  WORKER_FIELD_ORDER,
} from "./logic";

const worker = (over: Partial<ContractWorker> = {}): ContractWorker => ({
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
  notes: null,
  enrolled: true,
  enrolledDevices: [],
  firstPunchAt: "2026-11-03T08:12:40+05:30",
  lastPunchAt: null,
  today: { status: "present", firstPunch: "08:12:40" },
  createdAt: null,
  ...over,
});

const contractor = (over: Partial<Contractor> = {}): Contractor => ({
  id: 2,
  name: "Sri Balaji Labour",
  firmName: "Sri Balaji Manpower",
  contactPerson: "Balaji",
  phone: "9000000001",
  email: null,
  gstin: null,
  address: null,
  units: [{ id: 1, name: "Unit 1" }],
  status: "active",
  notes: null,
  workerCount: 12,
  activeCount: 10,
  presentToday: 8,
  createdAt: null,
  updatedAt: null,
  ...over,
});

const row = (over: Partial<ContractPresenceRow>): ContractPresenceRow => ({
  workerId: 1,
  code: "CW-0001",
  deviceUserId: "900001",
  name: "A",
  contractor: null,
  unit: null,
  workType: null,
  status: "absent",
  firstPunch: null,
  lastPunch: null,
  punchCount: 0,
  ...over,
});

describe("the page: tabs and rights", () => {
  it("opens the asked tab, else the Overview", () => {
    expect(asTab("presence")).toBe("presence");
    expect(asTab("payroll")).toBe("overview");
    expect(asTab(null)).toBe("overview");
    expect(Object.values(TAB_KEY)).toEqual([
      "employees.contract.overview",
      "employees.contract.workers",
      "employees.contract.contractors",
      "employees.contract.presence",
    ]);
  });

  it("gives each tab's changes to that tab's Edit", () => {
    const levels: Record<string, PermissionLevel> = {
      "employees.contract.workers": "edit",
      "employees.contract.contractors": "view",
    };
    const level = (k: string) => levels[k] ?? "hidden";
    expect(rightsFor(level)).toEqual({ editWorkers: true, editContractors: false, openWorkers: true });
    expect(rightsFor(() => "view")).toEqual({ editWorkers: false, editContractors: false, openWorkers: true });
    expect(rightsFor(() => "hidden").openWorkers).toBe(false);
  });
});

describe("dates and times", () => {
  it("knows today in India and keeps the address's day only when it is real", () => {
    expect(todayIst(new Date("2026-11-30T19:00:00Z"))).toBe("2026-12-01");
    expect(todayIst(new Date("2026-12-01T10:00:00Z"))).toBe("2026-12-01");
    expect(dayOrToday("2026-11-28", "2026-12-01")).toBe("2026-11-28");
    expect(dayOrToday("2026-02-30", "2026-12-01")).toBe("2026-12-01");
    expect(dayOrToday("", "2026-12-01")).toBe("2026-12-01");
  });

  it("writes days, months and punch times as read", () => {
    expect(longDate("2026-12-01")).toBe("1 Dec 2026");
    expect(longDate(null)).toBe("");
    expect(monthTitle("2026-12")).toBe("December 2026");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(timeText("08:12:40")).toBe("08:12");
    expect(timeText("8:05")).toBe("08:05");
    expect(timeText("2026-12-01T18:02:00+05:30")).toBe("18:02");
    expect(timeText(null)).toBe("");
    expect(stampText("2026-11-03T08:12:40+05:30")).toBe("3 Nov 2026, 08:12");
    expect(stampText("2026-11-03")).toBe("3 Nov 2026");
  });
});

describe("chips", () => {
  it("reads the device enrolment: on the device, waiting for a first punch, or not enrolled", () => {
    expect(enrolmentOf(worker())).toBe("on_device");
    expect(enrolmentOf(worker({ firstPunchAt: null }))).toBe("waiting");
    expect(enrolmentOf(worker({ enrolled: false, firstPunchAt: null }))).toBe("not_enrolled");
    expect(enrolmentChip(worker())).toMatchObject({ label: "On device", tone: "success" });
    expect(enrolmentChip(worker()).title).toBe("First punch 3 Nov 2026, 08:12");
    expect(enrolmentChip(worker({ firstPunchAt: null }))).toMatchObject({ label: "No punch yet", tone: "warning" });
    expect(enrolmentChip(worker({ enrolled: false, firstPunchAt: null }))).toMatchObject({ tone: "caution" });
    expect(enrolmentChip(worker({ enrolled: false, firstPunchAt: null, status: "left" })).tone).toBe("neutral");
  });

  it("reads the day: present with the first punch, absent, not joined, left", () => {
    expect(dayChip({ status: "present", firstPunch: "08:12:40" })).toMatchObject({
      label: "Present 08:12",
      tone: "success",
    });
    expect(dayChip({ status: "absent", firstPunch: null })).toMatchObject({ label: "Absent", tone: "danger" });
    expect(dayChip({ status: "not_joined", firstPunch: null }).label).toBe("Not joined");
    expect(dayChip({ status: "left", firstPunch: null }).label).toBe("Left");
    expect(enrolMessage("900012")).toBe("Enrol this number on the device: 900012");
    expect(presentRate(15, 20)).toBe("75%");
    expect(presentRate(0, 0)).toBe("—");
  });
});

describe("the worker list's filters", () => {
  it("asks for active workers by default and leaves out every 'all'", () => {
    expect(workerRequest(NO_WORKER_FILTERS, "", 1, 10)).toEqual({ status: "active", page: 1, pageSize: 10 });
    expect(workerFiltersActive(NO_WORKER_FILTERS)).toBe(false);
  });

  it("sends each chosen filter by its API name", () => {
    const f = {
      ...NO_WORKER_FILTERS,
      search: "mani",
      contractorId: "2",
      unitId: "1",
      status: "all" as const,
      enrolled: "never_punched" as const,
      today: "absent" as const,
    };
    expect(workerRequest(f, " mani ", 3, 20)).toEqual({
      q: "mani",
      contractorId: 2,
      unitId: 1,
      enrolled: "never_punched",
      today: "absent",
      page: 3,
      pageSize: 20,
    });
    expect(workerFiltersActive(f)).toBe(true);
    expect(workerFiltersActive({ ...NO_WORKER_FILTERS, status: "left" })).toBe(true);
  });
});

describe("Daily Presence", () => {
  it("asks for the day and the chosen contractor, unit and status", () => {
    expect(presenceRequest("2026-12-01", NO_PRESENCE_FILTERS)).toEqual({ date: "2026-12-01" });
    expect(presenceRequest("2026-12-01", { search: "x", contractorId: "2", unitId: "1", status: "present" })).toEqual({
      date: "2026-12-01",
      unitId: 1,
      contractorId: 2,
      status: "present",
    });
  });

  it("searches by name, code or device id, and lists present first by first punch, then absent", () => {
    const rows = [
      row({ name: "Zara", code: "CW-0003", deviceUserId: "900003", status: "absent" }),
      row({ name: "Bala", code: "CW-0002", deviceUserId: "900002", status: "present", firstPunch: "09:00:00" }),
      row({ name: "Anu", code: "CW-0001", deviceUserId: "900001", status: "present", firstPunch: "08:00:00" }),
      row({ name: "Abi", code: "CW-0004", deviceUserId: "900004", status: "absent" }),
    ];
    expect(sortPresence(rows).map((r) => r.name)).toEqual(["Anu", "Bala", "Abi", "Zara"]);
    expect(filterPresence(rows, { ...NO_PRESENCE_FILTERS, search: "900003" }).map((r) => r.name)).toEqual(["Zara"]);
    expect(filterPresence(rows, { ...NO_PRESENCE_FILTERS, search: "cw-0002" }).map((r) => r.name)).toEqual(["Bala"]);
    expect(filterPresence(rows, { ...NO_PRESENCE_FILTERS, status: "present" })).toHaveLength(2);
  });
});

describe("choices", () => {
  it("lists the units from the server, plus any the data names, by name", () => {
    expect(
      unitOptions(
        [
          { id: 2, name: "Unit 2" },
          { id: 1, name: "Head Office" },
        ],
        [{ id: 3, name: "" }, null, { id: 1, name: "HO" }],
      ),
    ).toEqual([
      { value: "1", label: "Head Office" },
      { value: "2", label: "Unit 2" },
      { value: "3", label: "Unit 3" },
    ]);
  });

  it("offers active contractors, keeps a worker's own inactive one, and filters the Contractors tab", () => {
    const rows = [
      contractor(),
      contractor({ id: 3, name: "Arun Agency", status: "inactive" }),
      contractor({ id: 4, name: "Bharath", firmName: "Bharath Services", phone: "9444" }),
    ];
    expect(contractorOptions(rows).map((o) => o.label)).toEqual(["Bharath", "Sri Balaji Labour"]);
    expect(contractorOptions(rows, 3).map((o) => o.label)).toContain("Arun Agency (inactive)");
    expect(filterContractors(rows, "", "active").map((c) => c.id)).toEqual([4, 2]);
    expect(filterContractors(rows, "", "all")).toHaveLength(3);
    expect(filterContractors(rows, "services", "all").map((c) => c.id)).toEqual([4]);
    expect(filterContractors(rows, "", "inactive").map((c) => c.id)).toEqual([3]);
    expect(
      unitsText(
        [
          { id: 1, name: "" },
          { id: 2, name: "Unit 2" },
        ],
        new Map([[1, "HO"]]),
      ),
    ).toBe("HO, Unit 2");
  });

  it("offers the server's ID proof types and keeps a worker's own older one", () => {
    expect(idProofOptions(undefined)).toContain("Ration Card");
    expect(idProofOptions(["Aadhaar", "PAN"])).toEqual(["Aadhaar", "PAN"]);
    expect(idProofOptions(["Aadhaar"], "Bank passbook")).toEqual(["Aadhaar", "Bank passbook"]);
    expect(idProofOptions(["Aadhaar"], "aadhaar")).toEqual(["Aadhaar"]);
  });
});

describe("the worker form", () => {
  const today = "2026-12-01";

  it("starts with the list's contractor and unit and today's date", () => {
    expect(emptyWorkerForm({ contractorId: "2", unitId: "all", today })).toMatchObject({
      contractorId: "2",
      unitId: "",
      joiningDate: today,
    });
  });

  it("checks what is required and the phone and ID proof, as the server does", () => {
    const empty = emptyWorkerForm({ today: "" });
    const problems = workerProblems(empty, { needsUnit: true, editing: false });
    expect(Object.keys(problems).sort()).toEqual(["contractorId", "joiningDate", "name", "unitId"]);
    expect(firstProblemField(problems, WORKER_FIELD_ORDER)).toBe("name");
    // a branch login has no unit picker
    expect(workerProblems(empty, { needsUnit: false, editing: false }).unitId).toBeUndefined();
    expect(phoneProblem("98765 43210")).toBeNull();
    expect(phoneProblem("+91 (98765) 43210")).toBeNull();
    expect(phoneProblem("12345")).toBe("Enter a valid phone number.");
    expect(phoneProblem("98765x43210")).toBe("Enter a valid phone number.");
    expect(idProofProblem("Aadhaar", "1234 5678 9012")).toBeNull();
    expect(idProofProblem("Aadhaar", "1234")).toBe("An Aadhaar number has 12 digits.");
    expect(idProofProblem("PAN", "abcde1234f")).toBeNull();
    expect(idProofProblem("PAN", "1234")).toBe("A PAN looks like ABCDE1234F.");
    const filled = { ...empty, name: "MANI", contractorId: "2", unitId: "1", joiningDate: today };
    expect(workerProblems({ ...filled, idProofNumber: "123456789012" }, { needsUnit: true, editing: false })).toEqual({
      idProofType: "Choose what the ID proof is.",
    });
    expect(workerProblems({ ...filled, idProofType: "PAN" }, { needsUnit: true, editing: false })).toEqual({
      idProofNumber: "Enter the ID proof number, or clear the type.",
    });
    // an edit keeps the number on record when it is not retyped
    expect(
      workerProblems({ ...filled, idProofType: "PAN" }, { needsUnit: true, editing: true, hadIdProof: true }),
    ).toEqual({});
  });

  it("sends a create body without blanks, the ID number without spaces, and a branch login's own unit", () => {
    const f = {
      ...emptyWorkerForm({ today }),
      name: " MANI K ",
      contractorId: "2",
      idProofType: "Aadhaar",
      idProofNumber: "1234 5678 9012",
    };
    expect(workerCreateBody(f, 5)).toEqual({
      name: "MANI K",
      contractorId: 2,
      unitId: 5,
      joiningDate: today,
      idProofType: "Aadhaar",
      idProofNumber: "123456789012",
    });
    expect(workerCreateBody({ ...f, unitId: "1", phone: "9876543210", gender: "female" }, null)).toMatchObject({
      unitId: 1,
      phone: "9876543210",
      gender: "female",
    });
  });

  it("sends only what changed on an edit, and the ID proof only when retyped or cleared", () => {
    const w = worker();
    const f = workerFormFrom(w);
    expect(f.idProofType).toBe("Aadhaar");
    expect(f.idProofNumber).toBe("");
    expect(workerPatchBody(f, w)).toBeNull();
    expect(workerPatchBody({ ...f, workType: "Tailoring", unitId: "3" }, w)).toEqual({
      workType: "Tailoring",
      unitId: 3,
    });
    expect(workerPatchBody({ ...f, idProofNumber: "abcde1234f", idProofType: "PAN" }, w)).toEqual({
      idProofType: "PAN",
      idProofNumber: "ABCDE1234F",
    });
    expect(workerPatchBody({ ...f, idProofType: "" }, w)).toEqual({ idProofType: "", idProofNumber: "" });
  });
});

describe("the contractor form", () => {
  it("starts with a branch login's own unit and checks the phone, email and GSTIN", () => {
    expect(emptyContractorForm(4).unitIds).toEqual([4]);
    expect(emptyContractorForm(null).unitIds).toEqual([]);
    const f = { ...emptyContractorForm(null), name: "", phone: "12", email: "x@", gstin: "33ABC" };
    expect(contractorProblems(f)).toEqual({
      name: "Enter the contractor's name.",
      phone: "Enter a valid phone number.",
      email: "Enter a valid email address.",
      gstin: "A GSTIN is 15 letters and digits, starting with the 2-digit state code.",
    });
    expect(isGstin("33abcde1234f1z5")).toBe(true);
    expect(isGstin("33 ABCDE 1234F1Z5")).toBe(true);
    expect(isGstin("AB1234567890123")).toBe(false);
  });

  it("sends the whole form on a create and only the changes on an edit", () => {
    const c = contractor();
    const f = contractorFormFrom(c);
    expect(contractorPatchBody(f, c)).toBeNull();
    expect(contractorPatchBody({ ...f, unitIds: toggleUnit(f.unitIds, 2), gstin: "33abcde1234f1z5" }, c)).toEqual({
      unitIds: [1, 2],
      gstin: "33ABCDE1234F1Z5",
    });
    expect(contractorBody({ ...f, name: " New ", unitIds: [3, 1] })).toMatchObject({ name: "New", unitIds: [1, 3] });
    expect(toggleUnit([1, 2], 1)).toEqual([2]);
  });
});

describe("the month calendar", () => {
  const days = [
    { date: "2026-12-01", status: "present" as const, firstPunch: "08:12:40", lastPunch: "18:02:00", punchCount: 4 },
    { date: "2026-12-02", status: "absent" as const, firstPunch: null, lastPunch: null, punchCount: 0 },
    { date: "2026-12-03", status: "upcoming" as const, firstPunch: null, lastPunch: null, punchCount: 0 },
  ];

  it("lays the month out from Monday, with the days to come and before joining apart", () => {
    const cells = monthGrid("2026-12", days, { today: "2026-12-02", joiningDate: "2026-11-02" });
    // 1 Dec 2026 is a Tuesday: one blank first; 31 days + 1 + 3 blanks at the end = 35
    expect(cells[0].kind).toBe("blank");
    expect(cells).toHaveLength(35);
    const day = (date: string) =>
      cells.find((c) => c.kind === "day" && c.date === date) as Extract<(typeof cells)[number], { kind: "day" }>;
    expect(day("2026-12-01")).toMatchObject({ status: "present", firstPunch: "08:12:40", punchCount: 4 });
    expect(day("2026-12-02")).toMatchObject({ status: "absent", today: true });
    expect(day("2026-12-03").status).toBe("future");
    expect(monthCounts(cells)).toEqual({ present: 1, absent: 1 });
    expect(cellTitle(day("2026-12-01"))).toBe("Tue, 1 Dec 2026: present, 08:12 to 18:02 (4 punches)");
    expect(cellTitle(day("2026-12-02"))).toBe("Wed, 2 Dec 2026: absent, no punch");
  });

  it("marks the days before joining and after leaving, even when the server sent nothing", () => {
    const cells = monthGrid("2026-11", [], { today: "2026-12-01", joiningDate: "2026-11-10", leftOn: "2026-11-20" });
    const status = (date: string) => cells.find((c) => c.kind === "day" && c.date === date)?.["status" as never];
    expect(status("2026-11-09")).toBe("not_joined");
    expect(status("2026-11-15")).toBe("none");
    expect(status("2026-11-21")).toBe("left");
    expect(monthGrid("bad", [], { today: "2026-12-01" })).toEqual([]);
  });

  it("says how many are shown", () => {
    expect(showingText(2, 10, 42)).toBe("Showing 11–20 of 42");
    expect(showingText(1, 10, 0)).toBe("Nobody to show");
  });
});
