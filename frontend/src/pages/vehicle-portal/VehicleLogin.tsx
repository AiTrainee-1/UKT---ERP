// The Company Vehicle portal's sign-in (/vehicle-login): one address for every vehicle portal login. The username and
// password HR gave (Account Management -> Vehicle portal logins) decide what the portal shows. A browser already signed in
// goes straight to the portal; one whose sign-in ended (?ended=signed_out | switched_off | expired | password_changed) is
// told why. Calls go through ./client, which never sends the HR token.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { AlertCircle, ArrowRight, CarFront, CheckCircle2, Eye, EyeOff, Info, Loader2, Lock, User } from "lucide-react";
import { UktLogoMark } from "@/components/ui/UktLogoMark";
import { cn } from "@/lib/utils";
import { CARD_STATUS_META } from "@/pages/hr/vehicles/logic";
import {
  clearVehicleSession,
  endedMessage,
  loginErrorText,
  readVehicleSession,
  saveVehicleSession,
  vehicleLogin,
  VEHICLE_PORTAL_BASE,
} from "./client";

const INPUT =
  "h-12 w-full min-w-0 rounded-xl border border-slate-200 bg-white pl-10 text-base text-slate-900 outline-none " +
  "transition-colors focus-visible:border-[#006496] focus-visible:ring-2 focus-visible:ring-sky-200";

/** The owner's colours, taught before the first sign-in (always with the words). */
const LEGEND = (["available", "in_use", "permanent", "service", "overdue", "retired"] as const).map((s) => ({
  status: s,
  label: s === "retired" ? "Inactive / retired" : s === "service" ? "Service / maintenance" : CARD_STATUS_META[s].label,
  dot: CARD_STATUS_META[s].dot,
}));

export default function VehicleLogin() {
  const params = new URLSearchParams(useSearch());
  const ended = params.get("ended");
  // already signed in in this browser: straight to the portal (not after a sign-in that just ended)
  if (!ended && readVehicleSession()) return <Redirect to={VEHICLE_PORTAL_BASE} replace />;
  return <SignIn ended={ended} />;
}

function SignIn({ ended }: { ended: string | null }) {
  const [, navigate] = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const notice = endedMessage(ended);

  // a sign-in that ended leaves nothing behind (the client already cleared it; this covers a typed address too)
  useEffect(() => {
    if (ended) clearVehicleSession();
  }, [ended]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !username.trim() || !password) return;
    setPending(true);
    setError(null);
    try {
      const res = await vehicleLogin(username, password);
      saveVehicleSession(res);
      navigate(VEHICLE_PORTAL_BASE, { replace: true });
    } catch (err) {
      setPending(false);
      setPassword("");
      setError(loginErrorText(err));
      passwordRef.current?.focus();
    }
  };

  return (
    <div
      className="flex min-h-screen items-center justify-center bg-gradient-to-br from-sky-50 via-slate-50 to-indigo-50 px-4 py-6 sm:py-12"
      data-testid="vehicle-signin"
    >
      <div className="grid w-full max-w-5xl overflow-hidden rounded-[1.75rem] border border-slate-200 bg-white shadow-xl md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <aside className="flex flex-col gap-6 bg-gradient-to-br from-[#006496] to-[#0b3b63] p-6 text-white sm:p-8 md:p-10">
          <div className="flex items-center gap-3">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-white">
              <UktLogoMark className="h-7" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-bold tracking-wide">UK Textiles HRMS</p>
              <p className="text-xs font-medium text-sky-100">Company Vehicle portal</p>
            </div>
          </div>
          <div>
            <p className="flex items-center gap-2 text-3xl font-black tracking-tight sm:text-4xl">
              <CarFront size={34} aria-hidden /> Company Vehicle Management
            </p>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-sky-100">
              Which vehicles are free, who has the others and until when, their service and papers: one place, for the
              people HR gave a vehicle login.
            </p>
          </div>
          <div className="hidden sm:block">
            <p className="text-xs font-semibold text-sky-100">What the colours mean</p>
            <ul className="mt-3 grid grid-cols-2 gap-2" aria-label="What the colours mean">
              {LEGEND.map((l) => (
                <li
                  key={l.status}
                  className="flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-sm font-semibold text-slate-800"
                >
                  <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", l.dot)} aria-hidden />
                  {l.label}
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <main className="p-6 text-slate-900 sm:p-8 md:p-10">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">Sign in</h1>
          <p className="mt-1.5 text-sm text-slate-600">Use the vehicle portal username and password HR gave you.</p>

          {notice && (
            <div
              role="status"
              className="mt-5 flex gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900"
              data-testid="vehicle-signin-ended"
            >
              <Info size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{notice}</span>
            </div>
          )}

          <form onSubmit={submit} className="mt-6 flex flex-col gap-4" data-testid="vehicle-login-form" noValidate>
            {error && (
              <div
                role="alert"
                className="flex gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-700"
                data-testid="vehicle-signin-error"
              >
                <AlertCircle size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="vehicle-username" className="text-sm font-semibold text-slate-700">
                Username
              </label>
              <div className="relative">
                <User
                  size={17}
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="vehicle-username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className={`${INPUT} pr-3`}
                  data-testid="vehicle-username"
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="vehicle-password" className="text-sm font-semibold text-slate-700">
                Password
              </label>
              <div className="relative">
                <Lock
                  size={17}
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  id="vehicle-password"
                  ref={passwordRef}
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={`${INPUT} pr-24`}
                  data-testid="vehicle-password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute right-0.5 top-1/2 inline-flex h-11 -translate-y-1/2 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-[#006496] hover:bg-sky-50"
                  data-testid="vehicle-password-toggle"
                >
                  {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={pending || !username.trim() || !password}
              className="mt-1 inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-[#006496] text-base font-semibold text-white transition-colors hover:bg-[#004f78] disabled:opacity-60"
              data-testid="vehicle-signin-submit"
            >
              {pending ? (
                <>
                  <Loader2 size={18} className="animate-spin" aria-hidden="true" /> Signing in…
                </>
              ) : (
                <>
                  Sign in <ArrowRight size={18} aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          <div className="mt-6 flex flex-col gap-3 border-t border-slate-200 pt-5 text-sm text-slate-600">
            <p className="flex items-center gap-2">
              <CheckCircle2 size={16} className="shrink-0 text-emerald-600" aria-hidden="true" />
              Stays signed in on this device until you sign out.
            </p>
            <p className="flex items-start gap-2">
              <Info size={16} className="mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
              Forgot the password? HR can set a new one in Account Management.
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
