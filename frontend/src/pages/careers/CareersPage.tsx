import { Link } from "wouter";
import { ArrowRight, Building2, MapPin, RefreshCw, Search, SearchX, SunMoon, X } from "lucide-react";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Skeleton } from "@/components/ui/skeleton";
import { careersErrorCode, useCareers, type CareerOpening } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { NO_FILTERS, filterOpenings, filterOptions, hasFilters, type CareersFilters } from "./logic";
import {
  CareersFrame,
  NoticeCard,
  OpeningChips,
  PORTAL_CARD,
  PORTAL_HEADING_FONT,
  SECONDARY_BUTTON,
  useDocumentTitle,
} from "./parts";

const FIELD =
  "h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white text-base text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/20 sm:text-[15px]";

function OpeningCard({ opening }: { opening: CareerOpening }) {
  return (
    <li>
      <Link
        href={`/careers/${encodeURIComponent(opening.slug)}`}
        className={cn(
          PORTAL_CARD,
          "group block p-4 transition-shadow hover:shadow-[0_16px_44px_-18px_rgba(0,45,71,0.45)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#006496] sm:p-5",
        )}
        data-testid={`career-card-${opening.slug}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3
              className="break-words text-[17px] font-semibold leading-snug text-slate-900"
              style={{ fontFamily: PORTAL_HEADING_FONT }}
            >
              {opening.title}
            </h3>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-slate-500">
              {opening.department && (
                <span className="inline-flex items-center gap-1">
                  <Building2 size={13} aria-hidden /> {opening.department}
                </span>
              )}
              {opening.location && (
                <span className="inline-flex items-center gap-1">
                  <MapPin size={13} aria-hidden /> {opening.location}
                </span>
              )}
              {opening.openings != null && opening.openings > 1 && <span>{opening.openings} positions</span>}
            </p>
          </div>
          <span
            className="mt-1 hidden shrink-0 items-center gap-1 text-[13px] font-semibold text-[#006496] sm:inline-flex"
            aria-hidden
          >
            View <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
          </span>
        </div>
        {opening.summary && (
          <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-slate-600">{opening.summary}</p>
        )}
        <div className="mt-3">
          <OpeningChips opening={opening} />
        </div>
      </Link>
    </li>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3" data-testid="careers-loading" aria-busy="true">
      <Skeleton className="h-32 w-full rounded-2xl" />
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-28 w-full rounded-2xl" />
      ))}
    </div>
  );
}

/**
 * /careers (Phase 4, 2026-11-30): the public list of published job openings, no sign-in. The company's intro (Settings ->
 * Recruitment), a search box and three dropdowns (department, location, type; kept in the address so a filtered list can
 * be shared), and a card per opening leading to its page. Switched off in Settings -> Recruitment, it says so and lists
 * nothing. Mobile first: most candidates open it on a phone.
 */
export default function CareersPage() {
  const query = useCareers();
  const [params, setParams] = useUrlParams(NO_FILTERS);
  const filters: CareersFilters = params;
  const listing = query.data;
  const company = listing?.company;
  useDocumentTitle(company?.name ? `Careers · ${company.name}` : "Careers");

  const off = (listing && !listing.enabled) || careersErrorCode(query.error) === "careers_disabled";
  const openings = listing?.enabled ? listing.openings : [];
  const options = filterOptions(openings);
  const shown = filterOpenings(openings, filters);
  const filtered = hasFilters(filters);

  let body;
  if (query.isLoading) body = <ListSkeleton />;
  else if (off)
    body = (
      <NoticeCard icon={SunMoon} title="We are not taking applications online right now" testId="careers-off">
        Please check this page again later, or contact our HR team.
      </NoticeCard>
    );
  else if (query.isError || !listing)
    body = (
      <NoticeCard
        icon={RefreshCw}
        title="The openings could not be loaded"
        role="alert"
        testId="careers-error"
        action={
          <button type="button" className={SECONDARY_BUTTON} onClick={() => query.refetch()}>
            <RefreshCw size={15} aria-hidden /> Try again
          </button>
        }
      >
        Please check your connection and try again.
      </NoticeCard>
    );
  else
    body = (
      <div className="space-y-4">
        <section className={cn(PORTAL_CARD, "p-5 sm:p-6")} data-testid="careers-intro">
          <h1
            className="text-[22px] font-semibold leading-tight text-slate-900 sm:text-[26px]"
            style={{ fontFamily: PORTAL_HEADING_FONT }}
          >
            {company?.name ? `Work with ${company.name}` : "Work with us"}
          </h1>
          {(listing.intro || listing.blurb) && (
            <div className="mt-2 space-y-2 text-[15px] leading-relaxed text-slate-600">
              {listing.intro && <p className="whitespace-pre-line">{listing.intro}</p>}
              {listing.blurb && <p className="whitespace-pre-line">{listing.blurb}</p>}
            </div>
          )}
          <p className="mt-3 text-sm font-semibold text-[#006496]" data-testid="careers-count">
            {openings.length === 0
              ? "No open positions at the moment"
              : `${openings.length} open ${openings.length === 1 ? "position" : "positions"}`}
          </p>
        </section>

        {openings.length > 0 && (
          <section className="grid gap-2 sm:grid-cols-3" aria-label="Find an opening">
            <label className="relative sm:col-span-3">
              <span className="sr-only">Search openings</span>
              <Search
                size={17}
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="search"
                value={filters.q}
                onChange={(e) => setParams({ q: e.target.value })}
                placeholder="Search by job title or skill"
                className={cn(FIELD, "pl-10 pr-3")}
                data-testid="careers-search"
              />
            </label>
            {(
              [
                ["dept", "All departments", options.departments.map((d) => ({ value: d, label: d }))],
                ["loc", "All locations", options.locations.map((l) => ({ value: l, label: l }))],
                ["type", "All types", options.types],
              ] as const
            ).map(([key, all, choices]) => (
              <label key={key} className="min-w-0">
                <span className="sr-only">{all.replace("All ", "")}</span>
                <select
                  value={filters[key]}
                  onChange={(e) => setParams({ [key]: e.target.value })}
                  className={cn(FIELD, "px-3")}
                  data-testid={`careers-filter-${key}`}
                >
                  <option value="">{all}</option>
                  {choices.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </section>
        )}

        {openings.length === 0 ? (
          <NoticeCard icon={SearchX} title="There are no open positions right now" testId="careers-empty">
            New openings are posted here first. Please check back soon.
          </NoticeCard>
        ) : shown.length === 0 ? (
          <NoticeCard
            icon={SearchX}
            title="No opening matches your search"
            testId="careers-no-match"
            action={
              <button type="button" className={SECONDARY_BUTTON} onClick={() => setParams(NO_FILTERS)}>
                <X size={15} aria-hidden /> Clear the filters
              </button>
            }
          >
            Try other words, or another department or location.
          </NoticeCard>
        ) : (
          <>
            {filtered && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-sm text-slate-600">
                <span data-testid="careers-shown">
                  Showing {shown.length} of {openings.length}
                </span>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 font-semibold text-[#006496] hover:underline"
                  onClick={() => setParams(NO_FILTERS)}
                  data-testid="careers-clear"
                >
                  <X size={14} aria-hidden /> Clear filters
                </button>
              </div>
            )}
            <ul className="space-y-3" aria-label="Open positions" data-testid="careers-list">
              {shown.map((o) => (
                <OpeningCard key={o.slug} opening={o} />
              ))}
            </ul>
          </>
        )}
      </div>
    );

  return (
    <CareersFrame company={company} testId="careers-page">
      {body}
    </CareersFrame>
  );
}
