import { useEffect, useState } from "react";
import {
  Bot,
  CalendarPlus,
  CheckCircle2,
  Download,
  FileText,
  Info,
  Loader2,
  MessageSquareText,
  MinusCircle,
  Pencil,
  Send,
  ShieldCheck,
  Video,
} from "lucide-react";
import { formatWhen } from "@/components/hr-automation/shared";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  useApplicantResume,
  useResendInterviewInvite,
  useScreenApplicant,
  workforceErrorText,
  type ApplicantDetail,
  type InterviewRow,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  INTERVIEW_MODE_LABEL,
  INTERVIEW_RECOMMENDATION_LABEL,
  STAGE_LABEL,
  experienceRange,
  formatSlot,
  joinParts,
  rupees,
  sourceLabel,
} from "../logic";
import { Detail, EngineBadge, InterviewStatusPill, RecommendationPill, SalaryHidden, ScoreChip, Stars } from "../parts";

// ── Profile ──

export function ProfileTab({
  detail,
  canEdit,
  onEdit,
}: {
  detail: ApplicantDetail;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const a = detail.applicant;
  const salaryHidden = a.salaryHidden || detail.salaryVisible === false;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]" data-testid="profile-tab">
      <div className="space-y-4">
        <section className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">Profile</h3>
            {canEdit && (
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs"
                onClick={onEdit}
                data-testid="profile-edit"
              >
                <Pencil size={12} /> Edit
              </Button>
            )}
          </div>
          <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            <Detail label="Email">{a.email}</Detail>
            <Detail label="Mobile">{a.phone}</Detail>
            <Detail label="City">{a.city}</Detail>
            <Detail label="Current company">{a.currentCompany}</Detail>
            <Detail label="Current designation">{a.currentDesignation}</Detail>
            <Detail label="Experience">
              {a.experienceYears != null ? experienceRange(a.experienceYears, a.experienceYears) : "—"}
            </Detail>
            <Detail label="Current salary (monthly)" testId="profile-current-ctc">
              {salaryHidden ? <SalaryHidden /> : rupees(a.currentCtc)}
            </Detail>
            <Detail label="Expected salary (monthly)" testId="profile-expected-ctc">
              {salaryHidden ? <SalaryHidden /> : rupees(a.expectedCtc)}
            </Detail>
            <Detail label="Notice period">{a.noticeDays != null ? `${a.noticeDays} days` : "—"}</Detail>
            <Detail label="Source">
              {joinParts(sourceLabel(a.source), a.referredBy ? `referred by ${a.referredBy}` : null)}
            </Detail>
            <Detail label="Applied on">{formatWhen(a.createdAt)}</Detail>
            <Detail label="HR owner">{a.owner}</Detail>
            <Detail label="Consent to keep the data">{a.consentAt ? formatWhen(a.consentAt) : "—"}</Detail>
          </dl>
          {a.tags?.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {a.tags.map((t) => (
                <span key={t} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                  {t}
                </span>
              ))}
            </div>
          )}
        </section>
        {(a.coverLetter || a.notes) && (
          <section className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-4">
            {a.coverLetter && (
              <>
                <h3 className="mb-1 text-sm font-bold text-slate-900">Cover letter</h3>
                <p className="whitespace-pre-line text-sm leading-relaxed text-slate-700 [overflow-wrap:anywhere]">
                  {a.coverLetter}
                </p>
              </>
            )}
            {a.notes && (
              <>
                <h3 className={cn("mb-1 text-sm font-bold text-slate-900", a.coverLetter && "mt-4")}>HR notes</h3>
                <p className="whitespace-pre-line text-sm text-slate-700">{a.notes}</p>
              </>
            )}
          </section>
        )}
      </div>
      <section
        className="clay-card h-fit rounded-2xl border border-slate-100 bg-white px-5 py-4"
        data-testid="stage-history"
      >
        <h3 className="mb-3 text-sm font-bold text-slate-900">Stages</h3>
        {(detail.stageHistory ?? []).length === 0 ? (
          <p className="text-sm text-slate-500">No change yet.</p>
        ) : (
          <ol className="space-y-2.5">
            {detail.stageHistory.map((h, i) => (
              <li key={`${h.stage}-${i}`} className="flex items-start gap-2.5">
                <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800">{STAGE_LABEL[h.stage] ?? h.stage}</p>
                  <p className="text-[11px] text-muted-foreground">{joinParts(formatWhen(h.at), h.by)}</p>
                  {h.reason && <p className="mt-0.5 text-xs text-slate-600">{h.reason}</p>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

// ── Resume ──

/** The resume: a PDF in the page's own viewer (the file comes with the HR login, never a public link), a Word file to
 *  download, and the text read from it. */
export function ResumeTab({ detail }: { detail: ApplicantDetail }) {
  const file = detail.resume;
  const isPdf = !!file && (file.contentType === "application/pdf" || file.filename.toLowerCase().endsWith(".pdf"));
  const blob = useApplicantResume(detail.applicant.id, !!file);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!(blob.data instanceof Blob) || typeof URL.createObjectURL !== "function") return;
    const made = URL.createObjectURL(blob.data);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob.data]);

  if (!file) {
    return (
      <EmptyNote
        icon={FileText}
        title="No resume on file"
        hint="This applicant was added without a resume, so there is nothing to show or screen."
        testId="resume-none"
      />
    );
  }
  return (
    <div className="space-y-3" data-testid="resume-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 truncate text-sm text-slate-700">
          <FileText size={14} className="mr-1 inline text-slate-400" aria-hidden />
          {file.filename}
          {file.size ? <span className="text-slate-400"> · {Math.max(1, Math.round(file.size / 1024))} KB</span> : null}
        </p>
        {url && (
          <Button asChild size="sm" variant="outline" className="gap-1.5">
            <a href={url} download={file.filename} data-testid="resume-download">
              <Download size={13} /> Download
            </a>
          </Button>
        )}
      </div>
      {blob.isLoading ? (
        <div className="flex h-64 items-center justify-center rounded-2xl border border-slate-100 bg-white">
          <Loader2 size={20} className="animate-spin text-slate-400" aria-label="Loading the resume" />
        </div>
      ) : blob.isError ? (
        <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
          {workforceErrorText(blob.error, "The resume could not be opened.")}
        </p>
      ) : isPdf && url ? (
        <iframe
          src={url}
          title={`Resume of ${detail.applicant.name}`}
          className="h-[75vh] w-full rounded-2xl border border-slate-200 bg-white"
          data-testid="resume-viewer"
        />
      ) : (
        <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600">
          A Word file cannot be shown here: download it to read it.
        </p>
      )}
      {detail.applicant.resumeText && (
        <details className="rounded-2xl border border-slate-100 bg-white px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold text-slate-800">
            The text read from the resume
          </summary>
          <pre className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-slate-600 [overflow-wrap:anywhere]">
            {detail.applicant.resumeText}
          </pre>
        </details>
      )}
    </div>
  );
}

// ── Screening ──

/** The breakdown's numeric parts (skills 80, experience 60 ...), whatever shape the engine gave. */
function breakdownRows(breakdown: Record<string, unknown> | null): { key: string; score: number }[] {
  if (!breakdown) return [];
  const source = (breakdown.components as Record<string, unknown> | undefined) ?? breakdown;
  const out: { key: string; score: number }[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (key === "total") continue;
    const score =
      typeof value === "number"
        ? value
        : value && typeof value === "object" && typeof (value as { score?: unknown }).score === "number"
          ? (value as { score: number }).score
          : null;
    if (score != null && Number.isFinite(score)) out.push({ key, score: Math.max(0, Math.min(100, score)) });
  }
  return out;
}

const words = (key: string) => {
  const t = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** The AI screening: the score, the recommendation, which engine scored it, the summary, strengths and gaps, and
 *  "Re-screen with AI". A clear note when the local engine scored it alone (AI off, its daily limit, or Gemini failed). */
export function ScreeningTab({ detail, canEdit }: { detail: ApplicantDetail; canEdit: boolean }) {
  const { toast } = useToast();
  const screen = useScreenApplicant();
  const s = detail.screening;
  const rescreen = () =>
    screen.mutate(
      { id: detail.applicant.id },
      {
        onSuccess: (res) =>
          toast({
            title: "Screened again",
            description:
              res?.screening?.engine === "local" ? "The AI was not used: the local engine scored it." : undefined,
          }),
        onError: (err) =>
          toast({
            title: "Couldn't screen the resume",
            description: workforceErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );
  const button = canEdit && (
    <Button
      size="sm"
      className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
      onClick={rescreen}
      disabled={screen.isPending || !detail.resume}
      data-testid="rescreen"
    >
      {screen.isPending ? <Loader2 size={13} className="animate-spin" /> : <Bot size={13} />}
      {s ? "Re-screen with AI" : "Screen now"}
    </Button>
  );
  if (!s) {
    return (
      <EmptyNote
        icon={Bot}
        title="Not screened yet"
        hint={detail.resume ? "Screen the resume against the opening's rule set." : "There is no resume to screen."}
        action={button || undefined}
        testId="screening-none"
      />
    );
  }
  const parts = breakdownRows(s.breakdown);
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]" data-testid="screening-tab">
      <section className="clay-card h-fit space-y-3 rounded-2xl border border-slate-100 bg-white px-5 py-4">
        <div className="flex items-center gap-3">
          <ScoreChip score={s.score} size="lg" testId="screening-score" />
          <div className="min-w-0 space-y-1">
            <RecommendationPill value={s.recommendation} testId="screening-recommendation" />
            <div>
              <EngineBadge engine={s.engine} model={s.model} testId="screening-engine" />
            </div>
            <p className="text-[11px] text-muted-foreground">Screened {formatWhen(s.screenedAt)}</p>
          </div>
        </div>
        {s.engine === "local" && (
          <p
            className="flex gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800"
            data-testid="screening-local-note"
          >
            <Info size={13} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              {s.note?.trim() || "The AI was off or did not answer, so the local engine scored this resume on its own."}
            </span>
          </p>
        )}
        {s.redacted && (
          <p className="flex gap-1.5 text-[11px] text-slate-500" data-testid="screening-redacted">
            <ShieldCheck size={13} className="mt-px shrink-0 text-emerald-600" aria-hidden />
            Phone, email, Aadhaar, PAN and address lines were removed before the text went to Google.
          </p>
        )}
        {parts.length > 0 && (
          <ul className="space-y-1.5 pt-1" data-testid="screening-breakdown">
            {parts.map((p) => (
              <li key={p.key} className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0 truncate text-slate-600">{words(p.key)}</span>
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100" aria-hidden>
                  <span className="block h-full rounded-full bg-[#006496]" style={{ width: `${p.score}%` }} />
                </span>
                <span className="w-7 text-right font-semibold tabular-nums text-slate-700">{Math.round(p.score)}</span>
              </li>
            ))}
          </ul>
        )}
        {button && <div className="pt-1">{button}</div>}
      </section>
      <section className="clay-card min-w-0 space-y-4 rounded-2xl border border-slate-100 bg-white px-5 py-4">
        <div>
          <h3 className="mb-1 text-sm font-bold text-slate-900">Summary</h3>
          <p className="text-sm leading-relaxed text-slate-700" data-testid="screening-summary">
            {s.summary || "No summary."}
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <h3 className="mb-1.5 text-sm font-bold text-emerald-800">Strengths</h3>
            {s.strengths?.length ? (
              <ul className="space-y-1" data-testid="screening-strengths">
                {s.strengths.map((t) => (
                  <li key={t} className="flex gap-1.5 text-sm text-slate-700">
                    <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden /> {t}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">None listed.</p>
            )}
          </div>
          <div>
            <h3 className="mb-1.5 text-sm font-bold text-amber-800">Gaps</h3>
            {s.gaps?.length ? (
              <ul className="space-y-1" data-testid="screening-gaps">
                {s.gaps.map((t) => (
                  <li key={t} className="flex gap-1.5 text-sm text-slate-700">
                    <MinusCircle size={14} className="mt-0.5 shrink-0 text-amber-600" aria-hidden /> {t}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">None listed.</p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

// ── Interviews ──

export function InterviewsTab({
  detail,
  canSchedule,
  onSchedule,
  onOutcome,
}: {
  detail: ApplicantDetail;
  canSchedule: boolean;
  onSchedule: () => void;
  onOutcome: (interview: InterviewRow) => void;
}) {
  const { toast } = useToast();
  const resend = useResendInterviewInvite();
  const list = [...(detail.interviews ?? [])].sort((a, b) => a.round - b.round);
  const sendAgain = (iv: InterviewRow) =>
    resend.mutate(
      { id: iv.id },
      {
        onSuccess: (res) =>
          res?.invite?.status === "sent"
            ? toast({ title: "Invitation sent again" })
            : toast({
                title: "The invitation did not go",
                description: res?.invite?.error ?? "See the Emails tab for the reason.",
                variant: "destructive",
              }),
        onError: (err) =>
          toast({
            title: "Couldn't send the invitation",
            description: workforceErrorText(err, "Please try again."),
            variant: "destructive",
          }),
      },
    );
  return (
    <div className="space-y-3" data-testid="interviews-tab">
      {canSchedule && (
        <div className="flex justify-end">
          <Button
            size="sm"
            className="gap-1.5 bg-[#006496] text-white hover:bg-[#004f78]"
            onClick={onSchedule}
            data-testid="interviews-schedule"
          >
            <CalendarPlus size={13} /> Schedule interview
          </Button>
        </div>
      )}
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Round</TableHead>
                <TableHead>When</TableHead>
                <TableHead className="hidden md:table-cell">How · interviewers</TableHead>
                <TableHead className={FROM.xl}>Outcome</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6} className="p-4">
                    <EmptyNote
                      icon={Video}
                      title="No interview yet"
                      hint="Schedule the first round: the applicant gets the invitation with a calendar file."
                      testId="interviews-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                list.map((iv) => (
                  <TableRow key={iv.id} data-testid={`interview-${iv.id}`}>
                    <TableCell className={`${FIRST} max-w-[12rem]`}>
                      <p className="truncate text-sm font-semibold text-slate-900">{iv.title}</p>
                      <p className="text-xs text-muted-foreground">Round {iv.round}</p>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-slate-700">
                      {formatSlot(iv.scheduledAt)}
                      <p className="text-[11px] text-muted-foreground">{iv.durationMin} minutes</p>
                    </TableCell>
                    <TableCell className="hidden max-w-[12rem] md:table-cell">
                      <p className="truncate text-sm text-slate-700" title={iv.locationOrLink}>
                        {joinParts(INTERVIEW_MODE_LABEL[iv.mode] ?? iv.mode, iv.locationOrLink)}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {(iv.interviewers ?? []).map((p) => p.name).join(", ") || "—"}
                      </p>
                    </TableCell>
                    <TableCell className={`${FROM.xl} max-w-[12rem]`}>
                      {iv.status === "completed" ? (
                        <>
                          <div className="flex items-center gap-2">
                            <Stars value={iv.rating} />
                            {iv.recommendation && (
                              <span className="text-xs font-semibold text-slate-700">
                                {INTERVIEW_RECOMMENDATION_LABEL[iv.recommendation]}
                              </span>
                            )}
                          </div>
                          {iv.feedback && (
                            <p className="mt-0.5 truncate text-xs text-muted-foreground" title={iv.feedback}>
                              {iv.feedback}
                            </p>
                          )}
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">{iv.feedback || "—"}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <InterviewStatusPill status={iv.status} testId={`interview-status-${iv.id}`} />
                    </TableCell>
                    <TableCell className={`${LAST} text-right`}>
                      {canSchedule && (
                        <RowActions>
                          <RowAction
                            label={iv.status === "scheduled" ? "Record the outcome" : "Edit the outcome"}
                            icon={<MessageSquareText size={15} />}
                            color="emerald"
                            onClick={() => onOutcome(iv)}
                            testId={`interview-outcome-${iv.id}`}
                            aria={`Outcome of ${iv.title}`}
                          />
                          {iv.status === "scheduled" && detail.applicant.email && (
                            <RowAction
                              label="Send the invitation again"
                              icon={<Send size={15} />}
                              color="blue"
                              onClick={() => sendAgain(iv)}
                              busy={resend.isPending && resend.variables?.id === iv.id}
                              testId={`interview-invite-${iv.id}`}
                              aria={`Send the invitation for ${iv.title} again`}
                            />
                          )}
                        </RowActions>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
