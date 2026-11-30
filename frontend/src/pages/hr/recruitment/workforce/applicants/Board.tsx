import { useState } from "react";
import { GripVertical, MoreHorizontal } from "lucide-react";
import { Avatar } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { ApplicantRow, ApplicantStage } from "@/lib/api-client/custom-hooks";
import { PIPELINE_STAGES, STAGE_LABEL, formatDate, sourceLabel } from "../logic";
import { ScoreChip } from "../parts";

const HEAD: Record<string, string> = {
  applied: "border-t-slate-400",
  screening: "border-t-sky-400",
  shortlisted: "border-t-violet-500",
  interview: "border-t-blue-500",
  selected: "border-t-emerald-500",
  offered: "border-t-orange-400",
  hired: "border-t-emerald-700",
};

function Card({
  row,
  canEdit,
  onOpen,
  onMove,
  onReject,
  onDragStart,
  onDragEnd,
}: {
  row: ApplicantRow;
  canEdit: boolean;
  onOpen: () => void;
  onMove: (stage: ApplicantStage) => void;
  onReject: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  return (
    <li
      draggable={canEdit}
      onDragStart={(e) => {
        e.dataTransfer?.setData("text/plain", String(row.id));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      className={cn(
        "group cursor-pointer rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm transition hover:-translate-y-px hover:border-[#006496] hover:shadow",
        canEdit && "active:cursor-grabbing",
      )}
      data-testid={`card-${row.id}`}
    >
      <div className="flex items-start gap-2">
        <Avatar name={row.name} size={28} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold text-slate-900" title={row.name}>
            {row.name}
          </p>
          <p className="truncate text-[11px] text-muted-foreground" title={row.opening?.title ?? ""}>
            {row.opening?.title ?? "No opening"}
          </p>
        </div>
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0 rounded-md text-slate-400 hover:text-slate-700"
                onClick={(e) => e.stopPropagation()}
                aria-label={`Move ${row.name}`}
                data-testid={`card-menu-${row.id}`}
              >
                <MoreHorizontal size={14} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuLabel className="text-xs text-slate-500">Move to</DropdownMenuLabel>
              {PIPELINE_STAGES.filter((s) => s !== row.stage).map((s) => (
                <DropdownMenuItem key={s} onSelect={() => onMove(s)} data-testid={`card-move-${row.id}-${s}`}>
                  {STAGE_LABEL[s]}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem onSelect={() => onMove("on_hold")}>On hold</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={onReject}
                className="text-red-600 focus:text-red-700"
                data-testid={`card-reject-${row.id}`}
              >
                Reject…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <ScoreChip score={row.aiScore} />
        <span className="truncate text-[10.5px] text-muted-foreground">
          {sourceLabel(row.source)} · {formatDate(row.createdAt)}
        </span>
      </div>
      {canEdit && (
        <GripVertical
          size={12}
          className="pointer-events-none mx-auto mt-1 text-slate-300 opacity-0 group-hover:opacity-100"
          aria-hidden
        />
      )}
    </li>
  );
}

/**
 * The applicants as a board: one column per stage of the road (Applied to Hired), each with its count; a card is dragged
 * to another column (the move asks for a confirmation) or moved / rejected from its menu. The columns wrap (two, four or
 * seven a row by width), so the page never scrolls sideways.
 */
export function ApplicantBoard({
  rows,
  counts,
  loading,
  canEdit,
  onOpen,
  onMove,
  onReject,
}: {
  rows: ApplicantRow[];
  counts: Partial<Record<string, number>>;
  loading: boolean;
  canEdit: boolean;
  onOpen: (row: ApplicantRow) => void;
  onMove: (row: ApplicantRow, stage: ApplicantStage) => void;
  onReject: (row: ApplicantRow) => void;
}) {
  const [dragging, setDragging] = useState<ApplicantRow | null>(null);
  const [over, setOver] = useState<ApplicantStage | null>(null);
  return (
    <div
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 min-[1680px]:grid-cols-7"
      data-testid="applicant-board"
    >
      {PIPELINE_STAGES.map((stage) => {
        const cards = rows.filter((r) => r.stage === stage);
        const count = counts[stage] ?? cards.length;
        const target = !!dragging && dragging.stage !== stage;
        return (
          <section
            key={stage}
            onDragOver={(e) => {
              if (!target) return;
              e.preventDefault();
              if (over !== stage) setOver(stage);
            }}
            onDragLeave={() => setOver((s) => (s === stage ? null : s))}
            onDrop={(e) => {
              e.preventDefault();
              const row = dragging;
              setDragging(null);
              setOver(null);
              if (row && row.stage !== stage) onMove(row, stage);
            }}
            className={cn(
              "flex min-h-[10rem] min-w-0 flex-col rounded-2xl border border-t-4 border-slate-200 bg-slate-50/80 p-2",
              HEAD[stage],
              over === stage && "border-[#006496] bg-sky-50 ring-2 ring-[#006496]",
            )}
            aria-label={`${STAGE_LABEL[stage]}: ${count}`}
            data-testid={`column-${stage}`}
          >
            <header className="mb-2 flex items-center justify-between px-1">
              <h3 className="text-xs font-bold text-slate-700">{STAGE_LABEL[stage]}</h3>
              <span
                className="rounded-full bg-white px-1.5 text-[11px] font-bold tabular-nums text-slate-600 ring-1 ring-slate-200"
                data-testid={`column-count-${stage}`}
              >
                {count}
              </span>
            </header>
            {loading && rows.length === 0 ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full rounded-xl" />
                <Skeleton className="h-16 w-full rounded-xl" />
              </div>
            ) : cards.length === 0 ? (
              <p className="px-1 py-4 text-center text-[11px] text-slate-400">
                {target ? "Drop here" : "No applicant"}
              </p>
            ) : (
              <ul className="space-y-2">
                {cards.map((row) => (
                  <Card
                    key={row.id}
                    row={row}
                    canEdit={canEdit}
                    onOpen={() => onOpen(row)}
                    onMove={(s) => onMove(row, s)}
                    onReject={() => onReject(row)}
                    onDragStart={() => setDragging(row)}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  />
                ))}
              </ul>
            )}
            {count > cards.length && cards.length > 0 && (
              <p className="mt-2 px-1 text-center text-[11px] text-slate-500">
                and {count - cards.length} more in List
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
