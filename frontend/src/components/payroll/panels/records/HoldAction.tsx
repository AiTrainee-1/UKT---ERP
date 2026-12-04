import { Loader2, PauseCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { PayrollRunItem } from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { displayName } from "./records-logic";

/**
 * "Hold salary" on one payroll row (Staff Payroll's This Month, owner 2026-12-03): a ghost icon button with the shared
 * Radix hover label, like the row actions of All Employees. Only drawn when the page passes `onHold`.
 */
export function HoldAction({
  run,
  busy = false,
  onHold,
  size = "sm",
}: {
  run: PayrollRunItem;
  busy?: boolean;
  onHold: (run: PayrollRunItem) => void;
  /** "sm" in the table row, "md" on a card (the card's buttons are a little taller). */
  size?: "sm" | "md";
}) {
  return (
    <TooltipProvider delayDuration={120} skipDelayDuration={60}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className={cn(
                "rounded-lg text-slate-600 transition-colors hover:bg-amber-50 hover:text-amber-700 focus-visible:ring-2 focus-visible:ring-amber-300",
                size === "md" ? "h-8 w-8" : "h-7 w-7",
              )}
              disabled={busy}
              aria-busy={busy || undefined}
              aria-label={`Hold ${displayName(run)}'s salary`}
              onClick={(e) => {
                e.stopPropagation();
                onHold(run);
              }}
              data-testid={`payroll-record-hold-${run.id}`}
            >
              {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <PauseCircle size={15} />}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          sideOffset={6}
          collisionPadding={8}
          className="rounded-md border-0 bg-amber-600 px-2.5 py-1 text-[11px] font-bold text-white shadow-lg"
        >
          Hold salary
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
