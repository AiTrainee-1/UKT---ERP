import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarCheck2,
  ChevronRight,
  ClipboardList,
  FilePlus2,
  FileSignature,
  FileText,
  History,
  Mail,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  User,
  UserPlus,
  Wallet,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { ComposeEmailDialog } from "@/components/hr-automation/ComposeEmailDialog";
import { formatWhen } from "@/components/hr-automation/shared";
import { Avatar } from "@/components/payroll/kit/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { canApprove, isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import {
  onboardingErrorText,
  useOnboardingCandidate,
  useReopenOnboarding,
  type OnboardingCandidateDetail,
} from "@/lib/api-client/custom-hooks";
import {
  CancelDialog,
  ConfirmJoiningDialog,
  EditRegistrationDialog,
  FinalApprovalDialog,
  IssueLettersDialog,
  RequestCorrectionsDialog,
  RequestDocumentDialog,
  ResendInvitationDialog,
} from "../dialogs";
import {
  STATUS_NEXT,
  STATUS_OWNER,
  allowed,
  candidateName,
  daysText,
  formatDate,
  isClosed,
  isOnboardingPageQuery,
  pendingCorrections,
  progressOf,
} from "../logic";
import { Figure, OverduePill, StatusPill } from "../parts";
import {
  CANDIDATE_TABS,
  CANDIDATE_TAB_LABEL,
  ONBOARDING_TAB_KEY,
  candidateBase,
  candidatePath,
  tabPath,
  type CandidateTab,
} from "../routes";
import DocumentsTab from "./DocumentsTab";
import EmailsTab from "./EmailsTab";
import EmploymentTab from "./EmploymentTab";
import LettersTab from "./LettersTab";
import PersonalTab from "./PersonalTab";
import TimelineTab from "./TimelineTab";

const TAB_ICON: Record<CandidateTab, ReactNode> = {
  timeline: <History size={13} />,
  personal: <User size={13} />,
  documents: <FileText size={13} />,
  letters: <FileSignature size={13} />,
  employment: <Wallet size={13} />,
  emails: <Mail size={13} />,
};

type DialogKey =
  "edit" | "compose" | "resend" | "cancel" | "corrections" | "document" | "letters" | "joining" | "approval" | null;

/** The one step HR is most likely to take next, as the header's main button. */
function nextStep(
  detail: OnboardingCandidateDetail,
  may: { edit: boolean; review: boolean; letters: boolean; join: boolean; approve: boolean },
): { key: Exclude<DialogKey, null> | "reopen"; label: string; icon: ReactNode } | null {
  const status = detail.candidate.status;
  if (may.review && allowed(detail, "requestCorrections") && pendingCorrections(detail).length > 0)
    return { key: "corrections", label: "Request corrections", icon: <RotateCcw size={14} /> };
  if (may.approve && allowed(detail, "insert") && (status === "ready_for_approval" || status === "joined"))
    return { key: "approval", label: "Insert into HRMS", icon: <ShieldCheck size={14} /> };
  if (may.join && allowed(detail, "confirmJoining") && status !== "joined" && status !== "ready_for_approval")
    return { key: "joining", label: "Confirm joining", icon: <CalendarCheck2 size={14} /> };
  if (may.letters && status === "verified" && allowed(detail, "issueLetters"))
    return { key: "letters", label: "Issue letters", icon: <FileSignature size={14} /> };
  if (may.edit && allowed(detail, "reopen")) return { key: "reopen", label: "Reopen", icon: <RotateCcw size={14} /> };
  return null;
}

/**
 * One candidate from registration to "Insert into HRMS" (the owner's single tracking page): the header (name, onboarding
 * number, code, department and designation, status, profile completion, documents verified, letters accepted, days in the
 * current stage, who has to act, the deadline and the next email) with the actions, then ONE row of tabs, each its own
 * address: Timeline | Personal details | Documents | Letters | Employment | Email logs.
 */
export default function CandidatePage({ id, tab }: { id: number; tab: CandidateTab }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [location] = useLocation();
  const level = useLevel();
  const queryClient = useQueryClient();
  const query = useOnboardingCandidate(id);
  const reopen = useReopenOnboarding();
  const [dialog, setDialog] = useState<DialogKey>(null);

  const pageViewOnly = isRouteViewOnly(user, location, moduleForPath(location));
  const editOf = (key: string) => !pageViewOnly && level(key) === "edit";
  const may = {
    edit: editOf(ONBOARDING_TAB_KEY.candidates),
    review: editOf(ONBOARDING_TAB_KEY.verification),
    letters: editOf(ONBOARDING_TAB_KEY.letters),
    // confirm joining, the checks and the insert are the Final approval tab's (the insert also needs its approval right)
    join: editOf(ONBOARDING_TAB_KEY.approval),
    approve: editOf(ONBOARDING_TAB_KEY.approval) && canApprove(user, "onboarding_insert"),
    email: editOf("recruitment.communication"),
  };

  const close = () => setDialog(null);

  if (query.isLoading) {
    return (
      <HrLayout>
        <div className="space-y-4" data-testid="candidate-loading">
          <Skeleton className="h-6 w-56 rounded-lg" />
          <Skeleton className="h-40 w-full rounded-2xl" />
          <Skeleton className="h-10 w-full rounded-xl" />
          <Skeleton className="h-72 w-full rounded-2xl" />
        </div>
      </HrLayout>
    );
  }
  if (query.isError || !query.data) {
    return (
      <HrLayout>
        <div className="space-y-3" data-testid="candidate-error">
          <Link href={tabPath("candidates")} className="text-xs font-semibold text-slate-500 hover:underline">
            Staff Onboarding › Candidates
          </Link>
          <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
            {onboardingErrorText(query.error, "This candidate could not be loaded.")}
          </p>
        </div>
      </HrLayout>
    );
  }

  const detail = query.data;
  const c = detail.candidate;
  const name = candidateName(c);
  const progress = progressOf(detail);
  const status = c.status;
  const closed = isClosed(status);
  const next = nextStep(detail, may);
  const corrections = pendingCorrections(detail);
  const daysInStage = detail.daysInStage ?? c.daysInStage ?? null;

  const runNext = () => {
    if (!next) return;
    if (next.key === "reopen") {
      reopen.mutate(
        { id },
        {
          onSuccess: () => toast({ title: "Onboarding reopened" }),
          onError: (err) =>
            toast({
              title: "Couldn't reopen",
              description: onboardingErrorText(err, "Please try again."),
              variant: "destructive",
            }),
        },
      );
      return;
    }
    setDialog(next.key);
  };

  const items = CANDIDATE_TABS.map((t) => ({ value: t, label: CANDIDATE_TAB_LABEL[t], icon: TAB_ICON[t] }));

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="candidate-page">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-500">
            <li>
              <Link href={tabPath("overview")} className="hover:text-slate-800 hover:underline">
                Staff Onboarding
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight size={12} />
            </li>
            <li>
              <Link href={tabPath("candidates")} className="hover:text-slate-800 hover:underline">
                Candidates
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight size={12} />
            </li>
            <li aria-current="page" className="text-slate-700">
              {name}
            </li>
          </ol>
        </nav>

        <section
          className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5"
          data-testid="candidate-header"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <Avatar name={name} size={48} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-black text-gray-900 sm:text-2xl" data-testid="candidate-name">
                    {name}
                  </h2>
                  <StatusPill status={status} testId="candidate-status" />
                  {c.overdue && <OverduePill testId="candidate-overdue" />}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-slate-600">
                  <span className="font-mono">{c.refNo}</span>
                  <span aria-hidden>·</span>
                  <span>Employee code</span>
                  <Badge variant="outline" className="font-mono text-xs">
                    {detail.employment?.employeeCode || c.proposedEmployeeCode || "—"}
                  </Badge>
                </div>
                <p className="text-sm text-slate-600">
                  {c.department?.name || "—"} · {c.designation?.title || "—"}
                  {c.branch?.name ? ` · ${c.branch.name}` : ""}
                </p>
                {(detail.rejoining || c.rejoining) && (
                  <p
                    className="mt-1 flex items-center gap-1 text-xs font-medium text-amber-700"
                    data-testid="former-employee"
                  >
                    <AlertTriangle size={12} aria-hidden /> Possible rejoiner
                    {detail.rejoining
                      ? `: ${detail.rejoining.name} (${detail.rejoining.employeeCode}, ${detail.rejoining.status}), same ${detail.rejoining.matchedOn}`
                      : ""}
                    .
                  </p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => queryClient.invalidateQueries({ predicate: isOnboardingPageQuery })}
                aria-label="Refresh"
                disabled={query.isFetching}
              >
                <RefreshCw size={13} className={query.isFetching ? "animate-spin" : ""} />
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => setDialog("compose")}
                data-testid="candidate-compose"
              >
                <Mail size={13} /> Compose email
              </Button>
              {next && (
                <Button
                  size="sm"
                  className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
                  onClick={runNext}
                  disabled={reopen.isPending}
                  data-testid="candidate-next"
                >
                  {next.icon} {next.label}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" aria-label="More actions" data-testid="candidate-more">
                    <MoreHorizontal size={15} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  {may.edit && allowed(detail, "edit") && (
                    <DropdownMenuItem onSelect={() => setDialog("edit")} data-testid="more-edit">
                      <Pencil size={14} className="mr-2" /> Edit registration
                    </DropdownMenuItem>
                  )}
                  {may.edit && allowed(detail, "resendInvitation") && (
                    <DropdownMenuItem onSelect={() => setDialog("resend")} data-testid="more-resend">
                      <Send size={14} className="mr-2" /> Resend invitation
                    </DropdownMenuItem>
                  )}
                  {may.review && allowed(detail, "requestCorrections") && (
                    <DropdownMenuItem
                      onSelect={() => setDialog("corrections")}
                      disabled={corrections.length === 0}
                      data-testid="more-corrections"
                    >
                      <RotateCcw size={14} className="mr-2" /> Request corrections
                    </DropdownMenuItem>
                  )}
                  {may.review && allowed(detail, "requestDocument") && (
                    <DropdownMenuItem onSelect={() => setDialog("document")} data-testid="more-document">
                      <FilePlus2 size={14} className="mr-2" /> Ask for another document
                    </DropdownMenuItem>
                  )}
                  {may.edit && allowed(detail, "confirmSalary") && (
                    <DropdownMenuItem asChild>
                      <Link href={candidatePath(id, "employment")}>
                        <BadgeCheck size={14} className="mr-2" /> Confirm salary
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {may.letters && (
                    <DropdownMenuItem
                      onSelect={() => setDialog("letters")}
                      disabled={!allowed(detail, "issueLetters")}
                      data-testid="more-letters"
                    >
                      <FileSignature size={14} className="mr-2" /> Issue letters
                    </DropdownMenuItem>
                  )}
                  {may.join && (
                    <DropdownMenuItem
                      onSelect={() => setDialog("joining")}
                      disabled={!allowed(detail, "confirmJoining")}
                      data-testid="more-joining"
                    >
                      <CalendarCheck2 size={14} className="mr-2" /> Confirm joining
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => setDialog("approval")} data-testid="more-approval">
                    <UserPlus size={14} className="mr-2" />{" "}
                    {status === "inserted" ? "Inserted into HRMS" : "Final approval"}
                  </DropdownMenuItem>
                  {may.edit && !closed && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => setDialog("cancel")}
                        className="text-red-600 focus:text-red-700"
                        data-testid="more-cancel"
                      >
                        <XCircle size={14} className="mr-2" /> Cancel / did not join
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5 md:grid-cols-4">
            <Figure
              label="Profile completion"
              value={`${progress.profilePercent}%`}
              tone={progress.profilePercent >= 100 ? "emerald" : "blue"}
              testId="fig-profile"
            />
            <Figure
              label="Documents verified"
              value={`${progress.documentsVerified}/${progress.documentsTotal}`}
              tone={
                progress.documentsTotal > 0 && progress.documentsVerified >= progress.documentsTotal
                  ? "emerald"
                  : "slate"
              }
              testId="fig-documents"
            />
            <Figure
              label="Letters accepted"
              value={`${progress.lettersAccepted}/${progress.lettersTotal}`}
              tone={
                progress.lettersTotal > 0 && progress.lettersAccepted >= progress.lettersTotal ? "emerald" : "slate"
              }
              testId="fig-letters"
            />
            <Figure
              label="Days in this stage"
              value={daysText(daysInStage)}
              sub={c.statusChangedAt ? `Since ${formatWhen(c.statusChangedAt)}` : undefined}
              tone={c.overdue ? "amber" : "violet"}
              testId="fig-days"
            />
          </div>

          <dl
            className="mt-3 grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2 xl:grid-cols-4"
            data-testid="candidate-pending"
          >
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Pending:</dt>
              <dd className="font-medium text-slate-800">{STATUS_NEXT[status] ?? "—"}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Who acts:</dt>
              <dd className="font-medium text-slate-800">{STATUS_OWNER[status] ?? "—"}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Submit by:</dt>
              <dd className="font-medium text-slate-800">
                {formatDate(c.submissionDeadline)} · joining {formatDate(c.expectedJoiningDate)}
              </dd>
            </div>
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0 text-muted-foreground">Next email:</dt>
              <dd className="truncate font-medium text-slate-800" data-testid="candidate-next-email">
                {detail.nextEmail
                  ? `${detail.nextEmail.emailTypeLabel || detail.nextEmail.emailType}, ${formatWhen(detail.nextEmail.dueAt)}`
                  : "None scheduled"}
              </dd>
            </div>
            {detail.portal && (
              <div className="flex gap-1.5 sm:col-span-2">
                <dt className="text-muted-foreground">Portal:</dt>
                <dd className="font-medium text-slate-800">
                  {detail.portal.lastOpenedAt
                    ? `last opened ${formatWhen(detail.portal.lastOpenedAt)}`
                    : "not opened yet"}
                  {detail.portal.linkExpiresAt
                    ? ` · link ${detail.portal.linkActive ? "works until" : "expired"} ${formatWhen(detail.portal.linkExpiresAt)}`
                    : ""}
                </dd>
              </div>
            )}
          </dl>
        </section>

        <SubtabBar base={candidateBase(id)} items={items} value={tab} testId="candidate-tabs" />

        {tab === "timeline" && <TimelineTab detail={detail} canEdit={may.edit} />}
        {tab === "personal" && (
          <PersonalTab detail={detail} canEdit={may.review} onRequestCorrections={() => setDialog("corrections")} />
        )}
        {tab === "documents" && (
          <DocumentsTab
            detail={detail}
            canEdit={may.review}
            onRequestCorrections={() => setDialog("corrections")}
            onRequestDocument={() => setDialog("document")}
          />
        )}
        {tab === "letters" && <LettersTab detail={detail} canEdit={may.letters} onIssue={() => setDialog("letters")} />}
        {tab === "employment" && (
          <EmploymentTab
            detail={detail}
            canEdit={may.edit}
            onConfirmJoining={may.join ? () => setDialog("joining") : undefined}
          />
        )}
        {tab === "emails" && <EmailsTab candidateId={id} onCompose={() => setDialog("compose")} />}

        {status === "inserted" && c.employeeId && (
          <p
            className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500"
            data-testid="candidate-employee-link"
          >
            <ClipboardList size={12} aria-hidden /> Inserted {formatWhen(c.insertedAt)}
            {c.insertedBy ? ` by ${c.insertedBy}` : ""}.{" "}
            <Link href={`/hr/employees/${c.employeeId}`} className="font-semibold text-[#006496] hover:underline">
              Open the employee
            </Link>
          </p>
        )}
      </div>

      {dialog === "compose" && (
        <ComposeEmailDialog
          onClose={close}
          module="onboarding"
          refType="onboarding_candidate"
          refId={id}
          employeeId={c.employeeId ?? null}
          defaultTo={c.email ? [c.email] : []}
          letters={detail.letters.filter((l) => !l.revokedAt)}
          context={`${name} · ${c.refNo}`}
          readOnly={!may.email}
        />
      )}
      {dialog === "edit" && <EditRegistrationDialog open onClose={close} detail={detail} />}
      {dialog === "resend" && <ResendInvitationDialog open onClose={close} candidateId={id} email={c.email} />}
      {dialog === "cancel" && <CancelDialog open onClose={close} candidateId={id} name={name} />}
      {dialog === "corrections" && <RequestCorrectionsDialog open onClose={close} detail={detail} />}
      {dialog === "document" && <RequestDocumentDialog open onClose={close} detail={detail} />}
      {dialog === "letters" && <IssueLettersDialog open onClose={close} detail={detail} />}
      {dialog === "joining" && <ConfirmJoiningDialog open onClose={close} detail={detail} />}
      {dialog === "approval" && <FinalApprovalDialog open onClose={close} candidateId={id} />}
    </HrLayout>
  );
}
