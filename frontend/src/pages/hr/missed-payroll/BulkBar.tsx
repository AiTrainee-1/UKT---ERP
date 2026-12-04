import {
  BadgeCheck,
  ChevronDown,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  Trash2,
  Undo2,
  Wallet,
  Wand2,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MissedFileRequest, MissedKind, MissedRow } from "@/lib/api-client/custom-hooks/missed-payroll";
import { cn } from "@/lib/utils";
import { ACCENT } from "../salary-slip-center/parts";
import {
  STAGE_ACTIONS,
  WHOLE_COMPANY_ONLY,
  actionBlock,
  actionLabel,
  actionSplit,
  employeeCount,
  type MissedAction,
  type Rights,
  type Stage,
} from "./logic";

/**
 * The exports of a list (owner 2026-12-03): the salary statement (PDF / Excel) and the Missed Payroll statement (Excel)
 * of exactly what it says (a stage's rows, the ticked ones among them, or a payment batch), and - for a payment batch
 * only - its bank file (checked first). `bankHint` says why there is no bank file here.
 */
export function ExportMenu({
  count,
  busy,
  label,
  scope,
  onDownload,
  onBankFile,
  bankHint,
  disabledReason,
  testId,
  tall,
}: {
  /** How many of what the files are made of have figures. */
  count: number;
  busy: boolean;
  label: string;
  /** "ticked" / "listed" / "in this batch": what the menu says it is made of. */
  scope: string;
  onDownload: (request: MissedFileRequest) => void;
  /** A payment batch's bank file (only there). */
  onBankFile?: () => void;
  /** Why this menu has no bank file (the bank file is per batch). */
  bankHint?: string;
  /** Why the whole menu is off (Pending: nothing worked out yet). */
  disabledReason?: string | null;
  testId: string;
  /** As tall as the toolbar's fields (h-10). */
  tall?: boolean;
}) {
  const off = busy || Boolean(disabledReason);
  return (
    <DropdownMenu>
      <span title={disabledReason ?? undefined} className="inline-flex" data-testid={`${testId}-wrap`}>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="outline"
            className={cn("gap-1.5 bg-white", tall && "h-10")}
            disabled={off}
            aria-label={disabledReason ? `${label}: ${disabledReason}` : label}
            data-testid={testId}
          >
            <Download size={14} /> {label} <ChevronDown size={13} />
          </Button>
        </DropdownMenuTrigger>
      </span>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="text-xs font-normal text-gray-500">
          {count > 0
            ? `${employeeCount(count)} ${scope} with figures`
            : `Nobody ${scope} has figures yet: generate them first`}
        </DropdownMenuLabel>
        <DropdownMenuItem
          disabled={count === 0}
          onSelect={() => onDownload({ kind: "statement", fmt: "pdf" })}
          data-testid={`${testId}-statement-pdf`}
        >
          <FileText size={14} /> Salary statement (PDF)
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={count === 0}
          onSelect={() => onDownload({ kind: "statement", fmt: "xlsx" })}
          data-testid={`${testId}-statement-xlsx`}
        >
          <FileSpreadsheet size={14} /> Salary statement (Excel)
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={count === 0}
          onSelect={() => onDownload({ kind: "report" })}
          data-testid={`${testId}-report`}
        >
          <FileSpreadsheet size={14} /> Missed Payroll statement (Excel)
        </DropdownMenuItem>
        {onBankFile && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={count === 0} onSelect={onBankFile} data-testid={`${testId}-bank`}>
              <Landmark size={14} /> Bank file (Excel, checks who it pays first)
            </DropdownMenuItem>
          </>
        )}
        {!onBankFile && bankHint && (
          <>
            <DropdownMenuSeparator />
            <p
              className="flex items-start gap-1.5 px-2 py-1.5 text-xs text-muted-foreground"
              data-testid={`${testId}-bank-hint`}
            >
              <Landmark size={13} className="mt-0.5 shrink-0" /> {bankHint}
            </p>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ACTION_ICON: Record<MissedAction, LucideIcon> = {
  generate: Wand2,
  clear: CheckCircle2,
  unclear: Undo2,
  discard: Trash2,
  done: BadgeCheck,
  paid: Wallet,
};

const ACTION_CLASS: Partial<Record<MissedAction, string>> = {
  discard: "text-red-700",
  done: "text-emerald-700",
  paid: "text-emerald-700",
};

/** One action of the bar: its count, or why it cannot run (rights first, then the selection), as the hover text. */
function ActionButton({
  action,
  rows,
  rights,
  busy,
  kind,
  stage,
  primary,
  onRun,
}: {
  action: MissedAction;
  rows: readonly MissedRow[];
  rights: Rights;
  busy: boolean;
  kind: MissedKind;
  stage: Stage;
  /** The stage's main step (drawn filled). */
  primary: boolean;
  onRun: () => void;
}) {
  const block = actionBlock(action, rows, rights, kind);
  const count = actionSplit(rows, kind, [action])[action]?.length ?? 0;
  const Icon = ACTION_ICON[action];
  const label = actionLabel(action, stage, kind);
  return (
    <span title={block ?? undefined} className="inline-flex">
      <Button
        size="sm"
        variant={primary ? "default" : "outline"}
        className={cn("gap-1.5", primary ? "border-0 text-white" : cn("bg-white", ACTION_CLASS[action]))}
        style={primary && !block ? { background: ACCENT } : undefined}
        disabled={busy || block !== null}
        onClick={onRun}
        aria-label={block ? `${label}: ${block}` : `${label} ${employeeCount(count)}`}
        data-testid={`mp-bulk-${action}`}
      >
        <Icon size={14} /> {label}
        {count > 0 && <span className="tabular-nums opacity-80">{` (${count})`}</span>}
      </Button>
    </span>
  );
}

/** What can be done with the ticked employees: only the next steps of the tab's stage (owner 2026-12-03). Kept in view. */
export function BulkBar({
  kind,
  stage,
  rows,
  hidden,
  rights,
  busy,
  onAction,
  onClearSelection,
}: {
  kind: MissedKind;
  /** The tab's stage: its actions (STAGE_ACTIONS), the first one drawn filled. */
  stage: Stage;
  /** The ticked employees, fresh from the list. */
  rows: MissedRow[];
  /** How many of them the current view and filters do not show. */
  hidden: number;
  rights: Rights;
  busy: boolean;
  onAction: (action: MissedAction) => void;
  onClearSelection: () => void;
}) {
  const actions = STAGE_ACTIONS[kind][stage];
  return (
    <div
      className="space-y-2 rounded-2xl border border-indigo-200 bg-indigo-50/95 px-3 py-2.5 shadow-sm backdrop-blur"
      data-testid="mp-bulk-bar"
      role="region"
      aria-label="Actions for the selected employees"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold text-indigo-950" data-testid="mp-selected-count">
          {rows.length} selected
          {hidden > 0 && <span className="ml-1 font-normal text-indigo-700">({hidden} not shown by the filters)</span>}
        </p>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <Button size="sm" variant="ghost" onClick={onClearSelection} disabled={busy} data-testid="mp-bulk-unselect">
            Untick all
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action, i) => (
          <ActionButton
            key={action}
            action={action}
            rows={rows}
            rights={rights}
            busy={busy}
            kind={kind}
            stage={stage}
            primary={i === 0}
            onRun={() => onAction(action)}
          />
        ))}
      </div>
      {!rights.wholeCompany && rights.canEdit && (actions.includes("done") || actions.includes("paid")) && (
        <p className="text-[11px] text-indigo-800/80">{WHOLE_COMPANY_ONLY}</p>
      )}
    </div>
  );
}
