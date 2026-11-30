import { useLocation } from "wouter";
import { canApprove, isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";

/**
 * What the login may do with applicants: the page's key (the tree's `recruitment.applicants` once it has one,
 * `recruitment` until then); a decision (selected, rejected) also needs the approval right `interview_result`, as on
 * the old Interviews page; interview rounds are the applicants' own (the server gates them by `recruitment.applicants`);
 * Start onboarding needs Staff Onboarding's Candidates; writing an email needs "Emails & letters".
 */
export function useApplicantRights() {
  const { user } = useAuth();
  const [location] = useLocation();
  const level = useLevel();
  const key = moduleForPath(location) ?? "recruitment.applicants";
  const viewOnly = isRouteViewOnly(user, location, key);
  const canEdit = !viewOnly && level(key) === "edit";
  return {
    canEdit,
    canDecide: canEdit && canApprove(user, "interview_result"),
    canInterview: canEdit,
    canOnboard: !viewOnly && level("recruitment.onboarding.candidates") === "edit",
    canEmail: !viewOnly && level("recruitment.communication") === "edit",
    seesEmails: level("recruitment.communication") !== "hidden",
  };
}
