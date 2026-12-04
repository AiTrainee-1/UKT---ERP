import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { customFetch } from "@/lib/api-client/custom-fetch";
import {
  getListPayrollRunsQueryKey,
  useListProductionPayroll,
  usePayrollMonthActions,
  usePayrollMonthStatus,
  useProductionPeriodWorkflow,
  type PayrollDetails,
  type PayrollKind,
  type PayrollRunItem,
} from "@/lib/api-client/custom-hooks";

export type DetailsWorkflow = {
  /** A staff payroll: the only kind with Hold / Unhold and a month lock. */
  applies: boolean;
  /** A production payroll (2026-11-16): its pay period's lock, New Joiners and payment status (no Hold). */
  production?: boolean;
  onHold: boolean;
  /** A new joiner not added to the payroll yet (added on Payroll > New Joiners). */
  parked: boolean;
  releasedFrom: "hold" | "new_joiner" | null;
  paidAt: string | null;
  /** Payroll Done was pressed for this payroll's month: nothing on it can change. */
  locked: boolean;
  canHold: boolean;
  /** The month's status says this login may not mark payrolls Cleared (false); undefined = allowed (an older server). */
  markCleared: boolean | undefined;
  /** Why Hold / Unhold cannot be pressed now ("" = it can). */
  holdBlocked: string;
  busy: boolean;
  toggleHold: () => Promise<void>;
};

/**
 * Hold / Unhold of one STAFF payroll on its details page (owner 2026-11-10). The details endpoint is unchanged: the
 * payroll's own row (GET /api/payroll?employeeId=&month=&year= lists it, held or not) says whether it is on hold, and
 * the month's status whether the month is finalized and whether this login may change holds.
 */
export function useDetailsWorkflow(details: PayrollDetails, kind: PayrollKind): DetailsWorkflow {
  const { toast } = useToast();
  const applies = kind === "staff" && details.kind === "staff";
  const { month, year } = details.context;
  // production: the pay period's workflow (Payroll Done lock, can-clear) and the payroll's own row (New Joiners, Paid)
  const ctx = details.context;
  const production = kind === "production" && details.kind === "production";
  const prodPeriod =
    production && ctx.cycle && ctx.periodStart && ctx.periodEnd
      ? { periodStart: ctx.periodStart, periodEnd: ctx.periodEnd }
      : null;
  const prodStatus = useProductionPeriodWorkflow(ctx.cycle ?? "weekly", prodPeriod);
  const prodRows = useListProductionPayroll(
    { employeeId: details.employee.id, periodStart: ctx.periodStart ?? "", periodEnd: ctx.periodEnd ?? "" },
    { enabled: !!prodPeriod },
  );
  const params = { employeeId: details.employee.id, month, year };
  const status = usePayrollMonthStatus(month, year, applies);
  const own = useQuery<PayrollRunItem[]>({
    queryKey: getListPayrollRunsQueryKey(params),
    queryFn: () =>
      customFetch<PayrollRunItem[]>(`/api/payroll?employeeId=${params.employeeId}&month=${month}&year=${year}`),
    enabled: applies,
  });
  const { hold } = usePayrollMonthActions();
  const row = own.data?.find((r) => r.id === details.payrollId);
  const locked = !!status.data?.locked;
  const canHold = !!status.data?.can.hold;
  const onHold = !!row?.onHold;
  const name = details.employee.name || "Employee";

  let holdBlocked = "";
  if (!row || !status.data) holdBlocked = "Loading...";
  else if (locked) holdBlocked = `${status.data.label} is finalized (Payroll Done): holds can no longer be changed`;
  else if (status.data.frozen)
    holdBlocked = `${status.data.label} is confirmed: press Undo confirm on This Month before changing a hold`;
  else if (!canHold) holdBlocked = "Your login cannot change holds (it needs payroll edit rights)";

  const payrollId = details.payrollId;
  const toggleHold = useCallback(async () => {
    try {
      await hold.mutateAsync({ id: payrollId, hold: !onHold });
      toast({
        title: onHold ? `${name}'s salary is no longer on hold` : `${name}'s salary is on hold`,
        description: onHold
          ? "Back on This Month and in the bank file, from this month on."
          : "Held until you press Unhold: off This Month, the statement and the bank file from this month on. Listed on the Hold page.",
      });
    } catch (err) {
      toast({
        title: onHold ? "Could not unhold the salary" : "Could not hold the salary",
        description: err instanceof Error ? err.message.replace(/^HTTP \d+[^:]*:\s*/, "") : undefined,
        variant: "destructive",
      });
    }
  }, [hold, payrollId, onHold, name, toast]);

  if (production) {
    const own = prodRows.data?.find((r) => r.id === details.payrollId);
    const wf = prodStatus.data;
    return {
      applies: false,
      production: true,
      onHold: false,
      parked: !!own?.newJoinerParked,
      releasedFrom: null,
      paidAt: own?.paymentStatus === "paid" ? (wf?.paidOn ?? own.paymentPaidAt ?? null) : null,
      locked: !!wf?.locked,
      canHold: false,
      markCleared: wf?.can.markCleared,
      holdBlocked: "",
      busy: false,
      toggleHold: async () => {},
    };
  }

  return {
    applies,
    onHold,
    parked: !!row?.newJoinerParked,
    releasedFrom: row?.releasedFrom ?? null,
    paidAt: row?.paymentStatus === "paid" ? (row.paymentPaidAt ?? null) : null,
    locked,
    canHold,
    markCleared: status.data?.can.markCleared,
    holdBlocked,
    busy: hold.isPending,
    toggleHold,
  };
}
