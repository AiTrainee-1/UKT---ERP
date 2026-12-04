import HrLayout from "@/components/HrLayout";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { URL_DEFAULTS } from "./missed-payroll/logic";
import { Workspace } from "./missed-payroll/Workspace";

/**
 * Missed Payroll (/hr/missed-payroll, owner 2026-11-23; Staff reworked 2026-12-03): salaries the regular payroll did not
 * pay, processed on their own. Staff: the people moved here from Staff Payroll -> Hold / New Joiners / Skipped / Not
 * Included once the month is finalized, month-wise; each is generated with the regular engine, confirmed, finalized and
 * marked paid here, with this page's own salary statement, payroll report and bank file (never in the month's regular
 * lists). Production: the workers the Production Payroll missed, Generate -> Clear -> Done -> Paid as before. The month,
 * tab and filters live in the address. Backend: /api/missed-payroll/*.
 */
export default function MissedPayroll() {
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  return (
    <HrLayout>
      <Workspace url={url} setUrl={setUrl} />
    </HrLayout>
  );
}
