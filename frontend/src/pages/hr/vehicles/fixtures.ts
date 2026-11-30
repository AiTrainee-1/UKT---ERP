// Test data of Company Vehicle in the server's own shapes (api-database-reference.md "Company Vehicle (vehicles/; migration
// 0200)"), shared by the render tests.

const today = new Date();
const pad = (n: number) => String(n).padStart(2, "0");
/** Today at hh:mm, as the server writes it (ISO with the India offset is what it sends; a local ISO is enough here). */
export const at = (h: number, m = 0, dayOffset = 0) => {
  const d = new Date(today);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
export const day = (offset = 0) => {
  const d = new Date(today);
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const CATEGORIES = [
  {
    id: 1,
    name: "Two-Wheeler",
    group: "two_wheeler",
    groupLabel: "Two-wheeler",
    icon: "Bike",
    isActive: true,
    sort: 1,
    serviceIntervalDays: 90,
    serviceIntervalKm: 3000,
    vehicleCount: 1,
  },
  {
    id: 2,
    name: "Car",
    group: "four_wheeler_other",
    groupLabel: "Four-wheeler / other",
    icon: "Car",
    isActive: true,
    sort: 2,
    serviceIntervalDays: 180,
    serviceIntervalKm: 10000,
    vehicleCount: 3,
  },
  {
    id: 3,
    name: "Lorry",
    group: "four_wheeler_other",
    groupLabel: "Four-wheeler / other",
    icon: "Truck",
    isActive: false,
    sort: 3,
    serviceIntervalDays: null,
    serviceIntervalKm: null,
    vehicleCount: 1,
  },
];
const mini = (c: (typeof CATEGORIES)[number]) => ({ id: c.id, name: c.name, group: c.group, icon: c.icon });

export const person = (id: number, name: string, code: string) => ({
  id,
  name,
  employeeCode: code,
  department: "Sales",
  phone: "9876543210",
  photoUrl: null,
});
export const ARUN = person(7, "Arun Kumar", "30085");
export const RAVI = person(8, "Ravi Shankar", "30086");
export const MEENA = person(9, "Meena Devi", "30090");

export const DRIVER = {
  id: 5,
  name: "Murugan",
  phone: "9000000001",
  employeeId: null,
  licenceNo: "TN3820190001",
  licenceExpiry: day(20),
  photoUrl: null,
};

const brief = (id: number, employee: unknown, start: string, end: string, extra: Record<string, unknown> = {}) => ({
  id,
  employee,
  driver: null,
  startAt: start,
  expectedReturnAt: end,
  purpose: "Bank visit",
  destination: "Coimbatore",
  status: "active",
  overdueMinutes: 0,
  ...extra,
});

/** The dashboard cards: one in each of the owner's colours. */
export const CARDS = [
  {
    id: 1,
    registrationNo: "TN 38 AB 1234",
    name: "Sales car 1",
    make: "Maruti",
    model: "Ertiga",
    vehicleColour: "White",
    category: mini(CATEGORIES[1]),
    branch: { id: 1, name: "Head Office", code: "HO", unit: "HO" },
    photoUrl: null,
    status: "available",
    statusLabel: "Available",
    colour: "green",
    operationalStatus: "active",
    permanent: null,
    currentTrip: null,
    nextTrip: brief(23, RAVI, at(15), at(18), { status: "scheduled" }),
    openService: null,
    alerts: [
      {
        kind: "insurance",
        label: "Insurance expires in 12 days",
        documentLabel: "Insurance",
        dueDate: day(12),
        daysLeft: 12,
        severity: "due",
      },
    ],
  },
  {
    id: 2,
    registrationNo: "TN 38 CD 5678",
    name: "Sales car 2",
    make: "Toyota",
    model: "Innova",
    vehicleColour: "Silver",
    category: mini(CATEGORIES[1]),
    branch: { id: 1, name: "Head Office", code: "HO", unit: "HO" },
    photoUrl: null,
    status: "in_use",
    statusLabel: "In use",
    colour: "blue",
    operationalStatus: "active",
    permanent: null,
    currentTrip: { ...brief(21, ARUN, at(9), at(23, 30)), driver: DRIVER },
    nextTrip: null,
    openService: null,
    alerts: [],
  },
  {
    id: 3,
    registrationNo: "TN 38 EF 9012",
    name: "Delivery bike",
    make: "Honda",
    model: "Activa",
    vehicleColour: "Red",
    category: mini(CATEGORIES[0]),
    branch: { id: 2, name: "Unit 2", code: "U2", unit: "U-2" },
    photoUrl: null,
    status: "overdue",
    statusLabel: "Overdue return",
    colour: "red",
    operationalStatus: "active",
    permanent: null,
    currentTrip: brief(22, RAVI, at(6), at(7), { status: "overdue", overdueMinutes: 80 }),
    nextTrip: null,
    openService: null,
    alerts: [],
  },
  {
    id: 4,
    registrationNo: "TN 38 GH 3456",
    name: "MD car",
    make: "Honda",
    model: "City",
    vehicleColour: "Black",
    category: mini(CATEGORIES[1]),
    branch: null,
    photoUrl: null,
    status: "permanent",
    statusLabel: "Permanently assigned",
    colour: "purple",
    operationalStatus: "active",
    permanent: { id: 41, employee: MEENA, driver: DRIVER, since: day(-30), reason: "MD's car" },
    currentTrip: null,
    nextTrip: null,
    openService: null,
    alerts: [],
  },
  {
    id: 5,
    registrationNo: "TN 38 JK 7890",
    name: "Goods lorry",
    make: "Tata",
    model: "407",
    vehicleColour: "Blue",
    category: mini(CATEGORIES[2]),
    branch: null,
    photoUrl: null,
    status: "service",
    statusLabel: "Under service / maintenance",
    colour: "orange",
    operationalStatus: "under_maintenance",
    permanent: null,
    currentTrip: null,
    nextTrip: null,
    openService: {
      id: 31,
      type: "repair",
      typeLabel: "Repair",
      reason: "Brake noise",
      startDate: day(-1),
      expectedCompletion: day(2),
    },
    alerts: [],
  },
];

export const DASHBOARD = {
  date: day(),
  generatedAt: at(12),
  graceMinutes: 30,
  counts: {
    total: 5,
    available: 1,
    inUse: 2,
    permanent: 1,
    temporaryToday: 3,
    service: 1,
    retired: 0,
    inactive: 0,
    overdue: 1,
  },
  vehicles: CARDS,
  today: [
    {
      vehicleId: 2,
      registrationNo: "TN 38 CD 5678",
      name: "Sales car 2",
      category: mini(CATEGORIES[1]),
      status: "in_use",
      trips: [
        {
          id: 21,
          startAt: at(9),
          end: at(17),
          expectedReturnAt: at(17),
          actualReturnAt: null,
          employee: ARUN,
          driver: DRIVER,
          purpose: "Bank visit",
          status: "active",
          colour: "blue",
        },
      ],
    },
  ],
  charts: {
    byStatus: [
      { status: "available", label: "Available", colour: "green", count: 1 },
      { status: "in_use", label: "In use", colour: "blue", count: 1 },
      { status: "overdue", label: "Overdue return", colour: "red", count: 1 },
      { status: "permanent", label: "Permanently assigned", colour: "purple", count: 1 },
      { status: "service", label: "Under service / maintenance", colour: "orange", count: 1 },
      { status: "inactive", label: "Inactive", colour: "grey", count: 0 },
      { status: "retired", label: "Retired", colour: "grey", count: 0 },
    ],
    tripsPerDay: Array.from({ length: 7 }, (_, i) => ({
      date: day(i - 6),
      label: "Mon",
      trips: i,
      hours: i * 2,
    })),
  },
  alerts: {
    documents: [
      {
        vehicleId: 1,
        registrationNo: "TN 38 AB 1234",
        vehicleName: "Sales car 1",
        kind: "insurance",
        label: "Insurance expires in 12 days",
        documentLabel: "Insurance",
        dueDate: day(12),
        daysLeft: 12,
        severity: "due",
      },
    ],
    licences: [
      {
        driverId: 5,
        driverName: "Murugan",
        licenceNo: "TN3820190001",
        kind: "licence",
        label: "Driving licence expires in 20 days",
        dueDate: day(20),
        daysLeft: 20,
        severity: "due",
      },
    ],
    serviceDue: [],
  },
};

export const LOOKUPS = {
  categories: CATEGORIES,
  vehicles: CARDS.map((c) => ({
    id: c.id,
    registrationNo: c.registrationNo,
    name: c.name,
    category: c.category,
    status: c.operationalStatus,
    branchId: c.branch?.id ?? null,
  })),
  drivers: [{ ...DRIVER, isActive: true }],
  branches: [
    { id: 1, name: "Head Office", code: "HO", unit: "HO" },
    { id: 2, name: "Unit 2", code: "U2", unit: "U-2" },
  ],
  fuelTypes: [
    { key: "petrol", label: "Petrol" },
    { key: "diesel", label: "Diesel" },
  ],
  rules: {
    maxTripHours: 72,
    overdueGraceMinutes: 30,
    requirePurpose: true,
    allowTempOnPermanent: false,
    oneActivePerEmployee: false,
    bookingDaysAhead: 30,
  },
  unitScoped: false,
};

export const SETTINGS = {
  maxTripHours: 72,
  overdueGraceMinutes: 30,
  requirePurpose: true,
  allowTempOnPermanent: false,
  oneActivePerEmployee: false,
  bookingDaysAhead: 30,
  documentAlertDays: 30,
  licenceAlertDays: 30,
  serviceAlertDays: 15,
  serviceAlertKm: 500,
  notifyOverdueEmail: false,
  notifyEmails: [],
  serviceIntervals: CATEGORIES.map((c) => ({
    categoryId: c.id,
    categoryName: c.name,
    isActive: c.isActive,
    days: c.serviceIntervalDays,
    km: c.serviceIntervalKm,
  })),
  updatedBy: "Asha",
  updatedAt: at(9),
};

const vehicleMini = (id: number) => LOOKUPS.vehicles.find((v) => v.id === id)!;

export const trip = (id: number, vehicleId: number, extra: Record<string, unknown> = {}) => ({
  id,
  vehicleId,
  vehicle: vehicleMini(vehicleId),
  employee: ARUN,
  driver: null,
  startAt: at(9),
  expectedReturnAt: at(17),
  actualReturnAt: null,
  end: at(17),
  status: "active",
  statusLabel: "Out now",
  colour: "blue",
  overdueMinutes: 0,
  durationMinutes: 480,
  purpose: "Bank visit",
  destination: "Coimbatore",
  startOdometer: 12000,
  endOdometer: null,
  distanceKm: null,
  notes: "",
  returnRemarks: "",
  holderReleased: false,
  ...extra,
});

export const SERVICE_RECORD = {
  id: 31,
  vehicleId: 5,
  vehicle: vehicleMini(5),
  type: "repair",
  typeLabel: "Repair",
  reason: "Brake noise",
  providerName: "Sri Murugan Motors",
  providerPhone: "9000000002",
  startDate: day(-1),
  expectedCompletion: day(2),
  actualCompletion: null,
  odometer: 45000,
  costParts: 1200,
  costLabour: 300,
  costTotal: 1500,
  invoiceUrl: "/api/vehicles/service/31/invoice",
  invoiceName: "bill.pdf",
  notes: "",
  status: "open",
  statusLabel: "Open",
  isOverdue: false,
};

export const AVAILABILITY_ROWS = [
  {
    ...vehicleMini(1),
    photoUrl: null,
    branch: null,
    available: true,
    needsHolderRelease: false,
    reason: null,
    reasonLabel: null,
    conflict: null,
    permanent: null,
  },
  {
    ...vehicleMini(2),
    photoUrl: null,
    branch: null,
    available: false,
    needsHolderRelease: false,
    reason: "overlap",
    reasonLabel: "Booked for Ravi Shankar",
    conflict: trip(24, 2, { employee: RAVI, status: "scheduled" }),
    permanent: null,
  },
];

export const REPORT = {
  kind: "availability",
  title: "Vehicle availability",
  description: "Every vehicle and what it was doing at one moment.",
  columns: [
    { key: "registrationNo", label: "Registration", type: "text", total: null },
    { key: "status", label: "Status", type: "badge", total: null },
    { key: "tripHours", label: "Hours", type: "hours", total: "sum" },
    { key: "costTotal", label: "Cost", type: "currency", total: "sum" },
  ],
  rows: [
    { registrationNo: "TN 38 AB 1234", status: "Available", tripHours: 2.5, costTotal: 1500, statusKey: "available" },
    { registrationNo: "TN 38 CD 5678", status: "In use", tripHours: 4, costTotal: 2500.5, statusKey: "in_use" },
  ],
  totals: { tripHours: 6.5, costTotal: 4000.5 },
  summary: [{ label: "Vehicles", value: 2, format: "integer" }],
  notes: [],
  filters: [{ label: "As of", value: "28-Nov-2026 12:00" }],
  rowCount: 2,
  generatedAt: at(12),
};
