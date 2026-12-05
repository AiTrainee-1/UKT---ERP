import ProductionCyclePage from "./production-payroll/ProductionCyclePage";

/** Production Payroll > Weekly: the only page where production payroll is generated (owner 2026-12-04). */
export default function ProductionPayrollWeekly() {
  return <ProductionCyclePage cycle="weekly" />;
}
