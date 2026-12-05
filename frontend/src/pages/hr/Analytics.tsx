import { Redirect } from "wouter";
import { canView, useAuth } from "@/contexts/AuthContext";
import { legacyAnalyticsTarget, todayIso } from "./analytics/month";

/**
 * /hr/analytics (owner 2026-12-04): Staff and Production are pages of their own now (/hr/analytics/staff and
 * /hr/analytics/production, analytics/AnalyticsPage.tsx). The bare address, and every link to the old single page with
 * its tabs (?tab=production&period=last_month&dept=3 ...), lands on the right page with the same month, filters and
 * open drill-down; Staff first, or the page the role can see. The MD portal serves this address too (MdHrApp).
 */
export default function Analytics() {
  const { user } = useAuth();
  const to = legacyAnalyticsTarget(window.location.search, todayIso(), (tab) => canView(user, `analytics.${tab}`));
  return <Redirect to={to} replace />;
}
