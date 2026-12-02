import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lockMutatingControls } from "@/lib/view-only-lock";
import {
  apiError,
  bodiesOf,
  click,
  freezeClock,
  installBrowserStubs,
  installWorld,
  mountPage,
  must,
  params,
  q,
  settle,
  text,
  typeInto,
  unmountPage,
  waitFor,
  type World,
} from "../harness";
import { choose, lastQuery, rowKeys, rowOf } from "./leave-test-utils";

// The balance and the credits of the claim workflow in jsdom (Compensation Leave B): every employee's EARNED / USED /
// WAITING / AVAILABLE with its filters, the drawer with every entry behind a balance (and the claim that made it), Use
// balance (a request on the employee's behalf that goes to the Department Head), HR's direct Redeem (kept), and Credits:
// every credit and debit of the balances with its filters and links, with the earlier Alternative-Day credits below.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn() }));

vi.mock("@/components/HrLayout", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ token: "t", user: null }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));

let world: World;

beforeAll(installBrowserStubs);

beforeEach(() => {
  vi.clearAllMocks();
  freezeClock();
  world = installWorld(h.fetch);
  // a redemption takes the shifts off the balance at once, as the server does
  world.on.set("POST /api/compensation/balance/redeem", (call) => {
    const row = world.balances.find((b) => b.employeeId === call.body.employeeId)!;
    row.used = Math.round((row.used + Number(call.body.shifts)) * 100) / 100;
    row.available = Math.round((row.available - Number(call.body.shifts)) * 100) / 100;
    return {
      entry: {
        id: 77,
        type: "debit",
        shifts: call.body.shifts,
        date: call.body.date,
        source: "redemption",
        note: null,
        createdBy: "Meena",
        createdAt: null,
        counted: true,
      },
      balance: row.available,
    };
  });
});

afterEach(() => {
  expect(world.unexpected).toEqual([]);
  unmountPage();
  vi.useRealTimers();
});

const HOLIDAY = "/hr/compensation/compensation-leave/holiday-work";
const BALANCE_PATH = `${HOLIDAY}/balance`;
const CREDITS_PATH = `${HOLIDAY}/credits`;
const BALANCE_API = "/api/compensation/balance";
const LEDGER_API = "/api/compensation/ledger";
const REDEEM = "/api/compensation/balance/redeem";
const USE = "/api/compensation/use";
const CALENDAR = "/api/compensation/placements/calendar";
const PLACE = "/api/compensation/placements";

const balanceReady = () => rowKeys("balance-table").length > 0;
const ledgerReady = () => rowKeys("ledger-table").length > 0;

async function openBalance(url = BALANCE_PATH) {
  mountPage(url);
  await waitFor(balanceReady, "the balances");
}

async function openCredits(url = CREDITS_PATH) {
  mountPage(url);
  await waitFor(ledgerReady, "the credits");
}

const button = (id: string) => must(id) as HTMLButtonElement;
const input = (id: string) => must(id) as HTMLInputElement;
const balanceAsked = () =>
  lastQuery(
    world.requests().filter((r) => !r.includes("employeeId=")),
    BALANCE_API,
  )!;
// the list's own request (Credits also counts the expired debits apart, with source=expired)
const ledgerAsked = () =>
  lastQuery(
    world.requests().filter((r) => !r.includes("source=expired")),
    LEDGER_API,
  )!;

describe("the balances", () => {
  it("are their own nested subtab: the claim form, the claims and the credits are not on it", async () => {
    await openBalance();
    for (const other of ["claim-form", "claim-list", "credits-part"]) expect(q(other), other).toBeNull();
  });

  it("list every employee's earned, used, waiting and available shifts, a page of 25", async () => {
    await openBalance();
    expect(Object.fromEntries(balanceAsked())).toEqual({ page: "1", pageSize: "25" });
    expect(rowKeys("balance-table")).toEqual(["21", "24", "26"]);
    const fara = text(rowOf("balance-table", 21));
    expect(fara).toContain("Fara Khan");
    expect(fara).toContain("Cutting");
    expect(text(q("balance-available-E21"))).toBe("1 shift");
    expect(text(q("balance-available-E24"))).toBe("0.25 shifts");
    // the columns, in order: earned 2, used 0.50, expired 0 (2026-12-02: apart from used), waiting 0.50, available 1
    const cells = [...rowOf("balance-table", 21)!.querySelectorAll("td")].map(text);
    expect(cells.slice(1, 6)).toEqual(["2", "0.50", "0", "0.50", "1 shift"]);
    expect(cells[6]).toBe("12 Oct 2026");
  });

  it("total them in the tiles", async () => {
    await openBalance();
    expect(text(q("balance-kpi-people-value"))).toBe("2");
    expect(text(q("balance-kpi-earned-value"))).toBe("4");
    expect(text(q("balance-kpi-used-value"))).toBe("2.25");
    expect(text(q("balance-kpi-pending-value"))).toBe("0.50");
    expect(text(q("balance-kpi-total-value"))).toBe("1.25");
    // what expired is its own tile (every row is on this page, so the page adds them up when the server does not)
    expect(text(q("balance-kpi-expired-value"))).toBe("0");
  });

  it("show what expired apart from what was used, in the list and in the tiles (2026-12-02)", async () => {
    world.balances[0] = { ...world.balances[0], expired: 0.5 };
    await openBalance();
    const cells = [...rowOf("balance-table", 21)!.querySelectorAll("td")].map(text);
    // earned, used, EXPIRED, waiting, available
    expect(cells.slice(1, 6)).toEqual(["2", "0.50", "0.50", "0.50", "1 shift"]);
    expect(text(q("balance-kpi-expired-value"))).toBe("0.50");
    expect(text(q("balance-kpi-used-value"))).toBe("2.25");
  });

  it("say how a balance comes about", async () => {
    await openBalance();
    const card = text(q("balance-card"));
    expect(card).toContain("Shifts earned from approved claims and earlier credits");
    expect(card).toContain("what is waiting for approval");
    expect(card).toContain("Expired, never counted as used");
  });

  it("filter by department, branch and name or code, each one asking the server", async () => {
    await openBalance();
    choose("balance-dept", "1");
    await waitFor(() => balanceAsked().get("departmentId") === "1", "the department");
    await waitFor(() => rowKeys("balance-table").join() === "24,26", "Sales");
    choose("balance-branch", "2");
    await waitFor(() => balanceAsked().get("branchId") === "2", "the branch");
    typeInto(must("balance-search") as HTMLInputElement, "indu");
    await waitFor(() => balanceAsked().get("q") === "indu", "the search");
    await waitFor(() => rowKeys("balance-table").join() === "24", "Indu");
    expect(params()).toMatchObject({ baldept: "1", balbranch: "2", balq: "indu" });
    typeInto(must("balance-search") as HTMLInputElement, "zzz");
    await waitFor(() => text(q("balance-table")).includes("Nobody matches the filters"), "nobody");
  });

  it("show the shape of the list while it loads, and an error with a Retry", async () => {
    const release = world.hold(BALANCE_API);
    mountPage(BALANCE_PATH);
    await waitFor(() => !!q("balance-card"), "the card");
    expect(must("balance-table").getAttribute("aria-busy")).toBe("true");
    release();
    await waitFor(balanceReady, "the balances");
    unmountPage();

    world.failing.set(BALANCE_API, { status: 500 });
    mountPage(BALANCE_PATH);
    await waitFor(() => text(q("balance-table")).includes("Could not load the balances"), "the error");
    world.failing.clear();
    click([...must("balance-table").querySelectorAll("button")].find((b) => text(b) === "Try again"));
    await waitFor(balanceReady, "the balances");
  });

  it("explain that nobody has one yet", async () => {
    world.balances = [];
    mountPage(BALANCE_PATH);
    await waitFor(() => text(q("balance-table")).includes("Nobody has a balance yet"), "the empty state");
  });
});

describe("the drawer of a balance", () => {
  it("opens from a row: the four figures, the request still waiting and every entry with its claim", async () => {
    await openBalance();
    click(rowOf("balance-table", 21));
    expect(params().balemp).toBe("21");
    await waitFor(() => !!q("ledger-table") && !!q("ledger-waiting"), "the entries");
    const drawer = text(q("ledger-dialog"));
    expect(drawer).toContain("Balance of Fara Khan");
    expect(drawer).toContain("E21 · 1 shift available");
    expect(text(q("ledger-earned-value"))).toBe("2");
    expect(text(q("ledger-used-value"))).toBe("0.50");
    expect(text(q("ledger-pending-value"))).toBe("0.50");
    expect(text(q("ledger-available-value"))).toBe("1");
    // the use of the balance waiting for the HOD, with its link
    expect(text(q("ledger-waiting"))).toContain("0.50 shifts on 16 Oct 2026 · HOD: Suresh Raj");
    expect(must("ledger-waiting-3007").getAttribute("href")).toBe(
      `${HOLIDAY}/claims?hmonth=all&hkind=all&hemp=21&hclaim=3007`,
    );
    const pending = lastQuery(world.requests(), "/api/compensation/claims")!;
    expect(Object.fromEntries(pending)).toMatchObject({
      employeeId: "21",
      kind: "use_balance",
      status: "pending",
      anyMonth: "1",
    });
    const rows = [...must("ledger-table").querySelectorAll("tbody tr")].map(text);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("9 Oct 2026");
    expect(rows[0]).toContain("Redeemed as a day off (by HR)");
    expect(rows[0]).toContain("−0.50");
    expect(rows[1]).toContain("Sunday / holiday work (approved claim)");
    expect(rows[1]).toContain("+1");
    expect(must("ledger-claim-2990").getAttribute("href")).toBe(
      `${HOLIDAY}/redeemed?hmonth=all&hkind=all&hemp=21&hclaim=2990`,
    );
    expect(rows[2]).toContain("Earlier Alternative-Day credit");
    expect(must("ledger-credits-link").getAttribute("href")).toBe(`${HOLIDAY}/credits?lmonth=all&lemp=21`);
  });

  it("lists each credit with its claim window, what can be used today, and the expiry's debit with its note (2026-12-01)", async () => {
    world.ledgers[21] = {
      ...world.ledgers[21],
      usableNow: 0.5,
      expiring: [{ shifts: 0.5, expiresOn: "2026-11-08", label: "Claim by 8 Nov (for an October day)" }],
      credits: [
        {
          key: "ledger-2990",
          label: "Sunday worked on Sun 4 Oct",
          earnedOn: "2026-10-04",
          usableFrom: "2026-10-01",
          usableUntil: "2026-10-31",
          expiresOn: "2026-11-08",
          claimBy: "2026-11-08",
          shifts: 1,
          used: 0.5,
          expired: 0,
          reserved: 0,
          left: 0.5,
          free: 0.5,
        },
        {
          key: "legacy-12",
          label: "Earlier Alternative-Day credit of 9 Sep",
          earnedOn: "2026-09-09",
          usableFrom: "2026-09-01",
          expiresOn: "2026-09-30",
          shifts: 1,
          used: 0,
          expired: 1,
          reserved: 0,
          left: 0,
          free: 0,
        },
      ],
      entries: [
        {
          id: 4100,
          type: "debit",
          shifts: 1,
          date: "2026-09-30",
          source: "expired",
          sourceLabel: "Expired",
          expired: true,
          note: "Expired: Alternative Day of 9 Sep, 1.00 shift not used by 30 Sep",
          createdBy: "System (compensation expiry)",
          createdAt: "2026-10-01T00:10:00+05:30",
          counted: true,
        },
        ...world.ledgers[21].entries,
      ],
    };
    await openBalance();
    click(rowOf("balance-table", 21));
    await waitFor(() => !!q("ledger-credits-table"), "the credits");
    expect(text(q("ledger-usable-now"))).toContain("0.50 shifts can be used today.");
    expect(text(q("ledger-usable-now"))).toContain("0.50 shifts to claim by 8 Nov (for an October day).");
    const open = text(q("ledger-credit-ledger-2990"));
    expect(open).toContain("Sunday worked on Sun 4 Oct");
    expect(open).toContain("Claim by 8 Nov 2026");
    expect(open).toContain("for an October day");
    expect(open).toContain("0.50");
    expect(text(q("ledger-credit-legacy-12"))).toContain("Expired on 30 Sep");
    const expired = text(q("ledger-expired-4100"));
    expect(expired).toContain("Expired: not used in its claim window");
    expect(expired).toContain("Expired: Alternative Day of 9 Sep, 1.00 shift not used by 30 Sep");
    expect(expired).toContain("−1");
  });

  it("opens from a link on the employee, and says when there is no entry", async () => {
    await openBalance(`${BALANCE_PATH}?balemp=24`);
    await waitFor(() => !!q("ledger-empty"), "the empty entries");
    expect(text(q("ledger-dialog"))).toContain("Balance of Indu Nair");
  });

  it("follows the link of an entry to its claim", async () => {
    await openBalance(`${BALANCE_PATH}?balemp=21`);
    await waitFor(() => !!q("ledger-claim-2990"), "the entries");
    click(must("ledger-claim-2990"));
    // an approved claim is under Redeemed, every kind (2026-12-02)
    await waitFor(() => window.location.pathname === `${HOLIDAY}/redeemed`, "Redeemed");
    expect(params()).toEqual({ hmonth: "all", hkind: "all", hemp: "21", hclaim: "2990" });
  });

  it("is open to a View Only role", async () => {
    await openBalance();
    lockMutatingControls(document.body);
    await settle();
    click(rowOf("balance-table", 21));
    await waitFor(() => !!q("ledger-table"), "the entries");
  });
});

describe("Use balance: a day off HR chooses on the calendar, for the Department Head then HR", () => {
  it("opens the calendar of the balance, from the row and from the drawer", async () => {
    await openBalance(`${BALANCE_PATH}?balemp=21`);
    click(must("balance-use-E21"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    expect(text(q("pc-title"))).toBe("Compensation balance for Fara Khan");
    expect(text(q("pc-source-figures"))).toBe("Total 1.00 · placed 0.00 · left 1.00");
    expect(lastQuery(world.requests(), CALENDAR)?.get("source")).toBe("balance");
    expect(lastQuery(world.requests(), CALENDAR)?.get("employeeId")).toBe("21");
    // the old free-date form is gone
    expect(q("use-dialog")).toBeNull();
  });

  it("opens it from the drawer too", async () => {
    await openBalance(`${BALANCE_PATH}?balemp=21`);
    await waitFor(() => !!q("ledger-table"), "the drawer");
    click(must("ledger-use"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    expect(text(q("pc-title"))).toBe("Compensation balance for Fara Khan");
  });

  it("sends the chosen day to the Department Head, then the balance shows it waiting", async () => {
    await openBalance();
    click(must("balance-use-E21"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    click(must("pc-day-2026-10-20"));
    click(must("pc-amount-0.50"));
    typeInto(must("pc-reason") as HTMLTextAreaElement, "Family function");
    click(must("pc-send"));
    await waitFor(() => bodiesOf(world, "POST", PLACE).length === 1, "the request");
    expect(bodiesOf(world, "POST", PLACE)[0]).toEqual({
      employeeId: 21,
      source: { type: "balance" },
      useDate: "2026-10-20",
      shifts: 0.5,
      reason: "Family function",
    });
    expect(bodiesOf(world, "POST", USE)).toEqual([]);
    await waitFor(() => !q("pc-dialog"), "the dialog to close");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Sent to the Department Head" }));
    // every Compensation list is read again: the balance now shows 1 shift waiting and 0.50 available
    await waitFor(() => text(q("balance-available-E21")) === "0.50 shifts", "the new balance");
    expect([...rowOf("balance-table", 21)!.querySelectorAll("td")].map(text)[4]).toBe("1");
  });

  it("never offers more than is available, and not at all when nothing is", async () => {
    await openBalance();
    expect(button("balance-use-E26").disabled).toBe(true);
    expect(button("balance-use-E26").title).toBe("Nothing available to use");
    click(must("balance-use-E24"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    click(must("pc-day-2026-10-20"));
    expect(must("pc-amount-0.25").getAttribute("aria-checked")).toBe("true");
    for (const choice of ["0.50", "0.75", "1.00"]) expect(button(`pc-amount-${choice}`).disabled).toBe(true);
  });

  it("shows the server's sentence when the day cannot be used, and stays open", async () => {
    world.on.set(`POST ${PLACE}`, () =>
      apiError(400, {
        error: "Fara Khan is on Casual Leave on Tue 20 Oct 2026: choose another day.",
        code: "date_not_allowed",
      }),
    );
    await openBalance();
    click(must("balance-use-E21"));
    await waitFor(() => !!q("pc-calendar"), "the calendar");
    click(must("pc-day-2026-10-20"));
    click(must("pc-send"));
    await waitFor(() => !!q("pc-error"), "the refusal");
    expect(text(q("pc-error"))).toContain("on Casual Leave on Tue 20 Oct 2026");
    expect(q("pc-dialog")).not.toBeNull();
  });
});

describe("Redeem: HR's direct day off, kept", () => {
  it("redeems from what is available and closes", async () => {
    await openBalance();
    click(must("balance-redeem-E21"));
    await waitFor(() => !!q("redeem-dialog"), "the dialog");
    expect(text(q("redeem-dialog"))).toContain("Redeem now (HR, without the Department Head): Fara Khan");
    expect(text(q("redeem-dialog"))).toContain("it does not go to the Department Head for approval");
    expect(text(q("redeem-balance"))).toBe("1 shift");
    typeInto(input("redeem-date"), "2026-10-15");
    click(must("redeem-shifts-0.5"));
    expect(text(q("redeem-summary"))).toContain("The balance goes from 1 to 0.50.");
    click(must("redeem-submit"));
    await waitFor(() => bodiesOf(world, "POST", REDEEM).length === 1, "the request");
    expect(bodiesOf(world, "POST", REDEEM)[0]).toEqual({ employeeId: 21, date: "2026-10-15", shifts: 0.5 });
    await waitFor(() => !q("redeem-dialog"), "the dialog to close");
    await waitFor(() => text(q("balance-available-E21")) === "0.50 shifts", "the new balance");
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Day off recorded" }));
  });

  it("takes the shifts once when the button is clicked twice in a row", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.on.set(`POST ${REDEEM}`, async () => {
      await gate;
      return {
        entry: {
          id: 77,
          type: "debit",
          shifts: 0.5,
          date: "2026-10-15",
          source: "redemption",
          note: null,
          createdBy: "Meena",
          createdAt: null,
          counted: true,
        },
        balance: 0.5,
      };
    });
    await openBalance();
    click(must("balance-redeem-E21"));
    await waitFor(() => !!q("redeem-dialog"), "the dialog");
    typeInto(input("redeem-date"), "2026-10-15");
    click(must("redeem-shifts-0.5"));
    const submit = must("redeem-submit");
    act(() => {
      submit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      submit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await settle(20);
    expect(bodiesOf(world, "POST", REDEEM)).toHaveLength(1);
    release();
    await waitFor(() => !q("redeem-dialog"), "the dialog to close");
    expect(bodiesOf(world, "POST", REDEEM)).toHaveLength(1);
  });

  it("says plainly that HR redeems now, without the Department Head, while Use balance goes to the Department Head", async () => {
    await openBalance(`${BALANCE_PATH}?balemp=21`);
    expect(text(button("balance-redeem-E21"))).toBe("Redeem now (HR, without the Department Head)");
    expect(button("balance-redeem-E21").title).toBe(
      "Redeem now (HR, without the Department Head): create a day off for Fara Khan from the balance at once, with no Department Head approval",
    );
    expect(text(button("balance-use-E21"))).toBe("Use balance");
    expect(button("balance-use-E21").title).toBe(
      "Use balance: choose a day off for Fara Khan on the calendar and send it to the Department Head, then HR",
    );
    await waitFor(() => !!q("ledger-table"), "the drawer");
    expect(text(button("ledger-redeem"))).toBe("Redeem now (HR, without the Department Head)");
    expect(text(button("ledger-use"))).toBe("Use balance");
  });

  it("is not offered for nothing, and the drawer offers it too", async () => {
    await openBalance(`${BALANCE_PATH}?balemp=21`);
    expect(button("balance-redeem-E26").disabled).toBe(true);
    expect(button("balance-redeem-E26").title).toBe("Nothing to redeem");
    await waitFor(() => !!q("ledger-table"), "the drawer");
    click(must("ledger-redeem"));
    await waitFor(() => !!q("redeem-dialog"), "the dialog");
    expect(text(q("redeem-balance"))).toBe("1 shift");
  });
});

describe("what pauses Use balance and Redeem", () => {
  it("pauses both, with the reason, while the master switch is off, and keeps everything readable", async () => {
    world.settings.compensationFeatureEnabled = false;
    await openBalance();
    await waitFor(() => button("balance-redeem-E21").disabled, "the pause");
    expect(button("balance-redeem-E21").title).toMatch(/switched off in Settings → Payroll/);
    expect(button("balance-use-E21").disabled).toBe(true);
    expect(rowKeys("balance-table")).toHaveLength(3);
  });

  it("locks Use balance and Redeem for a View Only role", async () => {
    await openBalance();
    expect(button("balance-redeem-E21").title).toMatch(/create a day off/);
    expect(button("balance-use-E21").title).toMatch(/choose a day off/);
    lockMutatingControls(document.body);
    await settle();
    expect(button("balance-redeem-E21").disabled).toBe(true);
    expect(button("balance-use-E21").disabled).toBe(true);
  });
});

describe("Credits: every credit and debit", () => {
  it("counts what expired apart from the days off taken, and filters on it (2026-12-02)", async () => {
    world.ledger.push({
      ...world.ledger[0],
      id: 31,
      type: "debit",
      source: "expired",
      sourceLabel: "Expired",
      shifts: 0.5,
      date: "2026-10-09",
      claim: null,
      counted: true,
    });
    await openCredits();
    await waitFor(() => text(q("ledger-kpi-expired-value")) === "1", "the expired count");
    expect(text(q("ledger-kpi-expired"))).toContain("−0.50 shifts, not used in time");
    expect(
      world
        .requests()
        .some((r) => r.startsWith(`${LEDGER_API}?`) && r.includes("source=expired") && r.includes("entryType=debit")),
    ).toBe(true);
    click(must("ledger-kpi-expired"));
    expect(params().lsource).toBe("expired");
    await waitFor(() => rowKeys("ledger-table").join() === "31", "the expired entries");
    expect(text(rowOf("ledger-table", 31))).toContain("Expired: not used in its claim window");
  });

  it("lists the month's entries, newest first, with the claim behind each", async () => {
    await openCredits();
    expect(Object.fromEntries(ledgerAsked())).toEqual({ month: "10", year: "2026", page: "1", pageSize: "25" });
    expect(rowKeys("ledger-table")).toEqual(["20", "15", "12", "9"]);
    const indu = text(rowOf("ledger-table", 20));
    expect(indu).toContain("12 Oct 2026");
    expect(indu).toContain("Indu Nair");
    expect(indu).toContain("+1");
    expect(indu).toContain("Sunday / holiday work (approved claim)");
    expect(must("ledger-row-claim-3002").getAttribute("href")).toBe(
      `${HOLIDAY}/redeemed?hmonth=all&hkind=all&hemp=24&hclaim=3002`,
    );
    expect(text(rowOf("ledger-table", 15))).toContain("OT shift credit, Type 2 (approved by the Department Head)");
    const redeem = text(rowOf("ledger-table", 12));
    expect(redeem).toContain("−0.50");
    expect(redeem).toContain("Redeemed as a day off (by HR)");
    expect(redeem).toContain("HR redeem");
  });

  it("totals the credits and the debits", async () => {
    await openCredits();
    expect(text(q("ledger-kpi-credits-value"))).toBe("3");
    expect(text(q("ledger-kpi-credits"))).toContain("+2.50 shifts");
    expect(text(q("ledger-kpi-debits-value"))).toBe("1");
    expect(text(q("ledger-kpi-debits"))).toContain("−0.50 shifts");
    expect(text(q("ledger-kpi-net-value"))).toBe("2");
  });

  it("filters by credit or debit, source, every month, department, branch and name: each one asks the server", async () => {
    await openCredits();
    choose("ledger-type", "debit");
    await waitFor(() => ledgerAsked().get("entryType") === "debit", "debits");
    await waitFor(() => rowKeys("ledger-table").join() === "12", "the debit");
    choose("ledger-type", "");
    choose("ledger-source", "birthday");
    await waitFor(() => ledgerAsked().get("source") === "birthday", "the source");
    choose("ledger-month-month", "all");
    await waitFor(
      () => ledgerAsked().get("month") === null && ledgerAsked().get("source") === "birthday",
      "every month",
    );
    await waitFor(() => rowKeys("ledger-table").join() === "7", "September's birthday credit");
    choose("ledger-dept", "1");
    await waitFor(() => ledgerAsked().get("departmentId") === "1", "the department");
    choose("ledger-branch", "2");
    await waitFor(() => ledgerAsked().get("branchId") === "2", "the branch");
    typeInto(must("ledger-search") as HTMLInputElement, "kiran");
    await waitFor(() => ledgerAsked().get("q") === "kiran", "the search");
    expect(params()).toMatchObject({ lsource: "birthday", lmonth: "all", ldept: "1", lbranch: "2", lq: "kiran" });
  });

  it("filters by a tile", async () => {
    await openCredits();
    click(must("ledger-kpi-credits"));
    expect(params().ltype).toBe("credit");
    await waitFor(() => rowKeys("ledger-table").join() === "20,15,9", "the credits");
  });

  it("follows the link of an entry to its claim, opened in its drawer", async () => {
    await openCredits();
    click(must("ledger-row-claim-3002"));
    await waitFor(() => !!q("claim-drawer-claim"), "the claim's drawer");
    // an approved claim opens under Redeemed (2026-12-02)
    expect(window.location.pathname).toBe(`${HOLIDAY}/redeemed`);
    expect(text(q("claim-drawer"))).toContain("Indu Nair");
  });

  it("opens the employee's balance from the name", async () => {
    await openCredits();
    const link = rowOf("ledger-table", 20)!.querySelector("a[href*='balemp']")!;
    expect(link.getAttribute("href")).toBe(`${HOLIDAY}/balance?balemp=24`);
  });

  it("shows the earlier Alternative-Day credits as a section of their own", async () => {
    await openCredits();
    await waitFor(() => !!q("credits-table"), "the earlier credits");
    expect(text(q("credits-card"))).toContain("Earlier Alternative-Day credits (2)");
    expect(text(q("credit-row-4"))).toContain("Fara Khan");
    expect(text(q("credit-row-4"))).toContain("12 Sep 2026");
    expect(text(q("credit-row-4"))).toContain("Available: 1 shift");
    expect(text(q("credit-row-5"))).toContain("Used on 30 Sep 2026");
    expect(text(q("credits-card"))).toContain("Each available credit counts as one shift in the Compensation balance");
  });

  it("says when there are no entries, and no earlier credits", async () => {
    world.ledger = [];
    world.credits = [];
    mountPage(CREDITS_PATH);
    await waitFor(() => text(q("ledger-table")).includes("No entry for October 2026"), "the empty ledger");
    await waitFor(() => !!q("credits-empty"), "the empty earlier credits");
  });
});
