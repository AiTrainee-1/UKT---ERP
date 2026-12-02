import { useMemo, useState } from "react";
import { Link } from "wouter";
import { CalendarCheck2, CheckCircle, ClipboardCheck, Loader2, SearchX, XCircle } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RejectReasonDialog } from "@/components/RejectReasonDialog";
import { CompensationDetailPanel, compDetailOf } from "@/components/compensation-detail";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import {
  useDecidePlacement,
  useWithdrawCompensationClaim,
  type ClaimsListParams,
  type ClaimsSummary,
  type CompensationClaim,
  type useCompensationClaims,
} from "@/lib/api-client/custom-hooks";
import {
  ClearFilters,
  DataTable,
  FilterBar,
  PersonCell,
  SearchFilter,
  SelectFilter,
  StatusChip,
  type DataColumn,
} from "@/pages/hr/outpass-visitors/kit";
import { dateLong, dateShort, errorMessage, fmtShifts, monthYearFromUrl } from "../logic";
import { Notice, useSingleFlight } from "../ui";
import { useClaimRight } from "../visible";
import { ClaimDrawer } from "./ClaimDrawer";
import {
  APPLIED_STATUS_OPTIONS,
  KIND_OPTIONS,
  RAISED_BY_OPTIONS,
  claimAmountText,
  claimDateDetail,
  kindFromSelect,
  kindParamOf,
  kindSelectValue,
  kindText,
  monthOf,
  redeemedText,
  requestState,
  statusParamOf,
  submittedText,
  submittedWhen,
  type ClaimsView,
} from "./claims-logic";
import { EmployeeChip, MonthFilter, OrgFilters } from "./LeaveFilters";
import { idOf, monthChoice, monthChoiceLabel, pageOf, useLeaveUrl, type LeaveUrl, type MonthChoice } from "./leave-url";
import {
  canChooseDateFor,
  claimSource,
  hrMayApprovePlacement,
  hrMayRejectPlacement,
  placedDayLine,
  placementRequestsLink,
} from "./place-comp-logic";
import { PlaceCompDialog, type PlaceCompTarget } from "./PlaceCompDialog";

export const CLAIMS_PAGE_SIZE = 25;

/**
 * The month Applied and Redeemed show: the one chosen in their filter (or every month), else the month of the day picked on
 * Available (hdate), else the month its strip shows, else this month. So a day looked at on Available is the month its
 * requests open on.
 */
export function claimsMonthOf(lu: LeaveUrl, today: string): MonthChoice {
  if (lu.hmonth) return monthChoice(lu.hmonth, lu.hyear, today);
  const picked = monthOf(lu.hdate);
  if (picked) return { all: false, month: picked.month, year: picked.year };
  if (lu.rmonth) {
    const strip = monthYearFromUrl(lu.rmonth, lu.ryear, today);
    return { all: false, month: strip.month, year: strip.year };
  }
  return monthChoice("", "", today);
}

/** What Applied (or Redeemed) asks the server for, from the filters in the address. */
export function claimsParamsOf(lu: LeaveUrl, today: string, view: ClaimsView = "applied"): ClaimsListParams {
  const month = claimsMonthOf(lu, today);
  return {
    kind: kindParamOf(lu.hkind),
    status: statusParamOf(view, lu.hstatus),
    ...(month.all ? { anyMonth: true } : { month: month.month, year: month.year }),
    employeeId: idOf(lu.hemp),
    departmentId: idOf(lu.hdept),
    branchId: idOf(lu.hbranch),
    q: lu.hq.trim() || undefined,
    raisedBy: lu.hraised || undefined,
    page: pageOf(lu.hpage),
    pageSize: CLAIMS_PAGE_SIZE,
  };
}

/**
 * What waits, in a few words: the credits waiting to go in and the days off waiting to come out, "1.00 in · 0.50 out", or
 * "1.75 shifts to add" with no day off waiting; an older backend: "2 shifts".
 */
export function pendingHint(summary: ClaimsSummary | undefined): string {
  if (!summary) return "0 shifts";
  const credit = summary.pendingCreditShifts;
  const use = summary.pendingUseShifts;
  if (credit === null || use === null) return `${fmtShifts(summary.pendingShifts)} shifts`;
  if (use <= 0) return `${fmtShifts(credit)} shifts to add`;
  return `${credit > 0 ? credit.toFixed(2) : "none"} in · ${use.toFixed(2)} out`;
}

const VIEW_TEXT: Record<
  ClaimsView,
  { title: string; description: string; caption: string; empty: string; hint: string }
> = {
  applied: {
    title: "Applied",
    description:
      "Every request sent and not given yet, from the employees' apps and from HR: who sent it and when, and where it waits (the Department Head, then HR), or why it was rejected. It reads itself again every 30 seconds.",
    caption: "Compensation requests applied",
    empty: "No request waiting or rejected",
    hint: "Requests are filed under the day worked. Change the month or a filter; what can still be claimed is under Available, what was approved under Redeemed.",
  },
  redeemed: {
    title: "Redeemed",
    description:
      "Every request approved: the day off it gave (or the credit it added to the balance), who sent it, and who approved it and when. It reads itself again every 30 seconds.",
    caption: "Compensation requests redeemed",
    empty: "No request approved",
    hint: "Requests are filed under the day worked. Change the month or a filter; what still waits is under Applied.",
  },
};

/**
 * Applied or Redeemed (owner 2026-12-02): the Sunday / holiday work requests (or another kind, with the Kind filter) of a
 * month, whoever sent them. Applied: waiting for the Department Head (named), waiting for HR (after the head's approval;
 * HR approves or rejects it here or in Requests), or rejected with the remark; a waiting one can be withdrawn. Redeemed:
 * approved, with the day off it gave and every approval with its time; an approved older credit with some still to place
 * offers Choose date. A row opens its drawer with the request's complete details.
 */
export function ClaimsPart({
  view,
  query,
  canWithdraw,
  pausedReason,
  today,
  warnings,
  onDismissWarnings,
}: {
  view: ClaimsView;
  query: ReturnType<typeof useCompensationClaims>;
  canWithdraw: boolean;
  pausedReason: string;
  today: string;
  warnings: string[];
  onDismissWarnings: () => void;
}) {
  const { toast } = useToast();
  const [lu, setLu] = useLeaveUrl();
  const withdraw = useWithdrawCompensationClaim();
  const [withdrawing, setWithdrawing] = useState<CompensationClaim | null>(null);
  const [placing, setPlacing] = useState<PlaceCompTarget | null>(null);
  const [rejecting, setRejecting] = useState<CompensationClaim | null>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);
  // a compensation day being rejected: what it is, shown in the reject dialog (owner brief 2026-12-02)
  const rejectingComp = useMemo(() => (rejecting ? compDetailOf(rejecting) : null), [rejecting]);
  const decide = useDecidePlacement();
  const { reason: rightProblem } = useClaimRight();
  const once = useSingleFlight();
  const month = claimsMonthOf(lu, today);
  const rows = useMemo(() => query.data?.items ?? [], [query.data]);
  const openId = idOf(lu.hclaim) ?? null;
  const open = openId === null ? null : (rows.find((r) => r.id === openId) ?? null);
  const employeeName = idOf(lu.hemp) ? (rows.find((r) => r.employeeId === idOf(lu.hemp))?.employeeName ?? null) : null;
  const words = VIEW_TEXT[view];
  // the kind is named on a row only when the list is not just Sunday / holiday work
  const showKind = kindParamOf(lu.hkind) !== "holiday_work";

  const filter = (patch: Partial<LeaveUrl>) => setLu({ ...patch, hpage: "", hclaim: "" });
  const statusOn = view === "applied" && (lu.hstatus === "pending" || lu.hstatus === "rejected");
  const filtersOn = [lu.hkind, statusOn ? lu.hstatus : "", lu.hraised, lu.hdept, lu.hbranch, lu.hq, lu.hemp].filter(
    (v) => v !== "",
  ).length;

  const confirmWithdraw = async () => {
    if (!withdrawing) return;
    try {
      await withdraw.mutateAsync(withdrawing.id);
      toast({
        title: "Claim withdrawn",
        description: `${withdrawing.employeeName}, ${kindText(withdrawing)}, ${dateShort(withdrawing.workDate)}.`,
      });
    } catch (err) {
      toast({ title: "Could not withdraw it", description: errorMessage(err, "Try again."), variant: "destructive" });
    } finally {
      setWithdrawing(null);
    }
  };

  const confirmReject = (comment: string) =>
    once(async () => {
      if (!rejecting) return;
      setRejectError(null);
      try {
        await decide.mutateAsync({ id: rejecting.id, status: "rejected", comment });
        toast({
          title: "Compensation day rejected",
          description: `${rejecting.employeeName}: ${placedDayLine(rejecting) ?? kindText(rejecting)}.`,
        });
        setRejecting(null);
      } catch (err) {
        setRejectError(errorMessage(err, "It could not be rejected. Check the connection and try again."));
      }
    });

  const columns = useMemo<DataColumn<CompensationClaim>[]>(() => {
    const employee: DataColumn<CompensationClaim> = {
      key: "employee",
      header: "Employee",
      cell: (c) => <PersonCell name={c.employeeName} code={c.employeeCode} sub={c.department} size={28} />,
      text: (c) => `${c.employeeName} (${c.employeeCode})`,
      minWidth: 180,
      truncate: false,
    };
    const date: DataColumn<CompensationClaim> = {
      key: "date",
      header: "Worked on",
      cell: (c) => (
        <div className="leading-tight">
          <p className="font-semibold text-slate-900">{dateShort(c.workDate)}</p>
          <p className="text-[11px] text-slate-500">
            {showKind ? `${kindText(c)} · ` : ""}
            {claimDateDetail(c)}
          </p>
        </div>
      ),
      text: (c) => `${dateLong(c.workDate)} · ${showKind ? `${kindText(c)} · ` : ""}${claimDateDetail(c)}`,
      minWidth: 140,
      maxWidth: 240,
    };
    const value: DataColumn<CompensationClaim> = {
      key: "amount",
      header: view === "applied" ? "Asked for" : "Redeemed as",
      truncate: false,
      minWidth: 150,
      cell: (c) => {
        const dayOff = placedDayLine(c);
        return view === "applied" ? (
          <div className="leading-tight">
            <p className="font-semibold text-slate-900">{claimAmountText(c)}</p>
            <p className="text-[11px] text-slate-600" data-testid={`claim-dayoff-${c.id}`}>
              {dayOff ?? (c.kind === "use_balance" ? `Day off on ${dateShort(c.workDate)}` : "To the balance")}
            </p>
          </div>
        ) : (
          <div className="leading-tight">
            <p className="font-semibold text-slate-900">{claimAmountText(c)}</p>
            <p className="text-[11px] text-slate-600" data-testid={`claim-redeemed-${c.id}`}>
              {redeemedText(c)}
            </p>
          </div>
        );
      },
    };
    const submitted: DataColumn<CompensationClaim> = {
      key: "submitted",
      header: "Submitted",
      truncate: false,
      minWidth: 160,
      hideOnPhone: true,
      cell: (c) => (
        <div className="leading-tight" data-testid={`claim-submitted-${c.id}`}>
          <p className="text-slate-800">{submittedText(c)}</p>
          {submittedWhen(c) && <p className="text-[11px] text-slate-500">{submittedWhen(c)}</p>}
        </div>
      ),
      text: (c) => `${submittedText(c)}${submittedWhen(c) ? `, ${submittedWhen(c)}` : ""}`,
    };
    const status: DataColumn<CompensationClaim> = {
      key: "status",
      header: view === "applied" ? "Status" : "Approved by",
      truncate: false,
      minWidth: 190,
      cell: (c) => {
        const state = requestState(c);
        return (
          <div className="flex flex-col items-start gap-0.5">
            <StatusChip tone={state.tone} testId={`claim-status-${c.id}`}>
              {state.text}
            </StatusChip>
            {state.lines.map((line, i) => (
              <span
                key={line}
                className="whitespace-normal text-[11px] leading-snug text-slate-600"
                data-testid={i === 0 ? `claim-stage-${c.id}` : undefined}
              >
                {line}
              </span>
            ))}
            {c.status === "pending" && c.stage === "hr" && !hrMayApprovePlacement(c) && c.hrStep && (
              <Link
                href={placementRequestsLink(c.id)}
                className="text-[11px] font-semibold text-indigo-700 underline-offset-2 hover:underline"
                data-testid={`claim-decide-link-${c.id}`}
              >
                Decide it in Requests
              </Link>
            )}
          </div>
        );
      },
    };
    const actions: DataColumn<CompensationClaim> = {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      truncate: false,
      cell: (c) => (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-11 sm:h-8"
            aria-label={`Details of the request of ${c.employeeName} for ${dateShort(c.workDate)}`}
            onClick={() => setLu({ hclaim: String(c.id) })}
            data-view-safe=""
            data-testid={`claim-view-${c.id}`}
          >
            Details
          </Button>
          {canChooseDateFor(c) && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-11 sm:h-8"
              disabled={!canWithdraw || !!rightProblem}
              aria-label={`Choose a day off for ${c.employeeName} from this credit`}
              title={
                !canWithdraw
                  ? pausedReason
                  : (rightProblem ??
                    `Choose date: place the ${fmtShifts(c.leftToPlace ?? 0)} left of this credit on a day off for ${c.employeeName} and send it to the Department Head, then HR`)
              }
              onClick={() =>
                setPlacing({
                  employeeId: c.employeeId,
                  employeeName: c.employeeName,
                  employeeCode: c.employeeCode,
                  source: claimSource(c.id),
                })
              }
              data-testid={`claim-place-${c.id}`}
            >
              Choose date
            </Button>
          )}
          {hrMayApprovePlacement(c) || hrMayRejectPlacement(c) ? (
            <PlacementDecision claim={c} onReject={setRejecting} onRejectOpen={() => setRejectError(null)} />
          ) : (
            c.status === "pending" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-11 sm:h-8"
                disabled={!canWithdraw}
                aria-label={`Withdraw the request of ${c.employeeName} for ${dateShort(c.workDate)}`}
                title={canWithdraw ? "Withdraw and remove this request from the approval queue" : pausedReason}
                onClick={() => setWithdrawing(c)}
                data-testid={`claim-withdraw-${c.id}`}
              >
                Withdraw
              </Button>
            )
          )}
        </div>
      ),
    };
    return [employee, date, value, submitted, status, actions];
  }, [canWithdraw, pausedReason, setLu, rightProblem, showKind, view]);

  return (
    <SectionCard
      testId={view === "applied" ? "claim-list" : "redeemed-list"}
      icon={view === "applied" ? ClipboardCheck : CalendarCheck2}
      title={words.title}
      description={words.description}
      bodyClassName="space-y-3"
    >
      {warnings.length > 0 && (
        <Notice accent="amber" testId="claim-warnings">
          <p className="font-semibold">Raised, but nobody can decide these yet:</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
          <button
            type="button"
            className="font-semibold underline"
            onClick={onDismissWarnings}
            data-testid="claim-warnings-dismiss"
          >
            Dismiss
          </button>
        </Notice>
      )}

      <FilterBar label={`${words.title} filters`} testId="claim-filters" sticky={false}>
        <MonthFilter
          value={month}
          today={today}
          allowAll
          onChange={(m, y) => filter({ hmonth: m, hyear: y })}
          label="Month of the day worked"
          testId="claim-month"
        />
        <SelectFilter
          label="Kind"
          value={kindSelectValue(lu.hkind)}
          onChange={(v) => filter({ hkind: kindFromSelect(v) })}
          options={KIND_OPTIONS}
          allLabel="Every kind"
          testId="claim-kind"
        />
        {view === "applied" && (
          <SelectFilter
            label="Status"
            value={statusOn ? lu.hstatus : ""}
            onChange={(v) => filter({ hstatus: v === "" ? "all" : v })}
            options={APPLIED_STATUS_OPTIONS}
            allLabel="Waiting or rejected"
            testId="claim-status"
          />
        )}
        <SelectFilter
          label="Submitted by"
          value={lu.hraised}
          onChange={(v) => filter({ hraised: v })}
          options={RAISED_BY_OPTIONS}
          allLabel="Submitted by anyone"
          testId="claim-raised"
        />
        <OrgFilters
          dept={lu.hdept}
          branch={lu.hbranch}
          onDept={(v) => filter({ hdept: v })}
          onBranch={(v) => filter({ hbranch: v })}
          testId="claim"
        />
        <SearchFilter
          value={lu.hq}
          onChange={(v) => filter({ hq: v })}
          placeholder="Name or code"
          label={`Search ${words.title} by name or code`}
          testId="claim-search"
        />
        {lu.hemp && <EmployeeChip name={employeeName} onClear={() => filter({ hemp: "" })} testId="claim-employee" />}
        <ClearFilters
          count={filtersOn}
          onClear={() => filter({ hkind: "", hstatus: "all", hraised: "", hdept: "", hbranch: "", hq: "", hemp: "" })}
          testId="claim-clear"
        />
      </FilterBar>

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(c) => c.id}
        onRowClick={(c) => setLu({ hclaim: String(c.id) })}
        rowLabel={(c) => `Open the request of ${c.employeeName}, ${kindText(c)}, ${dateShort(c.workDate)}`}
        selectedKey={openId}
        loading={query.isLoading}
        error={
          query.isError && !query.data
            ? `Could not load the requests. ${errorMessage(query.error, "Check the connection and try again.")}`
            : null
        }
        onRetry={() => void query.refetch()}
        empty={{
          icon: SearchX,
          title: filtersOn > 0 ? "No request matches these filters" : `${words.empty} for ${monthChoiceLabel(month)}`,
          hint: words.hint,
        }}
        pagination={{
          page: pageOf(lu.hpage),
          pageSize: CLAIMS_PAGE_SIZE,
          total: query.data?.total ?? 0,
          onPageChange: (p) => setLu({ hpage: p > 1 ? String(p) : "" }),
        }}
        caption={words.caption}
        testId="claims-table"
      />

      <ClaimDrawer
        claim={open}
        onClose={() => setLu({ hclaim: "" })}
        canWithdraw={canWithdraw}
        pausedReason={pausedReason}
        onWithdraw={(c) => {
          setLu({ hclaim: "" });
          setWithdrawing(c);
        }}
        decision={
          open && (hrMayApprovePlacement(open) || hrMayRejectPlacement(open)) ? (
            <PlacementDecision
              claim={open}
              inDrawer
              onRejectOpen={() => setRejectError(null)}
              onReject={(c) => {
                // the drawer closes before the reason is asked for
                setLu({ hclaim: "" });
                setRejecting(c);
              }}
            />
          ) : null
        }
      />

      <PlaceCompDialog target={placing} onClose={() => setPlacing(null)} />

      <RejectReasonDialog
        open={rejecting !== null}
        title="Reject this compensation day?"
        description={
          rejecting ? `${rejecting.employeeName}, ${placedDayLine(rejecting) ?? kindText(rejecting)}.` : undefined
        }
        confirmLabel="Reject"
        busy={decide.isPending}
        error={rejectError}
        onCancel={() => setRejecting(null)}
        onConfirm={(reason) => void confirmReject(reason)}
        testIdPrefix="claim-reject"
        details={
          rejectingComp ? (
            <CompensationDetailPanel detail={rejectingComp} compact testId="claim-reject-comp" />
          ) : undefined
        }
      />

      <AlertDialog
        open={withdrawing !== null}
        onOpenChange={(isOpen) => !isOpen && !withdraw.isPending && setWithdrawing(null)}
      >
        <AlertDialogContent data-testid="claim-withdraw-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Withdraw this claim?</AlertDialogTitle>
            <AlertDialogDescription>
              {withdrawing
                ? `${withdrawing.employeeName}, ${kindText(withdrawing)}, ${dateShort(withdrawing.workDate)}, ${claimAmountText(withdrawing)}. The request leaves the approval queue and nothing is credited. It can be raised again later.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={withdraw.isPending}>Keep the claim</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void confirmWithdraw();
              }}
              disabled={withdraw.isPending}
              data-testid="claim-withdraw-confirm"
            >
              Withdraw claim
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}

/**
 * HR's step on a date HR chose, once the Department Head has approved it: Approve gives the day (one click), Reject asks
 * for the reason first (the shared dialog, opened by the list).
 */
function PlacementDecision({
  claim,
  onReject,
  onRejectOpen,
  inDrawer = false,
}: {
  claim: CompensationClaim;
  onReject: (claim: CompensationClaim) => void;
  onRejectOpen: () => void;
  /** In the claim's drawer: the footer's size, an icon beside each label, test ids of their own. */
  inDrawer?: boolean;
}) {
  const ids = inDrawer ? "claim-drawer" : "claim";
  const height = inDrawer ? "h-11 sm:h-9" : "h-11 sm:h-8";
  const { toast } = useToast();
  const decide = useDecidePlacement();
  const once = useSingleFlight();
  const approve = () =>
    once(async () => {
      try {
        await decide.mutateAsync({ id: claim.id, status: "approved" });
        toast({
          title: "Compensation day approved",
          description: `${claim.employeeName}: ${placedDayLine(claim) ?? kindText(claim)}.`,
        });
      } catch (err) {
        toast({ title: "Could not approve it", description: errorMessage(err, "Try again."), variant: "destructive" });
      }
    });
  return (
    <>
      {hrMayApprovePlacement(claim) && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={`${height} gap-1 border-teal-200 text-teal-700 hover:bg-teal-50`}
          disabled={decide.isPending}
          aria-label={`Approve the compensation day of ${claim.employeeName}`}
          title="Approve: HR's step after the Department Head; the day is given"
          onClick={() => void approve()}
          data-testid={`${ids}-approve-${claim.id}`}
        >
          {decide.isPending ? (
            <Loader2 size={13} className="animate-spin" aria-hidden />
          ) : (
            inDrawer && <CheckCircle size={13} aria-hidden />
          )}
          Approve
        </Button>
      )}
      {hrMayRejectPlacement(claim) && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={`${height} gap-1 text-rose-600`}
          disabled={decide.isPending}
          aria-label={`Reject the compensation day of ${claim.employeeName}`}
          title="Reject: a reason is required; the employee sees it"
          onClick={() => {
            onRejectOpen();
            onReject(claim);
          }}
          data-testid={`${ids}-reject-${claim.id}`}
        >
          {inDrawer && <XCircle size={13} aria-hidden />}
          Reject
        </Button>
      )}
    </>
  );
}
