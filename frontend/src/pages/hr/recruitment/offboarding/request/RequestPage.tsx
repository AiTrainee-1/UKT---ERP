import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  FileSignature,
  Flag,
  History,
  Mail,
  MessageSquareQuote,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  ThumbsUp,
  TimerReset,
  UserX,
  Wallet,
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
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import {
  offboardingErrorText,
  useResignation,
  type OffboardingDecision,
  type ResignationDetail,
} from "@/lib/api-client/custom-hooks";
import {
  CompleteDialog,
  DecisionDialog,
  IssueLettersDialog,
  LwdDialog,
  RenewPortalDialog,
  SeparationDialog,
  WaiverDialog,
  WithdrawalDialog,
} from "../dialogs";
import {
  STAGE_NEXT,
  STAGE_OWNER,
  allowed,
  clearanceCount,
  daysText,
  employeeName,
  formatDate,
  isOffboardingPageQuery,
  noticeOf,
  todayIso,
} from "../logic";
import { Figure, OverduePill, StagePill } from "../parts";
import {
  OFFBOARDING_TAB_KEY,
  REQUEST_TABS,
  REQUEST_TAB_LABEL,
  requestBase,
  requestPath,
  tabPath,
  type RequestTab,
} from "../routes";
import ApprovalTab from "./ApprovalTab";
import ClearanceTab from "./ClearanceTab";
import DocumentsTab from "./DocumentsTab";
import EmailsTab from "./EmailsTab";
import InterviewTab from "./InterviewTab";
import NoticeTab from "./NoticeTab";
import SettlementTab from "./SettlementTab";
import TimelineTab from "./TimelineTab";

const TAB_ICON: Record<RequestTab, ReactNode> = {
  timeline: <History size={13} />,
  approval: <ClipboardCheck size={13} />,
  notice: <CalendarClock size={13} />,
  clearance: <ShieldCheck size={13} />,
  interview: <MessageSquareQuote size={13} />,
  settlement: <Wallet size={13} />,
  documents: <FileSignature size={13} />,
  emails: <Mail size={13} />,
};

type DialogKey =
  | { kind: "decide"; decision: OffboardingDecision; md: boolean }
  | { kind: "lwd" | "early" | "waiver" | "withdrawal" | "letters" | "portal" | "separation" | "complete" | "compose" }
  | null;

type May = {
  approve: boolean;
  reject: boolean;
  md: boolean;
  notice: boolean;
  clearance: boolean;
  settlement: boolean;
  documents: boolean;
  approval: boolean;
  email: boolean;
  requests: boolean;
};

/** The one step HR is most likely to take next, as the header's main button. */
function nextStep(
  detail: ResignationDetail,
  may: May,
): { run: Exclude<DialogKey, null> | { kind: "tab"; tab: RequestTab }; label: string; icon: ReactNode } | null {
  const stage = detail.request.stage;
  if (may.requests && allowed(detail, "decideWithdrawal"))
    return { run: { kind: "withdrawal" }, label: "Decide the withdrawal", icon: <RotateCcw size={14} /> };
  if (may.approve)
    return { run: { kind: "decide", decision: "approve", md: false }, label: "Approve", icon: <ThumbsUp size={14} /> };
  if (may.md)
    return {
      run: { kind: "decide", decision: "approve", md: true },
      label: "Record management's approval",
      icon: <ThumbsUp size={14} />,
    };
  if (may.approval && allowed(detail, "confirmSeparation"))
    return { run: { kind: "separation" }, label: "Confirm separation", icon: <UserX size={14} /> };
  if (may.approval && allowed(detail, "complete"))
    return { run: { kind: "complete" }, label: "Complete offboarding", icon: <Flag size={14} /> };
  if (
    may.settlement &&
    !detail.settlement?.exists &&
    allowed(detail, "prepareSettlement") &&
    ["clearance", "settlement", "ready_for_separation", "separated"].includes(stage)
  )
    return { run: { kind: "tab", tab: "settlement" }, label: "Prepare settlement", icon: <Wallet size={14} /> };
  return null;
}

/**
 * One resignation from submission to separation (the owner's complete tracking page): the header (name, RES number,
 * employee code, department and designation, stage, notice completed, clearance x / y, documents issued, days in the
 * stage, who acts, the last working date and the next email) with the actions the server allows, then ONE row of tabs,
 * each its own address: Timeline | Approval | Notice & handover | Clearance | Exit interview | Settlement | Documents |
 * Email logs.
 */
export default function RequestPage({ id, tab }: { id: number; tab: RequestTab }) {
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  const level = useLevel();
  const queryClient = useQueryClient();
  const query = useResignation(id);
  const [dialog, setDialog] = useState<DialogKey>(null);
  const today = todayIso();

  const pageViewOnly = isRouteViewOnly(user, location, moduleForPath(location));
  const editOf = (key: string) => !pageViewOnly && level(key) === "edit";
  const close = () => setDialog(null);

  if (query.isLoading) {
    return (
      <HrLayout>
        <div className="space-y-4" data-testid="request-loading">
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
        <div className="space-y-3" data-testid="request-error">
          <Link href={tabPath("requests")} className="text-xs font-semibold text-slate-500 hover:underline">
            Staff Offboarding › Requests
          </Link>
          <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
            {offboardingErrorText(query.error, "This resignation could not be loaded.")}
          </p>
        </div>
      </HrLayout>
    );
  }

  const detail = query.data;
  const r = detail.request;
  const name = employeeName(r);
  const requestsEdit = editOf(OFFBOARDING_TAB_KEY.requests);
  const may: May = {
    requests: requestsEdit,
    approve: requestsEdit && allowed(detail, "approve") && canApprove(user, "resignation"),
    reject: requestsEdit && allowed(detail, "reject") && canApprove(user, "resignation"),
    md: requestsEdit && allowed(detail, "mdDecision"),
    notice: editOf(OFFBOARDING_TAB_KEY["notice-period"]),
    clearance: editOf(OFFBOARDING_TAB_KEY.clearance),
    settlement: editOf(OFFBOARDING_TAB_KEY.settlement),
    documents: editOf(OFFBOARDING_TAB_KEY.documents),
    approval: editOf(OFFBOARDING_TAB_KEY.approvals),
    email: editOf("recruitment.communication"),
  };
  const notice = noticeOf({ ...r, notice: detail.notice ?? r.notice }, today);
  const clearance = clearanceCount(detail.clearance ?? []);
  const issued = (detail.letters ?? []).filter((l) => !l.revokedAt).length;
  const docsTotal = detail.documents?.expected || null;
  const daysInStage = detail.daysInStage ?? r.daysInStage ?? null;
  const next = nextStep(detail, may);

  const run = (k: NonNullable<ReturnType<typeof nextStep>>["run"]) => {
    if (k.kind === "tab") navigate(requestPath(id, k.tab));
    else setDialog(k);
  };

  const items = REQUEST_TABS.map((t) => ({ value: t, label: REQUEST_TAB_LABEL[t], icon: TAB_ICON[t] }));

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="request-page">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-500">
            <li>
              <Link href={tabPath("overview")} className="hover:text-slate-800 hover:underline">
                Staff Offboarding
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight size={12} />
            </li>
            <li>
              <Link href={tabPath("requests")} className="hover:text-slate-800 hover:underline">
                Requests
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
          data-testid="request-header"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <Avatar name={name} size={48} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-black text-gray-900 sm:text-2xl" data-testid="request-name">
                    {name}
                  </h2>
                  <StagePill stage={r.stage} testId="request-stage" />
                  {r.settlement?.wagesOverdue && <OverduePill testId="request-overdue">Wages overdue</OverduePill>}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-slate-600">
                  <span className="font-mono" data-testid="request-ref">
                    {r.refNo}
                  </span>
                  <span aria-hidden>·</span>
                  <span>Employee code</span>
                  <Badge variant="outline" className="font-mono text-xs">
                    {detail.employee.code || "—"}
                  </Badge>
                </div>
                <p className="text-sm text-slate-600">
                  {detail.employee.department?.name || "—"} · {detail.employee.designation?.title || "—"}
                  {detail.employee.branch?.name ? ` · ${detail.employee.branch.name}` : ""}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => queryClient.invalidateQueries({ predicate: isOffboardingPageQuery })}
                aria-label="Refresh"
                disabled={query.isFetching}
              >
                <RefreshCw size={13} className={query.isFetching ? "animate-spin" : ""} />
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => setDialog({ kind: "compose" })}
                data-testid="request-compose"
              >
                <Mail size={13} /> Compose email
              </Button>
              {next && (
                <Button
                  size="sm"
                  className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
                  onClick={() => run(next.run)}
                  data-testid="request-next"
                >
                  {next.icon} {next.label}
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" aria-label="More actions" data-testid="request-more">
                    <MoreHorizontal size={15} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  {may.approve && (
                    <DropdownMenuItem
                      onSelect={() => setDialog({ kind: "decide", decision: "approve", md: false })}
                      data-testid="more-approve"
                    >
                      <ThumbsUp size={14} className="mr-2" /> Approve resignation
                    </DropdownMenuItem>
                  )}
                  {may.reject && (
                    <DropdownMenuItem
                      onSelect={() => setDialog({ kind: "decide", decision: "reject", md: false })}
                      data-testid="more-reject"
                    >
                      <RotateCcw size={14} className="mr-2" /> Reject resignation
                    </DropdownMenuItem>
                  )}
                  {may.md && (
                    <>
                      <DropdownMenuItem
                        onSelect={() => setDialog({ kind: "decide", decision: "approve", md: true })}
                        data-testid="more-md-approve"
                      >
                        <ThumbsUp size={14} className="mr-2" /> Management approved
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={() => setDialog({ kind: "decide", decision: "reject", md: true })}
                        data-testid="more-md-reject"
                      >
                        <RotateCcw size={14} className="mr-2" /> Management rejected
                      </DropdownMenuItem>
                    </>
                  )}
                  {may.requests && (allowed(detail, "decideWithdrawal") || allowed(detail, "requestWithdrawal")) && (
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "withdrawal" })} data-testid="more-withdrawal">
                      <RotateCcw size={14} className="mr-2" />{" "}
                      {allowed(detail, "decideWithdrawal") ? "Decide the withdrawal" : "Record a withdrawal request"}
                    </DropdownMenuItem>
                  )}
                  {may.notice && allowed(detail, "changeLwd") && (
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "lwd" })} data-testid="more-lwd">
                      <CalendarClock size={14} className="mr-2" /> Change last working date
                    </DropdownMenuItem>
                  )}
                  {may.notice && allowed(detail, "earlyRelease") && (
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "early" })} data-testid="more-early">
                      <TimerReset size={14} className="mr-2" /> Early release
                    </DropdownMenuItem>
                  )}
                  {may.notice && allowed(detail, "noticeWaiver") && (
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "waiver" })} data-testid="more-waiver">
                      <ShieldCheck size={14} className="mr-2" />{" "}
                      {r.noticeWaiver ? "Withdraw the notice waiver" : "Notice waiver"}
                    </DropdownMenuItem>
                  )}
                  {may.documents && allowed(detail, "issueLetters") && (
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "letters" })} data-testid="more-letters">
                      <FileSignature size={14} className="mr-2" /> Issue exit documents
                    </DropdownMenuItem>
                  )}
                  {may.documents && allowed(detail, "sendPortalLink") && (
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "portal" })} data-testid="more-portal">
                      <Send size={14} className="mr-2" /> Send a new exit portal link
                    </DropdownMenuItem>
                  )}
                  {may.approval && allowed(detail, "confirmSeparation") && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => setDialog({ kind: "separation" })}
                        data-testid="more-separation"
                      >
                        <UserX size={14} className="mr-2" /> Confirm employee separation
                      </DropdownMenuItem>
                    </>
                  )}
                  {may.approval && allowed(detail, "complete") && (
                    <DropdownMenuItem onSelect={() => setDialog({ kind: "complete" })} data-testid="more-complete">
                      <Flag size={14} className="mr-2" /> Complete offboarding
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => setDialog({ kind: "compose" })} data-testid="more-compose">
                    <Mail size={14} className="mr-2" /> Compose email
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5 md:grid-cols-4">
            <Figure
              label="Notice completed"
              value={`${notice.percent}%`}
              sub={notice.lwd ? `Last working date ${formatDate(notice.lwd)}` : undefined}
              tone={notice.percent >= 100 ? "emerald" : "blue"}
              testId="fig-notice"
            />
            <Figure
              label="Clearance"
              value={`${clearance.done}/${clearance.total}`}
              tone={clearance.total > 0 && clearance.done >= clearance.total ? "emerald" : "slate"}
              testId="fig-clearance"
            />
            <Figure
              label="Documents issued"
              value={docsTotal ? `${detail.documents?.issued ?? issued}/${docsTotal}` : String(issued)}
              tone="slate"
              testId="fig-documents"
            />
            <Figure
              label="Days in this stage"
              value={daysText(daysInStage)}
              sub={r.stageChangedAt ? `Since ${formatWhen(r.stageChangedAt)}` : undefined}
              tone="violet"
              testId="fig-days"
            />
          </div>

          <dl
            className="mt-3 grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2 xl:grid-cols-4"
            data-testid="request-pending"
          >
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Pending:</dt>
              <dd className="font-medium text-slate-800">{r.pendingAction || STAGE_NEXT[r.stage] || "—"}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Who acts:</dt>
              <dd className="font-medium text-slate-800">{STAGE_OWNER[r.stage] ?? "—"}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">Employee:</dt>
              <dd className="font-medium capitalize text-slate-800" data-testid="request-employee-status">
                {detail.employee.status || "active"}
                {r.separatedAt ? ` since ${formatDate(r.separatedAt)}` : ""}
              </dd>
            </div>
            <div className="flex min-w-0 gap-1.5">
              <dt className="shrink-0 text-muted-foreground">Next email:</dt>
              <dd className="truncate font-medium text-slate-800" data-testid="request-next-email">
                {detail.nextEmail
                  ? `${detail.nextEmail.emailTypeLabel || detail.nextEmail.emailType}, ${formatWhen(detail.nextEmail.dueAt)}`
                  : "None scheduled"}
              </dd>
            </div>
          </dl>
        </section>

        <SubtabBar base={requestBase(id)} items={items} value={tab} testId="request-tabs" />

        {tab === "timeline" && <TimelineTab detail={detail} canEdit={may.approval} />}
        {tab === "approval" && (
          <ApprovalTab
            detail={detail}
            onDecide={
              may.approve || may.reject ? (d) => setDialog({ kind: "decide", decision: d, md: false }) : undefined
            }
            mayApprove={may.approve}
            mayReject={may.reject}
            onMdDecide={may.md ? (d) => setDialog({ kind: "decide", decision: d, md: true }) : undefined}
            onWithdrawal={
              may.requests && allowed(detail, "decideWithdrawal") ? () => setDialog({ kind: "withdrawal" }) : undefined
            }
          />
        )}
        {tab === "notice" && (
          <NoticeTab
            detail={detail}
            canEdit={may.notice}
            onChangeLwd={() => setDialog({ kind: "lwd" })}
            onEarlyRelease={() => setDialog({ kind: "early" })}
            onWaiver={() => setDialog({ kind: "waiver" })}
            today={today}
          />
        )}
        {tab === "clearance" && <ClearanceTab detail={detail} canEdit={may.clearance} />}
        {tab === "interview" && <InterviewTab interview={detail.interview} />}
        {tab === "settlement" && <SettlementTab detail={detail} canEdit={may.settlement} today={today} />}
        {tab === "documents" && (
          <DocumentsTab
            detail={detail}
            canEdit={may.documents}
            onIssue={() => setDialog({ kind: "letters" })}
            onRenewPortal={() => setDialog({ kind: "portal" })}
          />
        )}
        {tab === "emails" && <EmailsTab requestId={id} onCompose={() => setDialog({ kind: "compose" })} />}
      </div>

      {dialog?.kind === "compose" && (
        <ComposeEmailDialog
          onClose={close}
          module="offboarding"
          refType="resignation"
          refId={id}
          employeeId={detail.employee.id}
          defaultTo={[r.personalEmail || detail.employee.email || ""].filter(Boolean)}
          letters={(detail.letters ?? []).filter((l) => !l.revokedAt)}
          context={`${name} · ${r.refNo}`}
          readOnly={!may.email}
        />
      )}
      {dialog?.kind === "decide" && (
        <DecisionDialog open onClose={close} detail={detail} decision={dialog.decision} md={dialog.md} />
      )}
      {dialog?.kind === "lwd" && <LwdDialog open onClose={close} detail={detail} />}
      {dialog?.kind === "early" && <LwdDialog open onClose={close} detail={detail} early />}
      {dialog?.kind === "waiver" && <WaiverDialog open onClose={close} detail={detail} />}
      {dialog?.kind === "withdrawal" && <WithdrawalDialog open onClose={close} detail={detail} />}
      {dialog?.kind === "letters" && <IssueLettersDialog open onClose={close} detail={detail} />}
      {dialog?.kind === "portal" && <RenewPortalDialog open onClose={close} detail={detail} />}
      {dialog?.kind === "separation" && <SeparationDialog open onClose={close} requestId={id} />}
      {dialog?.kind === "complete" && <CompleteDialog open onClose={close} detail={detail} />}
    </HrLayout>
  );
}
