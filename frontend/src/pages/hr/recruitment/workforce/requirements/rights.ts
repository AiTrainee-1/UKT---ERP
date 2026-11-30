import { useLocation } from "wouter";
import { canApprove, isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";

/** What the login may do on Hiring Requirements: the page's key (the tree's `recruitment.requisitions` once it has one,
 *  `recruitment` until then), the approval right `requisition_approve`, Job Openings' key and "Emails & letters". */
export function useRequirementRights() {
  const { user } = useAuth();
  const [location] = useLocation();
  const level = useLevel();
  const key = moduleForPath(location) ?? "recruitment.requisitions";
  const viewOnly = isRouteViewOnly(user, location, key);
  const canEdit = !viewOnly && level(key) === "edit";
  return {
    canEdit,
    canDecide: canEdit && canApprove(user, "requisition_approve"),
    canOpenings: !viewOnly && level("recruitment.openings") === "edit",
    canEmail: !viewOnly && level("recruitment.communication") === "edit",
  };
}
