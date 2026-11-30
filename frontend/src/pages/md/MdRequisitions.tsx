import { Link } from "wouter";
import { Briefcase, ChevronLeft } from "lucide-react";
import MdPageHeader from "@/components/md/kit/MdPageHeader";
import { EmptyBlock, ErrorBanner, SkeletonBlock } from "@/components/md/kit/states";
import MdLayout from "@/components/md/MdLayout";
import { describeMdError } from "@/lib/api-client/custom-hooks/md";
import { useMdRequisitions } from "@/lib/api-client/custom-hooks/recruitment-careers";
import { usePublishAssistantContext } from "@/lib/md/assistant-store";
import RequisitionCard from "./approvals/RequisitionCard";

/**
 * Hiring requirements waiting for management (/md/approvals/requisitions; Recruitment & Workforce, 2026-11-30): when
 * Settings -> Recruitment asks for the MD's approval, a requirement HR approved waits here (the server lists only the
 * ones waiting: md_portal/routes/recruitment.py). The MD approves (HR can then publish it as a job opening) or rejects
 * with the reason; a decided one leaves the list. Opened from the HOD Approvals page.
 */
export default function MdRequisitions() {
  const query = useMdRequisitions();
  const items = query.data?.items ?? [];
  const waiting = items.filter((i) => i.mdStatus === "pending").length;

  usePublishAssistantContext({
    page: "approvals",
    title: "Hiring requirements waiting for management",
    filters: {},
    summary: {
      "Management approval": query.data?.requireMdRequisition ? "On" : "Off",
      Waiting: String(waiting),
    },
  });

  return (
    <MdLayout>
      <div className="mx-auto max-w-[1200px] space-y-5 pb-6 @container sm:pb-24" data-testid="md-requisitions-page">
        <MdPageHeader
          icon={Briefcase}
          title="Hiring requirements"
          subtitle="Requests for new hires that HR approved, waiting for management's decision."
        />
        <Link href="/md/approvals" className="md-btn md-btn-ghost md-btn-sm w-fit" data-testid="md-requisitions-back">
          <ChevronLeft size={14} aria-hidden="true" /> HOD Approvals
        </Link>
        {query.isError ? (
          <ErrorBanner message={describeMdError(query.error)} onRetry={() => query.refetch()} />
        ) : query.isLoading ? (
          <div className="md-card p-5">
            <SkeletonBlock rows={4} />
          </div>
        ) : (
          <section className="md-card space-y-4 p-4 @2xl:p-6" data-testid="md-requisitions-panel">
            <p className="text-sm font-extrabold text-md-ink" data-testid="md-requisitions-count">
              {waiting === 0 ? "Nothing is waiting for you" : `${waiting} waiting for your decision`}
            </p>
            {!query.data?.requireMdRequisition && (
              <p className="text-xs text-md-ink-soft" data-testid="md-requisitions-off">
                Management approval of hiring requirements is switched off in HR → Recruitment settings → Recruitment:
                HR&apos;s approval is enough. Anything still listed here was sent before it was switched off.
              </p>
            )}
            {items.length === 0 ? (
              <EmptyBlock title="No hiring requirement is waiting for you." />
            ) : (
              <ul className="space-y-3" aria-label="Hiring requirements" data-testid="md-requisitions-list">
                {items.map((item) => (
                  <li key={item.id}>
                    <RequisitionCard item={item} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </MdLayout>
  );
}
