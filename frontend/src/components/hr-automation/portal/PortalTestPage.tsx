import { useState } from "react";
import { useRoute } from "wouter";
import { LogOut, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { OtpGate } from "./OtpGate";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "./PortalShell";

/**
 * /portal-test/:token: the "test" portal link HR makes in Recruitment settings -> Automation, to try the one-time-code
 * screens the onboarding / offboarding portals will use. Behind the code there is only a confirmation and Sign out.
 */
export default function PortalTestPage() {
  const [, params] = useRoute("/portal-test/:token");
  const token = params?.token ?? "";
  const [signingOut, setSigningOut] = useState(false);
  return (
    <OtpGate purpose="test" token={token} portalName="Portal test">
      {({ info, logout }) => (
        <PortalShell company={info.company} portalName="Portal test">
          <div className={cn(PORTAL_CARD, "space-y-3 p-7 text-center")} data-testid="portal-test-ok">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
              <ShieldCheck size={22} aria-hidden />
            </div>
            <h1 className="text-lg font-bold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
              You are signed in
            </h1>
            <p className="text-sm text-slate-600">
              The code was checked: this browser tab now has a portal session. A real portal would show its pages here.
            </p>
            <Button
              variant="outline"
              className="gap-1.5 border-[#006496]/30 text-[#006496]"
              disabled={signingOut}
              onClick={async () => {
                setSigningOut(true);
                await logout();
                setSigningOut(false);
              }}
              data-testid="portal-test-logout"
            >
              <LogOut size={14} /> Sign out
            </Button>
          </div>
        </PortalShell>
      )}
    </OtpGate>
  );
}
