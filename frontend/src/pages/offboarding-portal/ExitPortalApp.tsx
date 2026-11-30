import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileText,
  LogOut,
  MessageCircleQuestion,
  MessageSquareQuote,
  ShieldCheck,
  UserCheck,
  Wallet,
  Contact,
} from "lucide-react";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "@/components/hr-automation/portal/PortalShell";
import type { PortalGateContext } from "@/components/hr-automation/portal/OtpGate";
import { Skeleton } from "@/components/ui/skeleton";
import { exitPortalKey, useExitPortalState, type ExitPortalState } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { exitTranslator, type ExitLanguage, type ExitStringKey } from "./i18n";
import { LanguageSwitch, PortalPill, isExpired, portalErrorText } from "./parts";
import {
  ClearanceSection,
  ContactSection,
  DocumentsSection,
  HandoverSection,
  InterviewSection,
  NoticeSection,
  QuerySection,
  SettlementSection,
  StatusSection,
  type SectionProps,
} from "./sections";

export const EXIT_SECTIONS = [
  "status",
  "notice",
  "handover",
  "clearance",
  "interview",
  "contact",
  "settlement",
  "documents",
  "query",
] as const;
export type ExitSection = (typeof EXIT_SECTIONS)[number];

const ICON: Record<ExitSection, ComponentType<{ size?: number; className?: string }>> = {
  status: UserCheck,
  notice: CalendarClock,
  handover: ClipboardList,
  clearance: ShieldCheck,
  interview: MessageSquareQuote,
  contact: Contact,
  settlement: Wallet,
  documents: FileText,
  query: MessageCircleQuestion,
};

const BODY: Record<ExitSection, ComponentType<SectionProps>> = {
  status: StatusSection,
  notice: NoticeSection,
  handover: HandoverSection,
  clearance: ClearanceSection,
  interview: InterviewSection,
  contact: ContactSection,
  settlement: SettlementSection,
  documents: DocumentsSection,
  query: QuerySection,
};

/** A small note on a menu card: what is waiting there. */
function badgeOf(state: ExitPortalState, section: ExitSection): ReactNode {
  switch (section) {
    case "handover":
      return state.handover.editable && !state.handover.submittedAt ? <PortalPill tone="amber">!</PortalPill> : null;
    case "interview":
      return state.interview.available ? <PortalPill tone="amber">!</PortalPill> : null;
    case "contact":
      return state.contact.verified ? null : <PortalPill tone="amber">!</PortalPill>;
    case "clearance":
      return state.clearance.total > 0 ? (
        <PortalPill tone={state.clearance.pending > 0 ? "amber" : "green"}>
          {state.clearance.cleared}/{state.clearance.total}
        </PortalPill>
      ) : null;
    case "documents":
      return state.documents.length > 0 ? <PortalPill tone="blue">{state.documents.length}</PortalPill> : null;
    case "status":
      return <PortalPill tone="grey">{state.resignation.stageLabel}</PortalPill>;
    default:
      return null;
  }
}

/**
 * The employee's exit portal behind the code gate (the owner's "Employee Exit Portal", mobile first): thank-you and who
 * the employee is, the English / Tamil switch, then a menu of the nine parts (resignation status, notice period,
 * handover, exit clearance, exit interview, personal contact, final settlement, my documents, raise a query); one part
 * opens at a time with a way back. It works after the separation too (the link and the code are the key). Every change
 * answers the whole state, which replaces the page's copy.
 */
export default function ExitPortalApp({ token, ctx }: { token: string; ctx: PortalGateContext }) {
  const queryClient = useQueryClient();
  const { session, expire, logout } = ctx;
  const query = useExitPortalState(token, session);
  const [lang, setLang] = useState<ExitLanguage>("en");
  const [section, setSection] = useState<ExitSection | null>(null);
  const t = exitTranslator(lang);
  const state = query.data;
  const ended = query.isError && isExpired(query.error);

  // the server says the session is over: back to the code gate
  useEffect(() => {
    if (ended) expire();
  }, [ended, expire]);

  if (query.isLoading) {
    return (
      <PortalShell company={ctx.info.company} portalName={t("portalName")} wide>
        <div className={cn(PORTAL_CARD, "space-y-3 p-6")} data-testid="exit-loading">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      </PortalShell>
    );
  }
  if (query.isError || !state) {
    return (
      <PortalShell company={ctx.info.company} portalName={t("portalName")} wide>
        <div className={cn(PORTAL_CARD, "space-y-3 p-7 text-center")} role="alert" data-testid="exit-error">
          <AlertTriangle size={24} className="mx-auto text-rose-500" aria-hidden />
          <p className="text-sm text-slate-700">
            {isExpired(query.error) ? t("sessionExpired") : portalErrorText(query.error, t("loadFailed"))}
          </p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="inline-flex min-h-11 items-center rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700"
          >
            {t("retry")}
          </button>
        </div>
      </PortalShell>
    );
  }

  const onState = (next: ExitPortalState) => queryClient.setQueryData(exitPortalKey(token, session), next);
  const props: SectionProps = { state, token, session, t, lang, onState, onExpired: expire };
  const Body = section ? BODY[section] : null;
  const emp = state.employee;

  return (
    <PortalShell
      company={ctx.info.company}
      portalName={t("portalName")}
      wide
      footer={state.hrContact ? t("contactHr", { who: state.hrContact }) : undefined}
    >
      <div className={cn(PORTAL_CARD, "overflow-hidden")} data-testid="exit-portal" data-lang={lang}>
        <div className="space-y-2 border-b border-slate-100 p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1
                className="text-lg font-bold text-slate-900 sm:text-xl"
                style={{ fontFamily: PORTAL_HEADING_FONT }}
                data-testid="exit-hello"
              >
                {t("hello", { name: emp.name })}
              </h1>
              <p className="text-xs text-slate-500">
                {t("codeLine", { code: emp.code })}
                {emp.designation ? ` · ${emp.designation}` : ""}
                {emp.department ? ` · ${emp.department}` : ""}
              </p>
              <p className="mt-1 text-sm text-slate-600">{t("thanks")}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LanguageSwitch value={lang} onChange={setLang} t={t} />
              {session && (
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  data-testid="exit-logout"
                >
                  <LogOut size={13} aria-hidden /> {t("signOut")}
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-6">
          {section && Body ? (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => setSection(null)}
                className="inline-flex min-h-9 items-center gap-1 text-sm font-semibold text-[#006496] hover:underline"
                data-testid="exit-back"
              >
                <ChevronLeft size={16} aria-hidden /> {t("back")}
              </button>
              <h2 className="text-base font-bold text-slate-900" style={{ fontFamily: PORTAL_HEADING_FONT }}>
                {t(`sec_${section}` as ExitStringKey)}
              </h2>
              <Body {...props} />
            </div>
          ) : (
            <ul className="grid gap-2.5 sm:grid-cols-2" data-testid="exit-menu">
              {EXIT_SECTIONS.map((key) => {
                const Icon = ICON[key];
                return (
                  <li key={key}>
                    <button
                      type="button"
                      onClick={() => setSection(key)}
                      className="flex min-h-16 w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3.5 py-3 text-left transition-colors hover:border-[#006496]/40 hover:bg-sky-50"
                      data-testid={`menu-${key}`}
                    >
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#006496]/10 text-[#006496]">
                        <Icon size={18} aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                          {t(`sec_${key}` as ExitStringKey)} {badgeOf(state, key)}
                        </span>
                        <span className="block text-xs text-slate-500">{t(`sec_${key}_hint` as ExitStringKey)}</span>
                      </span>
                      <ChevronRight size={16} className="shrink-0 text-slate-400" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </PortalShell>
  );
}
