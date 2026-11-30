// The Company Vehicle portal (/vehicle-portal/<tab>, /vehicle-portal/fleet/<id>/<tab>): the SAME Company Vehicle pages as
// /hr/vehicles (pages/hr/vehicles, never copied), run in a frame of their own:
//   - their calls go through ./client's portalFetch (the vehicle token only, never the HR one) - VehicleFetchContext;
//   - their addresses start at /vehicle-portal, the tabs follow the account's own permissions, the frame is
//     PortalLayout (no HRMS sidebar, no link to another HRMS module) - VehicleShellContext;
//   - a cache of their own (a QueryClient of the portal), so nothing mixes with an HR sign-in in the same browser.
// GET me runs on opening, every ten minutes and when the tab comes back into view: it renews the token, brings the
// account's current permissions (the server applies a change on the next request anyway), and a
// sign-in that is over (401, switched off) sends the browser to /vehicle-login (never "/").

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Redirect, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Building2, CarFront, Loader2, LogOut, UserRound } from "lucide-react";
import { UktLogoMark } from "@/components/ui/UktLogoMark";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api-client/custom-fetch";
import { VehicleFetchContext } from "@/lib/api-client/custom-hooks/vehicles";
import CompanyVehicles from "@/pages/hr/vehicles/VehiclesPage";
import { VehicleShellContext, type VehicleShell } from "@/pages/hr/vehicles/shell";
import {
  accountLevel,
  portalFetch,
  readVehicleSession,
  setVehicleNavigator,
  vehicleLogout,
  vehicleMe,
  VEHICLE_LOGIN_PATH,
  VEHICLE_PORTAL_BASE,
  type VehiclePortalAccount,
} from "./client";

const ME_EVERY_MS = 10 * 60_000;

type PortalSession = { account: VehiclePortalAccount; signingOut: boolean; signOut: () => void };
const PortalSessionContext = createContext<PortalSession | null>(null);

/** The portal's frame: the company, the module's name, who is signed in (and for which unit), Sign out. */
export function PortalLayout({ children }: { children: ReactNode }) {
  const session = useContext(PortalSessionContext);
  const account = session?.account;
  return (
    <div className="min-h-screen bg-gradient-to-br from-sky-50 via-slate-50 to-indigo-50" data-testid="vehicle-portal">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white shadow-sm">
        <div className="mx-auto flex max-w-[1880px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white ring-1 ring-slate-200">
              <UktLogoMark className="h-6" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-black text-[#006496]">UK Textiles</p>
              <p className="flex items-center gap-1 truncate text-xs font-semibold text-slate-500">
                <CarFront size={12} aria-hidden /> Company Vehicle Management
              </p>
            </div>
          </div>
          {account && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span
                className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-700"
                data-testid="portal-account"
              >
                <UserRound size={13} aria-hidden />
                <span className="truncate">{account.name}</span>
              </span>
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-3 py-1 text-xs font-semibold text-sky-800"
                data-testid="portal-branch"
              >
                <Building2 size={13} aria-hidden />
                {account.branch?.name ?? "All branches"}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs"
                onClick={session?.signOut}
                disabled={session?.signingOut}
                data-testid="portal-signout"
              >
                {session?.signingOut ? <Loader2 size={13} className="animate-spin" /> : <LogOut size={13} />}
                Sign out
              </Button>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-[1880px] px-4 py-5 sm:px-6">{children}</main>
    </div>
  );
}

function newPortalClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // a refusal is the server's answer: never asked again; a dropped connection once
        retry: (count, error) => !(error instanceof ApiError) && count < 1,
        refetchOnWindowFocus: false,
        staleTime: 15_000,
      },
    },
  });
}

function Portal({ account: first }: { account: VehiclePortalAccount }) {
  const [, navigate] = useLocation();
  const [client] = useState(newPortalClient);
  const [account, setAccount] = useState(first);
  const [signingOut, setSigningOut] = useState(false);

  // a sign-in that ends goes to /vehicle-login through the router (no full reload)
  useEffect(() => {
    setVehicleNavigator((to) => navigate(to, { replace: true }));
    return () => setVehicleNavigator(null);
  }, [navigate]);

  useEffect(() => {
    let live = true;
    const check = () =>
      vehicleMe()
        .then((me) => live && me?.account && setAccount({ ...me.account, permissions: me.account.permissions ?? {} }))
        .catch(() => {
          /* the client already sent an ended sign-in to /vehicle-login; offline: try again next time */
        });
    void check();
    const timer = setInterval(check, ME_EVERY_MS);
    // back to the tab after a while: is the sign-in still on, have the permissions changed?
    const onVisible = () => document.visibilityState === "visible" && void check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const signOut = () => {
    setSigningOut(true);
    void vehicleLogout().finally(() => {
      client.clear();
      navigate(`${VEHICLE_LOGIN_PATH}?ended=signed_out`, { replace: true });
    });
  };

  const shell = useMemo<VehicleShell>(
    () => ({
      kind: "portal",
      base: VEHICLE_PORTAL_BASE,
      levelOf: (tab) => accountLevel(account, tab),
      pageViewOnly: false,
      Layout: PortalLayout,
    }),
    [account],
  );
  const session = useMemo(() => ({ account, signingOut, signOut }), [account, signingOut]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <QueryClientProvider client={client}>
      <VehicleFetchContext.Provider value={portalFetch}>
        <PortalSessionContext.Provider value={session}>
          <VehicleShellContext.Provider value={shell}>
            <CompanyVehicles />
          </VehicleShellContext.Provider>
        </PortalSessionContext.Provider>
      </VehicleFetchContext.Provider>
    </QueryClientProvider>
  );
}

/** /vehicle-portal and everything under it: the portal when this browser holds a vehicle sign-in, else its sign-in. */
export default function VehiclePortal() {
  const session = readVehicleSession();
  if (!session) return <Redirect to={VEHICLE_LOGIN_PATH} replace />;
  const account: VehiclePortalAccount = session.account ?? {
    id: 0,
    name: "",
    username: "",
    branch: null,
    permissions: {},
  };
  return <Portal account={account} />;
}
