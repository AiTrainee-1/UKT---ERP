import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import {
  AlertTriangle,
  ArrowRight,
  CalendarPlus,
  CheckCircle2,
  Loader2,
  Plus,
  Save,
  Trash2,
  Upload,
  UserPlus,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useDebounced } from "@/hooks/use-debounced";
import { cn } from "@/lib/utils";
import {
  useApplicant,
  useCreateApplicant,
  useHiringSettings,
  useMoveApplicantStage,
  useOnboardingCodeCheck,
  useOpenings,
  useScheduleInterview,
  useStartOnboarding,
  useUpdateApplicant,
  useUpdateInterview,
  workforceErrorCode,
  workforceErrorText,
  workforceFieldErrors,
  type ApplicantDetail,
  type ApplicantRow,
  type ApplicantSource,
  type ApplicantStage,
  type InterviewMode,
  type InterviewRecommendation,
  type InterviewRow,
  type InterviewStatus,
  type Interviewer,
} from "@/lib/api-client/custom-hooks";
import { candidatePath } from "../../onboarding/routes";
import {
  ALL_STAGES,
  EMPTY_APPLICANT,
  INTERVIEW_MODES,
  INTERVIEW_MODE_LABEL,
  INTERVIEW_RECOMMENDATIONS,
  INTERVIEW_RECOMMENDATION_LABEL,
  SOURCES,
  SOURCE_LABEL,
  STAGE_LABEL,
  applicantBody,
  applicantProblems,
  joinParts,
  splitName,
  todayIso,
  type ApplicantForm,
} from "../logic";
import { FormRow, NativeSelect, SalaryHidden, ServerProblem, StagePill, Stars } from "../parts";

const PRIMARY = "gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]";
const str = (v: number | string | null | undefined) => (v == null ? "" : String(v));

/** Stages that are decisions (the approval right `interview_result`, as on the old Interviews page). */
export const DECISION_STAGES: readonly ApplicantStage[] = ["selected", "rejected"];

// ── Add / edit an applicant ──

function formOfApplicant(a: ApplicantRow): ApplicantForm {
  return {
    name: a.name ?? "",
    email: a.email ?? "",
    phone: a.phone ?? "",
    openingId: str(a.opening?.id),
    source: (SOURCES as string[]).includes(a.source) ? (a.source as ApplicantSource) : "other",
    referredBy: a.referredBy ?? "",
    city: a.city ?? "",
    currentCompany: a.currentCompany ?? "",
    currentDesignation: a.currentDesignation ?? "",
    experienceYears: str(a.experienceYears),
    currentCtc: str(a.currentCtc),
    expectedCtc: str(a.expectedCtc),
    noticeDays: str(a.noticeDays),
    notes: (a as ApplicantRow & { notes?: string }).notes ?? "",
  };
}

/**
 * Add an applicant (a walk-in, a referral, one from a job site) with the resume (PDF or Word, up to 5 MB), or edit one's
 * profile. The CTC fields only for a login with salary access. The server flags a duplicate (the same email or phone on
 * another open application): the new applicant is still added, with a warning.
 */
export function ApplicantDialog({
  onClose,
  existing,
  salaryVisible,
  defaultOpening,
  onCreated,
}: {
  onClose: () => void;
  existing?: ApplicantRow | null;
  salaryVisible: boolean;
  defaultOpening?: number | null;
  onCreated?: (detail: ApplicantDetail) => void;
}) {
  const { toast } = useToast();
  const create = useCreateApplicant();
  const update = useUpdateApplicant();
  const busy = create.isPending || update.isPending;
  const openings = useOpenings({ status: "published,paused,draft", page: 1, pageSize: 200 });
  const [form, setForm] = useState<ApplicantForm>(() =>
    existing
      ? formOfApplicant(existing)
      : { ...EMPTY_APPLICANT, openingId: defaultOpening ? String(defaultOpening) : "" },
  );
  const [resume, setResume] = useState<File | null>(null);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});
  const set = <K extends keyof ApplicantForm>(key: K, value: ApplicantForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const problems = { ...applicantProblems(form, existing ? null : resume, salaryVisible), ...serverFields };
  const err = (key: string) => (show ? (problems[key] ?? null) : null);
  const openingChoices = useMemo(() => {
    const rows = openings.data?.items ?? [];
    const mine = existing?.opening;
    return mine && !rows.some((o) => o.id === mine.id)
      ? [{ id: mine.id, title: mine.title, ref: mine.ref ?? "" }, ...rows]
      : rows;
  }, [openings.data, existing]);

  const submit = () => {
    setShow(true);
    setProblem(null);
    if (Object.keys(applicantProblems(form, existing ? null : resume, salaryVisible)).length > 0) return;
    const body = applicantBody(form, resume, salaryVisible);
    const onError = (e: unknown) => {
      setServerFields(workforceFieldErrors(e));
      setProblem(workforceErrorText(e, "The applicant could not be saved."));
    };
    if (existing) {
      const { resume: _r, ...patch } = body;
      update.mutate(
        { id: existing.id, data: patch },
        {
          onSuccess: () => {
            toast({ title: "Profile saved" });
            onClose();
          },
          onError,
        },
      );
      return;
    }
    create.mutate(body, {
      onSuccess: (detail) => {
        const dup = detail?.applicant?.duplicateOf;
        toast({
          title: "Applicant added",
          description: dup
            ? `Possible duplicate: ${dup.name}${dup.openingTitle ? ` (${dup.openingTitle})` : ""} has the same email or phone.`
            : undefined,
        });
        onCreated?.(detail);
        onClose();
      },
      onError,
    });
  };

  const field = (
    key: keyof ApplicantForm,
    label: string,
    opts: { type?: string; placeholder?: string; required?: boolean; wide?: boolean } = {},
  ) => (
    <FormRow
      label={label}
      htmlFor={`ap-${key}`}
      required={opts.required}
      error={err(key)}
      className={opts.wide ? "sm:col-span-2" : undefined}
    >
      <Input
        id={`ap-${key}`}
        type={opts.type ?? "text"}
        value={form[key] as string}
        onChange={(e) => set(key, e.target.value as never)}
        placeholder={opts.placeholder}
        className="h-9 rounded-xl"
        data-testid={`ap-${key}`}
      />
    </FormRow>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-2xl overflow-y-auto"
        data-testid="applicant-dialog"
      >
        <DialogHeader>
          <DialogTitle>{existing ? `Edit ${existing.name}` : "Add an applicant"}</DialogTitle>
          <DialogDescription>
            {existing
              ? "The profile HR keeps for this application."
              : "For someone who applied outside the careers page: a walk-in, a referral, a job site."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          {field("name", "Full name", { required: true, wide: true })}
          {field("email", "Email", { type: "email" })}
          {field("phone", "Mobile number", { type: "tel" })}
          <FormRow label="Job opening" htmlFor="ap-opening" required error={err("openingId")} className="sm:col-span-2">
            <NativeSelect
              id="ap-opening"
              value={form.openingId}
              onChange={(v) => set("openingId", v)}
              label="Job opening"
              className="w-full"
              testId="ap-opening"
            >
              <option value="">Choose…</option>
              {openingChoices.map((o) => (
                <option key={o.id} value={String(o.id)}>
                  {o.title}
                  {o.ref ? ` · ${o.ref}` : ""}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="Source" htmlFor="ap-source">
            <NativeSelect
              id="ap-source"
              value={form.source}
              onChange={(v) => set("source", v as ApplicantSource)}
              label="Source"
              className="w-full"
              testId="ap-source"
            >
              {SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABEL[s]}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          {form.source === "referral" ? field("referredBy", "Referred by", { required: true }) : field("city", "City")}
          {form.source === "referral" && field("city", "City")}
          {field("currentCompany", "Current company")}
          {field("currentDesignation", "Current designation")}
          {field("experienceYears", "Experience (years)", { type: "number" })}
          {field("noticeDays", "Notice period (days)", { type: "number" })}
          {salaryVisible ? (
            <>
              {field("currentCtc", "Current salary (monthly, ₹)", { type: "number" })}
              {field("expectedCtc", "Expected salary (monthly, ₹)", { type: "number" })}
            </>
          ) : (
            <div className="rounded-xl bg-slate-50 px-3 py-2 sm:col-span-2" data-testid="ap-ctc-hidden">
              <p className="text-xs font-semibold text-slate-600">Current and expected salary</p>
              <SalaryHidden />
            </div>
          )}
          {!existing && (
            <FormRow
              label="Resume"
              htmlFor="ap-resume"
              error={err("resume")}
              hint="PDF or Word (.docx), up to 5 MB. It is screened when the opening has a rule set."
              className="sm:col-span-2"
            >
              <label
                htmlFor="ap-resume"
                className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5 text-sm text-slate-600 hover:border-[#006496]"
              >
                <Upload size={15} aria-hidden />
                <span className="min-w-0 truncate">{resume ? resume.name : "Choose a file"}</span>
                {resume && (
                  <button
                    type="button"
                    className="ml-auto rounded p-1 text-slate-400 hover:text-red-600"
                    onClick={(e) => {
                      e.preventDefault();
                      setResume(null);
                    }}
                    aria-label="Remove the file"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </label>
              <input
                id="ap-resume"
                type="file"
                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="sr-only"
                onChange={(e) => setResume(e.target.files?.[0] ?? null)}
                data-testid="ap-resume"
              />
            </FormRow>
          )}
          <FormRow label="Notes" htmlFor="ap-notes" className="sm:col-span-2">
            <Textarea
              id="ap-notes"
              rows={2}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              className="rounded-xl text-sm"
              data-testid="ap-notes"
            />
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="applicant-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={busy} data-testid="ap-save">
            {busy ? <Loader2 size={14} className="animate-spin" /> : existing ? <Save size={14} /> : <Plus size={14} />}
            {existing ? "Save" : "Add applicant"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Move / reject ──

/**
 * "Move Arun from Applied to Shortlisted?": the confirmation a drag on the board (or Move) asks for, with an optional note.
 * Without `to`, the stage is chosen here.
 */
export function MoveStageDialog({
  applicant,
  to,
  canDecide,
  onClose,
}: {
  applicant: Pick<ApplicantRow, "id" | "name" | "stage">;
  to?: ApplicantStage | null;
  canDecide: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const move = useMoveApplicantStage();
  const [stage, setStage] = useState<ApplicantStage | "">(to ?? "");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const choices = ALL_STAGES.filter((s) => s !== applicant.stage && s !== "rejected");
  const blocked = !!stage && DECISION_STAGES.includes(stage) && !canDecide;

  return (
    <Dialog open onOpenChange={(o) => !o && !move.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="move-dialog">
        <DialogHeader>
          <DialogTitle>Move {applicant.name}?</DialogTitle>
          <DialogDescription>The stage change is kept in the applicant&apos;s activity.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="move-summary">
          <StagePill stage={applicant.stage} />
          <ArrowRight size={14} className="text-slate-400" aria-hidden />
          {to ? (
            <StagePill stage={to} />
          ) : (
            <NativeSelect
              value={stage}
              onChange={(v) => setStage(v as ApplicantStage)}
              label="New stage"
              className="w-44"
              testId="move-stage"
            >
              <option value="">Choose…</option>
              {choices.map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABEL[s]}
                </option>
              ))}
            </NativeSelect>
          )}
        </div>
        {blocked && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800" role="alert">
            Marking an applicant {STAGE_LABEL[stage as ApplicantStage].toLowerCase()} is a decision your role may not
            take (Account Management: Interview results).
          </p>
        )}
        <FormRow label="Note" htmlFor="move-reason" hint="Optional.">
          <Textarea
            id="move-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="move-reason"
          />
        </FormRow>
        <ServerProblem text={problem} testId="move-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={move.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={move.isPending || !stage || blocked}
            onClick={() =>
              stage &&
              move.mutate(
                { id: applicant.id, stage, reason: reason.trim() },
                {
                  onSuccess: () => {
                    toast({ title: `${applicant.name} moved to ${STAGE_LABEL[stage].toLowerCase()}` });
                    onClose();
                  },
                  onError: (err) => setProblem(workforceErrorText(err, "The stage could not be changed.")),
                },
              )
            }
            data-testid="move-confirm"
          >
            {move.isPending ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Move
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Reject with the reason (required) and, by default, the regret email. */
export function RejectDialog({
  applicant,
  onClose,
}: {
  applicant: Pick<ApplicantRow, "id" | "name" | "email">;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const move = useMoveApplicantStage();
  const [reason, setReason] = useState("");
  const [sendEmail, setSendEmail] = useState(!!applicant.email);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = reason.trim().length < 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !move.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="reject-dialog">
        <DialogHeader>
          <DialogTitle>Reject {applicant.name}?</DialogTitle>
          <DialogDescription>The application is closed; it stays in the list under Rejected.</DialogDescription>
        </DialogHeader>
        <FormRow
          label="Reason"
          htmlFor="reject-reason"
          required
          error={show && missing ? "Write why the applicant is rejected." : null}
        >
          <Textarea
            id="reject-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            placeholder="For HR's records; it is not put in the email."
            data-testid="reject-reason"
          />
        </FormRow>
        <label
          className={cn(
            "flex items-start gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-sm",
            !applicant.email && "opacity-60",
          )}
        >
          <input
            type="checkbox"
            checked={sendEmail}
            disabled={!applicant.email}
            onChange={(e) => setSendEmail(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-[#006496]"
            data-testid="reject-email"
          />
          <span>
            <b className="text-slate-900">Send the regret email</b>
            <span className="block text-xs text-slate-500">
              {applicant.email
                ? `To ${applicant.email}, from the recruitment email templates.`
                : "No email address on file."}
            </span>
          </span>
        </label>
        <ServerProblem text={problem} testId="reject-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={move.isPending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="gap-1.5"
            disabled={move.isPending}
            onClick={() => {
              setShow(true);
              if (missing) return;
              move.mutate(
                { id: applicant.id, stage: "rejected", reason: reason.trim(), sendEmail },
                {
                  onSuccess: () => {
                    toast({
                      title: `${applicant.name} rejected`,
                      description: sendEmail ? "The regret email is on its way." : undefined,
                    });
                    onClose();
                  },
                  onError: (err) => setProblem(workforceErrorText(err, "The applicant could not be rejected.")),
                },
              );
            }}
            data-testid="reject-confirm"
          >
            {move.isPending ? <Loader2 size={14} className="animate-spin" /> : <XCircle size={14} />} Reject
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Interviews ──

const localNow = (addDays = 1) => {
  const d = new Date();
  d.setDate(d.getDate() + addDays);
  d.setHours(10, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * Schedule an interview round: title, date and time, duration (Settings' default), in person / phone / video with the
 * place or link, the interviewers (name and email), and the invitation email (with the calendar file) to the applicant.
 */
export function ScheduleInterviewDialog({
  applicant,
  nextRound,
  onClose,
}: {
  applicant: Pick<ApplicantRow, "id" | "name" | "email">;
  /** Without it (a list row), the applicant's rounds are read to find the next one. */
  nextRound?: number;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const schedule = useScheduleInterview();
  const settings = useHiringSettings({ quiet: true });
  const detail = useApplicant(nextRound == null ? applicant.id : null);
  const round = nextRound ?? Math.max(0, ...(detail.data?.interviews ?? []).map((i) => i.round || 0)) + 1;
  const [titleText, setTitle] = useState<string | null>(null);
  const title = titleText ?? `Round ${round} interview`;
  const [at, setAt] = useState(localNow());
  const [duration, setDuration] = useState("");
  const [mode, setMode] = useState<InterviewMode>("in_person");
  const [place, setPlace] = useState("");
  const [people, setPeople] = useState<Interviewer[]>([{ name: "", email: "" }]);
  const [sendInvite, setSendInvite] = useState(!!applicant.email);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const minutes = duration || String(settings.data?.defaultInterviewMinutes ?? 30);

  const problems: Record<string, string> = {};
  if (!title.trim()) problems.title = "Name the round.";
  if (!at) problems.at = "Choose the date and time.";
  else if (new Date(at).getTime() < Date.now() - 60_000) problems.at = "This time is already past.";
  if (!/^\d+$/.test(minutes) || Number(minutes) < 5 || Number(minutes) > 480) problems.duration = "5 to 480 minutes.";
  if (mode !== "phone" && !place.trim()) problems.place = mode === "video" ? "Paste the meeting link." : "Where is it?";
  const named = people.filter((p) => p.name.trim());
  if (named.length === 0) problems.people = "Add at least one interviewer.";
  if (people.some((p) => p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim())))
    problems.people = "An interviewer's email is not valid.";
  const err = (k: string) => (show ? (problems[k] ?? null) : null);

  return (
    <Dialog open onOpenChange={(o) => !o && !schedule.isPending && onClose()}>
      <DialogContent
        className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-lg overflow-y-auto"
        data-testid="schedule-dialog"
      >
        <DialogHeader>
          <DialogTitle>Schedule an interview</DialogTitle>
          <DialogDescription>
            {applicant.name}, round {round}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormRow label="Title" htmlFor="iv-title" required error={err("title")} className="sm:col-span-2">
            <Input
              id="iv-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="iv-title"
            />
          </FormRow>
          <FormRow label="Date and time" htmlFor="iv-at" required error={err("at")}>
            <Input
              id="iv-at"
              type="datetime-local"
              value={at}
              onChange={(e) => setAt(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="iv-at"
            />
          </FormRow>
          <FormRow label="Duration (minutes)" htmlFor="iv-duration" required error={err("duration")}>
            <Input
              id="iv-duration"
              type="number"
              min={5}
              value={minutes}
              onChange={(e) => setDuration(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="iv-duration"
            />
          </FormRow>
          <FormRow label="How" htmlFor="iv-mode">
            <NativeSelect
              id="iv-mode"
              value={mode}
              onChange={(v) => setMode(v as InterviewMode)}
              label="How"
              className="w-full"
              testId="iv-mode"
            >
              {INTERVIEW_MODES.map((m) => (
                <option key={m} value={m}>
                  {INTERVIEW_MODE_LABEL[m]}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow
            label={mode === "video" ? "Meeting link" : mode === "phone" ? "Phone number to call (optional)" : "Place"}
            htmlFor="iv-place"
            required={mode !== "phone"}
            error={err("place")}
          >
            <Input
              id="iv-place"
              value={place}
              onChange={(e) => setPlace(e.target.value)}
              className="h-9 rounded-xl"
              data-testid="iv-place"
            />
          </FormRow>
          <div className="space-y-1.5 sm:col-span-2">
            <p className="text-xs font-semibold text-slate-600">
              Interviewers <span className="text-red-500">*</span>
            </p>
            {people.map((p, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  value={p.name}
                  onChange={(e) =>
                    setPeople((list) => list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
                  }
                  placeholder="Name"
                  aria-label={`Interviewer ${i + 1} name`}
                  className="h-9 min-w-0 flex-1 rounded-xl"
                  data-testid={`iv-person-${i}`}
                />
                <Input
                  value={p.email ?? ""}
                  onChange={(e) =>
                    setPeople((list) => list.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))
                  }
                  placeholder="Email (optional)"
                  aria-label={`Interviewer ${i + 1} email`}
                  className="h-9 min-w-0 flex-1 rounded-xl"
                  data-testid={`iv-person-email-${i}`}
                />
                {people.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-slate-400 hover:text-red-600"
                    onClick={() => setPeople((list) => list.filter((_, j) => j !== i))}
                    aria-label={`Remove interviewer ${i + 1}`}
                  >
                    <Trash2 size={14} />
                  </Button>
                )}
              </div>
            ))}
            {err("people") && (
              <p role="alert" className="text-xs font-medium text-red-600">
                {err("people")}
              </p>
            )}
            {people.length < 6 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs"
                onClick={() => setPeople((list) => [...list, { name: "", email: "" }])}
              >
                <Plus size={12} /> Another interviewer
              </Button>
            )}
          </div>
          <label
            className={cn(
              "flex items-start gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-sm sm:col-span-2",
              !applicant.email && "opacity-60",
            )}
          >
            <input
              type="checkbox"
              checked={sendInvite}
              disabled={!applicant.email}
              onChange={(e) => setSendInvite(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#006496]"
              data-testid="iv-invite"
            />
            <span>
              <b className="text-slate-900">Email the invitation</b>
              <span className="block text-xs text-slate-500">
                {applicant.email ? `To ${applicant.email}, with a calendar file.` : "No email address on file."}
              </span>
            </span>
          </label>
        </div>
        <ServerProblem text={problem} testId="schedule-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={schedule.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={schedule.isPending}
            onClick={() => {
              setShow(true);
              if (Object.keys(problems).length > 0) return;
              schedule.mutate(
                {
                  id: applicant.id,
                  data: {
                    round,
                    title: title.trim(),
                    scheduledAt: at,
                    durationMin: Number(minutes),
                    mode,
                    locationOrLink: place.trim(),
                    interviewers: named.map((p) => ({
                      name: p.name.trim(),
                      ...(p.email?.trim() ? { email: p.email.trim() } : {}),
                    })),
                    sendInvite,
                  },
                },
                {
                  onSuccess: () => {
                    toast({
                      title: "Interview scheduled",
                      description: sendInvite ? "The invitation is on its way." : undefined,
                    });
                    onClose();
                  },
                  onError: (e) => setProblem(workforceErrorText(e, "The interview could not be scheduled.")),
                },
              );
            }}
            data-testid="iv-save"
          >
            {schedule.isPending ? <Loader2 size={14} className="animate-spin" /> : <CalendarPlus size={14} />} Schedule
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Record how an interview went (done: feedback, rating, recommendation), or that it was cancelled / missed. */
export function InterviewOutcomeDialog({ interview, onClose }: { interview: InterviewRow; onClose: () => void }) {
  const { toast } = useToast();
  const update = useUpdateInterview();
  const [status, setStatus] = useState<InterviewStatus>(
    interview.status === "scheduled" ? "completed" : interview.status,
  );
  const [feedback, setFeedback] = useState(interview.feedback ?? "");
  const [rating, setRating] = useState<number>(interview.rating ?? 0);
  const [recommendation, setRecommendation] = useState<InterviewRecommendation | "">(interview.recommendation ?? "");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const done = status === "completed";
  const missing = done
    ? feedback.trim().length < 3 || !recommendation
    : status === "cancelled" && feedback.trim().length < 3;

  return (
    <Dialog open onOpenChange={(o) => !o && !update.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="outcome-dialog">
        <DialogHeader>
          <DialogTitle>{interview.title}</DialogTitle>
          <DialogDescription>{joinParts(`Round ${interview.round}`, interview.applicant?.name)}</DialogDescription>
        </DialogHeader>
        <FormRow label="What happened" htmlFor="outcome-status">
          <NativeSelect
            id="outcome-status"
            value={status}
            onChange={(v) => setStatus(v as InterviewStatus)}
            label="What happened"
            className="w-full"
            testId="outcome-status"
          >
            <option value="completed">It took place</option>
            <option value="no_show">The applicant did not attend</option>
            <option value="cancelled">It was cancelled</option>
          </NativeSelect>
        </FormRow>
        {done && (
          <>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-slate-600">Rating</span>
              <Stars value={rating} onChange={setRating} testId="outcome-rating" />
            </div>
            <FormRow
              label="Recommendation"
              htmlFor="outcome-rec"
              required
              error={show && !recommendation ? "Choose one." : null}
            >
              <NativeSelect
                id="outcome-rec"
                value={recommendation}
                onChange={(v) => setRecommendation(v as InterviewRecommendation)}
                label="Recommendation"
                className="w-full"
                testId="outcome-rec"
              >
                <option value="">Choose…</option>
                {INTERVIEW_RECOMMENDATIONS.map((r) => (
                  <option key={r} value={r}>
                    {INTERVIEW_RECOMMENDATION_LABEL[r]}
                  </option>
                ))}
              </NativeSelect>
            </FormRow>
          </>
        )}
        <FormRow
          label={done ? "Feedback" : status === "cancelled" ? "Why it was cancelled" : "Note"}
          htmlFor="outcome-feedback"
          required={done || status === "cancelled"}
          error={
            show && missing && feedback.trim().length < 3 && (done || status === "cancelled")
              ? "Write a few words."
              : null
          }
        >
          <Textarea
            id="outcome-feedback"
            rows={4}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="outcome-feedback"
          />
        </FormRow>
        <ServerProblem text={problem} testId="outcome-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={update.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={update.isPending}
            onClick={() => {
              setShow(true);
              if (missing) return;
              update.mutate(
                {
                  id: interview.id,
                  // a cancellation's note is its reason (the server needs one); otherwise it is the feedback
                  data:
                    status === "cancelled"
                      ? { status, reason: feedback.trim() }
                      : {
                          status,
                          feedback: feedback.trim(),
                          ...(done ? { rating: rating || null, recommendation: recommendation || null } : {}),
                        },
                },
                {
                  onSuccess: () => {
                    toast({ title: "Interview updated" });
                    onClose();
                  },
                  onError: (e) => setProblem(workforceErrorText(e, "The interview could not be updated.")),
                },
              );
            }}
            data-testid="outcome-save"
          >
            {update.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Start onboarding ──

/**
 * Hands a selected staff applicant to Staff Onboarding (Phase 2): the candidate is created from the applicant (name, email,
 * phone, source) and the opening (department, designation, unit); HR gives the proposed employee code (checked as it is
 * typed) and the expected joining date. The onboarding invitation then goes out as for any candidate.
 */
export function StartOnboardingDialog({ detail, onClose }: { detail: ApplicantDetail; onClose: () => void }) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const start = useStartOnboarding();
  const a = detail.applicant;
  const name = splitName(a.name);
  const [code, setCode] = useState("");
  const [joining, setJoining] = useState("");
  const [notes, setNotes] = useState("");
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const typed = useDebounced(code.trim(), 400);
  const check = useOnboardingCodeCheck(typed, /^\d{3,10}$/.test(typed));
  useEffect(() => setProblem(null), [code, joining]);

  const codeProblem = !code.trim()
    ? "Give the proposed employee code."
    : !/^\d{3,10}$/.test(code.trim())
      ? "Digits only (3 to 10)."
      : check.data && !check.data.available
        ? (check.data.reason ?? "This code is taken.")
        : null;
  const joinProblem = !joining
    ? "Choose the expected joining date."
    : joining < todayIso()
      ? "The date is already past."
      : null;

  return (
    <Dialog open onOpenChange={(o) => !o && !start.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg" data-testid="start-onboarding-dialog">
        <DialogHeader>
          <DialogTitle>Start onboarding</DialogTitle>
          <DialogDescription>
            {a.name} becomes a Staff Onboarding candidate; the invitation to fill the onboarding form goes out from
            there.
          </DialogDescription>
        </DialogHeader>
        <dl
          className="grid gap-x-4 gap-y-2 rounded-xl bg-slate-50 px-3.5 py-3 text-xs sm:grid-cols-2"
          data-testid="start-onboarding-prefill"
        >
          <div>
            <dt className="text-slate-500">First name · last name</dt>
            <dd className="font-medium text-slate-800">
              {name.firstName || "—"} · {name.lastName || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Email · mobile</dt>
            <dd className="font-medium text-slate-800 [overflow-wrap:anywhere]">
              {joinParts(a.email, a.phone) || "—"}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-slate-500">Job opening</dt>
            <dd className="font-medium text-slate-800">{a.opening?.title ?? "—"}</dd>
          </div>
        </dl>
        <FormRow
          label="Proposed employee code"
          htmlFor="so-code"
          required
          error={show || (check.data && !check.data.available) ? codeProblem : null}
          hint={check.isFetching ? "Checking…" : check.data?.available ? "Free to use." : undefined}
        >
          <Input
            id="so-code"
            inputMode="numeric"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="h-9 rounded-xl font-mono"
            data-testid="so-code"
          />
        </FormRow>
        <FormRow label="Expected joining date" htmlFor="so-joining" required error={show ? joinProblem : null}>
          <Input
            id="so-joining"
            type="date"
            min={todayIso()}
            value={joining}
            onChange={(e) => setJoining(e.target.value)}
            className="h-9 rounded-xl"
            data-testid="so-joining"
          />
        </FormRow>
        <FormRow label="Notes for onboarding" htmlFor="so-notes">
          <Textarea
            id="so-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="so-notes"
          />
        </FormRow>
        <ServerProblem text={problem} testId="start-onboarding-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={start.isPending}>
            Cancel
          </Button>
          <Button
            className={PRIMARY}
            disabled={start.isPending}
            onClick={() => {
              setShow(true);
              if (codeProblem || joinProblem) return;
              start.mutate(
                {
                  id: a.id,
                  data: {
                    proposedEmployeeCode: code.trim(),
                    expectedJoiningDate: joining,
                    ...(notes.trim() ? { notes: notes.trim() } : {}),
                  },
                },
                {
                  onSuccess: (res) => {
                    toast({
                      title: "Onboarding started",
                      description: res?.refNo ? `Candidate ${res.refNo}` : undefined,
                    });
                    onClose();
                    if (res?.onboardingCandidateId) navigate(candidatePath(res.onboardingCandidateId));
                  },
                  onError: (e) =>
                    setProblem(
                      workforceErrorCode(e) === "not_staff"
                        ? "Only staff applicants go to Staff Onboarding."
                        : workforceErrorText(e, "The onboarding could not be started."),
                    ),
                },
              );
            }}
            data-testid="so-confirm"
          >
            {start.isPending ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />} Start onboarding
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The duplicate warning on an applicant's page. */
export function DuplicateNote({ dup, onOpen }: { dup: NonNullable<ApplicantRow["duplicateOf"]>; onOpen: () => void }) {
  return (
    <p
      className="mt-1 flex flex-wrap items-center gap-1 text-xs font-medium text-amber-700"
      data-testid="duplicate-note"
    >
      <AlertTriangle size={12} aria-hidden /> Possible duplicate: {dup.name}
      {dup.openingTitle ? ` (${dup.openingTitle})` : ""} has the same email or phone.
      <button type="button" className="font-semibold underline" onClick={onOpen}>
        Open it
      </button>
    </p>
  );
}
