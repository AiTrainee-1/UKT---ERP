import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { useSearch } from "wouter";
import { ExternalLink, FileSpreadsheet, FileText, Loader2, Lock, RotateCcw, Search, UserRound, X } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DataPagination } from "@/components/ui/DataPagination";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ACCENT_UI, type PayAccent } from "@/components/payroll/kit/accent-ui";
import { ExportMenu, type ExportItem } from "@/components/payroll/kit/ExportMenu";
import type { TableColumn } from "@/components/payroll/kit/export-table";
import { inr, plural } from "@/components/payroll/kit/format";
import { Avatar, BusyIcon, SkeletonRows } from "@/components/payroll/kit/parts";
import { errorText } from "@/components/payroll/panels/payslips/payslips-logic";
import { CardField, FIRST, HEAD, LAST, Pill, RowAction, RowActions, muted } from "@/pages/hr/settlement/table-kit";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  MISSED_META,
  clearPatch,
  filterPatch,
  missedTitle,
  narrowedBy,
  readFilters,
  type ActionResult,
  type MissedLike,
  type PersonRow,
} from "./people-logic";

// The parts the people lists of the Payroll sub-pages share (Staff Payroll's Hold / New Joiners / Skipped / Not Included,
// owner 2026-12-03, and the same sub-pages of each Production Payroll cycle), so they read as one product: one card with
// the page's line and exports, one filter row, the HRMS table (All Employees: the shared Table, quiet sentence-case
// headings, initials + name over one muted line, money right-aligned, ghost icon actions) with phone cards below xl, the
// sticky bar of the ticked people and one confirmation dialog. Moved here from Staff Payroll's pages/page-kit.tsx; the
// accent (Staff indigo, Production amber) comes from <PeopleAccent>, indigo when none is set.

type IconType = ComponentType<{ size?: number; className?: string }>;

/** The accent's classes these lists need beyond ACCENT_UI (written out in full for Tailwind). */
const KIT_TONE: Record<
  PayAccent,
  {
    chip: string;
    badge: string;
    focus: string;
    nameHover: string;
    indeterminate: string;
    rowHover: string;
    note: string;
  }
> = {
  indigo: {
    chip: "bg-indigo-50 text-indigo-600 ring-indigo-100",
    badge: "bg-indigo-50 text-indigo-700 ring-indigo-100",
    focus: "focus-visible:ring-indigo-200",
    nameHover: "hover:text-indigo-700 focus-visible:ring-indigo-300",
    indeterminate: "data-[state=indeterminate]:bg-indigo-600",
    rowHover: "hover:bg-indigo-50/70",
    note: "text-indigo-900/70",
  },
  amber: {
    chip: "bg-amber-50 text-amber-600 ring-amber-100",
    badge: "bg-amber-50 text-amber-700 ring-amber-100",
    focus: "focus-visible:ring-amber-200",
    nameHover: "hover:text-amber-700 focus-visible:ring-amber-300",
    indeterminate: "data-[state=indeterminate]:bg-amber-600",
    rowHover: "hover:bg-amber-50/70",
    note: "text-amber-900/70",
  },
};

const AccentContext = createContext<PayAccent>("indigo");

/** The accent of every list part inside it (Production Payroll: amber). */
export function PeopleAccent({ accent, children }: { accent: PayAccent; children: ReactNode }) {
  return <AccentContext.Provider value={accent}>{children}</AccentContext.Provider>;
}

function useAccent() {
  const accent = useContext(AccentContext);
  return { ui: ACCENT_UI[accent], tone: KIT_TONE[accent] };
}

// ── State ─────────────────────────────────────────────────────────────────────

/** A page's filters, read from the address (with its defaults) and written back as ONE patch per change. */
export function usePageFilters<K extends string>(
  defaults: Readonly<Record<K, string>>,
  url: Record<string, string>,
  setUrl: (patch: Record<string, string>) => void,
) {
  const search = useSearch();
  const values = useMemo(() => readFilters(defaults, url, search), [defaults, url, search]);
  const set = useCallback(
    (patch: Partial<Record<K, string>>) => setUrl(filterPatch(defaults, patch)),
    [defaults, setUrl],
  );
  const clear = useCallback(() => setUrl(clearPatch(defaults)), [defaults, setUrl]);
  return { values, set, clear, narrowed: narrowedBy(defaults, values) };
}

/** The ticked people (by employee id); a new month (or pay period) starts with nobody ticked. */
export function useSelection(resetKey: string) {
  const [picked, setPicked] = useState<ReadonlySet<number>>(() => new Set());
  const [seen, setSeen] = useState(resetKey);
  if (seen !== resetKey) {
    setSeen(resetKey);
    setPicked(new Set());
  }
  const toggle = useCallback(
    (id: number, on: boolean) =>
      setPicked((prev) => {
        const next = new Set(prev);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const setMany = useCallback(
    (ids: readonly number[], on: boolean) =>
      setPicked((prev) => {
        const next = new Set(prev);
        for (const id of ids) {
          if (on) next.add(id);
          else next.delete(id);
        }
        return next;
      }),
    [],
  );
  const clear = useCallback(() => setPicked(new Set()), []);
  return { picked, toggle, setMany, clear };
}

export const PAGE_SIZE = 25;

/** The page of the list on screen; a new filter starts at the first page. */
export function usePaging<R>(rows: readonly R[], resetKey: string) {
  const [page, setPage] = useState(1);
  const [seen, setSeen] = useState(resetKey);
  if (seen !== resetKey) {
    setSeen(resetKey);
    setPage(1);
  }
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const items = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  return { page: current, totalPages, items, setPage };
}

/** Runs one bulk action: the answer becomes a toast and a note above the list (until closed, or another month / period
 *  is opened); a refusal shows the server's words. */
export function useActionRunner(resetKey: string) {
  const { toast } = useToast();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState(resetKey);
  if (seen !== resetKey) {
    setSeen(resetKey);
    setResult(null);
  }
  const run = useCallback(
    async <T,>(task: () => Promise<T>, summarize: (answer: T) => ActionResult, failTitle: string) => {
      setBusy(true);
      try {
        const answer = await task();
        const summary = summarize(answer);
        setResult(summary);
        toast({
          title: summary.title,
          description: summary.lines[0],
          variant: summary.tone === "danger" ? "destructive" : undefined,
        });
        return true;
      } catch (err) {
        toast({ title: failTitle, description: errorText(err), variant: "destructive" });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { result, clearResult: useCallback(() => setResult(null), []), run, busy };
}

// ── The page's card ───────────────────────────────────────────────────────────

/** One card per page: the page's name with its count, one line on what it is, the exports on the right, then the body. */
export function PageCard({
  icon: Icon,
  title,
  count,
  aside,
  explanation,
  actions,
  exportItems,
  exportHeading,
  exportDisabled,
  testId,
  children,
}: {
  icon: IconType;
  title: string;
  count: number | null;
  /** After the count: "Net held ₹1,20,000". */
  aside?: ReactNode;
  explanation: ReactNode;
  /** Buttons before the export menu ("Check again"). */
  actions?: ReactNode;
  exportItems: ExportItem[];
  exportHeading: string;
  exportDisabled?: boolean;
  testId: string;
  children: ReactNode;
}) {
  const { tone } = useAccent();
  return (
    <section
      className="clay-card min-w-0 overflow-hidden rounded-2xl border border-slate-100 bg-white"
      data-testid={testId}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4 sm:px-5">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className={cn("mt-0.5 hidden rounded-xl p-2 ring-1 sm:inline-flex", tone.chip)}>
            <Icon size={16} />
          </span>
          <div className="min-w-0">
            <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-bold text-slate-900">
              {title}
              {count !== null && (
                <span
                  className={cn("rounded-full px-2 py-px text-[11px] font-bold tabular-nums ring-1", tone.badge)}
                  data-testid={`${testId}-count`}
                >
                  {count}
                </span>
              )}
              {aside}
            </h3>
            <p className="mt-0.5 text-xs leading-snug text-slate-500">{explanation}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          <ExportMenu
            items={exportItems}
            heading={exportHeading}
            disabled={exportDisabled}
            testId={`${testId}-export`}
          />
        </div>
      </header>
      {children}
    </section>
  );
}

/** A quiet line under the page's header about where the month / period stands (finalized: only Move is left). */
export function PageNote({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <p
      className="mx-4 mt-3 flex items-start gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 ring-1 ring-slate-100 sm:mx-5"
      data-testid={testId}
    >
      <Lock size={13} className="mt-0.5 shrink-0 text-slate-400" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

const RESULT_TONE: Record<ActionResult["tone"], string> = {
  success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
  danger: "border-red-200 bg-red-50 text-red-900",
};

/** What the last bulk action did: who, and who not and why (stays until closed or the next action). */
export function ResultNote({ result, onClose, testId }: { result: ActionResult; onClose: () => void; testId: string }) {
  return (
    <div
      role="status"
      className={cn("mx-4 mt-3 rounded-xl border px-3.5 py-2.5 sm:mx-5", RESULT_TONE[result.tone])}
      data-testid={testId}
      data-tone={result.tone}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-semibold" data-testid={`${testId}-title`}>
          {result.title}
        </p>
        <button
          type="button"
          onClick={onClose}
          className="-mr-1 rounded-md p-1 opacity-60 hover:bg-black/5 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          aria-label="Close this note"
          data-testid={`${testId}-close`}
        >
          <X size={14} />
        </button>
      </div>
      {result.lines.length > 0 && (
        <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs leading-snug opacity-90">
          {result.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Filters ───────────────────────────────────────────────────────────────────

/** A select of the filter row (as the Attendance day list's): h-9, rounded, never a row of tabs. */
export function FilterSelect({
  value,
  onChange,
  label,
  options,
  testId,
  disabled,
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
  options: readonly { value: string; label: string }[];
  testId: string;
  disabled?: boolean;
}) {
  const { tone } = useAccent();
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label={label}
      disabled={disabled}
      className={cn(
        "h-9 min-w-0 max-w-full flex-1 basis-40 rounded-xl border border-slate-200 bg-white px-2.5 text-sm text-slate-700 focus-visible:outline-none focus-visible:ring-2 disabled:opacity-60 sm:flex-none sm:basis-auto",
        tone.focus,
      )}
      data-testid={testId}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** "All departments" + every department on the page with how many people. */
export const departmentChoices = (options: readonly { value: string; label: string; count: number }[], all = "all") => [
  { value: all, label: "All departments" },
  ...options.map((o) => ({ value: o.value, label: `${o.label} (${o.count})` })),
];

export function FilterRow({
  query,
  onQuery,
  children,
  shown,
  total,
  narrowed,
  onClear,
  testId,
}: {
  query: string;
  onQuery: (next: string) => void;
  /** The selects. */
  children?: ReactNode;
  shown: number;
  total: number;
  narrowed: boolean;
  onClear: () => void;
  testId: string;
}) {
  const { ui } = useAccent();
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 px-4 sm:px-5">
      <div className="relative w-full sm:w-64">
        <Search
          size={14}
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
          aria-hidden="true"
        />
        <Input
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Name, code or department"
          aria-label="Search by name, code or department"
          className="h-9 rounded-xl pl-8 text-sm"
          data-testid={`${testId}-search`}
        />
      </div>
      {children}
      <span className="ml-auto flex items-center gap-2 text-xs text-slate-500">
        <span data-testid={`${testId}-shown`}>
          {shown === total ? plural(total, "person", "people") : `${shown} of ${total} shown`}
        </span>
        {narrowed && (
          <button
            type="button"
            onClick={onClear}
            className={cn("font-semibold hover:underline", ui.link)}
            data-testid={`${testId}-clear`}
          >
            Clear filters
          </button>
        )}
      </span>
    </div>
  );
}

// ── Cells ─────────────────────────────────────────────────────────────────────

/** The employee: initials, the name (opens the profile), the code and designation on one muted line. */
export function PersonLink({
  row,
  onOpen,
  size = 32,
  badge,
  testId,
}: {
  row: Pick<PersonRow, "name" | "code" | "designation" | "bankIssue">;
  onOpen: () => void;
  size?: number;
  badge?: ReactNode;
  testId: string;
}) {
  const { tone } = useAccent();
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Avatar name={row.name} size={size} />
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            className={cn(
              "min-w-0 truncate text-left underline-offset-2 hover:underline focus-visible:rounded focus-visible:outline-none focus-visible:ring-2",
              tone.nameHover,
            )}
            title={`Open ${row.name}'s profile`}
            data-testid={testId}
          >
            {row.name}
          </button>
          {badge}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          <span className="font-mono">{row.code}</span>
          {row.designation ? <span> · {row.designation}</span> : null}
        </p>
        {row.bankIssue && <p className="truncate text-[11px] font-medium text-amber-700">{row.bankIssue}</p>}
      </div>
    </div>
  );
}

/** The department, the unit under it. */
export function DepartmentCell({ row }: { row: Pick<PersonRow, "department" | "unit"> }) {
  if (!row.department && !row.unit) return muted;
  return (
    <div className="min-w-0 leading-tight">
      <p className="text-sm text-slate-700">{row.department || "No department"}</p>
      {row.unit && <p className="mt-0.5 text-[11px] text-muted-foreground">{row.unit}</p>}
    </div>
  );
}

/** A row with its payroll and Missed Payroll entry (what the Missed Payroll pill and the link actions read). */
export type MissedRowLike = {
  employeeId: number;
  name: string;
  payroll: { id: number; net: number | null; onHold: boolean } | null;
  missed: MissedLike | null;
};

/** Where the person stands on the Missed Payroll page (moved there, generated, cleared, done, paid). */
export function MissedPill({
  row,
  testId,
  caption = true,
  align = "start",
}: {
  row: MissedRowLike;
  testId?: string;
  /** "Missed Payroll" above the pill (left out under a "Missed Payroll" heading). */
  caption?: boolean;
  align?: "start" | "end";
}) {
  if (!row.missed) return null;
  const meta = MISSED_META[row.missed.status];
  // the entry's own net once worked out; a row the Missed Payroll already paid carries the same figure as its payroll
  const net = row.missed.net ?? (row.payroll && !row.payroll.onHold ? row.payroll.net : null);
  return (
    <span
      title={missedTitle(row.missed)}
      className={cn("inline-flex flex-col gap-0.5", align === "end" ? "items-end" : "items-start")}
    >
      {caption && <span className="text-[11px] font-semibold text-violet-700">Missed Payroll</span>}
      <Pill tone={meta?.tone ?? "neutral"} testId={testId}>
        {meta?.label ?? row.missed.status}
      </Pill>
      {net !== null && <span className="text-[11px] tabular-nums text-muted-foreground">Net {inr(net)}</span>}
    </span>
  );
}

// ── Row actions shared by every page ──────────────────────────────────────────

/** Open payroll details / Open profile / Open Missed Payroll (the read-only ones). */
export function LinkActions({
  row,
  prefix,
  onDetails,
  onProfile,
  onMissed,
}: {
  row: MissedRowLike;
  prefix: string;
  onDetails: (payrollId: number) => void;
  onProfile: () => void;
  onMissed: () => void;
}) {
  return (
    <>
      {row.payroll && (
        <RowAction
          label="Open payroll details"
          icon={<FileText size={15} />}
          color="blue"
          onClick={() => onDetails(row.payroll!.id)}
          aria={`Open ${row.name}'s payroll details`}
          testId={`${prefix}-details-${row.employeeId}`}
        />
      )}
      <RowAction
        label="Open profile"
        icon={<UserRound size={15} />}
        color="blue"
        onClick={onProfile}
        aria={`Open ${row.name}'s profile`}
        testId={`${prefix}-profile-${row.employeeId}`}
      />
      {row.missed && (
        <RowAction
          label="Open on Missed Payroll"
          icon={<ExternalLink size={15} />}
          color="violet"
          onClick={onMissed}
          aria={`Open ${row.name} on the Missed Payroll page`}
          testId={`${prefix}-missed-${row.employeeId}`}
        />
      )}
    </>
  );
}

// ── The list: a table from xl, a card per person below ────────────────────────

/** A person's tick box (in the accent, as the other payroll lists'); it never opens the row it sits in. */
export function SelectBox({
  checked,
  onChange,
  label,
  testId,
}: {
  checked: boolean | "indeterminate";
  onChange: (next: boolean) => void;
  label: string;
  testId: string;
}) {
  const { ui, tone } = useAccent();
  return (
    <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
      <Checkbox
        checked={checked}
        onCheckedChange={(v) => onChange(v === true)}
        aria-label={label}
        className={cn(
          "h-4 w-4 rounded-[5px] border-slate-300 data-[state=indeterminate]:text-white",
          tone.indeterminate,
          ui.check,
        )}
        data-testid={testId}
      />
    </span>
  );
}

const allState = (ticked: number, total: number): boolean | "indeterminate" =>
  total > 0 && ticked === total ? true : ticked > 0 ? "indeterminate" : false;

/** Where a cell is drawn: the table's row or a phone card (each has its own test ids). */
export type CellCtx = { prefix: string; card: boolean };

export type PeopleColumn<R> = {
  key: string;
  header: ReactNode;
  /** The column's tier (FROM.*) and alignment, on the heading and the cells. */
  className?: string;
  cell: (row: R, ctx: CellCtx) => ReactNode;
  /** The label on the phone card; leave out to keep it off the card. */
  card?: string;
  /** The card field takes the whole width. */
  wide?: boolean;
};

export function PeopleList<R extends { employeeId: number; name: string }>({
  rows,
  shown,
  columns,
  person,
  selectable,
  picked,
  onToggle,
  onToggleAll,
  actions,
  prefix,
  label,
  rowClass,
  expanded,
  page,
  totalPages,
  onPage,
}: {
  /** This page of the list. */
  rows: readonly R[];
  /** Everything the filters show (Select all ticks these). */
  shown: readonly R[];
  columns: PeopleColumn<R>[];
  person: (row: R, ctx: CellCtx & { size: number }) => ReactNode;
  selectable: boolean;
  picked: ReadonlySet<number>;
  onToggle: (id: number, on: boolean) => void;
  onToggleAll: (on: boolean) => void;
  actions: (row: R, prefix: string) => ReactNode;
  prefix: string;
  /** The list's name for screen readers: "Held salaries". */
  label: string;
  rowClass?: (row: R) => string | undefined;
  /**
   * What a row shows under itself while it is opened (the caller keeps which rows are open, with a row action): a full-width
   * line under the table row, and under the card's fields. Null / undefined: the row is closed. Leave out for none.
   */
  expanded?: (row: R) => ReactNode;
  page: number;
  totalPages: number;
  onPage: (page: number) => void;
}) {
  const { ui, tone } = useAccent();
  const ticked = shown.filter((r) => picked.has(r.employeeId)).length;
  // every column of the table: the tick box, the person, the columns and the actions (a hidden column still counts)
  const span = columns.length + 2 + (selectable ? 1 : 0);
  return (
    <>
      <div className="mt-3 hidden border-t border-slate-100 xl:block">
        <Table data-testid={`${prefix}-table`} aria-label={label}>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {selectable && (
                <TableHead className={cn(FIRST, "w-10")}>
                  <SelectBox
                    checked={allState(ticked, shown.length)}
                    onChange={onToggleAll}
                    label="Select everyone shown"
                    testId={`${prefix}-select-all`}
                  />
                </TableHead>
              )}
              <TableHead className={cn(HEAD, !selectable && FIRST)}>Employee</TableHead>
              {columns.map((c) => (
                <TableHead key={c.key} className={cn(HEAD, c.className)} data-column={c.key}>
                  {c.header}
                </TableHead>
              ))}
              <TableHead className={cn(HEAD, LAST, "text-right")}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const on = picked.has(row.employeeId);
              const extra = expanded?.(row);
              return (
                <Fragment key={row.employeeId}>
                  <TableRow
                    className={cn("align-top", rowClass?.(row), on && cn(ui.pickedRow, tone.rowHover))}
                    data-state={on ? "selected" : undefined}
                    data-testid={`${prefix}-row-${row.employeeId}`}
                  >
                    {selectable && (
                      <TableCell className={cn(FIRST, "w-10 pt-4")}>
                        <SelectBox
                          checked={on}
                          onChange={(v) => onToggle(row.employeeId, v)}
                          label={`Select ${row.name}`}
                          testId={`${prefix}-select-${row.employeeId}`}
                        />
                      </TableCell>
                    )}
                    <TableCell className={cn("py-3", !selectable && FIRST)}>
                      <div className="max-w-[13rem] 2xl:max-w-[16rem]">
                        {person(row, { prefix, card: false, size: 32 })}
                      </div>
                    </TableCell>
                    {columns.map((c) => (
                      <TableCell key={c.key} className={cn("py-3", c.className)} data-column={c.key}>
                        {c.cell(row, { prefix, card: false })}
                      </TableCell>
                    ))}
                    <TableCell className={cn("py-3 text-right", LAST)}>
                      <RowActions>{actions(row, prefix)}</RowActions>
                    </TableCell>
                  </TableRow>
                  {extra ? (
                    <TableRow className="hover:bg-transparent" data-testid={`${prefix}-expanded-${row.employeeId}`}>
                      <TableCell colSpan={span} className="bg-slate-50/60 px-4 py-3">
                        {extra}
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </div>

      <ul
        className="mt-3 divide-y divide-slate-100 border-t border-slate-100 xl:hidden"
        data-testid={`${prefix}-cards`}
      >
        {rows.map((row) => {
          const on = picked.has(row.employeeId);
          const cardPrefix = `${prefix}-card`;
          const extra = expanded?.(row);
          return (
            <li
              key={row.employeeId}
              className={cn("space-y-3 px-4 py-3.5 sm:px-5", rowClass?.(row), on && ui.pickedRow)}
              data-testid={`${cardPrefix}-${row.employeeId}`}
            >
              <div className="flex items-center gap-3">
                {selectable && (
                  <SelectBox
                    checked={on}
                    onChange={(v) => onToggle(row.employeeId, v)}
                    label={`Select ${row.name}`}
                    testId={`${cardPrefix}-select-${row.employeeId}`}
                  />
                )}
                <div className="min-w-0 flex-1">{person(row, { prefix: cardPrefix, card: true, size: 38 })}</div>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl border border-slate-100 bg-slate-50/60 p-3 sm:grid-cols-3">
                {columns
                  .filter((c) => c.card)
                  .map((c) => (
                    <CardField key={c.key} label={c.card!} className={cn(c.wide && "col-span-2 sm:col-span-3")}>
                      {c.cell(row, { prefix: cardPrefix, card: true })}
                    </CardField>
                  ))}
              </dl>
              {extra ? <div data-testid={`${cardPrefix}-expanded-${row.employeeId}`}>{extra}</div> : null}
              <div className="flex justify-end border-t border-slate-100 pt-2">
                <RowActions>{actions(row, cardPrefix)}</RowActions>
              </div>
            </li>
          );
        })}
      </ul>

      <DataPagination
        page={page}
        totalPages={totalPages}
        totalItems={shown.length}
        pageSize={PAGE_SIZE}
        onPageChange={onPage}
        className="border-t border-slate-100 px-4 sm:px-5"
      />
    </>
  );
}

// ── The bar of the ticked people ──────────────────────────────────────────────

/** A bulk / dialog button's colour: the page's accent, emerald (Unhold, Add) or violet (Move to Missed Payroll). */
export type ActionTone = "accent" | "emerald" | "violet";

function useToneClass(tone: ActionTone): string {
  const { ui } = useAccent();
  return tone === "emerald"
    ? "border-0 bg-none bg-emerald-600 text-white hover:bg-emerald-700"
    : tone === "violet"
      ? "border-0 bg-none bg-violet-600 text-white hover:bg-violet-700"
      : ui.solid;
}

/** A bulk button: disabled with the reason on hover (the wrapper keeps the hover line on a disabled button). */
export function BulkButton({
  label,
  icon: Icon,
  onClick,
  reason,
  tone = "accent",
  testId,
}: {
  label: string;
  icon: IconType;
  onClick: () => void;
  /** Why it cannot be pressed now (null: it can). */
  reason: string | null;
  tone?: ActionTone;
  testId: string;
}) {
  const color = useToneClass(tone);
  return (
    <span title={reason ?? undefined} className="inline-flex" data-testid={`${testId}-wrap`}>
      <Button size="sm" className={cn("h-8 gap-1.5", color)} onClick={onClick} disabled={!!reason} data-testid={testId}>
        <Icon size={14} /> {label}
      </Button>
    </span>
  );
}

/** Sticks to the bottom of the screen while people are ticked: how many, Select all / Clear, and the page's actions. */
export function BulkBar({
  count,
  total,
  onSelectAll,
  onClear,
  note,
  children,
  testId,
}: {
  count: number;
  total: number;
  onSelectAll: () => void;
  onClear: () => void;
  /** Why an action is not open (shown, not only on hover): one line each. */
  note?: string | null | readonly (string | null)[];
  children: ReactNode;
  testId: string;
}) {
  const { ui, tone } = useAccent();
  if (count === 0) return null;
  const notes = [...new Set((Array.isArray(note) ? note : [note]).filter((n): n is string => !!n))];
  return (
    <div
      className={cn(
        "sticky bottom-3 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border px-3 py-2 text-sm shadow-md backdrop-blur",
        ui.bar,
      )}
      role="region"
      aria-label="The ticked people"
      data-testid={testId}
    >
      <span className="flex flex-wrap items-center gap-x-2">
        <span className={cn("font-semibold", ui.barText)} data-testid={`${testId}-count`}>
          {count} selected
        </span>
        {count < total && (
          <button
            type="button"
            onClick={onSelectAll}
            className={cn("text-xs font-semibold hover:underline", ui.link)}
            data-testid={`${testId}-all`}
          >
            Select all {total}
          </button>
        )}
        <button
          type="button"
          onClick={onClear}
          className="text-xs font-semibold text-slate-500 hover:underline"
          data-testid={`${testId}-clear`}
        >
          Clear
        </button>
      </span>
      {notes.length > 0 && (
        <span
          className={cn("flex min-w-0 basis-full flex-col text-xs lg:basis-auto", tone.note)}
          data-testid={`${testId}-note`}
        >
          {notes.map((n) => (
            <span key={n}>{n}</span>
          ))}
        </span>
      )}
      <span className="ml-auto flex flex-wrap items-center gap-2">{children}</span>
    </div>
  );
}

// ── Confirmation ──────────────────────────────────────────────────────────────

/** Asks before a bulk action, in plain words: who, and what happens to them. Stays open while it runs. */
export function ConfirmDialog({
  open,
  title,
  people,
  children,
  confirmLabel,
  tone = "accent",
  busy,
  onConfirm,
  onCancel,
  testId,
}: {
  open: boolean;
  title: string;
  people: readonly { name: string; code: string }[];
  children: ReactNode;
  confirmLabel: string;
  tone?: ActionTone;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId: string;
}) {
  const color = useToneClass(tone);
  const shown = people.slice(0, 8);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <AlertDialogContent className="max-w-lg" data-testid={testId}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm text-slate-600" data-testid={`${testId}-body`}>
              {children}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {people.length > 0 && (
          <ul
            className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto rounded-xl bg-slate-50 p-2.5 ring-1 ring-slate-100"
            data-testid={`${testId}-people`}
          >
            {shown.map((p) => (
              <li
                key={`${p.code}-${p.name}`}
                className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200"
              >
                {p.name} <span className="font-mono text-[11px] text-slate-400">{p.code}</span>
              </li>
            ))}
            {people.length > shown.length && (
              <li className="px-1 py-0.5 text-xs text-slate-500">and {people.length - shown.length} more</li>
            )}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} data-testid={`${testId}-cancel`}>
            Cancel
          </AlertDialogCancel>
          <Button className={cn("gap-2", color)} onClick={onConfirm} disabled={busy} data-testid={`${testId}-confirm`}>
            {busy && <Loader2 size={14} className="animate-spin" />}
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── Loading, failure, exports ─────────────────────────────────────────────────

export function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return <SkeletonRows rows={rows} className="mt-3 px-4 pb-4 sm:px-5" />;
}

export function LoadError({
  what,
  error,
  onRetry,
  retrying,
  testId,
}: {
  what: string;
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  testId: string;
}) {
  return (
    <div
      role="alert"
      className="mx-4 mb-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-4 sm:mx-5"
      data-testid={testId}
    >
      <p className="text-sm text-red-800">
        <b>Could not load {what}.</b> {errorText(error)}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={onRetry}
        disabled={retrying}
        data-testid={`${testId}-retry`}
      >
        <BusyIcon busy={retrying} icon={RotateCcw} size={13} /> Try again
      </Button>
    </div>
  );
}

/** Excel and CSV of the list as filtered. */
export function tableExports<R>({
  rows,
  columns,
  filename,
  sheetName,
  title,
  subtitle,
  company,
}: {
  rows: R[];
  columns: TableColumn<R>[];
  filename: string;
  sheetName: string;
  title: string;
  subtitle: string;
  company: string;
}): ExportItem[] {
  const n = plural(rows.length, "employee");
  return [
    {
      key: "excel",
      label: "Excel",
      hint: `${n} as listed, with the company heading`,
      icon: FileSpreadsheet,
      disabled: rows.length === 0,
      run: async () => {
        const { exportTableToExcel } = await import("@/components/payroll/kit/export-table");
        await exportTableToExcel({ rows, columns, filename, sheetName, company, subtitle, title });
      },
    },
    {
      key: "csv",
      label: "CSV",
      hint: `${n} as listed, plain text`,
      icon: FileText,
      disabled: rows.length === 0,
      run: async () => {
        const { exportTableToCsv } = await import("@/components/payroll/kit/export-table");
        exportTableToCsv({ rows, columns, filename });
      },
    },
  ];
}
