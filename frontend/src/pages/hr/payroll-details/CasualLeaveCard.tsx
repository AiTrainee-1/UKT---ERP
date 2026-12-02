import { Palmtree } from "lucide-react";
import { Chip } from "@/components/payroll/kit/parts";
import { dayMonth } from "@/components/payroll/kit/format";
import type { PayrollCasualLeave } from "@/lib/api-client/custom-hooks";
import { trimNumber } from "./logic";

const dayWord = (n: number): string => `${trimNumber(n)} ${n === 1 ? "day" : "days"}`;

/**
 * Staff (owner 2026-12-02): a small card beside the employee's name: may they take Casual Leave (the Settings -> Casual
 * Leave policy's service rule), did they take any in the payroll's month and on which dates (waiting ones say so).
 */
export function CasualLeaveCard({ cl, monthName }: { cl: PayrollCasualLeave; monthName: string }) {
  const approved = cl.days.filter((d) => d.status === "approved");
  return (
    <section
      className="w-full shrink-0 md:w-72 rounded-xl border border-sky-100 bg-sky-50/70 px-3.5 py-3 text-xs text-sky-950"
      aria-label="Casual Leave"
      data-testid="pd-cl-card"
      data-eligible={cl.eligible ? "true" : "false"}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-bold text-slate-800">
          <Palmtree size={13} className="text-sky-600" /> Casual Leave
        </p>
        <span data-testid="pd-cl-eligibility">
          <Chip tone={cl.eligible ? "success" : "neutral"} className="font-bold">
            {cl.eligible ? "Eligible" : "Not eligible"}
          </Chip>
        </span>
      </div>
      {!cl.eligible && cl.reason && (
        <p className="mt-1 leading-snug text-slate-600" data-testid="pd-cl-reason">
          {cl.reason}
        </p>
      )}

      <p className="mt-2 font-semibold text-slate-800" data-testid="pd-cl-used">
        {approved.length > 0 ? `Used in ${monthName}: ${dayWord(cl.usedDays)}` : `Not used in ${monthName}`}
      </p>
      {cl.days.length > 0 && (
        <ul className="mt-1 space-y-0.5" data-testid="pd-cl-dates">
          {cl.days.map((d) => (
            <li key={`${d.date}-${d.portion}`} className="flex items-baseline justify-between gap-2">
              <span className="font-medium tabular-nums text-slate-800">{dayMonth(d.date)}</span>
              <span className="text-right text-slate-600">
                {d.portionLabel}
                {d.birthday ? " · birthday" : ""}
                {d.status === "pending" && <span className="font-semibold text-amber-700"> · waiting</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {cl.eligible && cl.remaining !== null && (
        <p className="mt-1.5 text-slate-500" data-testid="pd-cl-left">
          {cl.remaining > 0 ? `${dayWord(cl.remaining)} left to take` : "No days left to take"}
        </p>
      )}
    </section>
  );
}
