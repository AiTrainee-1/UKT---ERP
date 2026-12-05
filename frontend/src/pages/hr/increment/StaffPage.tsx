import RequestsPage from "./requests/RequestsPage";

/** /hr/increment/staff: staff salary change requests, approved by the employee's own Department Head. */
export default function StaffIncrementPage() {
  return <RequestsPage kind="staff" />;
}
