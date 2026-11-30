import { Link } from "wouter";
import { ChevronRight, UserMinus } from "lucide-react";
import { MD_RESIGNATIONS_PATH, useMdResignations } from "./resignations";

/** The way to the resignations waiting for management, on the HOD Approvals page: shown while management's approval is
 *  on in Settings, or while one still waits. Nothing (no space taken) otherwise, or when the list cannot be read. */
export default function ResignationsBanner() {
  const { data } = useMdResignations();
  const waiting = data?.items.filter((i) => i.mdStatus === "pending").length ?? 0;
  if (!data || (!data.requireMdApproval && waiting === 0)) return null;
  return (
    <Link
      href={MD_RESIGNATIONS_PATH}
      className="md-card flex items-center gap-3 p-4 transition-shadow hover:shadow-md"
      data-testid="md-resignations-banner"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-md-wine/10 text-md-wine">
        <UserMinus size={18} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-extrabold text-md-ink">Resignations waiting for management</span>
        <span className="block text-xs text-md-ink-soft">
          {waiting === 0 ? "Nothing is waiting for you." : `${waiting} waiting for your decision.`}
        </span>
      </span>
      {waiting > 0 && (
        <span className="md-shell-count" aria-label={`${waiting} waiting`} data-testid="md-resignations-waiting">
          {waiting > 99 ? "99+" : waiting}
        </span>
      )}
      <ChevronRight size={16} className="shrink-0 text-md-ink-soft" aria-hidden="true" />
    </Link>
  );
}
