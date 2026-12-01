import { useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowUpRight, CalendarPlus, Moon } from "lucide-react";
import { EmptyNote, SectionCard } from "@/components/payroll/kit/parts";
import { FilterSelect } from "@/components/payroll/panels/issues/panel-kit";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OtItemType, OvertimeRow } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/pages/hr/settings/compensation/time";
import { FIRST, LAST, PersonCell, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { compensationSettingsHref, dateShort, dayMonth, minutesText } from "../logic";
import { Pager, StatusChip, usePaged } from "../ui";
import { AssignCompensationDialog } from "./AssignCompensationDialog";
import { OtAssignDialog } from "./OtAssignDialog";
import { LastPunch } from "./parts";
import { AllowanceRules } from "./RulesExplain";
import {
  rowAssignBlock,
  canAssignRow,
  targetOfRow,
  type1V2State,
  type OtAssignTarget,
  type Type1V2State,
} from "./ot-assign-logic";
import {
  TYPE1_STATUSES,
  TYPE1_V2_STATUSES,
  claimChip,
  claimHref,
  inClaimFlow,
  isV2Row,
  raisedByText,
  type1State,
  type Pause,
} from "./ot-logic";

/** The standing of a row in the list's words: the server's v2 standing, else the claim workflow's (an older server). */
function stateOf(row: OvertimeRow, claimsFrom: string | null, otClaimsFrom: string | null): Type1V2State {
  if (isV2Row(row)) return type1V2State(row, otClaimsFrom);
  const s = type1State(row, claimsFrom);
  return { ...s, status: "other", sub: inClaimFlow(row, claimsFrom) ? null : "Automatic", text: s.text };
}

/**
 * Type 1: the OT late-in allowance (owner brief 2026-11-30). From the OT claims date (1 Nov 2026) an allowance is no longer
 * applied by itself: it is a balance item placed on a chosen day, where it moves that day's on-time limit by its minutes.
 * The employee claims a day in the app (the Department Head approves); HR assigns one here with Assign date (it applies at
 * once). Each detected allowance is listed with where it stands: Available, Waiting for HOD, Used on its day, or Automatic
 * (earned before the OT claims date, the old rule). "Assign compensation" starts from an employee instead of a row. (How it
 * is worked out is the other nested subtab: <Type1How>.)
 */
export function Type1Section({
  rows,
  total,
  loading,
  off,
  claimsFrom,
  otClaimsFrom,
  v2,
  pauseFor,
  status,
  onStatus,
}: {
  /** The rows the filters leave. */
  rows: OvertimeRow[];
  /** All of the month's Type 1 rows (so an empty result can say whether a filter hid them). */
  total: number;
  loading: boolean;
  /** Type 1 is switched off in Settings (the master switch is on). */
  off: boolean;
  /** The claim workflow's start date (null: not known, an older server). */
  claimsFrom: string | null;
  /** The OT claims date: from it an allowance is placed on a chosen day (null: not known). */
  otClaimsFrom: string | null;
  /** The server sends v2 standings (OT claims on a chosen date). */
  v2: boolean;
  /** Why assigning an item of a type is paused right now, or null. */
  pauseFor: (type: OtItemType) => Pause;
  /** The status filter (`ot1status`), "all" for every row. */
  status: string;
  onStatus: (value: string) => void;
}) {
  const [, navigate] = useLocation();
  const paged = usePaged(rows, `t1|${status}|${rows.length}`);
  const [assigning, setAssigning] = useState<OtAssignTarget | null>(null);
  const [picking, setPicking] = useState(false);
  const pause = pauseFor("allowance");
  const statuses = v2 ? TYPE1_V2_STATUSES : TYPE1_STATUSES;

  const description = v2
    ? `Unpaid. ${otClaimsFrom ? `From ${dateShort(otClaimsFrom)} an` : "An"} allowance is placed on a chosen day: on that day the on-time limit moves by its minutes. The employee claims a day in the app (the Department Head approves), or HR assigns one here with Assign date (it applies at once). Earlier allowances were automatic.`
    : claimsFrom
      ? `Unpaid. From ${dateShort(claimsFrom)} an allowance is given only after a claim is approved by the employee's Department Head; it then applies to the next working day. Earlier days were automatic.`
      : "Unpaid. Staff who work past their shift end may arrive later the next working morning, by the allowance in each row.";

  return (
    <SectionCard
      testId="ot-type1"
      icon={Moon}
      title="Type 1 · Late-in allowance"
      description={description}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelect
            value={status === "all" ? "" : status}
            onChange={(v) => onStatus(v === "" ? "all" : v)}
            options={statuses.map((s) => ({ value: s.value, label: s.label }))}
            allLabel="Every status"
            label="Filter by status"
            testId="ot1-status"
            className="h-9 w-48"
          />
          <Button
            type="button"
            size="sm"
            className="h-9 gap-1.5 rounded-xl"
            disabled={!!pause && !!pauseFor("shift")}
            title={
              pause && pauseFor("shift")
                ? pause.reason
                : "Pick an employee, then an allowance or a shift value, then the day: it applies at once"
            }
            onClick={() => setPicking(true)}
            data-testid="ot1-assign-comp"
          >
            <CalendarPlus size={14} aria-hidden />
            Assign compensation
          </Button>
        </div>
      }
      bodyClassName="space-y-3 px-0 pb-0"
    >
      {pause?.setting && rows.some(canAssignRow) && (
        <p className="px-5 text-xs text-muted-foreground" data-testid="ot1-pause">
          {pause.reason}.{" "}
          <Link href={compensationSettingsHref(pause.setting)} className="font-semibold text-blue-700 hover:underline">
            Open the setting
          </Link>
        </p>
      )}

      {loading ? (
        <div className="px-5 pb-5 text-sm text-muted-foreground" data-testid="ot-type1-loading">
          Loading the month&apos;s records…
        </div>
      ) : rows.length === 0 ? (
        <div className="px-5 pb-5">
          <EmptyNote
            icon={Moon}
            title={total > 0 ? "No Type 1 record matches these filters" : "No allowance earned in this month"}
            hint={
              total > 0
                ? "Change the status, the search or the department to see the others."
                : off
                  ? "Type 1 is switched off in Settings, so no allowance is detected."
                  : "It appears here when somebody works past their shift end by the first rule's time."
            }
            testId="ot-type1-empty"
          />
        </div>
      ) : (
        <>
          <Table data-testid="ot-type1-table">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className={FIRST}>Employee</TableHead>
                <TableHead className="hidden whitespace-nowrap sm:table-cell">OT date</TableHead>
                <TableHead className="hidden whitespace-nowrap lg:table-cell">Last punch</TableHead>
                <TableHead className="hidden whitespace-nowrap md:table-cell">Extra time</TableHead>
                <TableHead className="hidden whitespace-nowrap sm:table-cell">Allowance</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={cn("text-right", LAST)}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.rows.map((row) => {
                const state = stateOf(row, claimsFrom, otClaimsFrom);
                const id = `${row.employeeCode}-${row.date}`;
                const can = canAssignRow(row);
                // the switches / the right first, then the server's own "not now" for this row
                const blocked = pause?.reason ?? rowAssignBlock(row);
                const claimId = row.claim?.id ?? row.claimId ?? null;
                const raised = row.claim ? ` Raised ${raisedByText(row.claim)}.` : "";
                return (
                  <TableRow key={row.id} data-testid={`ot-type1-row-${id}`}>
                    <TableCell className={cn("max-w-[16rem] py-3", FIRST)}>
                      <PersonCell name={row.employeeName} code={row.employeeCode} department={row.department} />
                      {/* phones: the OT day and the allowance go under the name */}
                      <p className="mt-1 text-[11px] text-muted-foreground sm:hidden">
                        OT {dayMonth(row.date)} · {minutesText(row.allowanceMinutes)}
                      </p>
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-sm text-slate-700 sm:table-cell">
                      {dateShort(row.date)}
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-sm text-slate-700 lg:table-cell">
                      <LastPunch row={row} />
                      <p className="text-[11px] text-muted-foreground">Shift end {row.shiftEndTime ?? "—"}</p>
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-sm font-semibold text-amber-700 md:table-cell">
                      {formatDuration(row.otMinutes)}
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-sm font-semibold text-slate-900 sm:table-cell">
                      {minutesText(row.allowanceMinutes)}
                    </TableCell>
                    <TableCell>
                      <span
                        className="inline-flex"
                        data-testid={`ot-type1-use-${id}`}
                        data-status={isV2Row(row) ? state.status : type1State(row, claimsFrom).status}
                      >
                        <StatusChip tone={state.tone} title={`${state.title}${raised}`}>
                          {state.text}
                        </StatusChip>
                      </span>
                      {state.sub && (
                        <p
                          className="mt-1 whitespace-nowrap text-[11px] text-muted-foreground"
                          data-testid={`ot-type1-sub-${id}`}
                        >
                          {state.sub}
                        </p>
                      )}
                    </TableCell>
                    <TableCell className={cn("text-right", LAST)}>
                      <RowActions>
                        {can && (
                          <RowAction
                            label="Assign date"
                            icon={<CalendarPlus size={15} aria-hidden />}
                            color="blue"
                            disabled={!!blocked}
                            aria={
                              blocked
                                ? `Assign date for ${row.employeeName}, OT of ${dateShort(row.date)}: ${blocked}`
                                : `Assign date: place ${row.employeeName}'s ${minutesText(row.allowanceMinutes)} allowance of ${dateShort(row.date)} on a day`
                            }
                            onClick={() => setAssigning(targetOfRow(row))}
                            testId={`ot1-assign-${id}`}
                          />
                        )}
                        {claimId !== null && (
                          <RowAction
                            label={`Open claim #${claimId}`}
                            icon={<ArrowUpRight size={15} aria-hidden />}
                            color="violet"
                            aria={`Claim #${claimId}${row.claim ? ` (${claimChip(row.claim).text}, raised ${raisedByText(row.claim)})` : ""}: open it in the Claims list`}
                            onClick={() => navigate(claimHref({ id: claimId }, row.employeeId))}
                            testId={`ot1-claim-link-${id}`}
                          />
                        )}
                      </RowActions>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <Pager paged={paged} />
        </>
      )}

      <OtAssignDialog target={assigning} pause={pause} onClose={() => setAssigning(null)} />
      <AssignCompensationDialog open={picking} onOpenChange={setPicking} defaultType="allowance" pauseFor={pauseFor} />
    </SectionCard>
  );
}

/** Type 1, how it is worked out: placing an allowance on a chosen day, and the rules the page is using now (read from
 *  Settings). */
export function Type1How({ claimsFrom, otClaimsFrom }: { claimsFrom: string | null; otClaimsFrom?: string | null }) {
  const from = otClaimsFrom ?? null;
  return (
    <SectionCard
      testId="ot-type1-how"
      icon={Moon}
      title="How the late-in allowance is worked out"
      description="Read-only: the rules are set in Settings → Compensation."
      bodyClassName="space-y-3"
    >
      <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-gray-600" data-testid="ot1-how-steps">
        <li>
          <strong>Detected.</strong> A staff member works past the shift end. The allowance (30 or 60 minutes) comes
          from the table below (more extra work than where Type 2 starts is Type 2&apos;s).
        </li>
        <li>
          <strong>Available.</strong> It waits in the employee&apos;s balance until it is placed on a day. Nothing is
          applied by itself.
        </li>
        <li>
          <strong>Placed on a chosen day.</strong> The employee picks a day in the app (Use it today or Choose date) and
          the Department Head approves it; or HR picks the day here with Assign date, which applies at once. Only a late
          day the allowance covers, or a day still to come, can be picked; one allowance per day.
        </li>
        <li>
          <strong>On that day the on-time limit moves by its minutes.</strong> Arriving within it is not Late:
          attendance marks the morning as <strong>Compensation</strong>. Arriving later still is Late by the normal
          rules. A placed allowance counts as used even on a day it did not help, and it is never paid.
        </li>
      </ol>
      <p className="text-xs leading-relaxed text-gray-600" data-testid="ot1-how-before">
        {from
          ? `This applies from ${dateShort(from)}. Allowances earned before that were automatic (they applied to the next working day) and stay as they were; an automatic one on a day from ${dateShort(from)} was undone and given back as available.`
          : claimsFrom
            ? `Allowances earned before ${dateShort(claimsFrom)} were automatic: they applied to the next working day without a claim, and stay as they were.`
            : "Allowances earned before placing on a chosen day started were automatic: they applied to the next working day, and stay as they were."}{" "}
        A day in the past is worked out again when its allowance is placed, unless it was edited by hand or its payroll
        month is locked (the assignment is then refused with the reason).
      </p>
      <AllowanceRules defaultOpen />
    </SectionCard>
  );
}
