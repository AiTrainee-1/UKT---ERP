import type { ReactNode } from "react";
import { Building2, Lock } from "lucide-react";
import { getApiOrigin } from "@/lib/api-client/custom-fetch";
import { cn } from "@/lib/utils";

/** The public portals' look (the Auditor Review Portal's): Inter body, Hanken Grotesk headings, the brand band. */
export const PORTAL_HEADING_FONT = "'Hanken Grotesk', 'Inter', sans-serif";
export const PORTAL_BODY_FONT = "'Inter', 'Hanken Grotesk', sans-serif";
export const PORTAL_CARD =
  "rounded-2xl border border-slate-200/80 bg-white shadow-[0_12px_40px_-16px_rgba(0,45,71,0.35)]";
const BAND = "linear-gradient(118deg, #00263d 0%, #004b72 42%, #006496 64%, #3640b0 100%)";

/** A logo the server gives as an /api path is fetched from the API's origin (split frontend / backend hosting). */
const logoSrc = (url: string | null | undefined) =>
  url ? (url.startsWith("/") ? `${getApiOrigin()}${url}` : url) : null;

/**
 * The frame of every public portal page (onboarding, offboarding, exit clearance; Phase 2/3): the company's name and logo
 * on the brand band, the page's own title, the content in a card that overlaps the band, and a footer reminding that the
 * link is private. Mobile first: a narrow card on a phone, `wide` for a portal with more to show.
 */
export function PortalShell({
  company,
  portalName,
  children,
  wide = false,
  footer = "A private link sent only to you. Please do not forward it.",
  testId = "portal-shell",
}: {
  company?: { name: string; logoUrl?: string | null } | null;
  /** Shown on the band ("Staff onboarding"). */
  portalName: string;
  children: ReactNode;
  wide?: boolean;
  footer?: ReactNode;
  testId?: string;
}) {
  const logo = logoSrc(company?.logoUrl);
  return (
    <div
      className="min-h-screen bg-[#f3f5f9] text-slate-900 antialiased"
      style={{ fontFamily: PORTAL_BODY_FONT }}
      data-testid={testId}
    >
      <div className="relative overflow-hidden text-white" style={{ background: BAND }}>
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.09]"
          style={{
            backgroundImage: "radial-gradient(circle at 1px 1px, #ffffff 1px, transparent 0)",
            backgroundSize: "22px 22px",
          }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#4f8fff]/25 blur-3xl"
        />
        <header className="relative mx-auto flex max-w-3xl items-center gap-3 px-4 pb-16 pt-5 sm:px-6">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white/95 text-[#006496] shadow-sm">
            {logo ? (
              <img src={logo} alt="" className="h-full w-full object-contain p-1" />
            ) : (
              <Building2 size={18} aria-hidden />
            )}
          </span>
          <div className="min-w-0">
            <p
              className="truncate text-[15px] font-semibold leading-tight"
              style={{ fontFamily: PORTAL_HEADING_FONT }}
              data-testid="portal-company"
            >
              {company?.name || "UK Textiles"}
            </p>
            <p className="truncate text-xs text-white/80">{portalName}</p>
          </div>
        </header>
      </div>
      <main className={cn("relative mx-auto -mt-10 px-4 sm:px-6", wide ? "max-w-3xl" : "max-w-md")}>{children}</main>
      <footer className="mx-auto flex max-w-3xl flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 pb-10 pt-6 text-center text-[11.5px] text-slate-500 sm:px-6">
        <Lock size={12} aria-hidden />
        <span>{footer}</span>
      </footer>
    </div>
  );
}

export default PortalShell;
