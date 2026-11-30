import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Loader2, MailCheck, ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api-client/custom-fetch";
import {
  portalLinkQueryKey,
  portalLogout,
  readPortalSession,
  storePortalSession,
  usePortalLink,
  useSendPortalOtp,
  useVerifyPortalOtp,
  type PortalLinkInfo,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "./PortalShell";

/** What a portal page behind the gate gets: the session to send as X-Portal-Session, the link's facts, and the way out. */
export type PortalGateContext = {
  session: string;
  info: PortalLinkInfo;
  /** Signs out (the server forgets the session) and shows the gate again. */
  logout: () => Promise<void>;
  /** The server said the session is over (401 session_expired): back to the gate, without asking the server. */
  expire: () => void;
};

type Refusal = { status: number; code: string | null; text: string | null; data: Record<string, unknown> };

function refusalOf(err: unknown): Refusal {
  if (err instanceof ApiError) {
    const data = ((err.data ?? {}) as Record<string, unknown>) || {};
    const text = typeof data.error === "string" && data.error.trim() ? data.error.trim() : null;
    return { status: err.status, code: typeof data.code === "string" ? data.code : null, text, data };
  }
  return { status: 0, code: null, text: null, data: {} };
}

/** A link that does not open: what it means, in plain words. */
export function linkProblem(err: unknown): { kind: string; title: string; text: string } {
  const r = refusalOf(err);
  if (r.code === "link_revoked")
    return {
      kind: "revoked",
      title: "This link is no longer in use",
      text: r.text ?? "It was replaced by a newer link. Please open the latest email from HR.",
    };
  if (r.code === "link_expired" || r.status === 410)
    return { kind: "expired", title: "This link has expired", text: r.text ?? "Please ask HR to send you a new link." };
  if (r.code === "link_invalid" || r.status === 404)
    return {
      kind: "invalid",
      title: "This link is not valid",
      text: "Check that the whole address from the email was opened, or ask HR to send the link again.",
    };
  return { kind: "unavailable", title: "This page could not be loaded", text: "Check your connection and try again." };
}

/** The sentence for a refused code or a refused "send code". */
function otpProblem(err: unknown): { text: string; locked: boolean; wait: number | null } {
  const r = refusalOf(err);
  const seconds = (key: string) => (typeof r.data[key] === "number" ? (r.data[key] as number) : null);
  if (r.code === "otp_locked" || r.status === 423)
    return {
      text: r.text ?? "Too many wrong codes. Ask for a new code to try again.",
      locked: true,
      wait: null,
    };
  if (r.code === "otp_wait" || r.status === 429) {
    const wait = seconds("resendInSeconds") ?? seconds("retryAfterSeconds");
    return {
      text: r.text ?? `Please wait${wait ? ` ${wait} seconds` : " a moment"} before asking for a new code.`,
      locked: false,
      wait,
    };
  }
  if (r.code === "otp_wrong") {
    const left = typeof r.data.attemptsLeft === "number" ? (r.data.attemptsLeft as number) : null;
    return {
      text:
        left !== null
          ? `That code is not right. ${left} ${left === 1 ? "try" : "tries"} left.`
          : (r.text ?? "That code is not right."),
      locked: false,
      wait: null,
    };
  }
  if (r.code === "otp_expired")
    return { text: r.text ?? "That code has expired. Send a new one.", locked: false, wait: null };
  return { text: r.text ?? "Something went wrong. Please try again.", locked: false, wait: null };
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/**
 * The public portals' front door (Phase 2/3 use it; Phase 1 ships it): the link is read, the person asks for a 6-digit
 * code sent to the email address HR has (shown partly hidden), types it, and the page behind it opens with a portal
 * session. The session is kept in sessionStorage only as a convenience (this tab) and sent as X-Portal-Session; the
 * server decides. Refusals (wrong code with the tries left, too many wrong codes, asked again too soon, link expired or
 * replaced) are said in plain words.
 */
export function OtpGate({
  purpose,
  token,
  portalName,
  children,
  wide = false,
}: {
  purpose: string;
  token: string;
  /** Shown on the band and the gate ("Staff onboarding"). */
  portalName: string;
  children: (ctx: PortalGateContext) => ReactNode;
  wide?: boolean;
}) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<string | null>(() => readPortalSession(purpose, token));
  const link = usePortalLink(purpose, token, session);
  const sendOtp = useSendPortalOtp(purpose, token);
  const verify = useVerifyPortalOtp(purpose, token);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState<{ expiresInMinutes: number; devNote?: string } | null>(null);
  const [resendLeft, setResendLeft] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);

  const info = link.data;

  // a session the server no longer accepts is forgotten here too
  useEffect(() => {
    if (info && !info.verified && session) {
      storePortalSession(purpose, token, null);
      setSession(null);
    }
  }, [info, session, purpose, token]);

  useEffect(() => {
    if (resendLeft <= 0) return;
    const t = setTimeout(() => setResendLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [resendLeft]);

  const expire = useCallback(() => {
    storePortalSession(purpose, token, null);
    setSession(null);
    setSent(null);
    setCode("");
    queryClient.invalidateQueries({ queryKey: portalLinkQueryKey(purpose, token) });
  }, [purpose, token, queryClient]);

  const logout = useCallback(async () => {
    try {
      await portalLogout(purpose, token, session);
    } catch {
      // signed out here either way
    }
    expire();
  }, [purpose, token, session, expire]);

  const askCode = () => {
    setProblem(null);
    sendOtp.mutate(undefined, {
      onSuccess: (r) => {
        // a new code also lifts the lock that too many wrong codes put on the last one
        setLocked(false);
        setSent({ expiresInMinutes: r.expiresInMinutes, devNote: r.devNote });
        setResendLeft(Math.max(0, r.resendInSeconds ?? 60));
        setCode("");
      },
      onError: (err) => {
        const p = otpProblem(err);
        setProblem(p.text);
        setLocked(p.locked);
        if (p.wait) setResendLeft(p.wait);
        if (refusalOf(err).status === 410) link.refetch();
      },
    });
  };

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setProblem("Type the 6-digit code from the email.");
      return;
    }
    setProblem(null);
    verify.mutate(code, {
      onSuccess: (r) => {
        storePortalSession(purpose, token, r.session);
        if (info) {
          queryClient.setQueryData([...portalLinkQueryKey(purpose, token), r.session], { ...info, verified: true });
        }
        setSession(r.session);
      },
      onError: (err) => {
        const p = otpProblem(err);
        setProblem(p.text);
        setLocked(p.locked);
        setCode("");
        if (refusalOf(err).status === 410) link.refetch();
      },
    });
  };

  if (link.isLoading) {
    return (
      <PortalShell portalName={portalName} wide={wide}>
        <div className={cn(PORTAL_CARD, "space-y-3 p-6")} data-testid="portal-loading">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-10 w-full" />
        </div>
      </PortalShell>
    );
  }

  if (link.isError || !info) {
    const p = linkProblem(link.error);
    return (
      <PortalShell portalName={portalName} wide={wide}>
        <div
          className={cn(PORTAL_CARD, "space-y-3 p-7 text-center")}
          role="alert"
          data-testid="portal-problem"
          data-kind={p.kind}
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
            <ShieldAlert size={22} aria-hidden />
          </div>
          <h1 className="text-lg font-bold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
            {p.title}
          </h1>
          <p className="text-sm text-slate-600">{p.text}</p>
          {p.kind === "unavailable" && (
            <Button variant="outline" onClick={() => link.refetch()} className="border-[#006496]/30 text-[#006496]">
              Try again
            </Button>
          )}
        </div>
      </PortalShell>
    );
  }

  if (info.verified && session) {
    return <>{children({ session, info, logout, expire })}</>;
  }
  // a portal whose settings do not ask for the code (Settings -> Onboarding "Email code" off): the link alone opens it,
  // with no session (the calls then go without X-Portal-Session)
  if (info.otpRequired === false) {
    return <>{children({ session: "", info, logout: async () => expire(), expire })}</>;
  }

  return (
    <PortalShell company={info.company} portalName={portalName} wide={wide}>
      <div className={cn(PORTAL_CARD, "space-y-5 p-6 sm:p-7")} data-testid="otp-gate">
        <div className="space-y-2 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#006496]/10 text-[#006496]">
            {sent ? <MailCheck size={22} aria-hidden /> : <ShieldCheck size={22} aria-hidden />}
          </div>
          <h1 className="text-lg font-bold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
            {sent ? "Check your email" : "Confirm it's you"}
          </h1>
          <p className="text-sm text-slate-600" data-testid="otp-email">
            {sent ? "We sent a 6-digit code to " : "We will email a 6-digit code to "}
            <b className="text-slate-900">{info.email}</b>
            {sent ? `. It works for ${sent.expiresInMinutes} minutes.` : "."}
          </p>
        </div>

        {!sent ? (
          <Button
            className="h-11 w-full gap-2 bg-[#006496] text-white hover:bg-[#004f78]"
            onClick={askCode}
            disabled={sendOtp.isPending}
            data-testid="otp-send"
          >
            {sendOtp.isPending ? <Loader2 size={16} className="animate-spin" /> : <KeyRound size={16} />}
            Send code
          </Button>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <label htmlFor="otp-code" className="block text-xs font-semibold text-slate-600">
              6-digit code
            </label>
            <input
              id="otp-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={6}
              autoFocus
              disabled={locked || verify.isPending}
              className="h-14 w-full rounded-xl border border-slate-300 bg-white text-center text-2xl font-semibold tracking-[0.5em] text-slate-900 outline-none focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/20 disabled:opacity-50"
              aria-describedby={problem ? "otp-problem" : undefined}
              data-testid="otp-code"
            />
            <Button
              type="submit"
              className="h-11 w-full gap-2 bg-[#006496] text-white hover:bg-[#004f78]"
              disabled={locked || verify.isPending || code.length !== 6}
              data-testid="otp-verify"
            >
              {verify.isPending ? <Loader2 size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
              Verify
            </Button>
            {sent.devNote && (
              <p
                className="rounded-lg bg-amber-50 px-3 py-2 text-center text-xs text-amber-800 ring-1 ring-amber-200"
                data-testid="otp-dev-note"
              >
                {sent.devNote}
              </p>
            )}
            <p className="text-center text-xs text-slate-500" data-testid="otp-resend-line">
              {resendLeft > 0 ? (
                <>No code? You can ask for a new one in {mmss(resendLeft)}.</>
              ) : (
                <button
                  type="button"
                  className="font-semibold text-[#006496] hover:underline disabled:opacity-50"
                  onClick={askCode}
                  disabled={sendOtp.isPending}
                  data-testid="otp-resend"
                >
                  Send a new code
                </button>
              )}
            </p>
          </form>
        )}

        {problem && (
          <p
            id="otp-problem"
            role="alert"
            className="rounded-xl bg-red-50 px-3 py-2.5 text-center text-sm text-red-700"
            data-testid="otp-problem"
          >
            {problem}
          </p>
        )}
      </div>
    </PortalShell>
  );
}

export default OtpGate;
