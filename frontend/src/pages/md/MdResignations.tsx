import { Link } from "wouter";
import { ChevronLeft, UserMinus } from "lucide-react";
import MdPageHeader from "@/components/md/kit/MdPageHeader";
import { EmptyBlock, ErrorBanner, SkeletonBlock } from "@/components/md/kit/states";
import MdLayout from "@/components/md/MdLayout";
import { describeMdError } from "@/lib/api-client/custom-hooks/md";
import { usePublishAssistantContext } from "@/lib/md/assistant-store";
import ResignationCard from "./approvals/ResignationCard";
import { useMdResignations } from "./approvals/resignations";

/**
 * Resignations waiting for management (/md/approvals/resignations; Staff Offboarding, 2026-11-28): when Settings ->
 * Offboarding asks for management's approval, a resignation the Department Head and HR approved waits here. The MD
 * approves (the notice period and the clearance start; the employee stays active until HR confirms the separation) or
 * rejects with the reason. Opened from the HOD Approvals page.
 */
export default function MdResignations() {
  const query = useMdResignations();
  const items = query.data?.items ?? [];

  usePublishAssistantContext({
    page: "approvals",
    title: "Resignations waiting for management",
    filters: {},
    summary: {
      "Management approval": query.data?.requireMdApproval ? "On" : "Off",
      Waiting: String(items.length),
    },
  });

  return (
    <MdLayout>
      <div className="mx-auto max-w-[1200px] space-y-5 pb-6 @container sm:pb-24" data-testid="md-resignations-page">
        <MdPageHeader
          icon={UserMinus}
          title="Resignations"
          subtitle="Resignations the Department Head and HR approved, waiting for management's decision."
        />
        <Link href="/md/approvals" className="md-btn md-btn-ghost md-btn-sm w-fit" data-testid="md-resignations-back">
          <ChevronLeft size={14} aria-hidden="true" /> HOD Approvals
        </Link>
        {query.isError ? (
          <ErrorBanner message={describeMdError(query.error)} onRetry={() => query.refetch()} />
        ) : query.isLoading ? (
          <div className="md-card p-5">
            <SkeletonBlock rows={4} />
          </div>
        ) : (
          <section className="md-card space-y-4 p-4 @2xl:p-6" data-testid="md-resignations-panel">
            {!query.data?.requireMdApproval && (
              <p className="text-xs text-md-ink-soft" data-testid="md-resignations-off">
                Management approval is switched off in HR → Recruitment settings → Offboarding: HR&apos;s approval
                accepts a resignation. Anything still listed here was sent before it was switched off.
              </p>
            )}
            {items.length === 0 ? (
              <EmptyBlock title="No resignation is waiting for you." />
            ) : (
              <ul
                className="space-y-3"
                aria-label="Resignations waiting for management"
                data-testid="md-resignations-list"
              >
                {items.map((item) => (
                  <li key={item.id}>
                    <ResignationCard item={item} />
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
