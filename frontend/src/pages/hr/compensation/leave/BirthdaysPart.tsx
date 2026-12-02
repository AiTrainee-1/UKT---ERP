import { useMemo, useState } from "react";
import { Link } from "wouter";
import { CalendarCheck2, CalendarClock, CalendarX2, Cake, ClipboardList, Gift, SearchX, Undo2 } from "lucide-react";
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
import { CompensationDetailPanel, compDetailOf } from "@/components/compensation-detail";
import { Button } from "@/components/ui/button";
import { NestedTabs } from "@/components/ui/nested-tabs";
import { useToast } from "@/hooks/use-toast";
import {
  useBirthdayCompensationUses,
  useCompensationBirthdays,
  useWithdrawBirthdayCompensation,
  type BirthdayCompListStatus,
  type BirthdayCompUse,
  type BirthdayOutcome,
  type BirthdayRow,
} from "@/lib/api-client/custom-hooks";
import { ATTENDANCE_STATUS_TONE } from "@/lib/statusTones";
import {
  ClearFilters,
  DataTable,
  DetailDrawer,
  FilterBar,
  PersonCell,
  SearchFilter,
  SelectFilter,
  StatRow,
  StatTile,
  StatusChip as KitChip,
  type DataColumn,
} from "@/pages/hr/outpass-visitors/kit";
import { dateShort, errorMessage, parseIso, rangeLabel, shiftsText, todayIst } from "../logic";
import { PeriodBar, isPeriod } from "../period";
import { LEAVE_NESTED, subPath } from "../routes";
import { keepOpenNested, useCanOpen, usePlaceRight } from "../visible";
import { Notice, StatusChip, SwitchOffNotice, useSingleFlight } from "../ui";
import { BirthdayCompDialog, type BirthdayCompMode } from "./BirthdayCompDialog";
import {
  approverLines,
  placementStatusText,
  placementSummary,
  placementTone,
  placementWhenText,
  requestsLink,
  showsPlacement,
  submittedOf,
  dayPartText,
  statusViewOf,
} from "./birthday-comp-logic";
import { OUTCOME_META, OUTCOME_OPTIONS, canPlaceBirthday, outcomeOf, outcomeText } from "./claims-logic";
import { MonthFilter, OrgFilters } from "./LeaveFilters";
import { claimLink, idOf, monthChoice, monthChoiceLabel, pageOf, useLeaveUrl, type LeaveUrl } from "./leave-url";

const PAGE_SIZE = 25;

const ATTENDANCE_TEXT: Record<string, string> = {
  present: "Present",
  half_shift: "Half shift",
  absent: "Absent",
  on_leave: "On leave",
  holiday: "Holiday",
};

/** "9:30 - 16:00", or "No punches". */
const punchesText = (row: Pick<BirthdayRow, "firstPunch" | "lastPunch">): string =>
  row.firstPunch ? `${row.firstPunch} - ${row.lastPunch ?? "?"}` : "No punches";

/** "From 19 Nov 2026" for the claims date when it is a date, else the server's own text. */
const fromText = (value: string | null | undefined): string | null =>
  !value ? null : /^\d{4}-\d{2}-\d{2}/.test(value) ? dateShort(value) : value;

/** Available opens on the birthdays with compensation still to place; "all" in the address is every birthday. */
const DEFAULT_OUTCOME: BirthdayOutcome = "comp_to_place";
const EVERY_BIRTHDAY = "all";

/** The outcome the Available list asks for ("" = every birthday). */
export const availableOutcome = (boutcome: string): string =>
  boutcome === "" ? DEFAULT_OUTCOME : boutcome === EVERY_BIRTHDAY ? "" : boutcome;

/** The address value of an outcome chosen in the Available list ("" chosen = every birthday). */
const outcomeParam = (outcome: string): string =>
  outcome === "" ? EVERY_BIRTHDAY : outcome === DEFAULT_OUTCOME ? "" : outcome;

/** The Applied status filter ("" = every use not approved). */
const APPLIED_STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "waiting_hod", label: "Waiting for the Department Head" },
  { value: "waiting_hr", label: "Waiting for HR" },
  { value: "rejected", label: "Rejected" },
  { value: "withdrawn", label: "Withdrawn" },
];

/** What Redeemed lists: the Birthday Compensation days used ("") or the automatic paid birthday leave ("leave"). */
const REDEEMED_OPTIONS: { value: string; label: string }[] = [
  { value: "leave", label: "Automatic paid birthday leave" },
];

/** The month the Applied / Redeemed lists show: the one chosen, else the month of the period's day, else this month. */
function usesMonthOf(lu: LeaveUrl, today: string): { month: number; year: number } {
  if (lu.bumonth) {
    const c = monthChoice(lu.bumonth, lu.buyear, today, false);
    if (!c.all) return { month: c.month, year: c.year };
  }
  const d = parseIso(lu.bdate || today) ?? parseIso(today);
  return { month: d?.month ?? 1, year: d?.year ?? 2026 };
}

const firstOf = (m: { month: number; year: number }): string => `${m.year}-${String(m.month).padStart(2, "0")}-01`;

/**
 * Compensation Leave C: birthdays, by attendance. From the claims date a birthday is a normal working day: a staff member
 * who is ABSENT (no punch) or ON APPROVED LEAVE that day gets an automatic paid birthday leave (1 shift, no leave used); one
 * who WORKS it (present, or even half a day) gets 1.00 day of Birthday Compensation to place on working days of the
 * birthday month (owner 2026-11-25): a full day, or a first and a second half on two dates, each going to the Department
 * Head and then HR; HR's approval pays that day like Casual Leave. Since 2026-12-02 it can be requested until the 8th of
 * the next month (the days placed stay in the birthday month); what is not requested by then lapses. A Sunday, a declared
 * holiday or an off Saturday gives nothing.
 *
 * One row of sections (owner 2026-12-02): Available (the birthdays of a period, opening on the ones with compensation still
 * to place; "Every birthday" shows the paid leaves, off days, upcoming and lapsed ones too; HR chooses the date for an
 * employee here), Applied (every placement not approved: waiting for the Department Head or HR, rejected, withdrawn, with
 * who placed it), Redeemed (the days used, with who approved them and when, or the automatic paid birthday leave) and How it
 * works. Every list reads itself again every 30 s, so a placement made in the apps shows up without a reload. The year of
 * birth is never shown.
 */
export function BirthdaysPart({ nested }: { nested: string }) {
  const canOpen = useCanOpen();
  const today = useMemo(() => todayIst(), []);
  const [lu, setLu] = useLeaveUrl();
  const period = isPeriod(lu.bperiod) ? lu.bperiod : "today";
  const date = lu.bdate || today;
  const outcome = availableOutcome(lu.boutcome);
  const query = useCompensationBirthdays(
    {
      period,
      date,
      departmentId: idOf(lu.bdept),
      branchId: idOf(lu.bbranch),
      q: lu.bq.trim() || undefined,
      outcome: outcome || undefined,
    },
    { live: true },
  );
  const data = query.data;
  const rows = useMemo(() => data?.results ?? [], [data]);

  // the uses of the month (Applied: every one not approved; Redeemed: the approved ones), counted on their tabs
  const month = usesMonthOf(lu, today);
  const usesBase = {
    month: month.month,
    year: month.year,
    departmentId: idOf(lu.bdept),
    branchId: idOf(lu.bbranch),
    q: lu.bq.trim() || undefined,
    pageSize: PAGE_SIZE,
  };
  const appliedStatus = (lu.bustatus || "applied") as BirthdayCompListStatus;
  const applied = useBirthdayCompensationUses(
    { ...usesBase, status: appliedStatus, page: nested === "applied" ? pageOf(lu.bupage) : 1 },
    canOpen(subPath("leave", "birthdays", "", "applied")) || nested === "applied",
    true,
  );
  const redeemed = useBirthdayCompensationUses(
    { ...usesBase, status: "approved", page: nested === "redeemed" ? pageOf(lu.bupage) : 1 },
    canOpen(subPath("leave", "birthdays", "", "redeemed")) || nested === "redeemed",
    true,
  );

  const [opened, setOpened] = useState<{ row: BirthdayRow; mode: BirthdayCompMode } | null>(null);
  const master = data?.enabled.master ?? true;
  const claimsFrom = fromText(data?.enabled.claimsFrom);

  return (
    <div className="space-y-4" data-testid="birthdays-part">
      {data && master && !data.enabled.birthday && (
        <SwitchOffNotice testId="birthday-off" title="Birthday leave is switched off." setting="birthday-enabled">
          Nobody gets it right now: no paid birthday leave and no new birthday compensation. The birthdays below stay
          readable.
        </SwitchOffNotice>
      )}

      <NestedTabs
        base={subPath("leave", "birthdays")}
        value={nested}
        testId="birthday-nested"
        label="Sections of Birthdays"
        items={keepOpenNested(canOpen, "leave", "birthdays", [
          { value: "list", label: LEAVE_NESTED.birthdays[0].label, count: data ? rows.length : undefined },
          { value: "applied", label: LEAVE_NESTED.birthdays[1].label, count: applied.data?.total },
          { value: "redeemed", label: LEAVE_NESTED.birthdays[2].label, count: redeemed.data?.total },
          { value: "how", label: LEAVE_NESTED.birthdays[3].label },
        ])}
      >
        {nested === "list" && (
          <AvailableSection
            lu={lu}
            setLu={setLu}
            today={today}
            period={period}
            date={date}
            query={query}
            onOpen={(row, mode) => setOpened({ row, mode })}
          />
        )}
        {nested === "applied" && (
          <UsesSection view="applied" query={applied} lu={lu} setLu={setLu} today={today} month={month} />
        )}
        {nested === "redeemed" && (
          <UsesSection view="redeemed" query={redeemed} lu={lu} setLu={setLu} today={today} month={month} />
        )}
        {nested === "how" && <HowItWorks claimsFrom={claimsFrom} />}
      </NestedTabs>

      <BirthdayCompDialog row={opened?.row ?? null} mode={opened?.mode ?? "place"} onClose={() => setOpened(null)} />
    </div>
  );
}

// ── Available ─────────────────────────────────────────────────────────────────

function AvailableSection({
  lu,
  setLu,
  today,
  period,
  date,
  query,
  onOpen,
}: {
  lu: LeaveUrl;
  setLu: (patch: Partial<LeaveUrl>) => void;
  today: string;
  period: "today" | "week" | "month";
  date: string;
  query: ReturnType<typeof useCompensationBirthdays>;
  onOpen: (row: BirthdayRow, mode: BirthdayCompMode) => void;
}) {
  const data = query.data;
  const rows = useMemo(() => data?.results ?? [], [data]);
  const [page, setPage] = useState({ key: "", page: 1 });
  const viewKey = `${period}|${date}|${lu.bdept}|${lu.bbranch}|${lu.bq}|${lu.boutcome}|${rows.length}`;
  const current = page.key === viewKey ? page.page : 1;
  const shown = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  // placing Birthday Compensation for an employee needs Edit on Leave > Birthdays (the server refuses anybody else)
  const { reason: rightProblem } = usePlaceRight();
  const outcome = availableOutcome(lu.boutcome);

  // the figures: the server's count per outcome (before the outcome filter) when it sends it, else the rows on screen
  const byOutcome = useMemo(() => {
    const counted: Partial<Record<BirthdayOutcome, number>> = {};
    for (const r of rows) counted[outcomeOf(r)] = (counted[outcomeOf(r)] ?? 0) + 1;
    return { ...counted, ...(data?.summary?.byOutcome ?? {}) };
  }, [rows, data]);
  const n = (...outcomes: BirthdayOutcome[]) => outcomes.reduce((t, o) => t + (byOutcome[o] ?? 0), 0);
  const filtersOn = [lu.bdept, lu.bbranch, lu.bq, lu.boutcome].filter((v) => v !== "").length;
  // a tile shows only its outcome; pressed again, every birthday
  const outcomeFilter = (o: BirthdayOutcome) => setLu({ boutcome: outcomeParam(outcome === o ? "" : o) });

  const columns = useMemo<DataColumn<BirthdayRow>[]>(
    () => [
      {
        key: "employee",
        header: "Employee",
        cell: (r) => (
          <div data-testid={`birthday-row-${r.employeeCode}`} data-outcome={outcomeOf(r)}>
            <PersonCell name={r.employeeName} code={r.employeeCode} sub={r.department} size={28} />
          </div>
        ),
        text: (r) => `${r.employeeName} (${r.employeeCode})`,
        minWidth: 180,
        truncate: false,
      },
      {
        key: "birthday",
        header: "Birthday",
        cell: (r) => (
          <div className="leading-tight">
            <p className="font-semibold text-slate-900">{dateShort(r.birthday)}</p>
            <p className="text-[11px] text-slate-500">{r.weekday}</p>
          </div>
        ),
        minWidth: 110,
      },
      {
        key: "outcome",
        header: "What it gave",
        truncate: false,
        minWidth: 200,
        cell: (r) => {
          const o = outcomeOf(r);
          const meta = OUTCOME_META[o];
          const block = r.birthdayCompensation;
          return (
            <div className="flex max-w-xs flex-col items-start gap-0.5">
              <KitChip tone={meta.tone} testId={`birthday-outcome-${r.employeeCode}`}>
                {outcomeText(r)}
              </KitChip>
              {showsPlacement(block) && (
                <div className="space-y-0.5" data-testid={`birthday-placement-${r.employeeCode}`}>
                  <p className="text-[11px] font-semibold leading-snug text-slate-700">{placementSummary(block)}</p>
                  {block.uses.length > 0 && (
                    <ul className="space-y-0.5">
                      {block.uses.map((u) => (
                        <li
                          key={u.id}
                          className="flex flex-wrap items-center gap-1 text-[11px] text-slate-600"
                          data-testid={`birthday-use-${u.id}`}
                        >
                          <span className="font-medium">{placementWhenText(u)}</span>
                          <KitChip tone={placementTone(u)} className="px-1.5 py-0 text-[10px]">
                            {placementStatusText(u)}
                          </KitChip>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {r.reason && (
                <span
                  className="whitespace-normal text-[11px] leading-snug text-slate-500"
                  data-testid={`birthday-reason-${r.employeeCode}`}
                >
                  {r.reason}
                </span>
              )}
              {r.claim && (
                <Link
                  href={claimLink(r.claim.id, r.employeeId, r.claim.status)}
                  className="text-[11px] font-semibold text-indigo-700 underline-offset-2 hover:underline"
                  data-testid={`birthday-claim-${r.employeeCode}`}
                >
                  Open the claim
                </Link>
              )}
            </div>
          );
        },
      },
      {
        key: "attendance",
        header: "Attendance",
        truncate: false,
        hideOnPhone: true,
        cell: (r) => (
          <div className="flex flex-col items-start gap-0.5">
            {r.attendanceStatus ? (
              <StatusChip tone={ATTENDANCE_STATUS_TONE[r.attendanceStatus] ?? "neutral"}>
                {ATTENDANCE_TEXT[r.attendanceStatus] ?? r.attendanceStatus}
              </StatusChip>
            ) : (
              <span className="text-xs text-slate-500">Not computed yet</span>
            )}
            <span className="text-[11px] text-slate-500">
              {punchesText(r)}
              {r.shiftsEarned !== null ? ` · ${shiftsText(r.shiftsEarned)}` : ""}
            </span>
          </div>
        ),
      },
      {
        key: "actions",
        header: <span className="sr-only">Actions</span>,
        align: "right",
        truncate: false,
        cell: (r) =>
          canPlaceBirthday(r) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-11 sm:h-8"
              disabled={!!rightProblem}
              title={
                rightProblem ??
                `Choose date for employee: place the birthday compensation of ${r.employeeName} on a day of the birthday month and send it to the Department Head, then HR`
              }
              onClick={() => onOpen(r, "place")}
              data-testid={`birthday-place-button-${r.employeeCode}`}
            >
              Choose date for employee
            </Button>
          ) : showsPlacement(r.birthdayCompensation) && r.birthdayCompensation.uses.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-11 sm:h-8"
              title={`See where the birthday compensation of ${r.employeeName} was placed`}
              onClick={() => onOpen(r, "view")}
              data-view-safe=""
              data-testid={`birthday-view-button-${r.employeeCode}`}
            >
              See placements
            </Button>
          ) : null,
      },
    ],
    [rightProblem, onOpen],
  );

  const periodWord = period === "today" ? "today" : period === "week" ? "this week" : "this month";
  return (
    <>
      <PeriodBar
        period={period}
        date={date}
        today={today}
        onPeriod={(next) => setLu({ bperiod: next })}
        onDate={(next) => setLu({ bdate: next === today ? "" : next })}
        testId="birthday-period"
      />

      <StatRow columns={6} testId="birthday-kpis">
        <StatTile
          label="Birthdays"
          value={data?.count ?? 0}
          hint={data ? rangeLabel(data.from, data.to) : undefined}
          icon={Cake}
          tone="rose"
          loading={query.isLoading}
          testId="birthday-kpi-count"
        />
        <StatTile
          label="Paid birthday leave"
          value={n("paid_leave", "old_rule")}
          hint="absent or on leave"
          icon={Gift}
          tone="teal"
          loading={query.isLoading}
          onClick={() => outcomeFilter("paid_leave")}
          active={outcome === "paid_leave"}
          title="Show only the paid birthday leaves"
          testId="birthday-kpi-leave"
        />
        <StatTile
          label="To place"
          value={n("comp_to_place")}
          hint="worked, not placed yet"
          icon={Gift}
          tone="amber"
          emphasis
          loading={query.isLoading}
          onClick={() => outcomeFilter("comp_to_place")}
          active={outcome === "comp_to_place"}
          title="Show only the birthday compensation still to place"
          testId="birthday-kpi-to-place"
        />
        <StatTile
          label="Placed"
          value={n("comp_placed")}
          hint="waiting or approved"
          icon={CalendarCheck2}
          tone="indigo"
          loading={query.isLoading}
          onClick={() => outcomeFilter("comp_placed")}
          active={outcome === "comp_placed"}
          title="Show only the birthday compensation placed in full"
          testId="birthday-kpi-placed"
        />
        <StatTile
          label="Lapsed"
          value={n("comp_lapsed")}
          hint="not requested in time"
          icon={CalendarX2}
          tone="rose"
          loading={query.isLoading}
          onClick={() => outcomeFilter("comp_lapsed")}
          active={outcome === "comp_lapsed"}
          title="Show only the birthday compensation that lapsed"
          testId="birthday-kpi-lapsed"
        />
        <StatTile
          label="Upcoming"
          value={n("upcoming")}
          hint="not come yet"
          icon={CalendarClock}
          tone="slate"
          loading={query.isLoading}
          onClick={() => outcomeFilter("upcoming")}
          active={outcome === "upcoming"}
          title="Show only the birthdays still to come"
          testId="birthday-kpi-upcoming"
        />
      </StatRow>

      <SectionCard
        testId="birthday-list"
        icon={Cake}
        title="Available"
        description="Staff only. The birthdays worked with Birthday Compensation still to place (request it by the 8th of the next month; the days stay in the birthday month), and HR can choose the date for an employee. Choose Every birthday in What it gave to see the paid leaves, off days and the rest."
        bodyClassName="space-y-3"
        actions={
          data ? <span className="text-xs text-muted-foreground">{rangeLabel(data.from, data.to)}</span> : undefined
        }
      >
        <FilterBar label="Birthday filters" testId="birthday-filters" sticky={false}>
          <OrgFilters
            dept={lu.bdept}
            branch={lu.bbranch}
            onDept={(v) => setLu({ bdept: v })}
            onBranch={(v) => setLu({ bbranch: v })}
            testId="birthday"
          />
          <SelectFilter
            label="What it gave"
            value={outcome}
            onChange={(v) => setLu({ boutcome: outcomeParam(v) })}
            options={OUTCOME_OPTIONS}
            allLabel="Every birthday"
            testId="birthday-outcome"
          />
          <SearchFilter
            value={lu.bq}
            onChange={(v) => setLu({ bq: v })}
            placeholder="Name or code"
            label="Search the birthdays by name or code"
            testId="birthday-search"
          />
          <ClearFilters
            count={filtersOn}
            onClear={() => setLu({ bdept: "", bbranch: "", bq: "", boutcome: "" })}
            testId="birthday-clear"
          />
        </FilterBar>

        <DataTable
          columns={columns}
          rows={shown}
          rowKey={(r) => `${r.employeeId}-${r.birthday}`}
          loading={query.isLoading}
          error={
            query.isError && !data
              ? `Could not load the birthdays. ${errorMessage(query.error, "Check the connection and try again.")}`
              : null
          }
          onRetry={() => void query.refetch()}
          empty={{
            icon: SearchX,
            title:
              lu.bdept || lu.bbranch || lu.bq
                ? "No birthday matches these filters"
                : outcome === DEFAULT_OUTCOME
                  ? `No birthday compensation to place ${periodWord}`
                  : `No birthday ${periodWord}`,
            hint:
              outcome === DEFAULT_OUTCOME
                ? "Choose Every birthday in What it gave, or pick another day, week or month with the buttons above."
                : "Pick another day, week or month with the buttons above.",
          }}
          pagination={{
            page: current,
            pageSize: PAGE_SIZE,
            total: rows.length,
            onPageChange: (p) => setPage({ key: viewKey, page: p }),
          }}
          caption="Birthdays"
          testId="birthday-table"
        />
      </SectionCard>
    </>
  );
}

// ── Applied / Redeemed ────────────────────────────────────────────────────────

function UsesSection({
  view,
  query,
  lu,
  setLu,
  today,
  month,
}: {
  view: "applied" | "redeemed";
  query: ReturnType<typeof useBirthdayCompensationUses>;
  lu: LeaveUrl;
  setLu: (patch: Partial<LeaveUrl>) => void;
  today: string;
  month: { month: number; year: number };
}) {
  const applied = view === "applied";
  const leaveView = !applied && lu.bredeem === "leave";
  const { toast } = useToast();
  const withdraw = useWithdrawBirthdayCompensation();
  const once = useSingleFlight();
  const [detail, setDetail] = useState<BirthdayCompUse | null>(null);
  const [withdrawing, setWithdrawing] = useState<BirthdayCompUse | null>(null);
  const rows = useMemo(() => query.data?.items ?? [], [query.data]);
  const filter = (patch: Partial<LeaveUrl>) => setLu({ ...patch, bupage: "" });
  const filtersOn = [lu.bdept, lu.bbranch, lu.bq, applied ? lu.bustatus : ""].filter((v) => v !== "").length;
  const choice = { all: false as const, month: month.month, year: month.year };
  const monthLabel = monthChoiceLabel(choice);

  const confirmWithdraw = () =>
    once(async () => {
      if (!withdrawing) return;
      try {
        await withdraw.mutateAsync(withdrawing.id);
        toast({
          title: "Birthday compensation withdrawn",
          description: `${withdrawing.employeeName}: ${dayPartText(withdrawing)}. The day is free to choose again.`,
        });
      } catch (err) {
        toast({ title: "Could not withdraw it", description: errorMessage(err, "Try again."), variant: "destructive" });
      } finally {
        setWithdrawing(null);
      }
    });

  const columns = useMemo<DataColumn<BirthdayCompUse>[]>(() => {
    const employee: DataColumn<BirthdayCompUse> = {
      key: "employee",
      header: "Employee",
      cell: (u) => <PersonCell name={u.employeeName} code={u.employeeCode} sub={u.department} size={28} />,
      text: (u) => `${u.employeeName} (${u.employeeCode})`,
      minWidth: 180,
      truncate: false,
    };
    const day: DataColumn<BirthdayCompUse> = {
      key: "day",
      header: applied ? "Day asked for" : "Day used",
      cell: (u) => (
        <span className="font-semibold text-slate-900" data-testid={`bu-day-${u.id}`}>
          {dayPartText(u)}
        </span>
      ),
      text: (u) => dayPartText(u),
      minWidth: 170,
    };
    const birthday: DataColumn<BirthdayCompUse> = {
      key: "birthday",
      header: "Birthday",
      cell: (u) => dateShort(u.birthday),
      hideOnPhone: true,
    };
    const submitted: DataColumn<BirthdayCompUse> = {
      key: "submitted",
      header: "Submitted",
      truncate: false,
      minWidth: 150,
      hideOnPhone: !applied,
      cell: (u) => {
        const s = submittedOf(u);
        return (
          <div className="leading-tight" data-testid={`bu-submitted-${u.id}`}>
            <p className="font-medium text-slate-900">
              {s.who}
              {s.name ? `: ${s.name}` : ""}
            </p>
            {s.when && <p className="text-[11px] text-slate-500">{s.when}</p>}
          </div>
        );
      },
    };
    const status: DataColumn<BirthdayCompUse> = applied
      ? {
          key: "status",
          header: "Status",
          truncate: false,
          minWidth: 190,
          cell: (u) => {
            const s = statusViewOf(u);
            return (
              <div className="flex flex-col items-start gap-0.5">
                <KitChip tone={s.tone} title={u.statusLabel || undefined} testId={`bu-status-${u.id}`}>
                  {s.text}
                </KitChip>
                {s.line && (
                  <span
                    className="whitespace-normal text-[11px] leading-snug text-slate-500"
                    data-testid={`bu-line-${u.id}`}
                  >
                    {s.line}
                  </span>
                )}
                {s.key === "pending_hr" && (
                  <Link
                    href={requestsLink(u.id)}
                    className="text-[11px] font-semibold text-indigo-700 underline-offset-2 hover:underline"
                    data-testid={`bu-decide-${u.id}`}
                  >
                    Decide it in Requests
                  </Link>
                )}
              </div>
            );
          },
        }
      : {
          key: "approved",
          header: "Approved",
          truncate: false,
          minWidth: 220,
          cell: (u) => {
            const lines = approverLines(u);
            return (
              <div className="space-y-0.5 text-[11px] leading-snug text-slate-600" data-testid={`bu-approvers-${u.id}`}>
                {lines.length > 0 ? lines.map((l) => <p key={l}>{l}</p>) : <p>Approved</p>}
              </div>
            );
          },
        };
    const actions: DataColumn<BirthdayCompUse> = {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      truncate: false,
      cell: (u) => (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-11 sm:h-8"
            aria-label={`Details of the birthday compensation of ${u.employeeName}, ${dayPartText(u)}`}
            onClick={() => setDetail(u)}
            data-view-safe=""
            data-testid={`bu-view-${u.id}`}
          >
            Details
          </Button>
          {applied && u.canWithdraw && u.status === "pending" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-11 gap-1 sm:h-8"
              aria-label={`Withdraw the birthday compensation of ${u.employeeName}, ${dayPartText(u)}`}
              title="Withdraw: remove this day from the approval queue (HR placed it)"
              onClick={() => setWithdrawing(u)}
              data-testid={`bu-withdraw-${u.id}`}
            >
              <Undo2 size={13} aria-hidden />
              Withdraw
            </Button>
          )}
        </div>
      ),
    };
    return [employee, day, birthday, submitted, status, actions];
  }, [applied]);

  const detailComp = detail ? compDetailOf(detail) : null;

  return (
    <SectionCard
      testId={applied ? "bu-applied" : "bu-redeemed"}
      icon={applied ? ClipboardList : CalendarCheck2}
      title={applied ? "Applied" : "Redeemed"}
      description={
        applied
          ? "Every Birthday Compensation day placed (by the employee in the apps or by HR) and not approved yet: waiting for the Department Head or HR, rejected or withdrawn, with who placed it. It reads itself again every 30 seconds."
          : leaveView
            ? "Automatic paid birthday leave (absent or on leave on the birthday): paid on the day, with no request."
            : "The Birthday Compensation days approved by the Department Head and HR and paid in attendance, with who approved them and when."
      }
      bodyClassName="space-y-3"
    >
      <FilterBar label={applied ? "Applied filters" : "Redeemed filters"} testId={`bu-${view}-filters`} sticky={false}>
        {!applied && (
          <SelectFilter
            label="What"
            value={lu.bredeem}
            onChange={(v) => filter({ bredeem: v })}
            options={REDEEMED_OPTIONS}
            allLabel="Birthday compensation days used"
            testId="bu-redeem-what"
          />
        )}
        <MonthFilter
          value={choice}
          today={today}
          onChange={(m, y) => filter({ bumonth: m, buyear: y })}
          label={applied ? "Month of the day asked for" : "Month"}
          testId={`bu-${view}-month`}
        />
        {applied && (
          <SelectFilter
            label="Status"
            value={lu.bustatus}
            onChange={(v) => filter({ bustatus: v })}
            options={APPLIED_STATUS_OPTIONS}
            allLabel="Waiting or not approved"
            testId="bu-status"
          />
        )}
        <OrgFilters
          dept={lu.bdept}
          branch={lu.bbranch}
          onDept={(v) => filter({ bdept: v })}
          onBranch={(v) => filter({ bbranch: v })}
          testId={`bu-${view}`}
        />
        <SearchFilter
          value={lu.bq}
          onChange={(v) => filter({ bq: v })}
          placeholder="Name or code"
          label="Search by name or code"
          testId={`bu-${view}-search`}
        />
        <ClearFilters
          count={filtersOn}
          onClear={() => filter({ bdept: "", bbranch: "", bq: "", bustatus: "" })}
          testId={`bu-${view}-clear`}
        />
      </FilterBar>

      {leaveView ? (
        <PaidLeaveList lu={lu} month={month} monthLabel={monthLabel} />
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(u) => u.id}
          onRowClick={(u) => setDetail(u)}
          rowLabel={(u) => `Open the birthday compensation of ${u.employeeName}, ${dayPartText(u)}`}
          selectedKey={detail?.id ?? null}
          loading={query.isLoading}
          error={
            query.isError && !query.data
              ? `Could not load the birthday compensation. ${errorMessage(query.error, "Check the connection and try again.")}`
              : null
          }
          onRetry={() => void query.refetch()}
          empty={{
            icon: SearchX,
            title: applied
              ? `Nothing waiting or turned down for ${monthLabel}`
              : `No birthday compensation day used in ${monthLabel}`,
            hint: applied
              ? "A day placed in the apps or with Choose date for employee shows here until HR approves it."
              : "Approved days show here; change the month to look further back.",
          }}
          pagination={{
            page: pageOf(lu.bupage),
            pageSize: PAGE_SIZE,
            total: query.data?.total ?? 0,
            onPageChange: (p) => setLu({ bupage: p > 1 ? String(p) : "" }),
          }}
          caption={applied ? "Birthday compensation applied" : "Birthday compensation redeemed"}
          testId={applied ? "bu-applied-table" : "bu-redeemed-table"}
        />
      )}

      <DetailDrawer
        open={detail !== null}
        onOpenChange={(open) => !open && setDetail(null)}
        title={detail ? `Birthday compensation of ${detail.employeeName}` : "Birthday compensation"}
        subtitle={detail ? `${detail.employeeCode} · ${dayPartText(detail)}` : undefined}
        wide
        testId="bu-drawer"
      >
        {detail &&
          (detailComp ? (
            <CompensationDetailPanel detail={detailComp} testId="bu-drawer-detail" />
          ) : (
            <div className="space-y-1 text-sm text-slate-700" data-testid="bu-drawer-plain">
              <p>
                {statusViewOf(detail).text}
                {statusViewOf(detail).line ? ` · ${statusViewOf(detail).line}` : ""}
              </p>
              <p>
                Placed by {submittedOf(detail).who}
                {submittedOf(detail).name ? ` (${submittedOf(detail).name})` : ""}
              </p>
              {detail.reason && <p>“{detail.reason}”</p>}
            </div>
          ))}
      </DetailDrawer>

      <AlertDialog
        open={withdrawing !== null}
        onOpenChange={(isOpen) => !isOpen && !withdraw.isPending && setWithdrawing(null)}
      >
        <AlertDialogContent data-testid="bu-withdraw-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Withdraw this day?</AlertDialogTitle>
            <AlertDialogDescription>
              {withdrawing
                ? `${withdrawing.employeeName}, ${dayPartText(withdrawing)}. It leaves the approval queue and the day is free to choose again.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={withdraw.isPending}>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void confirmWithdraw();
              }}
              disabled={withdraw.isPending}
              data-testid="bu-withdraw-confirm"
            >
              Withdraw
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SectionCard>
  );
}

/** Redeemed → Automatic paid birthday leave: the month's birthdays paid as leave (absent or on leave), with no request. */
function PaidLeaveList({
  lu,
  month,
  monthLabel,
}: {
  lu: LeaveUrl;
  month: { month: number; year: number };
  monthLabel: string;
}) {
  const query = useCompensationBirthdays(
    {
      period: "month",
      date: firstOf(month),
      departmentId: idOf(lu.bdept),
      branchId: idOf(lu.bbranch),
      q: lu.bq.trim() || undefined,
      outcome: "paid_leave",
    },
    { live: true },
  );
  const rows = query.data?.results ?? [];
  const columns: DataColumn<BirthdayRow>[] = [
    {
      key: "employee",
      header: "Employee",
      cell: (r) => (
        <div data-testid={`bu-leave-${r.employeeCode}`}>
          <PersonCell name={r.employeeName} code={r.employeeCode} sub={r.department} size={28} />
        </div>
      ),
      text: (r) => `${r.employeeName} (${r.employeeCode})`,
      minWidth: 180,
      truncate: false,
    },
    { key: "birthday", header: "Birthday", cell: (r) => dateShort(r.birthday), minWidth: 110 },
    {
      key: "attendance",
      header: "Attendance",
      truncate: false,
      hideOnPhone: true,
      cell: (r) =>
        r.attendanceStatus ? (
          <StatusChip tone={ATTENDANCE_STATUS_TONE[r.attendanceStatus] ?? "neutral"}>
            {ATTENDANCE_TEXT[r.attendanceStatus] ?? r.attendanceStatus}
          </StatusChip>
        ) : (
          <span className="text-xs text-slate-500">Not computed yet</span>
        ),
    },
    {
      key: "paid",
      header: "Paid",
      truncate: false,
      cell: () => (
        <KitChip tone="teal" className="whitespace-normal">
          Paid automatically, no request
        </KitChip>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(r) => `${r.employeeId}-${r.birthday}`}
      loading={query.isLoading}
      error={
        query.isError && !query.data
          ? `Could not load the birthdays. ${errorMessage(query.error, "Check the connection and try again.")}`
          : null
      }
      onRetry={() => void query.refetch()}
      empty={{
        icon: SearchX,
        title: `No automatic paid birthday leave in ${monthLabel}`,
        hint: "A birthday on which the employee was absent or on leave is paid as birthday leave automatically.",
      }}
      caption="Automatic paid birthday leave"
      testId="bu-leave-table"
    />
  );
}

// ── How it works ──────────────────────────────────────────────────────────────

function HowItWorks({ claimsFrom }: { claimsFrom: string | null }) {
  return (
    <Notice accent="blue" testId="birthday-how">
      <p>
        <strong>A birthday is a normal working day.</strong> What it gives depends on that day&apos;s attendance, never
        on the birthday alone:
      </p>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          <strong>Absent</strong> (no punch) <strong>or on approved leave</strong> (casual leave included): an automatic
          paid birthday leave of 1 shift on the day. No leave or casual-leave balance is used.
        </li>
        <li>
          <strong>Worked</strong> (present, or even half a day): 1.00 day of birthday compensation to place on working
          days of the birthday month, as a full day or a first and a second half (the two halves can go on two different
          dates). A day can be chosen when it is still to come, or when it has passed and was marked Absent, On Leave or
          Half Day (then the missed half or a full day). The birthday itself, Sundays, holidays and off Saturdays cannot
          be chosen.
        </li>
        <li>
          The employee chooses the date in the mobile app or the Employee Web App, or HR chooses it here with{" "}
          <strong>Choose date for employee</strong>. Each choice goes to the Department Head, then HR; on HR&apos;s
          approval that day (or half) is paid like Casual Leave, without using any leave balance.
        </li>
        <li>
          The days placed always stay in the birthday month, and they must be{" "}
          <strong>requested by the 8th of the next month</strong>; what is not requested by then <strong>lapses</strong>{" "}
          from the 9th. New birthday credit claims are no longer possible; credit claims raised before stay readable and
          are decided as before.
        </li>
        <li>
          A Sunday, a declared holiday or an off Saturday gives no birthday benefit (working that day is ordinary Sunday
          / holiday work).
        </li>
      </ul>
      <p data-testid="birthday-how-tabs">
        <strong>Available</strong> lists the birthdays with compensation still to place, <strong>Applied</strong> every
        day placed and not approved yet (with who placed it and whose approval it waits for), and{" "}
        <strong>Redeemed</strong> the days approved and paid, with the automatic paid birthday leave.
      </p>
      <p>
        {claimsFrom ? (
          <>
            This applies to birthdays from <strong data-testid="birthday-claims-from">{claimsFrom}</strong>. Earlier
            birthdays keep the old rule (paid leave whatever the attendance) and are never changed.
          </>
        ) : (
          "Earlier birthdays keep the old rule (paid leave whatever the attendance) and are never changed."
        )}{" "}
        The year of birth is never shown here.
      </p>
    </Notice>
  );
}
