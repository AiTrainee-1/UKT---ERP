import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  FileText,
  History,
  Mail,
  RefreshCw,
  Star,
  User,
  UserPlus,
  Video,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { ActivityTimeline } from "@/components/hr-automation/ActivityTimeline";
import { ComposeEmailDialog } from "@/components/hr-automation/ComposeEmailDialog";
import { EmailLogPanel } from "@/components/hr-automation/EmailLogPanel";
import { formatWhen } from "@/components/hr-automation/shared";
import { Avatar } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { useToast } from "@/hooks/use-toast";
import {
  useApplicant,
  useUpdateApplicant,
  workforceErrorText,
  type ApplicantDetail,
  type ApplicantStage,
  type InterviewRow,
} from "@/lib/api-client/custom-hooks";
import { candidatePath } from "../../onboarding/routes";
import { ALL_STAGES, STAGE_LABEL, canStartOnboarding, isWorkforcePageQuery, joinParts, sourceLabel } from "../logic";
import { EngineBadge, ScoreChip, StagePill, Stars } from "../parts";
import {
  APPLICANT_TABS,
  APPLICANT_TAB_LABEL,
  applicantBase,
  applicantPath,
  applicantsViewPath,
  type ApplicantTab,
} from "../routes";
import {
  ApplicantDialog,
  DECISION_STAGES,
  DuplicateNote,
  InterviewOutcomeDialog,
  MoveStageDialog,
  RejectDialog,
  ScheduleInterviewDialog,
  StartOnboardingDialog,
} from "./dialogs";
import { useApplicantRights } from "./rights";
import { InterviewsTab, ProfileTab, ResumeTab, ScreeningTab } from "./tabs";

const TAB_ICON: Record<ApplicantTab, ReactNode> = {
  profile: <User size={13} />,
  resume: <FileText size={13} />,
  screening: <Bot size={13} />,
  interviews: <Video size={13} />,
  emails: <Mail size={13} />,
  activity: <History size={13} />,
};

type DialogState =
  | { kind: "edit" | "compose" | "reject" | "schedule" | "onboard" }
  | { kind: "move"; to: ApplicantStage | null }
  | { kind: "outcome"; interview: InterviewRow }
  | null;

const CLOSED: readonly ApplicantStage[] = ["rejected", "withdrawn", "hired"];

/** May the applicant go to Staff Onboarding now: the server's `allowed` (staff opening, not closed, no onboarding still
 *  running, the role's Candidates right), else the local rule. */
function mayStartOnboarding(detail: ApplicantDetail, rights: ReturnType<typeof useApplicantRights>): boolean {
  if (!rights.canOnboard) return false;
  return detail.allowed?.startOnboarding ?? canStartOnboarding(detail.applicant);
}

/** The step HR most likely takes next, as the header's main button. */
function nextStep(
  detail: ApplicantDetail,
  rights: ReturnType<typeof useApplicantRights>,
): { label: string; icon: ReactNode; dialog: DialogState; testId: string } | null {
  const a = detail.applicant;
  if (mayStartOnboarding(detail, rights) && (a.stage === "selected" || a.stage === "offered"))
    return {
      label: "Start onboarding",
      icon: <UserPlus size={14} />,
      dialog: { kind: "onboard" },
      testId: "ap-next-onboard",
    };
  if (!rights.canEdit) return null;
  switch (a.stage) {
    case "applied":
    case "screening":
      return {
        label: "Shortlist",
        icon: <Star size={14} />,
        dialog: { kind: "move", to: "shortlisted" },
        testId: "ap-next-shortlist",
      };
    case "shortlisted":
      return rights.canInterview
        ? {
            label: "Schedule interview",
            icon: <CalendarPlus size={14} />,
            dialog: { kind: "schedule" },
            testId: "ap-next-schedule",
          }
        : null;
    case "interview":
      return rights.canDecide
        ? {
            label: "Mark selected",
            icon: <Star size={14} />,
            dialog: { kind: "move", to: "selected" },
            testId: "ap-next-select",
          }
        : null;
    case "selected":
      return {
        label: "Mark offered",
        icon: <Star size={14} />,
        dialog: { kind: "move", to: "offered" },
        testId: "ap-next-offer",
      };
    default:
      return null;
  }
}

/**
 * One applicant: the header (name, opening, stage, source, AI score with its engine, rating, a duplicate warning, the
 * onboarding it started) with the actions (compose an email, the next step, Move, Reject), then ONE row of tabs, each its
 * own address: Profile | Resume | Screening | Interviews | Emails | Activity.
 */
export default function ApplicantPage({ id, tab }: { id: number; tab: ApplicantTab }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const rights = useApplicantRights();
  const query = useApplicant(id);
  const update = useUpdateApplicant();
  const [dialog, setDialog] = useState<DialogState>(null);
  const close = () => setDialog(null);

  if (query.isLoading) {
    return (
      <HrLayout>
        <div className="space-y-4" data-testid="applicant-loading">
          <Skeleton className="h-6 w-56 rounded-lg" />
          <Skeleton className="h-36 w-full rounded-2xl" />
          <Skeleton className="h-72 w-full rounded-2xl" />
        </div>
      </HrLayout>
    );
  }
  if (query.isError || !query.data) {
    return (
      <HrLayout>
        <div className="space-y-3" data-testid="applicant-error">
          <Link href={applicantsViewPath("board")} className="text-xs font-semibold text-slate-500 hover:underline">
            Applicants
          </Link>
          <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
            {workforceErrorText(query.error, "This applicant could not be loaded.")}
          </p>
        </div>
      </HrLayout>
    );
  }

  const detail = query.data;
  const a = detail.applicant;
  const salaryVisible = detail.salaryVisible !== false && !a.salaryHidden;
  const next = nextStep(detail, rights);
  const closed = CLOSED.includes(a.stage);
  const moveTo = ALL_STAGES.filter(
    (s) => s !== a.stage && s !== "rejected" && (rights.canDecide || !DECISION_STAGES.includes(s)),
  );
  const nextRound = Math.max(0, ...(detail.interviews ?? []).map((i) => i.round || 0)) + 1;
  const onboardingId = detail.onboarding?.id ?? a.onboardingCandidateId;

  const rate = (value: number) =>
    update.mutate(
      { id, data: { rating: value || null } },
      {
        onError: (err) =>
          toast({
            title: "Couldn't save the rating",
            description: workforceErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );

  const items = APPLICANT_TABS.map((t) => ({
    value: t,
    label: APPLICANT_TAB_LABEL[t],
    icon: TAB_ICON[t],
    ...(t === "interviews" && detail.interviews?.length ? { count: detail.interviews.length } : {}),
  }));

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="applicant-page">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-500">
            <li>
              <Link href={applicantsViewPath("board")} className="hover:text-slate-800 hover:underline">
                Applicants
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight size={12} />
            </li>
            <li aria-current="page" className="text-slate-700">
              {a.name}
            </li>
          </ol>
        </nav>

        <section
          className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5"
          data-testid="applicant-header"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <Avatar name={a.name} size={48} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-black text-gray-900 sm:text-2xl" data-testid="applicant-name">
                    {a.name}
                  </h2>
                  <StagePill stage={a.stage} testId="applicant-stage" />
                </div>
                <p className="mt-0.5 text-sm text-slate-600">
                  {joinParts(a.opening?.title ?? "No opening", a.ref, sourceLabel(a.source))}
                </p>
                <p className="text-xs text-muted-foreground">
                  {joinParts(a.email, a.phone, `applied ${formatWhen(a.createdAt)}`)}
                </p>
                {a.duplicateOf && (
                  <DuplicateNote dup={a.duplicateOf} onOpen={() => navigate(applicantPath(a.duplicateOf!.id))} />
                )}
                {a.stage === "rejected" && a.rejectedReason && (
                  <p className="mt-1 text-xs text-red-700" data-testid="rejected-reason">
                    Rejected: {a.rejectedReason}
                  </p>
                )}
                {onboardingId ? (
                  <p className="mt-1 text-xs text-emerald-700" data-testid="onboarding-link">
                    In Staff Onboarding{detail.onboarding?.refNo ? ` as ${detail.onboarding.refNo}` : ""}.{" "}
                    <Link href={candidatePath(onboardingId)} className="font-semibold underline">
                      Open the candidate
                    </Link>
                  </p>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => queryClient.invalidateQueries({ predicate: isWorkforcePageQuery })}
                aria-label="Refresh"
                disabled={query.isFetching}
              >
                <RefreshCw size={13} className={query.isFetching ? "animate-spin" : ""} />
              </Button>
              {rights.seesEmails && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setDialog({ kind: "compose" })}
                  data-testid="applicant-compose"
                >
                  <Mail size={13} /> Compose email
                </Button>
              )}
              {next && (
                <Button
                  size="sm"
                  className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
                  onClick={() => setDialog(next.dialog)}
                  data-testid={next.testId}
                >
                  {next.icon} {next.label}
                </Button>
              )}
              {rights.canEdit && !closed && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="gap-1" data-testid="applicant-move">
                      Move <ChevronDown size={13} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuLabel className="text-xs text-slate-500">Move to</DropdownMenuLabel>
                    {moveTo.map((s) => (
                      <DropdownMenuItem
                        key={s}
                        onSelect={() => setDialog({ kind: "move", to: s })}
                        data-testid={`applicant-move-${s}`}
                      >
                        {STAGE_LABEL[s]}
                      </DropdownMenuItem>
                    ))}
                    {mayStartOnboarding(detail, rights) && next?.testId !== "ap-next-onboard" && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onSelect={() => setDialog({ kind: "onboard" })}
                          data-testid="applicant-move-onboard"
                        >
                          <UserPlus size={14} className="mr-2" /> Start onboarding
                        </DropdownMenuItem>
                      </>
                    )}
                    {rights.canInterview && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => setDialog({ kind: "schedule" })}>
                          <CalendarPlus size={14} className="mr-2" /> Schedule interview
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {rights.canDecide && !closed && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-red-600 hover:text-red-700"
                  onClick={() => setDialog({ kind: "reject" })}
                  data-testid="applicant-reject"
                >
                  <XCircle size={13} /> Reject
                </Button>
              )}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-slate-100 pt-3">
            <div className="flex items-center gap-2" data-testid="applicant-ai">
              <span className="text-xs text-muted-foreground">AI score</span>
              <ScoreChip score={a.aiScore ?? detail.screening?.score} />
              <EngineBadge engine={detail.screening?.engine ?? a.engine} model={detail.screening?.model} />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">HR rating</span>
              <Stars
                value={a.rating}
                onChange={rights.canEdit ? rate : undefined}
                disabled={update.isPending}
                testId="applicant-rating"
              />
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              In this stage since {formatWhen(a.stageChangedAt ?? a.createdAt)}
            </div>
          </div>
        </section>

        <SubtabBar base={applicantBase(id)} items={items} value={tab} testId="applicant-tabs" />

        {tab === "profile" && (
          <ProfileTab detail={detail} canEdit={rights.canEdit} onEdit={() => setDialog({ kind: "edit" })} />
        )}
        {tab === "resume" && <ResumeTab detail={detail} />}
        {tab === "screening" && <ScreeningTab detail={detail} canEdit={rights.canEdit} />}
        {tab === "interviews" && (
          <InterviewsTab
            detail={detail}
            canSchedule={rights.canInterview && !closed}
            onSchedule={() => setDialog({ kind: "schedule" })}
            onOutcome={(interview) => setDialog({ kind: "outcome", interview })}
          />
        )}
        {tab === "emails" && (
          <div className="space-y-3" data-testid="applicant-emails-tab">
            {rights.seesEmails && (
              <div className="flex justify-end">
                <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setDialog({ kind: "compose" })}>
                  <Mail size={13} /> Compose email
                </Button>
              </div>
            )}
            <EmailLogPanel
              module="recruitment"
              refType="applicant"
              refId={id}
              title="Emails to and about this applicant"
            />
          </div>
        )}
        {tab === "activity" && (
          <section
            className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4"
            data-testid="applicant-activity-tab"
          >
            <ActivityTimeline entries={detail.activity ?? []} title="What happened" />
          </section>
        )}
      </div>

      {dialog?.kind === "compose" && (
        <ComposeEmailDialog
          onClose={close}
          module="recruitment"
          refType="applicant"
          refId={id}
          defaultTo={a.email ? [a.email] : []}
          defaultSubject={`Your application${a.opening?.title ? ` for ${a.opening.title}` : ""}`}
          defaultBody={`Dear ${a.name},\n\n\n\nRegards,\nHR team, {{company_name}}`}
          context={`${a.name}${a.opening?.title ? ` · applied for ${a.opening.title}` : ""}`}
          readOnly={!rights.canEmail}
        />
      )}
      {dialog?.kind === "edit" && <ApplicantDialog onClose={close} existing={a} salaryVisible={salaryVisible} />}
      {dialog?.kind === "move" && (
        <MoveStageDialog applicant={a} to={dialog.to} canDecide={rights.canDecide} onClose={close} />
      )}
      {dialog?.kind === "reject" && <RejectDialog applicant={a} onClose={close} />}
      {dialog?.kind === "schedule" && <ScheduleInterviewDialog applicant={a} nextRound={nextRound} onClose={close} />}
      {dialog?.kind === "outcome" && <InterviewOutcomeDialog interview={dialog.interview} onClose={close} />}
      {dialog?.kind === "onboard" && <StartOnboardingDialog detail={detail} onClose={close} />}
    </HrLayout>
  );
}
