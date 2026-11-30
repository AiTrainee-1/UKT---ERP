import { describe, expect, it } from "vitest";
import {
  readAvailability,
  readDashboard,
  readSettings,
  readVehicle,
  readVehicleDetail,
  settingsBody,
  type VehicleCard,
} from "@/lib/api-client/custom-hooks";
import { AVAILABILITY_ROWS, CARDS, DASHBOARD, SETTINGS } from "./fixtures";
import {
  CARD_STATUS_META,
  availabilityOf,
  barOf,
  cardActions,
  cellText,
  costTotal,
  displayRegNo,
  documentChip,
  durationText,
  filterCards,
  lateText,
  licenceChip,
  normaliseRegNo,
  nowMark,
  overdueMinutesOf,
  plateText,
  regNoProblem,
  settingsProblems,
  sortCards,
  tripProblems,
  type TripForm,
} from "./logic";
import { profileAddress, profilePath, vehicleTabOf, vehicleTabPath } from "./routes";

const cards = () => readDashboard(DASHBOARD).vehicles;

describe("the owner's status colours", () => {
  it("are green, blue, purple, orange, red and grey, each with its words", () => {
    expect(CARD_STATUS_META.available).toMatchObject({ tone: "success", label: "Available" });
    expect(CARD_STATUS_META.in_use).toMatchObject({ tone: "info", label: "In use" });
    expect(CARD_STATUS_META.permanent).toMatchObject({ tone: "accent", label: "Permanently assigned" });
    expect(CARD_STATUS_META.service.tone).toBe("caution");
    expect(CARD_STATUS_META.overdue.tone).toBe("danger");
    expect(CARD_STATUS_META.retired.tone).toBe("neutral");
    expect(CARD_STATUS_META.inactive.tone).toBe("neutral");
    expect(CARD_STATUS_META.service.edge).toBe("border-l-orange-500");
  });
});

describe("registration numbers", () => {
  it("are compared without spaces and shown spaced like a plate", () => {
    expect(normaliseRegNo("tn 38-ab 1234")).toBe("TN38AB1234");
    expect(plateText("TN38AB1234")).toBe("TN 38 AB 1234");
    expect(plateText("22BH1234AA")).toBe("22 BH 1234 AA");
    expect(plateText("govt  7")).toBe("GOVT 7");
    expect(displayRegNo(" tn38ab1234 ")).toBe("TN 38 AB 1234");
    expect(displayRegNo("govt  car 7")).toBe("GOVT CAR 7");
    expect(regNoProblem("")).toBe("Enter the registration number.");
    expect(regNoProblem("TN 38 AB 1234")).toBeNull();
    expect(regNoProblem("TN#38")).toMatch(/letters and digits/);
  });
});

describe("times", () => {
  it("says how long and how late in plain words", () => {
    expect(durationText(45)).toBe("45 min");
    expect(durationText(80)).toBe("1 h 20 min");
    expect(durationText(120)).toBe("2 h");
    expect(durationText(1500)).toBe("1 day 1 h");
    expect(lateText(80)).toBe("1 h 20 min late");
  });

  it("takes the server's overdue minutes, else counts from the expected return", () => {
    const now = new Date("2026-11-28T12:00:00");
    expect(overdueMinutesOf({ overdueMinutes: 80 }, now)).toBe(80);
    expect(overdueMinutesOf({ expectedReturnAt: "2026-11-28T11:00:00" }, now)).toBe(60);
    expect(overdueMinutesOf({ expectedReturnAt: "2026-11-28T13:00:00" }, now)).toBe(0);
    expect(overdueMinutesOf(null, now)).toBe(0);
  });

  it("places a trip on the 06:00-22:00 band, clipped at its ends, and marks now", () => {
    expect(barOf("2026-11-28T06:00:00", "2026-11-28T14:00:00", "2026-11-28")).toEqual({
      left: 0,
      width: 50,
      cutStart: false,
      cutEnd: false,
    });
    const night = barOf("2026-11-27T20:00:00", "2026-11-28T10:00:00", "2026-11-28")!;
    expect(night).toMatchObject({ left: 0, width: 25, cutStart: true, cutEnd: false });
    expect(barOf("2026-11-28T22:30:00", "2026-11-28T23:30:00", "2026-11-28")).toBeNull();
    expect(nowMark("2026-11-28", new Date("2026-11-28T14:00:00"))).toBe(50);
    expect(nowMark("2026-11-27", new Date("2026-11-28T14:00:00"))).toBeNull();
  });
});

describe("the dashboard's cards", () => {
  it("filter by status (in use counts the overdue ones, retired the inactive ones), category, branch and search", () => {
    const all = cards();
    const ids = (list: VehicleCard[]) => list.map((c) => c.id);
    const none = { q: "", categoryId: "", status: "", branchId: "" };
    expect(ids(filterCards(all, { ...none, status: "in_use" }))).toEqual([2, 3]);
    expect(ids(filterCards(all, { ...none, status: "overdue" }))).toEqual([3]);
    expect(ids(filterCards(all, { ...none, categoryId: "1" }))).toEqual([3]);
    expect(ids(filterCards(all, { ...none, branchId: "2" }))).toEqual([3]);
    expect(ids(filterCards(all, { ...none, q: "tn38ab" }))).toEqual([1]);
    expect(ids(filterCards(all, { ...none, q: "meena" }))).toEqual([4]);
    const grey = { ...all[0], id: 9, status: "inactive" as const };
    expect(ids(filterCards([...all, grey], { ...none, status: "retired" }))).toEqual([9]);
  });

  it("sort what needs attention first", () => {
    expect(sortCards(cards()).map((c) => c.status)).toEqual(["overdue", "in_use", "permanent", "available", "service"]);
  });

  it("allow booking only a vehicle that may go, and say why not", () => {
    const [available, inUse, overdue, permanent, service] = cards();
    expect(cardActions(available, null)).toMatchObject({ canAssign: true, canReturn: false, canService: true });
    expect(cardActions(inUse, null)).toMatchObject({ canAssign: true, canReturn: true });
    expect(cardActions(overdue, null).canReturn).toBe(true);
    expect(cardActions(permanent, { allowTempOnPermanent: false }).assignWhy).toMatch(/Permanently assigned/);
    expect(cardActions(permanent, { allowTempOnPermanent: true }).canAssign).toBe(true);
    expect(cardActions(service, null)).toMatchObject({ canAssign: false, canService: false });
    expect(cardActions(service, null).assignWhy).toMatch(/Under service/);
  });
});

describe("the booking form", () => {
  const form = (patch: Partial<TripForm> = {}): TripForm => ({
    vehicleId: "1",
    employeeId: "7",
    driverId: "",
    start: "2026-11-28T09:00",
    end: "2026-11-28T17:00",
    purpose: "Bank visit",
    destination: "",
    startOdometer: "",
    notes: "",
    ...patch,
  });
  const rules = { maxTripHours: 72, requirePurpose: true, bookingDaysAhead: 30 };
  const now = new Date("2026-11-28T08:00:00");

  it("is ready when every rule is met", () => {
    expect(tripProblems(form(), rules, now)).toEqual({});
  });

  it("names each problem", () => {
    expect(tripProblems(form({ end: "2026-11-28T08:00" }), rules, now).end).toBe("The return must be after the start.");
    expect(tripProblems(form({ end: "2026-12-02T09:00" }), rules, now).end).toMatch(/at most 72 hours/);
    expect(tripProblems(form({ start: "2027-02-01T09:00", end: "2027-02-01T10:00" }), rules, now).start).toMatch(
      /30 days ahead/,
    );
    expect(tripProblems(form({ purpose: " " }), rules, now).purpose).toBe("Enter the purpose.");
    expect(tripProblems(form({ purpose: "" }), { ...rules, requirePurpose: false }, now).purpose).toBeUndefined();
    expect(tripProblems(form({ employeeId: "", vehicleId: "" }), rules, now)).toMatchObject({
      employeeId: "Choose the employee.",
      vehicleId: "Choose a free vehicle.",
    });
    expect(tripProblems(form({ end: "2026-12-30T09:00" }), { ...rules, maxTripHours: null }, now).end).toBeUndefined();
  });
});

describe("money, documents and licences", () => {
  it("totals a service as the server does: parts + labour, else the total typed", () => {
    expect(costTotal(1200, 400, 1500)).toBe(1600);
    expect(costTotal(null, null, 900)).toBe(900);
    expect(costTotal(0, 0, 900)).toBe(900);
    expect(costTotal(null, null, null)).toBeNull();
  });

  it("shows a document by the server's alert, else as valid", () => {
    const alerts = [{ kind: "insurance", label: "Insurance expired 3 days ago", dueDate: "x", daysLeft: -3 }];
    expect(documentChip("2026-11-25", "insurance", alerts)).toEqual({
      tone: "danger",
      text: "Insurance expired 3 days ago",
    });
    expect(documentChip("2027-05-01", "permit", alerts)?.tone).toBe("success");
    expect(documentChip(null, "permit", alerts)).toBeNull();
  });

  it("shows a licence by its status", () => {
    expect(licenceChip({ licenceExpiry: "2026-11-01", licenceStatus: "expired" })?.tone).toBe("danger");
    expect(licenceChip({ licenceExpiry: "2026-12-01", licenceStatus: "expiring", licenceDaysLeft: 3 })?.tone).toBe(
      "caution",
    );
    expect(licenceChip({ licenceExpiry: "2027-12-01", licenceStatus: "valid" })?.tone).toBe("success");
    expect(licenceChip({ licenceExpiry: null })).toBeNull();
  });

  it("reads report cells by their type", () => {
    expect(cellText({ key: "costTotal", label: "Cost", type: "currency" }, 2500.5)).toBe("₹2,500.5");
    expect(cellText({ key: "hours", label: "Hours", type: "hours" }, 2.456)).toBe("2.46");
    expect(cellText({ key: "trips", label: "Trips", type: "integer" }, 1234)).toBe("1,234");
    expect(cellText({ key: "x", label: "X", type: "duration" }, 125)).toBe("2 h 5 min");
    expect(cellText({ key: "day", label: "Day", type: "date" }, "2026-11-28")).toBe("28 Nov 2026");
    expect(cellText({ key: "at", label: "At", type: "datetime" }, "2026-11-28 14:30")).toMatch(/28 Nov/);
    expect(cellText({ key: "x", label: "X" }, null)).toBe("—");
  });
});

describe("settings", () => {
  it("are read from the server's shape and written back to it", () => {
    const s = readSettings(SETTINGS);
    expect(s).toMatchObject({ maxTripHours: 72, overdueGraceMinutes: 30, bookingDaysAhead: 30, notifyEmails: "" });
    expect(readSettings({ ...SETTINGS, maxTripHours: 0 }).maxTripHours).toBeNull();
    const body = settingsBody({ ...s, maxTripHours: null, notifyEmails: "a@b.in, c@d.in" });
    expect(body).toMatchObject({ maxTripHours: 0, notifyEmails: ["a@b.in", "c@d.in"] });
    expect(body.serviceIntervals).toEqual([
      { categoryId: 1, days: 90, km: 3000 },
      { categoryId: 2, days: 180, km: 10000 },
      { categoryId: 3, days: null, km: null },
    ]);
  });

  it("name the problems of the form", () => {
    const s = readSettings(SETTINGS);
    expect(settingsProblems(s)).toEqual({});
    expect(settingsProblems({ ...s, overdueGraceMinutes: Number.NaN }).overdueGraceMinutes).toBeDefined();
    expect(settingsProblems({ ...s, notifyOverdueEmail: true }).notifyEmails).toBe("Enter at least one email address.");
    expect(settingsProblems({ ...s, notifyEmails: "not-an-email" }).notifyEmails).toMatch(/do not look like/);
  });
});

describe("the readers", () => {
  it("give each alert its list, and the cards their alerts", () => {
    const d = readDashboard(DASHBOARD);
    expect(d.alerts.map((a) => a.group)).toEqual(["documents", "licences"]);
    expect(d.counts.inUse).toBe(2);
    expect(d.charts.tripsPerDay[6]).toMatchObject({ count: 6, hours: 12 });
    expect(d.vehicles[0].alerts[0].group).toBe("documents");
  });

  it("split the booking window's vehicles into free and busy with the reason", () => {
    const a = readAvailability({ vehicles: AVAILABILITY_ROWS, employeeConflict: null });
    expect(a.vehicles.map((v) => v.id)).toEqual([1]);
    expect(a.unavailable[0]).toMatchObject({ reason: "Booked for Ravi Shankar" });
    expect(a.unavailable[0].conflict?.id).toBe(24);
  });

  it("read a vehicle's availability flat and fill the profile's trips with their vehicle", () => {
    const v = readVehicle({
      id: 1,
      registrationNo: "X",
      status: "active",
      availability: { status: "in_use", statusLabel: "In use" },
    });
    expect(v).toMatchObject({ availability: "in_use", availabilityLabel: "In use" });
    expect(availabilityOf({ ...v, availability: null, status: "under_service" })).toBe("service");
    const detail = readVehicleDetail({
      ...CARDS[0],
      status: "active",
      trips: [{ id: 3, startAt: "x" }],
      service: [{ id: 4 }],
      permanentHistory: [{ id: 5, employee: null, driver: null, fromDate: "2026-11-01", toDate: null, reason: "r" }],
    });
    expect(detail.trips[0].vehicle.registrationNo).toBe("TN 38 AB 1234");
    expect(detail.service[0].vehicle.id).toBe(1);
    expect(detail.permanent?.since).toBe("2026-11-01");
  });
});

describe("the addresses", () => {
  it("keep each tab and each profile tab in the path", () => {
    expect(vehicleTabPath("service")).toBe("/hr/vehicles/service");
    expect(vehicleTabOf("/hr/vehicles/reports")).toBe("reports");
    expect(vehicleTabOf("/hr/vehicles")).toBeNull();
    expect(vehicleTabOf("/hr/vehicles/nope")).toBeNull();
    expect(profilePath(12, "service")).toBe("/hr/vehicles/fleet/12/service");
    expect(profileAddress("/hr/vehicles/fleet/12/activity")).toEqual({ id: 12, tab: "activity" });
    expect(profileAddress("/hr/vehicles/fleet/12")).toEqual({ id: 12, tab: null });
    expect(profileAddress("/hr/vehicles/fleet")).toBeNull();
    expect(vehicleTabOf("/hr/vehicles/fleet/12/activity")).toBe("fleet");
  });
});
