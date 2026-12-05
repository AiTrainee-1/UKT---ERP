import RequestsPage from "./requests/RequestsPage";

/** /hr/increment/production: production rate change requests, approved by the Factory Manager. */
export default function ProductionIncrementPage() {
  return <RequestsPage kind="production" />;
}
