import { useRoute } from "wouter";
import { OtpGate } from "@/components/hr-automation/portal/OtpGate";
import PortalApp from "./PortalApp";

/**
 * /onboarding/:token: a selected candidate's onboarding portal (Phase 2, 2026-11-28), opened from the invitation email
 * without an HRMS login. The phase 1 code gate (purpose "onboarding") asks for the 6-digit code sent to the candidate's
 * email; behind it, the form (see PortalApp).
 */
export default function OnboardingPortal() {
  const [, params] = useRoute("/onboarding/:token");
  const token = params?.token ?? "";
  return (
    <OtpGate purpose="onboarding" token={token} portalName="Staff onboarding" wide>
      {(ctx) => <PortalApp token={token} ctx={ctx} />}
    </OtpGate>
  );
}
