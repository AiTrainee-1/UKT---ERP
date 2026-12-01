// Compensation request details (owner brief 2026-12-02): one panel for every HRMS screen that reviews a compensation request.
// The rules (reading the server's `compDetail` block, the words and dates) are in comp-detail.ts; the look in
// CompensationDetailPanel.tsx.

export { CompensationDetailPanel, CompDetailSummary, CompDetailToggle } from "./CompensationDetailPanel";
export {
  COMP_DETAIL_TYPES,
  COMP_TYPE_LABELS,
  compDetailOf,
  compSections,
  compSummaryText,
  parseCompDetail,
  type CompDetail,
  type CompDetailType,
  type CompEarnedDay,
  type CompPunch,
  type CompRequestedDay,
  type CompSection,
  type CompTrailEntry,
} from "./comp-detail";
