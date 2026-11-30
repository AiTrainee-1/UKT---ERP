import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OtpGate } from "./OtpGate";
import {
  click,
  installBrowserStubs,
  mount,
  must,
  q,
  text,
  typeInto,
  unmount,
  waitFor,
} from "@/pages/hr/settings/endpoint-sharing/testing";

// The public portals' one-time-code gate: the link is read without the HR login (no Authorization, no cookies), a code
// is asked for and typed, wrong codes and waits are said in plain words, and the page behind opens with the session,
// which goes along as X-Portal-Session (kept in sessionStorage only as a convenience).

type Seen = { method: string; url: string; headers: Record<string, string>; credentials?: string; body: unknown };
let seen: Seen[];
let linkStatus: { status: number; body: unknown } | null;
let otpRefusal: { status: number; body: unknown } | null;
let devNote: string | null;
const realFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeAll(installBrowserStubs);
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  seen = [];
  linkStatus = null;
  otpRefusal = null;
  devNote = null;
  sessionStorage.clear();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = { ...(init?.headers as Record<string, string>) };
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    seen.push({ method, url, headers, credentials: init?.credentials, body });
    if (method === "GET" && url === "/api/portal/test/tok123") {
      if (linkStatus) return json(linkStatus.status, linkStatus.body);
      return json(200, {
        purpose: "test",
        email: "a***n@gmail.com",
        expiresAt: "2026-11-29T10:00:00+05:30",
        otpRequired: true,
        verified: headers["X-Portal-Session"] === "sess-1",
        company: { name: "UK Textiles", logoUrl: null },
      });
    }
    if (method === "POST" && url === "/api/portal/test/tok123/otp") {
      if (otpRefusal) return json(otpRefusal.status, otpRefusal.body);
      return json(200, { sent: true, resendInSeconds: 60, expiresInMinutes: 10, ...(devNote ? { devNote } : {}) });
    }
    if (method === "POST" && url === "/api/portal/test/tok123/verify") {
      if (body?.code === "123456") return json(200, { session: "sess-1", expiresAt: "2026-11-28T22:00:00+05:30" });
      if (body?.code === "999999")
        return json(423, {
          error: "Too many wrong codes. Ask for a new code to try again.",
          code: "otp_locked",
          attemptsLeft: 0,
        });
      return json(400, { error: "That code is not right. 4 attempts left.", code: "otp_wrong", attemptsLeft: 4 });
    }
    if (method === "POST" && url === "/api/portal/test/tok123/logout") return json(200, { loggedOut: true });
    return json(404, { error: "nope" });
  }) as typeof fetch;
});

afterEach(unmount);

function Harness() {
  return (
    <OtpGate purpose="test" token="tok123" portalName="Portal test">
      {({ session, logout }) => (
        <div data-testid="inside">
          <span data-testid="inside-session">{session}</span>
          <button type="button" onClick={() => logout()} data-testid="inside-logout">
            Sign out
          </button>
        </div>
      )}
    </OtpGate>
  );
}

const open = async () => {
  mount("/portal-test/tok123", Harness);
  await waitFor(() => !!q("otp-gate") || !!q("portal-problem") || !!q("inside"), "the gate");
};
const typeCode = (code: string) => typeInto(must("otp-code") as HTMLInputElement, code);

describe("OtpGate", () => {
  it("asks for a code for the partly hidden address, then opens the page behind with the session", async () => {
    await open();
    expect(text(must("otp-email"))).toBe("We will email a 6-digit code to a***n@gmail.com.");
    expect(text(must("portal-company"))).toBe("UK Textiles");
    click(must("otp-send"));
    await waitFor(() => !!q("otp-code"), "the code box");
    expect(text(must("otp-email"))).toBe("We sent a 6-digit code to a***n@gmail.com. It works for 10 minutes.");
    expect(text(must("otp-resend-line"))).toBe("No code? You can ask for a new one in 1:00.");

    typeCode("12a3456");
    expect((must("otp-code") as HTMLInputElement).value).toBe("123456");
    click(must("otp-verify"));
    await waitFor(() => !!q("inside"), "the page behind the gate");
    expect(text(must("inside-session"))).toBe("sess-1");
    expect(sessionStorage.getItem("ukt.portal.test.tok123")).toBe("sess-1");
    expect(seen.find((s) => s.url.endsWith("/verify"))!.body).toEqual({ code: "123456" });
    // the public endpoints never carry the HR login or cookies
    for (const call of seen) {
      expect(call.credentials).toBe("omit");
      expect(Object.keys(call.headers).map((k) => k.toLowerCase())).not.toContain("authorization");
    }
  });

  it("says how many tries are left after a wrong code, and locks the box after too many", async () => {
    await open();
    click(must("otp-send"));
    await waitFor(() => !!q("otp-code"), "the code box");
    typeCode("111111");
    click(must("otp-verify"));
    await waitFor(() => !!q("otp-problem"), "the refusal");
    expect(text(must("otp-problem"))).toBe("That code is not right. 4 tries left.");
    expect((must("otp-code") as HTMLInputElement).value).toBe("");
    typeCode("999999");
    click(must("otp-verify"));
    await waitFor(() => text(q("otp-problem")).startsWith("Too many"), "the lock");
    expect(text(must("otp-problem"))).toBe("Too many wrong codes. Ask for a new code to try again.");
    expect((must("otp-code") as HTMLInputElement).disabled).toBe(true);
    expect(q("inside")).toBeNull();
  });

  it("says when a new code was asked for too soon", async () => {
    otpRefusal = {
      status: 429,
      body: {
        error: "A code was just sent. You can ask for a new one in 42 seconds.",
        code: "otp_wait",
        resendInSeconds: 42,
      },
    };
    await open();
    click(must("otp-send"));
    await waitFor(() => !!q("otp-problem"), "the refusal");
    expect(text(must("otp-problem"))).toBe("A code was just sent. You can ask for a new one in 42 seconds.");
  });

  it("shows the development note only when the server sends one", async () => {
    await open();
    click(must("otp-send"));
    await waitFor(() => !!q("otp-code"), "the code box");
    expect(q("otp-dev-note")).toBeNull();
    unmount();
    devNote = "Development machine: the code is in the server log.";
    await open();
    click(must("otp-send"));
    await waitFor(() => !!q("otp-dev-note"), "the note");
    expect(text(must("otp-dev-note"))).toBe("Development machine: the code is in the server log.");
  });

  it("explains a link that is not valid or has expired", async () => {
    linkStatus = { status: 404, body: { error: "This link is not valid.", code: "link_invalid" } };
    await open();
    expect(must("portal-problem").getAttribute("data-kind")).toBe("invalid");
    expect(text(must("portal-problem"))).toContain("This link is not valid");
    unmount();
    linkStatus = {
      status: 410,
      body: { error: "This link has expired. Please ask HR to send a new one.", code: "link_expired" },
    };
    await open();
    expect(must("portal-problem").getAttribute("data-kind")).toBe("expired");
    expect(text(must("portal-problem"))).toContain("This link has expired. Please ask HR to send a new one.");
  });

  it("opens straight away with a session the server still accepts, sent as X-Portal-Session; Sign out ends it", async () => {
    sessionStorage.setItem("ukt.portal.test.tok123", "sess-1");
    await open();
    expect(text(must("inside-session"))).toBe("sess-1");
    expect(seen[0].headers["X-Portal-Session"]).toBe("sess-1");
    click(must("inside-logout"));
    await waitFor(() => !!q("otp-gate"), "the gate again");
    expect(seen.find((s) => s.url.endsWith("/logout"))!.headers["X-Portal-Session"]).toBe("sess-1");
    expect(sessionStorage.getItem("ukt.portal.test.tok123")).toBeNull();
  });

  it("forgets a stored session the server no longer accepts", async () => {
    sessionStorage.setItem("ukt.portal.test.tok123", "old-session");
    await open();
    await waitFor(() => !!q("otp-gate"), "the gate");
    expect(sessionStorage.getItem("ukt.portal.test.tok123")).toBeNull();
  });
});
