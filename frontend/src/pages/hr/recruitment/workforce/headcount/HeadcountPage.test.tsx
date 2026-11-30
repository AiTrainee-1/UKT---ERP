import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import HeadcountPage from "./HeadcountPage";
import { HEADCOUNT } from "../fixtures";
import {
  click,
  here,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// Recruitment -> Required Roles as headcount planning: department rows open to their designations with sanctioned /
// active / joining / leaving / open / gap; one figure is edited (the gap it leads to shows as it is typed) and many at once
// (Bulk edit); a short row raises a hiring requirement prefilled from it.

const h = vi.hoisted(() => ({ fetch: vi.fn(), toast: vi.fn() }));

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: null, token: "tok" }),
}));
vi.mock("@/lib/api-client/custom-fetch", async (original) => ({
  ...(await original<typeof import("@/lib/api-client/custom-fetch")>()),
  customFetch: h.fetch,
}));
vi.mock("@/components/HrLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

type Call = { method: string; url: string; body: unknown };
let calls: Call[];

beforeAll(installBrowserStubs);

beforeEach(() => {
  calls = [];
  h.toast.mockReset();
  h.fetch.mockReset();
  h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ method, url, body });
    const [path] = url.split("?");
    if (path === "/api/recruitment/workforce/headcount" && method === "GET") return HEADCOUNT;
    if (path === "/api/recruitment/workforce/headcount" && method === "PUT") return { saved: body.positions.length };
    if (path === "/api/recruitment/workforce/headcount/history")
      return {
        items: [
          {
            id: 1,
            departmentName: "Accounts",
            designationTitle: "Accountant",
            branchName: "Head Office",
            employmentType: "staff",
            before: 5,
            after: 6,
            notes: "Second shift",
            changedBy: "Asha",
            changedAt: "2026-11-20T10:00:00+05:30",
          },
        ],
        total: 1,
      };
    if (path === "/api/branches") return [{ id: 1, name: "Head Office" }];
    if (path === "/api/departments") return [{ id: 4, name: "Accounts", category: "staff", branchId: 1 }];
    if (path === "/api/designations") return [{ id: 9, title: "Accountant", departmentId: 4, category: "staff" }];
    throw new Error(`unexpected ${method} ${url}`);
  });
});

afterEach(unmount);

const DEPT = "4:-:1:staff";
const DESIG = "4:9:1:staff";

describe("Required Roles: headcount planning", () => {
  it("shows the totals, the department rows with their gap, and opens a department to its designations", async () => {
    mount("/hr/recruitment/required-roles", HeadcountPage);
    await waitFor(() => !!q(`dept-${DEPT}`), "the departments");
    expect(text(must("total-sanctioned-value"))).toBe("14");
    expect(text(must("total-gap-value"))).toBe("3");
    expect(text(must(`gap-${DEPT}`))).toBe("Short by 3");
    expect(text(must("gap-5:-:1:staff"))).toBe("Balanced");
    expect(text(must("gap-6:-:1:staff"))).toBe("Not set");
    expect(text(must("total-sanctioned"))).toContain("1 department not set");
    expect(text(must("short-alert"))).toContain("1 department is short");
    expect(q(`desig-${DESIG}`)).toBeNull();
    await click(must(`toggle-${DEPT}`));
    expect(text(must(`desig-${DESIG}`))).toContain("Accountant");
    expect(text(must(`gap-${DESIG}`))).toBe("Short by 2");
    // no filter chosen: none is sent
    expect(calls.some((c) => c.url === "/api/recruitment/workforce/headcount")).toBe(true);
  });

  it("edits one sanctioned figure: the new gap shows as it is typed, and Save sends the position", async () => {
    mount("/hr/recruitment/required-roles", HeadcountPage);
    await waitFor(() => !!q(`edit-${DEPT}`), "the edit action");
    await click(must(`edit-${DEPT}`));
    const input = must("position-count") as HTMLInputElement;
    expect(input.value).toBe("10");
    await typeInto(input, "12");
    expect(text(must("edit-position-dialog"))).toContain("After saving: short by 5.");
    await typeInto(must("position-notes") as HTMLTextAreaElement, "Second shift");
    await click(must("position-save"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the save");
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.body).toMatchObject({
      positions: [
        {
          departmentId: 4,
          designationId: null,
          branchId: 1,
          employmentType: "staff",
          sanctioned: 12,
          notes: "Second shift",
        },
      ],
    });
    await waitFor(() => !q("edit-position-dialog"), "the dialog to close");
    expect(h.toast).toHaveBeenCalledWith({ title: "Headcount saved" });
  });

  it("bulk-edits: the sanctioned column turns into inputs, the gap follows, and only changed figures are saved", async () => {
    mount("/hr/recruitment/required-roles", HeadcountPage);
    await waitFor(() => !!q("bulk-edit"), "Bulk edit");
    await click(must("bulk-edit"));
    expect(text(must("bulk-bar"))).toContain("Type the new sanctioned figures");
    await typeInto(must(`bulk-${DESIG}`) as HTMLInputElement, "8");
    expect(text(must(`gap-${DESIG}`))).toBe("Short by 4");
    expect(text(must("bulk-bar"))).toContain("1 figure changed");
    await typeInto(must(`bulk-${DEPT}`) as HTMLInputElement, "-1");
    expect(text(must("bulk-bar"))).toContain("whole number");
    expect((must("bulk-save") as HTMLButtonElement).disabled).toBe(true);
    await typeInto(must(`bulk-${DEPT}`) as HTMLInputElement, "10");
    await click(must("bulk-save"));
    await waitFor(() => calls.some((c) => c.method === "PUT"), "the bulk save");
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({
      positions: [{ departmentId: 4, designationId: 9, branchId: 1, employmentType: "staff", sanctioned: 8 }],
    });
    await waitFor(() => !q("bulk-bar"), "the bar to go");
  });

  it("raises a requirement from a short row with the form prefilled, and lists the history", async () => {
    mount("/hr/recruitment/required-roles", HeadcountPage);
    await waitFor(() => !!q(`raise-${DEPT}`), "Raise requirement");
    expect(q("raise-5:-:1:staff")).toBeNull();
    await click(must("headcount-history-open"));
    await waitFor(() => !!q("history-1"), "the history");
    expect(text(must("history-1"))).toContain("5 → 6");
    expect(text(must("history-1"))).toContain("Asha");
    await click(must(`raise-${DEPT}`));
    expect(here()).toBe(
      "/hr/recruitment/requirements/open?raise=1&rdept=4&rbranch=1&rtype=staff&rcount=3&rreason=new_position",
    );
  });
});
