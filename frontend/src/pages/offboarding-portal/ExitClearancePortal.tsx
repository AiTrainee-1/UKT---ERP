import { useEffect, useRef, useState } from "react";
import { useRoute } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, FileUp, Loader2, LogOut, Send } from "lucide-react";
import { OtpGate, type PortalGateContext } from "@/components/hr-automation/portal/OtpGate";
import { PORTAL_CARD, PORTAL_HEADING_FONT, PortalShell } from "@/components/hr-automation/portal/PortalShell";
import { Skeleton } from "@/components/ui/skeleton";
import {
  EXIT_CLEARANCE_PURPOSE,
  clearancePortalKey,
  decideClearancePortalTask,
  useClearancePortalState,
  type ClearancePortalTask,
  type ClearanceStatus,
} from "@/lib/api-client/custom-hooks";
import { cn } from "@/lib/utils";
import { exitDate, exitTranslator, type ExitLanguage, type ExitStringKey, type ExitTranslate } from "./i18n";
import {
  CLEARANCE_TONE,
  INPUT,
  PRIMARY_BUTTON,
  LanguageSwitch,
  PortalField,
  PortalPill,
  SECONDARY_BUTTON,
  isExpired,
  portalErrorText,
} from "./parts";

const MAX_BYTES = 10 * 1024 * 1024;
const STATUS_ORDER: ClearanceStatus[] = ["cleared", "pending", "issue_found", "not_applicable"];

/** One clearance task: what to check, the answer so far, and (while it may be decided) the four answers, remarks, a
 *  file and the representative's name. */
function TaskCard({
  task,
  canDecide,
  statuses,
  token,
  session,
  t,
  lang,
  onSaved,
  onExpired,
}: {
  task: ClearancePortalTask;
  canDecide: boolean;
  statuses: ClearanceStatus[];
  token: string;
  session: string;
  t: ExitTranslate;
  lang: ExitLanguage;
  onSaved: (next: Awaited<ReturnType<typeof decideClearancePortalTask>>) => void;
  onExpired: () => void;
}) {
  const answered = task.status !== "pending" || !!task.decidedAt;
  const [editing, setEditing] = useState(!answered);
  const [status, setStatus] = useState<ClearanceStatus | null>(answered ? task.status : null);
  const [remarks, setRemarks] = useState(task.remarks ?? "");
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setRemarks(task.remarks ?? "");
  }, [task.remarks]);
  const remarksProblem = status === "issue_found" && remarks.trim().length < 3 ? t("remarksNeeded") : null;
  const fileProblem = file && file.size > MAX_BYTES ? t("fileTooBig") : null;

  const submit = async () => {
    setTried(true);
    if (!status || remarksProblem || fileProblem) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await decideClearancePortalTask(token, session, {
        taskId: task.id,
        status,
        remarks: remarks.trim(),
        name: name.trim(),
        file,
      });
      onSaved(next);
      setSaved(true);
      setEditing(false);
      setFile(null);
    } catch (err) {
      if (isExpired(err)) onExpired();
      else setProblem(portalErrorText(err, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 p-4" data-testid={`task-${task.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-slate-900">{task.label}</h3>
          {task.instructions && <p className="text-sm text-slate-600">{task.instructions}</p>}
        </div>
        <PortalPill tone={CLEARANCE_TONE[task.status] ?? "grey"} testId={`task-status-${task.id}`}>
          {t(`clear_${task.status}` as ExitStringKey)}
        </PortalPill>
      </div>
      {task.decidedAt && (
        <p className="text-xs text-slate-500">
          {t("answeredBy", { name: task.decidedBy ?? "—", date: exitDate(task.decidedAt.slice(0, 10), lang) })}
          {task.file ? ` · ${task.file.name}` : ""}
        </p>
      )}
      {saved && (
        <p
          className="flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800"
          data-testid={`task-saved-${task.id}`}
        >
          <CheckCircle2 size={15} aria-hidden /> {t("clearanceSaved")}
        </p>
      )}
      {!canDecide ? (
        <p className="text-sm text-slate-500">{t("clearanceClosed")}</p>
      ) : !editing ? (
        <button
          type="button"
          className={SECONDARY_BUTTON}
          onClick={() => setEditing(true)}
          data-testid={`task-change-${task.id}`}
        >
          {t("changeAnswer")}
        </button>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">{t("clearanceTaskIntro")}</p>
          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-slate-600">{t("yourDecision")}</p>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("yourDecision")}>
              {statuses.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={status === s}
                  onClick={() => setStatus(s)}
                  className={cn(
                    "min-h-12 rounded-xl border px-3 text-sm font-semibold",
                    status === s
                      ? "border-[#006496] bg-[#006496] text-white"
                      : "border-slate-300 text-slate-700 hover:bg-slate-50",
                  )}
                  data-testid={`task-${task.id}-${s}`}
                >
                  {t(`clear_${s}` as ExitStringKey)}
                </button>
              ))}
            </div>
            {tried && !status && (
              <p role="alert" className="text-xs font-medium text-red-600">
                {t("chooseAnswer")}
              </p>
            )}
          </div>
          <PortalField label={t("remarks")} htmlFor={`remarks-${task.id}`} error={tried ? remarksProblem : null}>
            <textarea
              id={`remarks-${task.id}`}
              rows={3}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              className={cn(INPUT, "py-2")}
              data-testid={`task-remarks-${task.id}`}
            />
          </PortalField>
          <PortalField label={t("attach")} htmlFor={`file-${task.id}`} error={fileProblem}>
            <input
              ref={fileRef}
              id={`file-${task.id}`}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png"
              className="sr-only"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              data-testid={`task-file-${task.id}`}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className={cn(SECONDARY_BUTTON, "w-full justify-start")}
            >
              <FileUp size={15} aria-hidden /> <span className="truncate">{file ? file.name : t("attach")}</span>
            </button>
          </PortalField>
          <PortalField label={t("yourName")} htmlFor={`name-${task.id}`}>
            <input
              id={`name-${task.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={INPUT}
              data-testid={`task-name-${task.id}`}
            />
          </PortalField>
          {problem && (
            <p
              role="alert"
              className="rounded-xl bg-red-50 px-3 py-2.5 text-sm text-red-700"
              data-testid={`task-error-${task.id}`}
            >
              {problem}
            </p>
          )}
          <button
            type="button"
            className={cn(PRIMARY_BUTTON, "w-full sm:w-auto")}
            disabled={busy}
            onClick={submit}
            data-testid={`task-submit-${task.id}`}
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} {t("submitClearance")}
          </button>
        </div>
      )}
    </section>
  );
}

function ClearanceApp({ token, ctx }: { token: string; ctx: PortalGateContext }) {
  const queryClient = useQueryClient();
  const { session, expire, logout } = ctx;
  const query = useClearancePortalState(token, session);
  const [lang, setLang] = useState<ExitLanguage>("en");
  const t = exitTranslator(lang);
  const state = query.data;
  const ended = query.isError && isExpired(query.error);
  useEffect(() => {
    if (ended) expire();
  }, [ended, expire]);

  if (query.isLoading)
    return (
      <PortalShell company={ctx.info.company} portalName={t("clearancePortalName")}>
        <div className={cn(PORTAL_CARD, "space-y-3 p-6")} data-testid="clearance-loading">
          <Skeleton className="h-6 w-1/2" />
          <Skeleton className="h-32 w-full" />
        </div>
      </PortalShell>
    );
  if (query.isError || !state)
    return (
      <PortalShell company={ctx.info.company} portalName={t("clearancePortalName")}>
        <div className={cn(PORTAL_CARD, "space-y-3 p-7 text-center")} role="alert" data-testid="clearance-error">
          <AlertTriangle size={24} className="mx-auto text-rose-500" aria-hidden />
          <p className="text-sm text-slate-700">{portalErrorText(query.error, t("loadFailed"))}</p>
          <button type="button" onClick={() => void query.refetch()} className={SECONDARY_BUTTON}>
            {t("retry")}
          </button>
        </div>
      </PortalShell>
    );

  const emp = state.employee;
  const statuses = (state.statuses?.length ? state.statuses.map((s) => s.key) : STATUS_ORDER)
    .slice()
    .sort((a, b) => STATUS_ORDER.indexOf(a) - STATUS_ORDER.indexOf(b));
  return (
    <PortalShell company={ctx.info.company} portalName={t("clearancePortalName")}>
      <div className={cn(PORTAL_CARD, "overflow-hidden")} data-testid="clearance-portal" data-lang={lang}>
        <div className="space-y-2 border-b border-slate-100 p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-[#006496]">
              {t("clearanceDept", { dept: state.department.label })}
            </p>
            <div className="flex items-center gap-1.5">
              <LanguageSwitch value={lang} onChange={setLang} t={t} />
              {session && (
                <button
                  type="button"
                  onClick={() => void logout()}
                  className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2 text-xs font-semibold text-slate-500 hover:bg-slate-100"
                  aria-label={t("signOut")}
                >
                  <LogOut size={13} aria-hidden />
                </button>
              )}
            </div>
          </div>
          <h1
            className="text-lg font-bold text-slate-900"
            style={{ fontFamily: PORTAL_HEADING_FONT }}
            data-testid="clearance-for"
          >
            {t("clearanceFor", { name: emp.name })}
          </h1>
          <p className="text-xs text-slate-500">
            {t("codeLine", { code: emp.code })}
            {emp.designation ? ` · ${emp.designation}` : ""}
            {emp.department ? ` · ${emp.department}` : ""}
          </p>
          <p className="text-xs text-slate-500">
            {t("clearanceLwd", { date: exitDate(emp.lastWorkingDate, lang) })} · {t("refLine", { ref: emp.refNo })}
          </p>
        </div>
        <div className="space-y-3 p-4 sm:p-6">
          {state.tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              canDecide={state.canDecide}
              statuses={statuses}
              token={token}
              session={session}
              t={t}
              lang={lang}
              onSaved={(next) => queryClient.setQueryData(clearancePortalKey(token, session), next)}
              onExpired={expire}
            />
          ))}
        </div>
      </div>
    </PortalShell>
  );
}

/**
 * /exit-clearance/:token: a department representative's clearance of a leaving employee (Phase 3, 2026-11-28; the
 * owner's "External department clearance portal", like the Auditor portal): the employee, the task with what to check,
 * Cleared / Pending / Issue found / Not applicable with remarks and an optional document. Behind the phase 1 code gate
 * (purpose "exit_clearance"); mobile first, English and Tamil. The department's reminders stop once it answers.
 */
export default function ExitClearancePortal() {
  const [, params] = useRoute("/exit-clearance/:token");
  const token = params?.token ?? "";
  return (
    <OtpGate purpose={EXIT_CLEARANCE_PURPOSE} token={token} portalName="Exit clearance">
      {(ctx) => <ClearanceApp token={token} ctx={ctx} />}
    </OtpGate>
  );
}
