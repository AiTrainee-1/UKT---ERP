import { useState } from "react";
import { Link, useRoute } from "wouter";
import { ArrowLeft, Building2, CheckCircle2, Copy, Lock, MapPin, SearchX, Users } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  careersErrorCode,
  useCareerOpening,
  type CareerOpeningDetail,
  type CareersApplyInput,
  type CareersApplyResult,
} from "@/lib/api-client/custom-hooks";
import { ApiError } from "@/lib/api-client/custom-fetch";
import { cn } from "@/lib/utils";
import ApplyForm from "./ApplyForm";
import { closingText, firstName } from "./logic";
import {
  CareersFrame,
  NoticeCard,
  OpeningChips,
  PORTAL_CARD,
  PORTAL_HEADING_FONT,
  SECONDARY_BUTTON,
  useDocumentTitle,
} from "./parts";
import RichText from "./RichText";

function BackLink() {
  return (
    <Link
      href="/careers"
      className="mb-3 inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-sm font-semibold text-white/80 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
      data-testid="career-back"
    >
      <ArrowLeft size={15} aria-hidden /> All openings
    </Link>
  );
}

function Details({ opening }: { opening: CareerOpeningDetail }) {
  return (
    <article className={cn(PORTAL_CARD, "p-5 sm:p-6")} data-testid="career-details">
      <h1
        className="break-words text-[22px] font-semibold leading-tight text-slate-900 sm:text-[26px]"
        style={{ fontFamily: PORTAL_HEADING_FONT }}
        data-testid="career-title"
      >
        {opening.title}
      </h1>
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-slate-500">
        {opening.department && (
          <span className="inline-flex items-center gap-1">
            <Building2 size={14} aria-hidden /> {opening.department}
          </span>
        )}
        {opening.location && (
          <span className="inline-flex items-center gap-1">
            <MapPin size={14} aria-hidden /> {opening.location}
          </span>
        )}
        {opening.openings != null && opening.openings > 0 && (
          <span className="inline-flex items-center gap-1">
            <Users size={14} aria-hidden /> {opening.openings} {opening.openings === 1 ? "position" : "positions"}
          </span>
        )}
      </p>
      <div className="mt-3">
        <OpeningChips opening={opening} />
      </div>

      {opening.description.trim() && (
        <div className="mt-5 border-t border-slate-100 pt-4">
          <h2 className="mb-2 text-[15px] font-semibold text-slate-900">About the job</h2>
          <RichText
            text={opening.description}
            className="text-[15px] leading-relaxed text-slate-700"
            testId="career-description"
          />
        </div>
      )}
      {opening.requirements.trim() && (
        <div className="mt-4">
          <h2 className="mb-1 text-[15px] font-semibold text-slate-900">Requirements</h2>
          <RichText
            text={opening.requirements}
            className="text-[15px] leading-relaxed text-slate-700"
            testId="career-requirements"
          />
        </div>
      )}
      {opening.skills.length > 0 && (
        <div className="mt-4">
          <h2 className="mb-2 text-[15px] font-semibold text-slate-900">Skills</h2>
          <ul className="flex flex-wrap gap-1.5" aria-label="Skills">
            {opening.skills.map((s) => (
              <li key={s} className="rounded-full bg-slate-100 px-2.5 py-1 text-[13px] text-slate-700">
                {s}
              </li>
            ))}
          </ul>
        </div>
      )}
      {opening.qualification.trim() && (
        <div className="mt-4">
          <h2 className="mb-1 text-[15px] font-semibold text-slate-900">Qualification</h2>
          <p className="whitespace-pre-line text-[15px] leading-relaxed text-slate-700">{opening.qualification}</p>
        </div>
      )}
      {opening.employmentTerms.trim() && (
        <div className="mt-4">
          <h2 className="mb-1 text-[15px] font-semibold text-slate-900">Terms</h2>
          <p className="whitespace-pre-line text-[15px] leading-relaxed text-slate-700">{opening.employmentTerms}</p>
        </div>
      )}
    </article>
  );
}

function Sent({
  opening,
  result,
  form,
}: {
  opening: CareerOpeningDetail;
  result: CareersApplyResult;
  form: CareersApplyInput;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.ref);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <section
      className={cn(PORTAL_CARD, "px-5 py-8 text-center sm:px-8")}
      role="status"
      aria-live="polite"
      data-testid="career-sent"
    >
      <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
        <CheckCircle2 size={30} aria-hidden />
      </span>
      <h2 className="mt-3 text-xl font-semibold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
        Application sent
      </h2>
      <p className="mx-auto mt-1.5 max-w-sm text-[15px] leading-relaxed text-slate-600">
        Thank you{firstName(form.name) ? `, ${firstName(form.name)}` : ""}. We received your application for{" "}
        <span className="font-semibold text-slate-800">{opening.title}</span>.
      </p>
      {result.ref && (
        <div className="mx-auto mt-4 max-w-xs rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
          <p className="text-xs font-medium text-slate-500">Your reference</p>
          <p
            className="mt-0.5 font-mono text-lg font-semibold tracking-wide text-slate-900"
            data-testid="career-sent-ref"
          >
            {result.ref}
          </p>
          <button
            type="button"
            onClick={copy}
            className="mt-1 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[#006496] hover:bg-sky-50"
          >
            <Copy size={12} aria-hidden /> {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      <p className="mx-auto mt-4 max-w-sm text-sm leading-relaxed text-slate-500">
        {result.message?.trim() ||
          `Keep this reference and quote it if you contact us. If your profile is shortlisted, we will write to you at ${form.email.trim()}.`}
      </p>
      <div className="mt-5 flex justify-center">
        <Link href="/careers" className={SECONDARY_BUTTON} data-testid="career-sent-more">
          See other openings
        </Link>
      </div>
    </section>
  );
}

/**
 * /careers/:slug (Phase 4, 2026-11-30): one published opening and its apply form, no sign-in. The description, skills,
 * qualification and terms; the form sends the application with the resume and shows the reference to keep. An opening
 * that is closed, filled or past its closing date is still shown, without the form; one that is not published says so.
 */
export default function CareerOpeningPage() {
  const [, params] = useRoute("/careers/:slug");
  const slug = params?.slug ? decodeURIComponent(params.slug) : "";
  const query = useCareerOpening(slug);
  const [sent, setSent] = useState<{ result: CareersApplyResult; form: CareersApplyInput } | null>(null);
  const opening = query.data;
  useDocumentTitle(opening ? `${opening.title} · Careers` : "Careers");

  const notFound = query.error instanceof ApiError && (query.error.status === 404 || query.error.status === 410);
  const off = careersErrorCode(query.error) === "careers_disabled";
  const closedByDate = opening ? closingText(opening.closingDate) === "Closed" : false;

  let body;
  if (query.isLoading)
    body = (
      <div className="space-y-3" data-testid="career-loading" aria-busy="true">
        <Skeleton className="h-64 w-full rounded-2xl" />
        <Skeleton className="h-96 w-full rounded-2xl" />
      </div>
    );
  else if (off)
    body = (
      <NoticeCard icon={Lock} title="We are not taking applications online right now" testId="career-off">
        Please check our careers page again later, or contact our HR team.
      </NoticeCard>
    );
  else if (notFound || !slug)
    body = (
      <NoticeCard
        icon={SearchX}
        title="This opening is not available"
        testId="career-not-found"
        action={
          <Link href="/careers" className={SECONDARY_BUTTON}>
            See all openings
          </Link>
        }
      >
        It may have been filled or closed. Other openings may suit you.
      </NoticeCard>
    );
  else if (query.isError || !opening)
    body = (
      <NoticeCard
        icon={SearchX}
        title="This opening could not be loaded"
        role="alert"
        testId="career-error"
        action={
          <button type="button" className={SECONDARY_BUTTON} onClick={() => query.refetch()}>
            Try again
          </button>
        }
      >
        Please check your connection and try again.
      </NoticeCard>
    );
  else if (sent) body = <Sent opening={opening} result={sent.result} form={sent.form} />;
  else
    body = (
      <div className="space-y-4">
        <Details opening={opening} />
        {!opening.acceptingApplications || closedByDate ? (
          <NoticeCard icon={Lock} title="Applications for this job are closed" testId="career-closed">
            Thank you for your interest. Please look at our other openings.
          </NoticeCard>
        ) : (
          <ApplyForm
            opening={opening}
            onSent={(result, form) => {
              setSent({ result, form });
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          />
        )}
      </div>
    );

  return (
    <CareersFrame company={opening?.company} testId="career-page">
      <BackLink />
      {body}
    </CareersFrame>
  );
}
