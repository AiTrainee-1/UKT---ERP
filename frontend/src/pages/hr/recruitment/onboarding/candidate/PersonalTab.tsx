import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatWhen } from "@/components/hr-automation/shared";
import { cn } from "@/lib/utils";
import type {
  OnboardingBank,
  OnboardingCandidateDetail,
  OnboardingEmergency,
  OnboardingPersonal,
  OnboardingSectionState,
  OnboardingStatutory,
} from "@/lib/api-client/custom-hooks";
import { SECTION_LABEL, allowed, formatDate, orderedSections, pendingCorrections, rupees } from "../logic";
import { Detail, SectionStatusPill } from "../parts";
import { MaskedValue, ReviewControls } from "./review";

const GENDER: Record<string, string> = { male: "Male", female: "Female", other: "Other" };
const MARITAL: Record<string, string> = {
  single: "Single",
  married: "Married",
  divorced: "Divorced",
  widowed: "Widowed",
  other: "Other",
};
const LEVEL: Record<string, string> = {
  "10th": "10th",
  "12th": "12th",
  diploma: "Diploma",
  ug: "Degree (UG)",
  pg: "Post-graduate (PG)",
  other: "Other",
};

const address = (parts: (string | null | undefined)[]) => parts.filter((p) => p && p.trim()).join(", ");

/** One section's card: the title, its status, who reviewed it, HR's reason when it needs correction, the verdict buttons. */
function SectionCard({
  section,
  detail,
  canReview,
  children,
  wide,
}: {
  section: OnboardingSectionState;
  detail: OnboardingCandidateDetail;
  canReview: boolean;
  children: ReactNode;
  wide?: boolean;
}) {
  const label = section.label || SECTION_LABEL[section.key] || section.key;
  return (
    <section
      className={cn(
        "clay-card rounded-2xl border bg-white",
        section.status === "correction" ? "border-amber-200" : "border-slate-100",
        wide && "xl:col-span-2",
      )}
      data-testid={`section-${section.key}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900">
            {label} <SectionStatusPill status={section.status} testId={`section-status-${section.key}`} />
          </h3>
          {section.reviewedAt && (
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Reviewed {formatWhen(section.reviewedAt)}
              {section.reviewedBy ? ` by ${section.reviewedBy}` : ""}
            </p>
          )}
          {section.status === "correction" && section.remark && (
            <p className="mt-1 text-xs text-amber-800" data-testid={`section-remark-${section.key}`}>
              {section.remark}
            </p>
          )}
        </div>
        <ReviewControls
          candidateId={detail.candidate.id}
          target={{ kind: "section", key: section.key, label }}
          status={section.status}
          remark={section.remark}
          disabled={!canReview || section.status === "not_started"}
          testId={`section-${section.key}`}
        />
      </header>
      <div className="px-4 py-3.5">{children}</div>
    </section>
  );
}

const GRID = "grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3";

/**
 * What the candidate entered, one card per portal section (personal and contact, emergency contact, education, experience,
 * bank, statutory), each with its own verdict: Verify, or Needs correction with the reason. Aadhaar, PAN and the account
 * number are hidden; Reveal shows one in full (recorded). "Request corrections" sends every item marked for correction.
 */
export default function PersonalTab({
  detail,
  canEdit,
  onRequestCorrections,
}: {
  detail: OnboardingCandidateDetail;
  canEdit: boolean;
  onRequestCorrections: () => void;
}) {
  const p: Partial<OnboardingPersonal> = detail.personal ?? {};
  const e: Partial<OnboardingEmergency> = detail.emergency ?? {};
  const st: Partial<OnboardingStatutory> = detail.statutory ?? {};
  const bank: Partial<OnboardingBank> = detail.bank ?? {};
  const cur = p.currentAddress;
  const perm = p.permanentAddress;
  const id = detail.candidate.id;
  const canReview = canEdit && allowed(detail, "review");
  const canReveal = canEdit && allowed(detail, "reveal");
  const sections = orderedSections(detail.sections, detail.candidate.experienceType);
  const verified = sections.filter((s) => s.status === "verified").length;
  const pending = pendingCorrections(detail).filter((i) => i.kind === "section");
  const allPending = pendingCorrections(detail);

  const body = (section: OnboardingSectionState): ReactNode => {
    switch (section.key) {
      case "personal":
        return (
          <div className="space-y-4">
            <dl className={GRID}>
              <Detail label="Full name (as on ID)">{p.fullName}</Detail>
              <Detail label="Date of birth">{p.dateOfBirth ? formatDate(p.dateOfBirth) : ""}</Detail>
              <Detail label="Gender">{GENDER[p.gender ?? ""] ?? p.gender}</Detail>
              <Detail label="Marital status">{MARITAL[p.maritalStatus ?? ""] ?? p.maritalStatus}</Detail>
              <Detail label="Blood group">{p.bloodGroup}</Detail>
              <Detail label="Father / spouse name">{p.fatherOrSpouseName}</Detail>
              <Detail label="Nationality">{p.nationality}</Detail>
            </dl>
            <div className="border-t border-slate-100 pt-3">
              <p className="mb-2 text-xs font-semibold text-slate-500">Contact and address</p>
              <dl className={GRID}>
                <Detail label="Personal email">{p.personalEmail}</Detail>
                <Detail label="Mobile">{p.mobile}</Detail>
                <Detail label="Alternate mobile">{p.alternateMobile}</Detail>
                <div className="col-span-2 sm:col-span-3">
                  <Detail label="Current address">
                    {address([cur?.line1, cur?.line2, cur?.city, cur?.district, cur?.state, cur?.pincode])}
                  </Detail>
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <Detail label="Permanent address">
                    {p.permanentSame
                      ? "Same as the current address"
                      : address([perm?.line1, perm?.line2, perm?.city, perm?.district, perm?.state, perm?.pincode])}
                  </Detail>
                </div>
              </dl>
            </div>
          </div>
        );
      case "emergency":
        return (
          <dl className={GRID}>
            <Detail label="Name">{e.name}</Detail>
            <Detail label="Relation">{e.relation}</Detail>
            <Detail label="Phone">{e.phone}</Detail>
          </dl>
        );
      case "education":
        return detail.education.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing entered yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100" data-testid="education-rows">
            {detail.education.map((e, i) => (
              <li key={e.id ?? i} className="py-2 first:pt-0 last:pb-0">
                <p className="text-sm font-semibold text-slate-900">
                  {LEVEL[e.level] ?? e.level}
                  {e.course ? ` · ${e.course}` : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  {[e.institution, e.boardUniversity, e.yearOfPassing ? String(e.yearOfPassing) : "", e.score]
                    .filter(Boolean)
                    .join(" · ") || "—"}
                </p>
              </li>
            ))}
          </ul>
        );
      case "experience":
        return detail.experience.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing entered yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100" data-testid="experience-rows">
            {detail.experience.map((e, i) => (
              <li key={e.id ?? i} className="py-2 first:pt-0 last:pb-0">
                <p className="text-sm font-semibold text-slate-900">
                  {e.company || "—"}
                  {e.designation ? ` · ${e.designation}` : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(e.fromDate)} to {e.toDate ? formatDate(e.toDate) : "now"}
                  {e.lastSalary ? ` · last salary ${rupees(e.lastSalary)}` : ""}
                  {e.reasonForLeaving ? ` · ${e.reasonForLeaving}` : ""}
                </p>
              </li>
            ))}
          </ul>
        );
      case "bank":
        return (
          <dl className={GRID}>
            <Detail label="Account holder">{bank.accountHolder}</Detail>
            <Detail label="Bank">{bank.bankName}</Detail>
            <Detail label="Branch">{bank.branchName}</Detail>
            <Detail label="Account number">
              <MaskedValue
                candidateId={id}
                field="account"
                masked={bank.accountNumber}
                canReveal={canReveal}
                testId="value-account"
              />
            </Detail>
            <Detail label="IFSC">{bank.ifsc ? <span className="font-mono">{bank.ifsc}</span> : ""}</Detail>
          </dl>
        );
      case "statutory":
        return (
          <dl className={GRID}>
            <Detail label="Aadhaar">
              <MaskedValue
                candidateId={id}
                field="aadhaar"
                masked={st.aadhaarNumber}
                canReveal={canReveal}
                testId="value-aadhaar"
              />
            </Detail>
            <Detail label="PAN">
              <MaskedValue
                candidateId={id}
                field="pan"
                masked={st.panNumber}
                canReveal={canReveal}
                testId="value-pan"
              />
            </Detail>
            <Detail label="UAN">{st.uanNumber}</Detail>
            <Detail label="ESI number">{st.esiNumber}</Detail>
            <Detail label="PF member before">{st.previousPf ? "Yes" : "No"}</Detail>
          </dl>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-4" data-testid="personal-tab">
      <div className="clay-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-white px-4 py-3">
        <p className="text-sm text-slate-700" data-testid="sections-summary">
          <b className="tabular-nums text-slate-900">
            {verified} of {sections.length}
          </b>{" "}
          sections verified
          {pending.length > 0 && (
            <span className="text-amber-700"> · {pending.length} marked for correction, not sent yet</span>
          )}
        </p>
        {canEdit && allowed(detail, "requestCorrections") && (
          <Button
            size="sm"
            className="gap-1.5 bg-amber-600 text-white hover:bg-amber-700"
            disabled={allPending.length === 0}
            onClick={onRequestCorrections}
            data-testid="personal-request-corrections"
          >
            <RotateCcw size={13} /> Request corrections{allPending.length ? ` (${allPending.length})` : ""}
          </Button>
        )}
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {sections.map((s) => (
          <SectionCard key={s.key} section={s} detail={detail} canReview={canReview} wide={s.key === "personal"}>
            {body(s)}
          </SectionCard>
        ))}
      </div>
    </div>
  );
}
