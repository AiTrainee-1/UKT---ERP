import { useEffect, useMemo, useState } from "react";
import { History, Loader2, Save } from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { Button } from "@/components/ui/button";
import { DataPagination } from "@/components/ui/DataPagination";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { designationOptions, useOrgDesignations } from "@/lib/departments";
import {
  useHeadcountHistory,
  useSaveHeadcount,
  workforceErrorText,
  type HeadcountRow,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST, muted } from "@/pages/hr/settlement/table-kit";
import { EMPLOYMENT_TYPE_LABEL, gapOf, gapText, joinParts, todayIso } from "../logic";
import { FormRow, NativeSelect, ServerProblem } from "../parts";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";

const rowName = (row: HeadcountRow) =>
  row.designationTitle ? `${row.designationTitle} · ${row.departmentName}` : row.departmentName;

/**
 * Sets the sanctioned figure of one row (a department total or one of its designations), with a note and the date it
 * takes effect; the gap it leads to is shown as it is typed.
 */
export function EditPositionDialog({ row, onClose }: { row: HeadcountRow; onClose: () => void }) {
  const { toast } = useToast();
  const save = useSaveHeadcount();
  const [count, setCount] = useState(String(row.sanctioned ?? 0));
  const [notes, setNotes] = useState(row.notes ?? "");
  const [from, setFrom] = useState(row.effectiveFrom ?? todayIso());
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const n = Number(count);
  const bad = !/^\d+$/.test(count.trim()) || n > 100000;
  const nextGap = bad ? null : gapOf({ ...row, sanctioned: n });

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="edit-position-dialog">
        <DialogHeader>
          <DialogTitle>Sanctioned headcount</DialogTitle>
          <DialogDescription>
            {joinParts(rowName(row), row.branchName, EMPLOYMENT_TYPE_LABEL[row.employmentType])}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-4 gap-2 rounded-xl bg-slate-50 px-3 py-2 text-center text-xs">
          {(
            [
              ["Active", row.active],
              ["Joining", row.joining],
              ["Leaving", row.leaving],
              ["Open", row.open],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt className="text-slate-500">{label}</dt>
              <dd className="text-sm font-bold tabular-nums text-slate-800">{value}</dd>
            </div>
          ))}
        </dl>
        <FormRow
          label="Sanctioned headcount"
          htmlFor="position-count"
          required
          error={show && bad ? "A whole number of 0 or more." : null}
          hint={nextGap == null ? undefined : `After saving: ${gapText(nextGap).toLowerCase()}.`}
        >
          <Input
            id="position-count"
            type="number"
            min={0}
            inputMode="numeric"
            value={count}
            onChange={(e) => setCount(e.target.value)}
            className="h-9 rounded-xl"
            data-testid="position-count"
          />
        </FormRow>
        <FormRow label="Takes effect from" htmlFor="position-from">
          <Input
            id="position-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-9 rounded-xl"
            data-testid="position-from"
          />
        </FormRow>
        <FormRow label="Notes" htmlFor="position-notes" hint="Why the figure is what it is (kept in the history).">
          <Textarea
            id="position-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="rounded-xl text-sm"
            placeholder="For example: second shift from January"
            data-testid="position-notes"
          />
        </FormRow>
        <ServerProblem text={problem} testId="position-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={save.isPending}
            onClick={() => {
              setShow(true);
              if (bad) return;
              save.mutate(
                {
                  positions: [
                    {
                      departmentId: row.departmentId,
                      designationId: row.designationId,
                      branchId: row.branchId,
                      employmentType: row.employmentType,
                      sanctioned: n,
                      notes: notes.trim(),
                      effectiveFrom: from || null,
                    },
                  ],
                },
                {
                  onSuccess: () => {
                    toast({ title: "Headcount saved" });
                    onClose();
                  },
                  onError: (err) => setProblem(workforceErrorText(err, "The headcount could not be saved.")),
                },
              );
            }}
            data-testid="position-save"
          >
            {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Adds a designation row under a department (its sanctioned figure); the designations already planned are left out. */
export function AddDesignationDialog({
  department,
  taken,
  onClose,
}: {
  department: HeadcountRow;
  taken: readonly number[];
  onClose: () => void;
}) {
  const { toast } = useToast();
  const save = useSaveHeadcount();
  const designations = useOrgDesignations(department.employmentType);
  const options = useMemo(
    () =>
      designationOptions(designations.all, {
        category: department.employmentType,
        departmentId: department.departmentId,
      }).filter((o) => !taken.includes(o.id)),
    [designations.all, department.employmentType, department.departmentId, taken],
  );
  const [designationId, setDesignationId] = useState("");
  const [count, setCount] = useState("1");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setProblem(null), [designationId, count]);
  const bad = !/^\d+$/.test(count.trim());

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="add-designation-dialog">
        <DialogHeader>
          <DialogTitle>Plan a designation</DialogTitle>
          <DialogDescription>
            {joinParts(
              department.departmentName,
              department.branchName,
              EMPLOYMENT_TYPE_LABEL[department.employmentType],
            )}
          </DialogDescription>
        </DialogHeader>
        <FormRow
          label="Designation"
          htmlFor="add-designation"
          required
          error={show && !designationId ? "Choose the designation." : null}
          hint={
            options.length === 0 && !designations.isLoading
              ? "Every designation of this department is planned."
              : undefined
          }
        >
          <NativeSelect
            id="add-designation"
            value={designationId}
            onChange={setDesignationId}
            label="Designation"
            className="w-full"
            testId="add-designation"
          >
            <option value="">Choose…</option>
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        </FormRow>
        <FormRow
          label="Sanctioned headcount"
          htmlFor="add-designation-count"
          required
          error={show && bad ? "A whole number of 0 or more." : null}
        >
          <Input
            id="add-designation-count"
            type="number"
            min={0}
            value={count}
            onChange={(e) => setCount(e.target.value)}
            className="h-9 rounded-xl"
            data-testid="add-designation-count"
          />
        </FormRow>
        <ServerProblem text={problem} testId="add-designation-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={save.isPending}
            onClick={() => {
              setShow(true);
              if (!designationId || bad) return;
              save.mutate(
                {
                  positions: [
                    {
                      departmentId: department.departmentId,
                      designationId: Number(designationId),
                      branchId: department.branchId,
                      employmentType: department.employmentType,
                      sanctioned: Number(count),
                      effectiveFrom: todayIso(),
                    },
                  ],
                },
                {
                  onSuccess: () => {
                    toast({ title: "Designation added to the plan" });
                    onClose();
                  },
                  onError: (err) => setProblem(workforceErrorText(err, "The designation could not be added.")),
                },
              );
            }}
            data-testid="add-designation-save"
          >
            {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Add
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const HISTORY_PAGE = 15;

/** Every change of a sanctioned figure: what, from and to, the note, who and when. */
export function HistoryDialog({ department, onClose }: { department: number | null; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const history = useHeadcountHistory({ department, page, pageSize: HISTORY_PAGE });
  const items = history.data?.items ?? [];
  const total = history.data?.total ?? 0;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-3xl" data-testid="headcount-history">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History size={18} className="text-[#006496]" aria-hidden /> Headcount history
          </DialogTitle>
          <DialogDescription>Every change of a sanctioned figure, newest first.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto rounded-xl border border-slate-100">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Position</TableHead>
                <TableHead className="text-right">Change</TableHead>
                <TableHead className={FROM.lg}>Notes</TableHead>
                <TableHead className={LAST}>By</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.isLoading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={4} className="px-4">
                      <Skeleton className="h-8 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : history.isError ? (
                <TableRow>
                  <TableCell colSpan={4} className="px-4 py-6 text-center text-sm text-red-700">
                    {workforceErrorText(history.error, "The history could not be loaded.")}
                  </TableCell>
                </TableRow>
              ) : items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="px-4 py-6 text-center text-sm text-slate-500">
                    No change yet.
                  </TableCell>
                </TableRow>
              ) : (
                items.map((c) => (
                  <TableRow key={c.id} data-testid={`history-${c.id}`}>
                    <TableCell className={`${FIRST} max-w-[16rem]`}>
                      <p className="truncate text-sm font-medium text-slate-800">
                        {c.designationTitle ?? c.departmentName}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {joinParts(
                          c.designationTitle ? c.departmentName : null,
                          c.branchName,
                          EMPLOYMENT_TYPE_LABEL[c.employmentType],
                        )}
                      </p>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right text-sm tabular-nums">
                      {c.before ?? "—"} → <b>{c.after}</b>
                    </TableCell>
                    <TableCell className={`${FROM.lg} max-w-[14rem] truncate text-xs text-slate-600`} title={c.notes}>
                      {c.notes || muted}
                    </TableCell>
                    <TableCell className={`${LAST} whitespace-nowrap text-xs text-slate-600`}>
                      {c.changedBy ?? "—"}
                      <p className="text-[11px] text-muted-foreground">{formatWhen(c.changedAt)}</p>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        {total > HISTORY_PAGE && (
          <DataPagination
            page={page}
            totalPages={Math.max(1, Math.ceil(total / HISTORY_PAGE))}
            onPageChange={setPage}
            pageSize={HISTORY_PAGE}
            totalItems={total}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
