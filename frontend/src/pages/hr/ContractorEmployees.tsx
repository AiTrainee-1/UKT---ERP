import HrLayout from "@/components/HrLayout";
import ContractWorkforcePage from "./contract-workforce/ContractWorkforcePage";

// Employees -> Contractor Employees (/hr/Contracters-emp, the address the owner gave): contractors, their workers, the
// workers' biometric enrolment and the daily present / absent headcount. The page lives in ./contract-workforce.
export default function ContractorEmployees() {
  return (
    <HrLayout>
      <ContractWorkforcePage />
    </HrLayout>
  );
}
