import ConsolidatedCyclePage from "./production-payroll/consolidated/ConsolidatedCyclePage";

/** Production Payroll > BiWeekly: two-week windows of the Weekly payroll (no generation here, owner 2026-12-04). */
export default function ProductionPayrollBiweekly() {
  return <ConsolidatedCyclePage cycle="biweekly" />;
}
