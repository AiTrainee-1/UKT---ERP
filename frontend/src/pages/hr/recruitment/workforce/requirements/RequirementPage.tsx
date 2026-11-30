import { useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  FileText,
  History,
  Mail,
  Megaphone,
  MoreHorizontal,
  PauseCircle,
  Pencil,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  UserCheck,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { ActivityTimeline } from "@/components/hr-automation/ActivityTimeline";
import { ComposeEmailDialog } from "@/components/hr-automation/ComposeEmailDialog";
import { EmailLogPanel } from "@/components/hr-automation/EmailLogPanel";
import { formatWhen } from "@/components/hr-automation/shared";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  useRequisition,
  useSubmitRequisition,
  workforceErrorText,
  type RequisitionDetail,
  type RequisitionTrailStep,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST } from "@/pages/hr/settlement/table-kit";
import {
  EMPLOYMENT_TYPE_LABEL,
  PIPELINE_STAGES,
  RAISED_ROLE_LABEL,
  REASON_LABEL,
  STAGE_LABEL,
  experienceRange,
  formatDate,
  isPast,
  isWorkforcePageQuery,
  joinParts,
  requisitionMay,
  salaryRange,
} from "../logic";
import { Detail, Figure, OpeningStatusPill, PriorityPill, RequisitionStatusPill, SalaryHidden } from "../parts";
import {
  REQUIREMENT_PAGE_TABS,
  REQUIREMENT_PAGE_TAB_LABEL,
  newOpeningPath,
  openingEditPath,
  requirementBase,
  requirementsTabPath,
  type RequirementPageTab,
} from "../routes";
import { DecisionDialog, StatusChangeDialog, type StatusChange } from "./dialogs";
import { RequirementDialog } from "./RequirementDialog";
import { useRequirementRights } from "./rights";

const TAB_ICON: Record<RequirementPageTab, ReactNode> = {
  details: <FileText size={13} />,
  approval: <ShieldCheck size={13} />,
  openings: <Megaphone size={13} />,
  activity: <History size={13} />,
  emails: <Mail size={13} />,
};

type DialogKey = "edit" | "compose" | "decide" | StatusChange | null;

function DetailsTab({ detail }: { detail: RequisitionDetail }) {
  const r = detail.requisition;
  const salaryHidden = r.salaryHidden || detail.salaryVisible === false;
  const pipelineTotal = PIPELINE_STAGES.reduce((n, s) => n + (detail.pipeline?.[s] ?? 0), 0);
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]" data-testid="req-details-tab">
      <div className="space-y-4">
        <section className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4">
          <h3 className="mb-3 text-sm font-bold text-slate-900">The requirement</h3>
          <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            <Detail label="Reason">{REASON_LABEL[r.reason] ?? r.reason}</Detail>
            {r.replacementFor && (
              <Detail label="Replaces" testId="req-replaces">
                {r.replacementFor.employeeName} ({r.replacementFor.employeeCode})
                {r.replacementFor.lastWorkingDate ? `, leaves ${formatDate(r.replacementFor.lastWorkingDate)}` : ""}
              </Detail>
            )}
            <Detail label="Employment type">{EMPLOYMENT_TYPE_LABEL[r.employmentType]}</Detail>
            <Detail label="Required by">{formatDate(r.requiredBy)}</Detail>
            <Detail label="Salary range" testId="req-salary">
              {salaryHidden ? <SalaryHidden /> : salaryRange(r.salaryMin, r.salaryMax)}
            </Detail>
            <Detail label="Experience">{experienceRange(r.experienceMin, r.experienceMax)}</Detail>
            <Detail label="Qualification">{r.qualification}</Detail>
            <Detail label="Raised by">
              {joinParts(r.raisedBy, RAISED_ROLE_LABEL[r.raisedRole] ?? r.raisedRole)}
              {r.createdAt ? <span className="block text-xs text-slate-500">{formatWhen(r.createdAt)}</span> : null}
            </Detail>
            {r.mdStatus === "pending" && (
              <Detail label="Managing Director" testId="req-md">
                Waiting for the MD&apos;s decision
              </Detail>
            )}
            {r.status === "rejected" && r.rejectReason && (
              <Detail label="Rejected because" testId="req-reason-rejected">
                {r.rejectReason}
              </Detail>
            )}
            {r.status === "on_hold" && r.holdReason && (
              <Detail label="On hold because" testId="req-reason-hold">
                {r.holdReason}
              </Detail>
            )}
            {r.status === "cancelled" && r.cancelReason && (
              <Detail label="Cancelled because" testId="req-reason-cancelled">
                {r.cancelReason}
              </Detail>
            )}
          </dl>
          {r.skills?.length > 0 && (
            <div className="mt-3">
              <p className="text-[11px] text-muted-foreground">Skills</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {r.skills.map((s) => (
                  <span key={s} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                    {s}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
        <section className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4">
          <h3 className="mb-2 text-sm font-bold text-slate-900">Job description</h3>
          <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700 [overflow-wrap:anywhere]">
            {r.jobDescription || "No description yet."}
          </p>
          {r.notes && (
            <>
              <h3 className="mb-1 mt-4 text-sm font-bold text-slate-900">Notes</h3>
              <p className="whitespace-pre-line text-sm text-slate-700">{r.notes}</p>
            </>
          )}
        </section>
      </div>
      <section
        className="clay-card h-fit rounded-2xl border border-slate-100 bg-white px-5 py-4"
        data-testid="req-pipeline"
      >
        <h3 className="mb-1 text-sm font-bold text-slate-900">Applicants by stage</h3>
        <p className="mb-3 text-xs text-muted-foreground">Across this requirement&apos;s job openings.</p>
        {pipelineTotal === 0 && !detail.pipeline?.rejected ? (
          <p className="text-sm text-slate-500">No applicant yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {[...PIPELINE_STAGES, "rejected" as const].map((s) => {
              const n = detail.pipeline?.[s] ?? 0;
              const pct = pipelineTotal ? Math.round((n / Math.max(pipelineTotal, 1)) * 100) : 0;
              return (
                <li key={s} className="flex items-center gap-2 text-sm" data-testid={`pipe-${s}`}>
                  <span className="w-24 shrink-0 text-slate-600">{STAGE_LABEL[s]}</span>
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                    <span
                      className={cn("block h-full rounded-full", s === "rejected" ? "bg-red-300" : "bg-[#006496]")}
                      style={{ width: `${Math.min(100, pct)}%` }}
                    />
                  </span>
                  <span className="w-8 shrink-0 text-right font-semibold tabular-nums text-slate-800">{n}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function ApprovalTab({ trail }: { trail: RequisitionTrailStep[] }) {
  if (trail.length === 0)
    return (
      <EmptyNote
        icon={ShieldCheck}
        title="No step yet"
        hint="The trail starts when the requirement is sent for approval."
      />
    );
  return (
    <section className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4" data-testid="req-trail">
      <ol className="relative space-y-4 border-l border-slate-200 pl-6">
        {trail.map((s, i) => {
          const tone =
            s.decision === "approved" || s.decision === "approve"
              ? "bg-emerald-100 text-emerald-700"
              : s.decision === "rejected" || s.decision === "reject"
                ? "bg-red-100 text-red-700"
                : s.decision
                  ? "bg-blue-100 text-blue-700"
                  : "bg-amber-100 text-amber-700";
          return (
            <li key={`${s.step}-${i}`} className="relative" data-testid={`trail-${i}`}>
              <span
                className={cn(
                  "absolute -left-[37px] top-0 flex h-6 w-6 items-center justify-center rounded-full ring-4 ring-white",
                  tone,
                )}
                aria-hidden
              >
                {s.decision ? <UserCheck size={12} /> : <ClipboardList size={12} />}
              </span>
              <p className="text-sm font-semibold text-slate-900">{s.label}</p>
              <p className="mt-0.5 text-xs text-slate-500">
                {s.at
                  ? joinParts(s.by, s.role ? (RAISED_ROLE_LABEL[s.role] ?? s.role) : null, formatWhen(s.at))
                  : "Waiting"}
              </p>
              {s.comment && <p className="mt-1 whitespace-pre-line text-xs text-slate-600">{s.comment}</p>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function OpeningsTab({
  detail,
  canCreate,
  onCreate,
}: {
  detail: RequisitionDetail;
  canCreate: boolean;
  onCreate: () => void;
}) {
  const [, navigate] = useLocation();
  const openings = detail.openings ?? [];
  return (
    <div className="space-y-3" data-testid="req-openings-tab">
      {canCreate && (
        <div className="flex justify-end">
          <Button
            size="sm"
            className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
            onClick={onCreate}
            data-testid="req-openings-create"
          >
            <Megaphone size={13} /> Create job opening
          </Button>
        </div>
      )}
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Opening</TableHead>
                <TableHead className="text-right">Applicants</TableHead>
                <TableHead className={FROM.lg}>Closing</TableHead>
                <TableHead className={LAST}>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {openings.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={4} className="p-4">
                    <EmptyNote
                      icon={Megaphone}
                      title="No job opening yet"
                      hint="Once approved, publish it as a job opening to collect applicants."
                    />
                  </TableCell>
                </TableRow>
              ) : (
                openings.map((o) => (
                  <TableRow
                    key={o.id}
                    className="cursor-pointer"
                    onClick={() => navigate(openingEditPath(o.id))}
                    data-testid={`req-opening-row-${o.id}`}
                  >
                    <TableCell className={`${FIRST} max-w-[20rem]`}>
                      <p className="truncate text-sm font-semibold text-slate-900">{o.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        <span className="font-mono">{o.ref}</span>
                        {o.location ? ` · ${o.location}` : ""}
                      </p>
                    </TableCell>
                    <TableCell className="text-right text-sm font-semibold tabular-nums">{o.applicantsCount}</TableCell>
                    <TableCell className={`${FROM.lg} text-sm text-slate-700`}>{formatDate(o.closingDate)}</TableCell>
                    <TableCell className={LAST}>
                      <OpeningStatusPill status={o.status} />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * One hiring requirement: the header (number, designation, department, unit, status, priority, people needed / filled /
 * remaining, applicants, required by) with the actions, then ONE row of tabs, each its own address: Details | Approval
 * trail | Job openings | Activity | Emails.
 */
export default function RequirementPage({ id, tab }: { id: number; tab: RequirementPageTab }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const rights = useRequirementRights();
  const query = useRequisition(id);
  const submit = useSubmitRequisition();
  const [dialog, setDialog] = useState<DialogKey>(null);
  const close = () => setDialog(null);

  if (query.isLoading) {
    return (
      <HrLayout>
        <div className="space-y-4" data-testid="requirement-loading">
          <Skeleton className="h-6 w-56 rounded-lg" />
          <Skeleton className="h-40 w-full rounded-2xl" />
          <Skeleton className="h-72 w-full rounded-2xl" />
        </div>
      </HrLayout>
    );
  }
  if (query.isError || !query.data) {
    return (
      <HrLayout>
        <div className="space-y-3" data-testid="requirement-error">
          <Link href={requirementsTabPath("open")} className="text-xs font-semibold text-slate-500 hover:underline">
            Hiring Requirements
          </Link>
          <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
            {workforceErrorText(query.error, "This requirement could not be loaded.")}
          </p>
        </div>
      </HrLayout>
    );
  }

  const detail = query.data;
  const r = detail.requisition;
  const may = (a: Parameters<typeof requisitionMay>[1]) => requisitionMay(r, a, detail.allowed);
  const salaryVisible = detail.salaryVisible !== false && !r.salaryHidden;
  const applicants = Object.values(detail.pipeline ?? {}).reduce((n, v) => n + (v ?? 0), 0);
  const late = isPast(r.requiredBy) && !["filled", "cancelled", "rejected"].includes(r.status);

  const next: { label: string; icon: ReactNode; run: () => void; testId: string } | null =
    rights.canEdit && may("submit")
      ? {
          label: "Send for approval",
          icon: <Send size={14} />,
          testId: "req-next-submit",
          run: () =>
            submit.mutate(
              { id },
              {
                onSuccess: () => toast({ title: "Sent for approval" }),
                onError: (err) =>
                  toast({
                    title: "Couldn't send it",
                    description: workforceErrorText(err, "Please try again."),
                    variant: "destructive",
                  }),
              },
            ),
        }
      : rights.canDecide && may("decide")
        ? {
            label: "Decide",
            icon: <CheckCircle2 size={14} />,
            testId: "req-next-decide",
            run: () => setDialog("decide"),
          }
        : rights.canOpenings && may("createOpening")
          ? {
              label: "Create job opening",
              icon: <Megaphone size={14} />,
              testId: "req-next-opening",
              run: () => navigate(newOpeningPath(id)),
            }
          : null;

  const items = REQUIREMENT_PAGE_TABS.map((t) => ({
    value: t,
    label: REQUIREMENT_PAGE_TAB_LABEL[t],
    icon: TAB_ICON[t],
    ...(t === "openings" && detail.openings?.length ? { count: detail.openings.length } : {}),
  }));
  const moreItems = [
    rights.canEdit && may("edit") && { key: "edit", label: "Edit", icon: Pencil },
    rights.canEdit && may("hold") && { key: "hold", label: "Put on hold", icon: PauseCircle },
    rights.canEdit && may("reopen") && { key: "reopen", label: "Reopen", icon: RotateCcw },
    rights.canEdit && may("markFilled") && { key: "markFilled", label: "Mark filled", icon: CheckCircle2 },
  ].filter(Boolean) as { key: Exclude<DialogKey, null>; label: string; icon: typeof Pencil }[];
  const canCancel = rights.canEdit && may("cancel");

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="requirement-page">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-500">
            <li>
              <Link href={requirementsTabPath("open")} className="hover:text-slate-800 hover:underline">
                Hiring Requirements
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight size={12} />
            </li>
            <li aria-current="page" className="text-slate-700">
              {r.ref}
            </li>
          </ol>
        </nav>

        <section className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5" data-testid="req-header">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-black text-gray-900 sm:text-2xl" data-testid="req-title">
                  {r.title || r.designation?.title || "Any designation"}
                </h2>
                <RequisitionStatusPill status={r.status} testId="req-status" />
                <PriorityPill priority={r.priority} />
              </div>
              <p className="mt-0.5 text-sm text-slate-600">
                <span className="font-mono">{r.ref}</span>
                {" · "}
                {joinParts(r.department?.name, r.branch?.name ?? "Any unit", EMPLOYMENT_TYPE_LABEL[r.employmentType])}
              </p>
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
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => setDialog("compose")}
                data-testid="req-compose"
              >
                <Mail size={13} /> Compose email
              </Button>
              {next && (
                <Button
                  size="sm"
                  className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
                  onClick={next.run}
                  disabled={submit.isPending}
                  data-testid={next.testId}
                >
                  {next.icon} {next.label}
                </Button>
              )}
              {(moreItems.length > 0 || canCancel) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" aria-label="More actions" data-testid="req-more">
                      <MoreHorizontal size={15} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    {moreItems.map(({ key, label, icon: Icon }) => (
                      <DropdownMenuItem key={key} onSelect={() => setDialog(key)} data-testid={`req-more-${key}`}>
                        <Icon size={14} className="mr-2" /> {label}
                      </DropdownMenuItem>
                    ))}
                    {canCancel && (
                      <>
                        {moreItems.length > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuItem
                          onSelect={() => setDialog("cancel")}
                          className="text-red-600 focus:text-red-700"
                          data-testid="req-more-cancel"
                        >
                          <XCircle size={14} className="mr-2" /> Cancel requirement
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2.5 md:grid-cols-5">
            <Figure label="People needed" value={r.count} tone="blue" testId="req-fig-count" />
            <Figure
              label="Filled"
              value={r.filledCount}
              tone={r.filledCount >= r.count ? "emerald" : "slate"}
              testId="req-fig-filled"
            />
            <Figure
              label="Still to fill"
              value={r.remaining}
              tone={r.remaining ? "amber" : "emerald"}
              testId="req-fig-remaining"
            />
            <Figure label="Applicants" value={applicants} tone="violet" testId="req-fig-applicants" />
            <Figure
              label="Required by"
              value={formatDate(r.requiredBy)}
              sub={late ? "Past the date" : undefined}
              tone={late ? "amber" : "slate"}
              testId="req-fig-by"
            />
          </div>
        </section>

        <SubtabBar base={requirementBase(id)} items={items} value={tab} testId="req-tabs" />

        {tab === "details" && <DetailsTab detail={detail} />}
        {tab === "approval" && <ApprovalTab trail={detail.trail ?? []} />}
        {tab === "openings" && (
          <OpeningsTab
            detail={detail}
            canCreate={rights.canOpenings && may("createOpening")}
            onCreate={() => navigate(newOpeningPath(id))}
          />
        )}
        {tab === "activity" && (
          <section className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4">
            <ActivityTimeline entries={detail.activity ?? []} title="What happened" />
          </section>
        )}
        {tab === "emails" && (
          <div className="space-y-3" data-testid="req-emails-tab">
            <div className="flex justify-end">
              <Button size="sm" variant="outline" className="gap-1.5" onClick={() => setDialog("compose")}>
                <Mail size={13} /> Compose email
              </Button>
            </div>
            <EmailLogPanel
              module="recruitment"
              refType="requisition"
              refId={id}
              title="Emails about this requirement"
            />
          </div>
        )}
      </div>

      {dialog === "compose" && (
        <ComposeEmailDialog
          onClose={close}
          module="recruitment"
          refType="requisition"
          refId={id}
          context={joinParts(r.ref, r.title || r.designation?.title, r.department?.name)}
          defaultSubject={`Hiring requirement ${r.ref}: ${r.title || r.designation?.title || ""}`.trim()}
          readOnly={!rights.canEmail}
        />
      )}
      {dialog === "edit" && <RequirementDialog onClose={close} existing={r} salaryVisible={salaryVisible} />}
      {dialog === "decide" && <DecisionDialog row={r} initial="approve" requireMd={detail.requireMd} onClose={close} />}
      {(dialog === "hold" || dialog === "cancel" || dialog === "reopen" || dialog === "markFilled") && (
        <StatusChangeDialog row={r} change={dialog} onClose={close} />
      )}
    </HrLayout>
  );
}
