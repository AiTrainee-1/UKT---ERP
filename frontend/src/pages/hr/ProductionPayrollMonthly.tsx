import ConsolidatedCyclePage from "./production-payroll/consolidated/ConsolidatedCyclePage";

/** Production Payroll > Monthly: four-week windows of the Weekly payroll (no generation here, owner 2026-12-04). */
export default function ProductionPayrollMonthly() {
  return <ConsolidatedCyclePage cycle="monthly" />;
}
