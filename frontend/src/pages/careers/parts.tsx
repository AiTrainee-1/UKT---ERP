import { useEffect, type ReactNode } from "react";
import { Briefcase, Clock3, GraduationCap, IndianRupee, type LucideIcon } from "lucide-react";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "@/components/hr-automation/portal/PortalShell";
import type { CareerOpening, CareersCompany } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { closingText, experienceText, salaryText, typeLabel } from "./logic";

export { PORTAL_CARD, PORTAL_HEADING_FONT };

/** The careers pages' frame: the public portals' brand band (PortalShell), titled "Careers". */
export function CareersFrame({
  company,
  children,
  testId,
}: {
  company?: CareersCompany | null;
  children: ReactNode;
  testId: string;
}) {
  return (
    <PortalShell
      company={company ?? null}
      portalName="Careers"
      wide
      testId={testId}
      footer="Your details are used only to consider you for a job with us. We never ask for a fee to apply."
    >
      {children}
    </PortalShell>
  );
}

/** The browser tab's title while the page is open. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}

export function FactChip({
  icon: Icon,
  children,
  tone = "slate",
  testId,
}: {
  icon: LucideIcon;
  children: ReactNode;
  tone?: "slate" | "brand" | "amber";
  testId?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium",
        tone === "brand" && "bg-sky-50 text-[#005a87]",
        tone === "slate" && "bg-slate-100 text-slate-700",
        tone === "amber" && "bg-amber-50 text-amber-800",
      )}
      data-testid={testId}
    >
      <Icon size={12} aria-hidden className="shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Type, experience, salary (when shown) and the closing date of an opening, as chips. */
export function OpeningChips({ opening, today }: { opening: CareerOpening; today?: Date }) {
  const exp = experienceText(opening.experienceMin, opening.experienceMax);
  const pay = salaryText(opening);
  const closing = closingText(opening.closingDate, today);
  return (
    <div className="flex flex-wrap gap-1.5">
      <FactChip icon={Briefcase} tone="brand">
        {typeLabel(opening)}
      </FactChip>
      {exp && <FactChip icon={GraduationCap}>{exp}</FactChip>}
      {pay && (
        <FactChip icon={IndianRupee} testId="career-salary">
          {pay.replace(/₹/g, "")}
        </FactChip>
      )}
      {closing && (
        <FactChip icon={Clock3} tone={closing === "Closed" ? "amber" : "slate"}>
          {closing}
        </FactChip>
      )}
    </div>
  );
}

/** A full-width message card (nothing to show, an error, the page switched off), with an optional action. */
export function NoticeCard({
  icon: Icon,
  title,
  children,
  action,
  testId,
  role,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  testId: string;
  role?: "alert" | "status";
}) {
  return (
    <div className={cn(PORTAL_CARD, "px-5 py-10 text-center sm:px-8")} data-testid={testId} role={role}>
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
        <Icon size={22} aria-hidden />
      </span>
      <p className="mt-3 text-base font-semibold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
        {title}
      </p>
      {children && <div className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-slate-600">{children}</div>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/** The portals' button look (44 px tall: a thumb on a phone). */
export const PRIMARY_BUTTON =
  "inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#006496] px-5 text-[15px] font-semibold text-white shadow-sm transition-colors hover:bg-[#00557f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#006496] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60";
export const SECONDARY_BUTTON =
  "inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 text-[15px] font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#006496] focus-visible:ring-offset-2";
