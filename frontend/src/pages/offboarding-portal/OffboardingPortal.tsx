import { useRoute } from "wouter";
import { OtpGate } from "@/components/hr-automation/portal/OtpGate";
import ExitPortalApp from "./ExitPortalApp";

/**
 * /offboarding/:token: a resigning (or former) employee's exit portal (Phase 3, 2026-11-28), opened from the emailed link
 * without an HRMS login. It keeps working after the separation, when the regular account is closed: the link and the
 * 6-digit code sent to the employee's email (the phase 1 gate, purpose "offboarding") are the key.
 */
export default function OffboardingPortal() {
  const [, params] = useRoute("/offboarding/:token");
  const token = params?.token ?? "";
  return (
    <OtpGate purpose="offboarding" token={token} portalName="Employee exit portal" wide>
      {(ctx) => <ExitPortalApp token={token} ctx={ctx} />}
    </OtpGate>
  );
}
