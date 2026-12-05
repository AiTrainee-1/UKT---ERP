import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import FactoryManagerSection from "./FactoryManagerSection";

// Approval Workflow Control -> Factory Manager (owner 2026-12-04): who approves production salary changes. Unset says
// nothing can be sent; a manager without a phone or an email is warned about; Save sends the choice and the link
// lifetime; a branch login cannot change it; a login without the right is told so.

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: vi.fn(),
  calls: [] as { url: string; init?: RequestInit }[],
  settings: null as unknown,
  user: { role: "hr", isSuperAdmin: true } as Record<string, unknown>,
  refuse: false,
}));

vi.mock("@/contexts/AuthContext", async (original) => ({
  ...(await original<typeof import("@/contexts/AuthContext")>()),
  useAuth: () => ({ user: h.user }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }), toast: h.toast }));
vi.mock("@/lib/api-client/custom-fetch", async (original) => {
  const real = await original<typeof import("@/lib/api-client/custom-fetch")>();
  return { ...real, customFetch: h.fetch };
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});

const MANAGER = {
  id: 9,
  code: "40009",
  name: "Mani R",
  designation: "Factory Manager",
  department: "Production",
  hasEmail: false,
  hasPhone: true,
  active: true,
};

beforeEach(async () => {
  vi.clearAllMocks();
  h.calls = [];
  h.user = { role: "hr", isSuperAdmin: true };
  h.refuse = false;
  h.settings = { factoryManager: MANAGER, linkDays: 7, updatedBy: "HR Admin", updatedAt: "2026-12-04T10:00:00+05:30" };
  const { ApiError } = await import("@/lib/api-client/custom-fetch");
  h.fetch.mockImplementation((url: string, init?: RequestInit) => {
    h.calls.push({ url, init });
    if (url === "/api/salary-approval-settings") {
      if (h.refuse)
        return Promise.reject(
          new ApiError(new Response(null, { status: 403 }), { error: "No access" }, { method: "GET", url }),
        );
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return Promise.resolve({ ...(h.settings as object), factoryManager: body.factoryManagerId ? MANAGER : null });
      }
      return Promise.resolve(h.settings);
    }
    if (url.startsWith("/api/employees")) {
      return Promise.resolve([{ id: 9, employeeCode: "40009", firstName: "Mani", lastName: "R", status: "active" }]);
    }
    return Promise.resolve([]);
  });
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  });

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(FactoryManagerSection))));
  await flush();
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => text(b) === label) ?? null;

describe("the Factory Manager section", () => {
  it("shows the manager and warns that the link cannot go by email", async () => {
    await mount();
    expect(text(q("factory-manager-picker"))).toContain("Mani");
    expect(text(q("factory-manager-contact"))).toBe(
      "No email address on their profile: the approval link goes by WhatsApp only.",
    );
    expect(q("factory-manager-unset")).toBeNull();
    // nothing changed yet
    expect((q("factory-manager-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("says nothing can be sent while none is set", async () => {
    h.settings = { factoryManager: null, linkDays: 7, updatedBy: null, updatedAt: null };
    await mount();
    expect(text(q("factory-manager-unset"))).toContain("no production salary change can be sent");
  });

  it("saves the choice with the link lifetime", async () => {
    await mount();
    act(() => {
      button("Clear")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const save = q("factory-manager-save") as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    act(() => {
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    const put = h.calls.find((c) => c.init?.method === "PUT");
    expect(JSON.parse(String(put!.init!.body))).toEqual({ factoryManagerId: null, linkDays: 7 });
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Factory Manager removed" }));
  });

  it("cannot be changed from a branch login", async () => {
    h.user = { role: "hr", isSuperAdmin: true, branchId: 2 };
    await mount();
    expect(text(q("factory-manager-branch"))).toContain("only a whole-company login");
    expect(button("Clear")).toBeNull();
    expect((q("factory-manager-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("tells a login without the right", async () => {
    h.refuse = true;
    await mount();
    expect(text(q("factory-manager-hidden"))).toBe("Your login cannot see this setting.");
  });
});
