import { useMemo, useState } from "react";
import { Link } from "wouter";
import { CheckCircle2, Hourglass, ListOrdered, PiggyBank, Wallet } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import {
  useCompensationBalance,
  useCompensationBalanceList,
  useCompensationClaims,
  type BalanceListRow,
} from "@/lib/api-client/custom-hooks";
import {
  ClearFilters,
  DataTable,
  DetailDrawer,
  DrawerSection,
  FilterBar,
  PersonCell,
  SearchFilter,
  StatRow,
  StatTile,
  StatusChip,
  type DataColumn,
} from "@/pages/hr/outpass-visitors/kit";
import { dateShort, errorMessage, fmtShifts, shiftsText, sumShifts } from "../logic";
import { claimByLabel, expiredOnText, usableText } from "../expiry-text";
import { ErrorNotice } from "../ui";
import { KIND_LABEL, ledgerSourceText, signedShifts } from "./claims-logic";
import { OrgFilters } from "./LeaveFilters";
import { claimLink, creditLink, idOf, pageOf, useLeaveUrl, type LeaveUrl } from "./leave-url";
import { REDEEM_NOW } from "./leave-logic";
import { BALANCE_SOURCE, placementStageText } from "./place-comp-logic";
import { PlaceCompDialog, type PlaceCompTarget } from "./PlaceCompDialog";
import { RedeemDialog, type RedeemTarget } from "./RedeemDialog";

const PAGE_SIZE = 25;

const LINK = "font-semibold text-indigo-700 underline-offset-2 hover:underline";

type Person = { employeeId: number; employeeName: string; employeeCode: string };

/** What Use balance does, for its tooltip. */
const balanceUseTitle = (name: string) =>
  `Use balance: choose a day off for ${name} on the calendar and send it to the Department Head, then HR`;

/**
 * The compensation balance of every staff member: what they EARNED (approved claims: Sunday / holiday work, OT shift
 * credits, birthday credits, and the earlier Alternative-Day credits), what they USED (days off taken), what is WAITING
 * (asked to use and not decided yet) and what is AVAILABLE. Filtered by department, branch and name or code, a page at a
 * time. A row opens the employee's drawer: every entry behind the balance, with a link to the claim that made it. Use
 * balance opens the calendar (PlaceCompDialog): HR chooses the day off and it goes to the Department Head, then HR;
 * Redeem (HR, direct and audited) takes it at once.
 */
export function BalancePart({ paused, pausedReason }: { paused: boolean; pausedReason: string }) {
  const [lu, setLu] = useLeaveUrl();
  const query = useCompensationBalanceList({
    departmentId: idOf(lu.baldept),
    branchId: idOf(lu.balbranch),
    q: lu.balq.trim() || undefined,
    page: pageOf(lu.balpage),
    pageSize: PAGE_SIZE,
  });
  const [using, setUsing] = useState<PlaceCompTarget | null>(null);
  const [redeeming, setRedeeming] = useState<RedeemTarget | null>(null);
  const rows = useMemo(() => query.data?.items ?? [], [query.data]);
  const s = query.data?.summary;
  const tiles = {
    employees: s?.employees ?? rows.filter((r) => r.available > 0).length,
    earned: s?.earned ?? sumShifts(rows.map((r) => r.earned)),
    used: s?.used ?? sumShifts(rows.map((r) => r.used)),
    pending: s?.pending ?? sumShifts(rows.map((r) => r.pending)),
    available: s?.available ?? sumShifts(rows.map((r) => r.available)),
    // expired unused (2026-12-02): never part of Used; the server's total, else the rows when they are all on this page
    expired: s?.expired ?? ((query.data?.total ?? 0) <= rows.length ? sumShifts(rows.map((r) => r.expired)) : null),
  };
  const filter = (patch: Partial<LeaveUrl>) => setLu({ ...patch, balpage: "" });
  const filtersOn = [lu.baldept, lu.balbranch, lu.balq].filter((v) => v !== "").length;
  const drawerId = idOf(lu.balemp) ?? null;
  const drawerRow = rows.find((r) => r.employeeId === drawerId) ?? null;

  const startUse = (who: Person) =>
    setUsing({
      employeeId: who.employeeId,
      employeeName: who.employeeName,
      employeeCode: who.employeeCode,
      source: BALANCE_SOURCE,
    });
  const startRedeem = (who: Person, available: number) => setRedeeming({ ...who, balance: available });

  const columns = useMemo<DataColumn<BalanceListRow>[]>(
    () => [
      {
        key: "employee",
        header: "Employee",
        cell: (r) => <PersonCell name={r.employeeName} code={r.employeeCode} sub={r.department} size={28} />,
        text: (r) => `${r.employeeName} (${r.employeeCode})`,
        minWidth: 180,
        truncate: false,
      },
      { key: "earned", header: "Earned", cell: (r) => fmtShifts(r.earned), align: "right" },
      { key: "used", header: "Used", cell: (r) => fmtShifts(r.used), align: "right" },
      {
        key: "expired",
        header: "Expired",
        cell: (r) => (r.expired > 0 ? <span className="text-amber-700">{fmtShifts(r.expired)}</span> : "0"),
        align: "right",
        hideOnPhone: true,
      },
      {
        key: "pending",
        header: "Waiting",
        cell: (r) => (r.pending > 0 ? <span className="text-indigo-700">{fmtShifts(r.pending)}</span> : "0"),
        align: "right",
      },
      {
        key: "available",
        header: "Available",
        truncate: false,
        align: "right",
        cell: (r) => (
          <StatusChip tone={r.available > 0 ? "teal" : "slate"} testId={`balance-available-${r.employeeCode}`}>
            {shiftsText(r.available)}
          </StatusChip>
        ),
      },
      {
        key: "last",
        header: "Last activity",
        cell: (r) => (r.lastActivity ? dateShort(r.lastActivity.slice(0, 10)) : "—"),
        hideOnPhone: true,
      },
      {
        key: "actions",
        header: <span className="sr-only">Actions</span>,
        align: "right",
        truncate: false,
        cell: (r) => (
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-11 sm:h-8"
              disabled={paused || r.available <= 0}
              aria-label={`Use the balance of ${r.employeeName}`}
              title={
                paused ? pausedReason : r.available <= 0 ? "Nothing available to use" : balanceUseTitle(r.employeeName)
              }
              onClick={() =>
                setUsing({
                  employeeId: r.employeeId,
                  employeeName: r.employeeName,
                  employeeCode: r.employeeCode,
                  source: BALANCE_SOURCE,
                })
              }
              data-testid={`balance-use-${r.employeeCode}`}
            >
              Use balance
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-11 sm:h-8"
              disabled={paused || r.available <= 0}
              aria-label={`Redeem now the balance of ${r.employeeName} (HR, without the Department Head)`}
              title={
                paused
                  ? pausedReason
                  : r.available <= 0
                    ? "Nothing to redeem"
                    : `${REDEEM_NOW}: create a day off for ${r.employeeName} from the balance at once, with no Department Head approval`
              }
              onClick={() =>
                setRedeeming({
                  employeeId: r.employeeId,
                  employeeName: r.employeeName,
                  employeeCode: r.employeeCode,
                  balance: r.available,
                })
              }
              data-testid={`balance-redeem-${r.employeeCode}`}
            >
              {REDEEM_NOW}
            </Button>
          </div>
        ),
      },
    ],
    [paused, pausedReason],
  );

  return (
    <div className="space-y-4" data-testid="balance-part">
      <SectionCard
        testId="balance-card"
        icon={Wallet}
        title="Compensation balance"
        description="Shifts earned from approved claims and earlier credits, the days off already taken (Used), what expired unused at the end of its claim window (Expired, never counted as used), what is waiting for approval, and what is left to use."
        bodyClassName="space-y-3"
      >
        <FilterBar label="Balance filters" testId="balance-filters" sticky={false}>
          <OrgFilters
            dept={lu.baldept}
            branch={lu.balbranch}
            onDept={(v) => filter({ baldept: v })}
            onBranch={(v) => filter({ balbranch: v })}
            testId="balance"
          />
          <SearchFilter
            value={lu.balq}
            onChange={(v) => filter({ balq: v })}
            placeholder="Name or code"
            label="Search the balances by name or code"
            testId="balance-search"
          />
          <ClearFilters
            count={filtersOn}
            onClear={() => filter({ baldept: "", balbranch: "", balq: "" })}
            testId="balance-clear"
          />
        </FilterBar>

        <StatRow columns={tiles.expired === null ? 5 : 6} testId="balance-kpis">
          <StatTile
            label="With a balance"
            value={tiles.employees}
            hint="employees"
            icon={PiggyBank}
            tone="indigo"
            loading={query.isLoading}
            testId="balance-kpi-people"
          />
          <StatTile
            label="Earned"
            value={fmtShifts(tiles.earned)}
            hint="shifts"
            icon={ListOrdered}
            loading={query.isLoading}
            testId="balance-kpi-earned"
          />
          <StatTile
            label="Used"
            value={fmtShifts(tiles.used)}
            hint="shifts"
            icon={CheckCircle2}
            tone="slate"
            loading={query.isLoading}
            testId="balance-kpi-used"
          />
          {tiles.expired !== null && (
            <StatTile
              label="Expired"
              value={fmtShifts(tiles.expired)}
              hint="not used in time"
              icon={Hourglass}
              tone="rose"
              loading={query.isLoading}
              testId="balance-kpi-expired"
            />
          )}
          <StatTile
            label="Waiting for approval"
            value={fmtShifts(tiles.pending)}
            hint="shifts"
            icon={Hourglass}
            tone="amber"
            loading={query.isLoading}
            testId="balance-kpi-pending"
          />
          <StatTile
            label="Available"
            value={fmtShifts(tiles.available)}
            hint="shifts"
            icon={Wallet}
            tone="teal"
            loading={query.isLoading}
            testId="balance-kpi-total"
          />
        </StatRow>

        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(r) => r.employeeId}
          onRowClick={(r) => setLu({ balemp: String(r.employeeId) })}
          rowLabel={(r) => `Open the balance of ${r.employeeName}`}
          selectedKey={drawerId}
          loading={query.isLoading}
          error={
            query.isError && !query.data
              ? `Could not load the balances. ${errorMessage(query.error, "Check the connection and try again.")}`
              : null
          }
          onRetry={() => void query.refetch()}
          empty={{
            icon: Wallet,
            title: filtersOn > 0 ? "Nobody matches the filters" : "Nobody has a balance yet",
            hint:
              filtersOn > 0
                ? "Try a different name, code, department or branch."
                : "Shifts are added here when the Department Head approves a claim (Sunday / holiday work, OT shift credit, birthday credit).",
          }}
          pagination={{
            page: pageOf(lu.balpage),
            pageSize: PAGE_SIZE,
            total: query.data?.total ?? 0,
            onPageChange: (p) => setLu({ balpage: p > 1 ? String(p) : "" }),
          }}
          caption="Compensation balances"
          testId="balance-table"
        />
      </SectionCard>

      <BalanceDrawer
        employeeId={drawerId}
        row={drawerRow}
        onClose={() => setLu({ balemp: "" })}
        paused={paused}
        pausedReason={pausedReason}
        onUse={startUse}
        onRedeem={startRedeem}
      />
      <PlaceCompDialog target={using} onClose={() => setUsing(null)} />
      <RedeemDialog target={redeeming} onOpenChange={(open) => !open && setRedeeming(null)} />
    </div>
  );
}

/** One employee's balance: the four figures, the requests still waiting, and every entry behind it (newest first). */
function BalanceDrawer({
  employeeId,
  row,
  onClose,
  paused,
  pausedReason,
  onUse,
  onRedeem,
}: {
  employeeId: number | null;
  row: BalanceListRow | null;
  onClose: () => void;
  paused: boolean;
  pausedReason: string;
  onUse: (who: Person) => void;
  onRedeem: (who: Person, available: number) => void;
}) {
  const detail = useCompensationBalance(employeeId);
  const waiting = useCompensationClaims(
    { employeeId: employeeId ?? undefined, kind: "use_balance", status: "pending", anyMonth: true, pageSize: 50 },
    { enabled: employeeId !== null },
  );
  const d = detail.data;
  const entries = d?.entries ?? [];
  const counted = entries.filter((e) => e.counted);
  const isExpired = (e: { source: string; expired?: boolean }) => e.expired === true || e.source === "expired";
  const figures = {
    earned: d?.earned ?? row?.earned ?? sumShifts(counted.filter((e) => e.type === "credit").map((e) => e.shifts)),
    used:
      d?.used ??
      row?.used ??
      sumShifts(counted.filter((e) => e.type === "debit" && !isExpired(e)).map((e) => e.shifts)),
    // expired unused (2026-12-02): apart from Used
    expired:
      d?.expired ??
      row?.expired ??
      sumShifts(counted.filter((e) => e.type === "debit" && isExpired(e)).map((e) => e.shifts)),
    pending: d?.pending ?? row?.pending ?? 0,
    available: d?.available ?? row?.available ?? d?.balance ?? 0,
  };
  const who: Person | null =
    d || row
      ? {
          employeeId: (d?.employeeId ?? row?.employeeId) as number,
          employeeName: d?.employeeName ?? row?.employeeName ?? "",
          employeeCode: d?.employeeCode ?? row?.employeeCode ?? "",
        }
      : null;
  const requests = waiting.data?.items ?? [];

  return (
    <DetailDrawer
      open={employeeId !== null}
      onOpenChange={(open) => !open && onClose()}
      title={who ? `Balance of ${who.employeeName}` : "Balance"}
      subtitle={who ? `${who.employeeCode} · ${shiftsText(figures.available)} available` : undefined}
      wide
      testId="ledger-dialog"
      footer={
        who && (
          <>
            <Button
              type="button"
              variant="outline"
              className="h-11 sm:h-9"
              disabled={paused || figures.available <= 0}
              title={paused ? pausedReason : balanceUseTitle(who.employeeName)}
              onClick={() => onUse(who)}
              data-testid="ledger-use"
            >
              Use balance
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-11 sm:h-9"
              disabled={paused || figures.available <= 0}
              title={
                paused
                  ? pausedReason
                  : `${REDEEM_NOW}: create a day off for ${who.employeeName} from the balance at once, with no Department Head approval`
              }
              onClick={() => onRedeem(who, figures.available)}
              data-testid="ledger-redeem"
            >
              {REDEEM_NOW}
            </Button>
          </>
        )
      }
    >
      {detail.isLoading ? (
        <p className="text-sm text-slate-500" role="status">
          Loading the entries…
        </p>
      ) : detail.isError ? (
        <ErrorNotice testId="ledger-error">
          {errorMessage(detail.error, "The entries could not be loaded.")}{" "}
          <button type="button" className="font-semibold underline" onClick={() => void detail.refetch()}>
            Retry
          </button>
        </ErrorNotice>
      ) : (
        <>
          <StatRow columns={5} testId="ledger-figures">
            <StatTile label="Earned" value={fmtShifts(figures.earned)} testId="ledger-earned" />
            <StatTile label="Used" value={fmtShifts(figures.used)} tone="slate" testId="ledger-used" />
            <StatTile label="Expired" value={fmtShifts(figures.expired)} tone="rose" testId="ledger-expired-total" />
            <StatTile label="Waiting" value={fmtShifts(figures.pending)} tone="amber" testId="ledger-pending" />
            <StatTile label="Available" value={fmtShifts(figures.available)} tone="teal" testId="ledger-available" />
          </StatRow>

          {(d?.credits?.length ?? 0) > 0 && (
            <DrawerSection title="Credits and their claim windows" testId="ledger-credits">
              {(d?.usableNow != null || (d?.expiring?.length ?? 0) > 0) && (
                <p className="mb-2 text-xs text-slate-600" data-testid="ledger-usable-now">
                  {d?.usableNow != null && (
                    <>
                      <strong>{shiftsText(d.usableNow)}</strong> can be used today.
                    </>
                  )}
                  {(d?.expiring ?? []).slice(0, 3).map((x) => (
                    <span key={x.expiresOn} className="ml-1 font-semibold text-amber-700">
                      {shiftsText(x.shifts)}{" "}
                      {claimByLabel({ expiresOn: x.expiresOn, expiryLabel: x.label })
                        ?.replace(/^Claim by/, "to claim by")
                        .replace(/^Use by/, "to use by")}
                      .
                    </span>
                  ))}
                </p>
              )}
              <div className="overflow-x-auto rounded-xl border border-slate-100">
                <table className="w-full min-w-[520px] text-sm" data-testid="ledger-credits-table">
                  <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Credit</th>
                      <th className="px-3 py-2">Window</th>
                      <th className="px-3 py-2 text-right">Left</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(d?.credits ?? []).map((c) => {
                      const gone = c.left <= 0 && c.expired > 0;
                      return (
                        <tr
                          key={c.key}
                          className={gone ? "opacity-60" : undefined}
                          data-testid={`ledger-credit-${c.key}`}
                        >
                          <td className="px-3 py-2">
                            <p className="text-slate-800">{c.label}</p>
                            <p className="text-[11px] text-slate-500">
                              {shiftsText(c.shifts)}
                              {c.used > 0 ? ` · ${fmtShifts(c.used)} used` : ""}
                              {c.reserved > 0 ? ` · ${fmtShifts(c.reserved)} waiting` : ""}
                              {c.expired > 0 ? ` · ${fmtShifts(c.expired)} expired` : ""}
                            </p>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-600">
                            {c.expiresOn ? (
                              gone ? (
                                expiredOnText(c.expiresOn)
                              ) : (
                                <>
                                  <p>Claim by {dateShort(c.claimBy ?? c.expiresOn)}</p>
                                  {usableText(c) && <p className="text-[11px] text-slate-500">{usableText(c)}</p>}
                                </>
                              )
                            ) : (
                              "Never expires"
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <StatusChip tone={c.free > 0 ? "teal" : "slate"}>{fmtShifts(c.free)}</StatusChip>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </DrawerSection>
          )}

          {requests.length > 0 && (
            <DrawerSection title="Waiting for the Department Head" testId="ledger-waiting">
              <ul className="space-y-1.5 text-sm">
                {requests.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {shiftsText(c.shifts)} on {dateShort(c.workDate)}
                      {placementStageText(c) ? ` · ${placementStageText(c)}` : c.hodName ? ` · HOD: ${c.hodName}` : ""}
                    </span>
                    <Link href={claimLink(c.id, c.employeeId)} className={LINK} data-testid={`ledger-waiting-${c.id}`}>
                      Open the request
                    </Link>
                  </li>
                ))}
              </ul>
            </DrawerSection>
          )}

          <DrawerSection
            title="Entries"
            testId="ledger-entries"
            actions={
              who ? (
                <Link href={creditLink(who.employeeId)} className={`${LINK} text-xs`} data-testid="ledger-credits-link">
                  Open in Credits
                </Link>
              ) : undefined
            }
          >
            {entries.length === 0 ? (
              <p className="text-sm text-slate-500" data-testid="ledger-empty">
                No entries yet.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-100">
                <table className="w-full min-w-[520px] text-sm" data-testid="ledger-table">
                  <thead className="bg-slate-50 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">What</th>
                      <th className="px-3 py-2 text-right">Shifts</th>
                      <th className="px-3 py-2">Claim</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {entries.map((e, i) => (
                      <tr
                        key={e.id ?? `legacy-${e.legacyCreditId ?? i}`}
                        className={e.counted ? undefined : "opacity-60"}
                        data-testid={e.expired || e.source === "expired" ? `ledger-expired-${e.id ?? i}` : undefined}
                      >
                        <td className="whitespace-nowrap px-3 py-2">{dateShort(e.date)}</td>
                        <td className="px-3 py-2">
                          <p className="text-slate-800">{ledgerSourceText(e)}</p>
                          {e.note && <p className="text-[11px] text-slate-500">{e.note}</p>}
                          {!e.counted && (
                            <p className="text-[11px] text-slate-500">Shown for the record: not taken off twice.</p>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <StatusChip tone={e.type === "credit" ? "teal" : "slate"}>{signedShifts(e)}</StatusChip>
                        </td>
                        <td className="px-3 py-2">
                          {e.claim && who ? (
                            <Link
                              href={claimLink(e.claim.id, who.employeeId, e.claim.status)}
                              className={LINK}
                              data-testid={`ledger-claim-${e.claim.id}`}
                            >
                              {KIND_LABEL[e.claim.kind as keyof typeof KIND_LABEL] ?? "Claim"} #{e.claim.id}
                            </Link>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </DrawerSection>
        </>
      )}
    </DetailDrawer>
  );
}
