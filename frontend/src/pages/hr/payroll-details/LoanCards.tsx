import { HandCoins, Landmark, LifeBuoy } from "lucide-react";
import { Chip } from "@/components/payroll/kit/parts";
import { inr } from "@/components/payroll/kit/format";
import type { PayrollDetails, PayrollLoanCard, PayrollLoanState } from "@/lib/api-client/custom-hooks";
import type { Tone } from "@/lib/statusTones";
import { DetailRow, DetailTile } from "./DetailTile";

/** Whether this salary took the month's amount (owner 2026-12-02: "where is the deducted or pending status?"). */
const STATUS: Record<PayrollLoanState, { label: string; tone: Tone }> = {
  deducted: { label: "Deducted", tone: "success" },
  partly: { label: "Partly deducted", tone: "warning" },
  not_deducted: { label: "Pending", tone: "warning" },
  nothing_due: { label: "Nothing due", tone: "neutral" },
  paid_otherwise: { label: "Paid outside salary", tone: "info" },
};

const LOOK = {
  general: { icon: HandCoins, theme: "amber", testId: "pd-loan-salary-advance" },
  term: { icon: Landmark, theme: "indigo", testId: "pd-loan-term-loan" },
  // the Emergency Term Loan (2026-12-05): its own card and its own deduction line, never folded into the Term Loan
  emergency: { icon: LifeBuoy, theme: "red", testId: "pd-loan-emergency" },
} as const;

/** The employee's Salary Advance, Term Loan and Emergency Term Loan cards that concern the payroll's month, in that order
 *  (none: empty). */
export function loanCardsOf(details: Pick<PayrollDetails, "loans" | "emergencyLoan">): PayrollLoanCard[] {
  return [details.loans?.salaryAdvance, details.loans?.termLoan, details.emergencyLoan].filter(
    (c): c is PayrollLoanCard => !!c,
  );
}

/**
 * Staff (owner 2026-12-02): a Salary Advance or Term Loan as a plain amount tile in the dashboard row ("just show the card
 * with the amount"): the amount taken, then its status (Deducted / Pending ...), this month's amount and what this salary
 * deducted.
 */
export function LoanTile({ card, className }: { card: PayrollLoanCard; className?: string }) {
  const look = LOOK[card.type] ?? LOOK.general;
  const status = STATUS[card.state] ?? STATUS.nothing_due;
  const method = card.advances.map((a) => a.otherMethod).find(Boolean);
  return (
    <DetailTile
      label={card.label}
      value={inr(card.amount)}
      rows={
        <>
          <DetailRow
            label="Status"
            value={
              <span data-testid={`${look.testId}-status`}>
                <Chip tone={status.tone} className="font-bold">
                  {card.state === "paid_otherwise" && method ? `Paid by ${method}` : status.label}
                </Chip>
              </span>
            }
          />
          <DetailRow
            label="This month"
            value={card.monthDue > 0 ? inr(card.monthDue) : "Nothing due"}
            testId={`${look.testId}-due`}
          />
          {card.monthDue > 0 && (
            <DetailRow label="Deducted" value={inr(card.deducted)} testId={`${look.testId}-deducted`} />
          )}
        </>
      }
      icon={look.icon}
      theme={look.theme}
      className={className}
      testId={look.testId}
    />
  );
}
