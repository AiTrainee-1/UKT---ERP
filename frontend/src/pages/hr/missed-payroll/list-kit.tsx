import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { MissedRow } from "@/lib/api-client/custom-hooks/missed-payroll";
import { cn } from "@/lib/utils";
import { listSelection, type Selection } from "../salary-slip-center/logic";
import { STAGE_LABEL, stageOf } from "./logic";

// The parts both lists share (owner 2026-12-03, cumulative stage tabs): the tick box of a row (off, with the reason on
// hover, for a row that moved on, is paid or has nothing to do here), "View in <stage>" for a row that moved on, the
// row's tone (waiting rows stand out, moved-on ones are muted, the focused one glows), and the focus highlight.

const INDETERMINATE_CLASS =
  "data-[state=indeterminate]:bg-primary/60 data-[state=indeterminate]:text-primary-foreground";

/** "Tick all": only the rows that can be ticked in this tab. */
export function HeaderTick({
  rows,
  selection,
  onToggleAll,
  testId,
}: {
  rows: readonly MissedRow[];
  selection: Selection;
  onToggleAll: () => void;
  testId: string;
}) {
  const state = listSelection(selection, rows);
  return (
    <Checkbox
      checked={state === "all" ? true : state === "some" ? "indeterminate" : false}
      onCheckedChange={onToggleAll}
      disabled={rows.length === 0}
      aria-label={
        state === "all"
          ? `Untick all ${rows.length} people waiting in this list`
          : `Tick all ${rows.length} people waiting in this list`
      }
      className={INDETERMINATE_CLASS}
      data-testid={testId}
    />
  );
}

/** A row's tick box: off (with why, on hover) when the row cannot be processed in this tab. */
export function RowTick({
  row,
  block,
  selection,
  onToggle,
  testId,
}: {
  row: MissedRow;
  /** Why it cannot be ticked here (null = it can). */
  block: string | null;
  selection: Selection;
  onToggle: (row: MissedRow) => void;
  testId: string;
}) {
  if (block) {
    return (
      <span title={block} className="inline-flex" data-testid={`${testId}-off`}>
        <Checkbox checked={false} disabled aria-label={`${row.name}: ${block}`} data-testid={testId} />
      </span>
    );
  }
  return (
    <Checkbox
      checked={selection.has(row.id)}
      onCheckedChange={() => onToggle(row)}
      aria-label={`Tick ${row.name}`}
      data-testid={testId}
    />
  );
}

/** "View in Confirmed": a row that moved on, opened in its current tab. */
export function ViewInButton({
  row,
  onViewIn,
  testId,
}: {
  row: MissedRow;
  onViewIn: (row: MissedRow) => void;
  testId: string;
}) {
  const where = STAGE_LABEL[stageOf(row)];
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 gap-1 whitespace-nowrap rounded-lg border-indigo-200 bg-white px-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"
      onClick={(e) => {
        e.stopPropagation();
        onViewIn(row);
      }}
      aria-label={`View ${row.name} in ${where}`}
      data-testid={testId}
    >
      View in {where} <ArrowRight size={12} aria-hidden />
    </Button>
  );
}

/** The row's background: the focused one glows (fading back), a ticked one is tinted, a moved-on one is muted. */
export function rowTone({ waiting, ticked, focused }: { waiting: boolean; ticked: boolean; focused: boolean }) {
  return cn(
    "transition-colors duration-1000",
    focused ? "bg-indigo-100/80 hover:bg-indigo-100/80" : ticked ? "bg-indigo-50/60 hover:bg-indigo-50" : "",
    !focused && !ticked && !waiting && "bg-slate-50/70 hover:bg-slate-50",
  );
}

const FLASH_MS = 2400;

/**
 * "View in <stage>" lands here: the row of `focusId` (from the address) is scrolled into view once the list is there
 * and glows for a moment. Returns the id glowing now (null when none).
 */
export function useFocusFlash(focusId: string | undefined, ready: boolean): number | null {
  const [flash, setFlash] = useState<number | null>(null);
  useEffect(() => {
    const id = Number(focusId);
    if (!ready || !focusId || !Number.isFinite(id)) return;
    setFlash(id);
    const scroll = setTimeout(() => {
      const found = Array.from(document.querySelectorAll<HTMLElement>(`[data-focus-row="${id}"]`));
      // the table on a laptop, the card on a phone: the one on screen
      const shown = found.find((el) => el.offsetParent !== null) ?? found[0];
      shown?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    }, 0);
    const fade = setTimeout(() => setFlash(null), FLASH_MS);
    return () => {
      clearTimeout(scroll);
      clearTimeout(fade);
    };
  }, [focusId, ready]);
  return flash;
}
