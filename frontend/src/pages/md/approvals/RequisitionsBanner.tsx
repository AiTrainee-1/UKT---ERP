import { Link } from "wouter";
import { Briefcase, ChevronRight } from "lucide-react";
import { MD_REQUISITIONS_PATH, useMdRequisitions } from "@/lib/api-client/custom-hooks/recruitment-careers";

/** The way to the hiring requirements waiting for the MD, on the HOD Approvals page: shown while the MD's step is on in
 *  Settings -> Recruitment, or while one still waits. Nothing (no space taken) otherwise, or when the list cannot be read. */
export default function RequisitionsBanner() {
  const { data } = useMdRequisitions();
  const waiting = data?.items.filter((i) => i.mdStatus === "pending").length ?? 0;
  if (!data || (!data.requireMdRequisition && waiting === 0)) return null;
  return (
    <Link
      href={MD_REQUISITIONS_PATH}
      className="md-card flex items-center gap-3 p-4 transition-shadow hover:shadow-md"
      data-testid="md-requisitions-banner"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-md-wine/10 text-md-wine">
        <Briefcase size={18} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-extrabold text-md-ink">Hiring requirements waiting for management</span>
        <span className="block text-xs text-md-ink-soft">
          {waiting === 0 ? "Nothing is waiting for you." : `${waiting} waiting for your decision.`}
        </span>
      </span>
      {waiting > 0 && (
        <span className="md-shell-count" aria-label={`${waiting} waiting`} data-testid="md-requisitions-waiting">
          {waiting > 99 ? "99+" : waiting}
        </span>
      )}
      <ChevronRight size={16} className="shrink-0 text-md-ink-soft" aria-hidden="true" />
    </Link>
  );
}
