import { createElement, useRef, useState } from "react";
import { ToastAction, type ToastActionElement } from "@/components/ui/toast";
import { useToast } from "@/hooks/use-toast";
import {
  MISSED_GENERATE_MAX_IDS,
  changeMissedPayrollStatus,
  downloadMissedPayrollFile,
  fetchMissedPayrollBankCheck,
  generateMissedPayroll,
  useRefreshMissedPayroll,
  type MissedBankCheck,
  type MissedBatch,
  type MissedFileRequest,
  type MissedFileScope,
  type MissedGenerateResult,
  type MissedKind,
  type MissedRefusal,
  type MissedRow,
  type MissedStatusAction,
} from "@/lib/api-client/custom-hooks/missed-payroll";
import { chunk } from "../salary-slip-center/logic";
import {
  EMPTY_GENERATE,
  employeeCount,
  eligible,
  errorText,
  fallbackFileName,
  fileLabel,
  generateWording,
  mergeGenerate,
  reportTitle,
  statusWording,
  withFigures,
  type ResultReport,
  type Stage,
} from "./logic";

/** What the progress panel shows. `total` 0 = a single step with no count (a file being made, the bank check). */
export type JobProgress = { title: string; done: number; total: number };

/** A payment batch's bank check, waiting for the reader to confirm the download. */
export type BankReview = { check: MissedBankCheck; batch: MissedBatch };

/** Employees per call: the server's Generate limit, and the same for the status changes so progress moves steadily. */
export const BATCH = MISSED_GENERATE_MAX_IDS;

const PROGRESS_TITLE: Record<MissedKind, Record<MissedStatusAction, string>> = {
  production: {
    clear: "Confirming",
    unclear: "Putting back to Generated",
    discard: "Removing the generated figures of",
    done: "Finalizing",
    paid: "Marking paid",
  },
  staff: {
    clear: "Confirming",
    unclear: "Putting back to Generated",
    discard: "Removing from Missed Payroll",
    done: "Finalizing",
    paid: "Marking paid",
  },
};

type Context = {
  kind: MissedKind;
  month: number;
  year: number;
  /** "November 2026". */
  period: string;
  /** "View batch" in the toast after Mark as Paid: opens the Paid tab on that batch. */
  onPaidBatch?: (batch: MissedBatch) => void;
};

/**
 * Every long action of the page, one at a time: Generate in batches of 20 with progress, the status changes (also in
 * batches of 20, stopping at the first one the server refuses outright, e.g. a payroll run in progress; Mark as Paid in
 * ONE call, so one payment batch), the statements of a stage or a batch, and a batch's bank check before its bank file. After each action the server's refusals stay on the page until closed.
 */
export function useMissedJobs(ctx: Context) {
  const { toast } = useToast();
  const refresh = useRefreshMissedPayroll();
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [report, setReport] = useState<ResultReport | null>(null);
  const [bank, setBank] = useState<BankReview | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const { kind, month, year, period, onPaidBatch } = ctx;

  /** Runs one job; a second press while one runs does nothing. Resolves with the job's own answer. */
  const guard = async <T>(job: () => Promise<T>, fallback: T): Promise<T> => {
    if (running.current) return fallback;
    running.current = true;
    setBusy(true);
    try {
      return await job();
    } finally {
      running.current = false;
      setBusy(false);
      setProgress(null);
    }
  };

  const showReport = (title: string, items: MissedRefusal[], failed: string | null, notRun: number) =>
    setReport(items.length > 0 || failed ? { title, items, failed, notRun } : null);

  /** Generate (and save) the rows that may be generated, in batches of 20; true when anyone was generated. */
  const generate = (rows: readonly MissedRow[]) =>
    guard(async () => {
      const ids = eligible(rows, "generate", kind).map((r) => r.id);
      if (ids.length === 0) return false;
      setReport(null);
      const title = `Generating ${employeeCount(ids.length)} for ${period}`;
      let result: MissedGenerateResult = EMPTY_GENERATE;
      let failed: string | null = null;
      let done = 0;
      setProgress({ title, done: 0, total: ids.length });
      for (const batch of chunk(ids, BATCH)) {
        try {
          result = mergeGenerate(result, await generateMissedPayroll({ kind, month, year, employeeIds: batch }));
        } catch (e) {
          failed = errorText(e);
          break;
        }
        done += batch.length;
        setProgress({ title, done, total: ids.length });
      }
      await refresh();
      const notRun = Math.max(0, ids.length - result.generated.length - result.skipped.length);
      showReport(reportTitle("generate", result.skipped.length), result.skipped, failed, notRun);
      toast(generateWording(result, ids.length, period, failed));
      return result.generated.length > 0;
    }, false);

  /** Clear / Undo clear / Remove / Done / Paid for the rows in the right status; true when anyone changed. Paid goes in
   *  ONE call: the server makes one payment batch of exactly the ones it paid, named in the toast ("View batch"). */
  const change = (action: MissedStatusAction, rows: readonly MissedRow[], paidOn?: string) =>
    guard(async () => {
      const ids = eligible(rows, action, kind).map((r) => r.id);
      if (ids.length === 0) return false;
      setReport(null);
      const title = `${PROGRESS_TITLE[kind][action]} ${employeeCount(ids.length)}`;
      let changed = 0;
      let notified = 0;
      let refused: MissedRefusal[] = [];
      let failed: string | null = null;
      let batch: MissedBatch | null = null;
      let done = 0;
      setProgress({ title, done: 0, total: ids.length });
      for (const part of action === "paid" ? [ids] : chunk(ids, BATCH)) {
        try {
          const r = await changeMissedPayrollStatus(action, {
            kind,
            month,
            year,
            employeeIds: part,
            ...(action === "paid" && paidOn ? { paidOn } : {}),
          });
          changed += r.done.length;
          refused = [...refused, ...r.refused];
          notified += r.notified ?? 0;
          batch = r.batch ?? batch;
        } catch (e) {
          failed = errorText(e);
          break;
        }
        done += part.length;
        setProgress({ title, done, total: ids.length });
      }
      await refresh();
      const notRun = Math.max(0, ids.length - changed - refused.length);
      showReport(reportTitle(action, refused.length + notRun), refused, failed, notRun);
      const wording = statusWording(action, changed, refused.length, period, failed, notified, kind);
      if (action === "paid" && batch) {
        const paidBatch = batch;
        toast({
          ...wording,
          title: `${wording.title} · batch ${paidBatch.code}`,
          action: onPaidBatch
            ? // the toast's own element type (JSX would type it the same; this file has no JSX)
              (createElement(
                ToastAction,
                { altText: `View batch ${paidBatch.code}`, onClick: () => onPaidBatch(paidBatch) },
                "View batch",
              ) as unknown as ToastActionElement)
            : undefined,
        });
      } else {
        toast(wording);
      }
      return changed > 0;
    }, false);

  const fetchFile = async (scope: MissedFileScope, count: number, request: MissedFileRequest): Promise<boolean> => {
    setProgress({ title: fileLabel(request, count), done: 0, total: 0 });
    try {
      const name = await downloadMissedPayrollFile({
        kind,
        month,
        year,
        scope,
        request,
        fallbackName: fallbackFileName(request, kind, month, year),
      });
      toast({ title: "Downloaded", description: name });
      return true;
    } catch (e) {
      toast({ title: "Could not download the file", description: errorText(e), variant: "destructive" });
      return false;
    }
  };

  /** A statement of the rows with figures of one stage (only the rows at that stage go into it). */
  const download = (rows: readonly MissedRow[], request: MissedFileRequest, stage?: Stage) =>
    guard(async () => {
      const ids = withFigures(rows).map((r) => r.id);
      if (ids.length === 0) {
        toast({
          title: "Nothing to export",
          description: `Nobody of this list has figures for ${period} yet.`,
          variant: "destructive",
        });
        return;
      }
      await fetchFile({ ids, ...(stage ? { stage } : {}) }, ids.length, request);
    }, undefined);

  /** A statement of one payment batch (exactly its entries). */
  const downloadBatch = (batch: MissedBatch, request: MissedFileRequest) =>
    guard(async () => {
      await fetchFile({ batch: batch.id }, batch.employeeCount, request);
    }, undefined);

  /** A batch's bank file, its check first: the page shows who the file pays, the total and who it leaves out (and why). */
  const startBankFile = (batch: MissedBatch) =>
    guard(async () => {
      setBank(null);
      setProgress({ title: `Checking who the bank file of ${batch.code} pays`, done: 0, total: 0 });
      try {
        setBank({ check: await fetchMissedPayrollBankCheck(batch.id), batch });
      } catch (e) {
        toast({ title: "Could not check the bank file", description: errorText(e), variant: "destructive" });
      }
    }, undefined);

  /** Downloads the checked batch's bank file (again any time: only its export history grows). */
  const confirmBankFile = () =>
    guard(async () => {
      if (!bank || bank.check.included.length === 0) return;
      if (await fetchFile({ batch: bank.batch.id }, bank.check.included.length, { kind: "bank-file" })) {
        setBank(null);
        await refresh(); // the batch's export history
      }
    }, undefined);

  return {
    busy,
    progress,
    report,
    closeReport: () => setReport(null),
    bank,
    closeBank: () => setBank(null),
    generate,
    change,
    download,
    downloadBatch,
    startBankFile,
    confirmBankFile,
  };
}

export type MissedJobs = ReturnType<typeof useMissedJobs>;
