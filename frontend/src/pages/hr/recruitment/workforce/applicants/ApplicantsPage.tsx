import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Redirect, useLocation, useSearch } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CalendarPlus,
  Columns3,
  Eye,
  List,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { ComposeEmailDialog } from "@/components/hr-automation/ComposeEmailDialog";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { Textarea } from "@/components/ui/textarea";
import { useDebounced } from "@/hooks/use-debounced";
import { useToast } from "@/hooks/use-toast";
import {
  useApplicants,
  useApplicantsBulk,
  useOpenings,
  workforceErrorText,
  type ApplicantRow,
  type ApplicantStage,
} from "@/lib/api-client/custom-hooks";
import { RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import {
  ALL_STAGES,
  CLOSED_STAGES,
  PIPELINE_STAGES,
  SCORE_RANGES,
  SOURCES,
  SOURCE_LABEL,
  STAGE_LABEL,
  appliedFrom,
  isWorkforcePageQuery,
} from "../logic";
import { FormRow, NativeSelect, PageHeader, ServerProblem } from "../parts";
import {
  APPLICANTS_BASE,
  APPLICANT_VIEWS,
  APPLICANT_VIEW_LABEL,
  applicantAddress,
  applicantPath,
  applicantViewOf,
  applicantsViewPath,
  type ApplicantView,
} from "../routes";
import ApplicantPage from "./ApplicantPage";
import { ApplicantTable } from "./ApplicantTable";
import { ApplicantBoard } from "./Board";
import { ApplicantDialog, DECISION_STAGES, MoveStageDialog, RejectDialog, ScheduleInterviewDialog } from "./dialogs";
import { useApplicantRights } from "./rights";

const VIEW_ICON: Record<ApplicantView, ReactNode> = {
  board: <Columns3 size={13} />,
  list: <List size={13} />,
};

const URL_DEFAULTS = { q: "", opening: "", stage: "", source: "", score: "", applied: "", page: "1" };
const OWN_KEYS = { board: [], list: ["page", "stage"] } as const;
const PAGE_SIZE = 25;
const BOARD_SIZE = 200;

const APPLIED_CHOICES = [
  { value: "", label: "Applied any time" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "month", label: "This month" },
];

/** Reject several applicants at once (the reason and, by default, the regret emails). */
function BulkRejectDialog({ ids, onClose, onDone }: { ids: number[]; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast();
  const bulk = useApplicantsBulk();
  const [reason, setReason] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const [show, setShow] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const missing = reason.trim().length < 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !bulk.isPending && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="bulk-reject-dialog">
        <DialogHeader>
          <DialogTitle>
            Reject {ids.length} {ids.length === 1 ? "applicant" : "applicants"}?
          </DialogTitle>
          <DialogDescription>Their applications are closed; they stay in the list under Rejected.</DialogDescription>
        </DialogHeader>
        <FormRow label="Reason" htmlFor="bulk-reason" required error={show && missing ? "Write the reason." : null}>
          <Textarea
            id="bulk-reason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-xl text-sm"
            data-testid="bulk-reason"
          />
        </FormRow>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={sendEmail}
            onChange={(e) => setSendEmail(e.target.checked)}
            className="h-4 w-4 accent-[#006496]"
            data-testid="bulk-email"
          />
          Send the regret email to those with an email address
        </label>
        <ServerProblem text={problem} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={bulk.isPending}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            className="gap-1.5"
            disabled={bulk.isPending}
            onClick={() => {
              setShow(true);
              if (missing) return;
              bulk.mutate(
                { ids, action: "reject", reason: reason.trim(), sendEmail },
                {
                  onSuccess: (res) => {
                    toast({
                      title: `${res?.done ?? ids.length} rejected`,
                      description: res?.skipped?.length ? `${res.skipped.length} could not be changed.` : undefined,
                    });
                    onDone();
                    onClose();
                  },
                  onError: (e) => setProblem(workforceErrorText(e, "The applicants could not be rejected.")),
                },
              );
            }}
            data-testid="bulk-reject-confirm"
          >
            {bulk.isPending ? <Loader2 size={14} className="animate-spin" /> : <XCircle size={14} />} Reject
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type DialogState =
  | { kind: "add" }
  | { kind: "move"; row: ApplicantRow; to?: ApplicantStage | null }
  | { kind: "reject"; row: ApplicantRow }
  | { kind: "compose"; row: ApplicantRow }
  | { kind: "schedule"; row: ApplicantRow }
  | { kind: "bulkReject" }
  | null;

function ApplicantsHome() {
  const [location, navigate] = useLocation();
  const search = useSearch();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isWorkforcePageQuery }) > 0;
  const rights = useApplicantRights();
  const view = applicantViewOf(location);
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const [query, setQuery] = useState(params.q);
  const typed = useDebounced(query, 300);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const page = Math.max(1, Number(params.page) || 1);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkStage, setBulkStage] = useState("");
  const bulk = useApplicantsBulk();

  useEffect(() => {
    if (typed !== params.q) setParams({ q: typed, page: "1" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);
  useEffect(
    () => setSelected(new Set()),
    [view, params.q, params.opening, params.stage, params.source, params.score, params.applied, page],
  );

  const openings = useOpenings({ page: 1, pageSize: 200 });
  const score = SCORE_RANGES.find((r) => r.value === params.score);
  const board = view === "board";
  const list = useApplicants(
    {
      opening: params.opening ? Number(params.opening) : null,
      stage: board ? PIPELINE_STAGES.join(",") : params.stage || undefined,
      source: params.source || undefined,
      scoreMin: score?.min ?? null,
      scoreMax: score?.max ?? null,
      from: appliedFrom(params.applied),
      q: params.q,
      page: board ? 1 : page,
      pageSize: board ? BOARD_SIZE : pageSize,
    },
    !!view,
  );
  const salaryVisible = list.data?.salaryVisible !== false;
  const rows = useMemo(() => list.data?.items ?? [], [list.data]);
  const counts = list.data?.counts ?? {};

  if (!view) return <Redirect to={`${applicantsViewPath("board")}${search ? `?${search}` : ""}`} replace />;

  const items = APPLICANT_VIEWS.map((v) => ({
    value: v,
    label: APPLICANT_VIEW_LABEL[v],
    icon: VIEW_ICON[v],
  }));
  const close = () => setDialog(null);
  const requestMove = (row: ApplicantRow, to: ApplicantStage) =>
    to === "rejected" ? setDialog({ kind: "reject", row }) : setDialog({ kind: "move", row, to });
  const onSelect = (ids: number[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const ids = [...selected];
  const runBulk = (action: "stage" | "screen") => {
    if (action === "stage" && !bulkStage) return;
    bulk.mutate(
      { ids, action, ...(action === "stage" ? { stage: bulkStage as ApplicantStage } : {}) },
      {
        onSuccess: (res) => {
          toast({
            title:
              action === "screen"
                ? `${res?.done ?? ids.length} sent for screening`
                : `${res?.done ?? ids.length} moved to ${STAGE_LABEL[bulkStage as ApplicantStage].toLowerCase()}`,
            description: res?.skipped?.length ? `${res.skipped.length} could not be changed.` : undefined,
          });
          setSelected(new Set());
          setBulkStage("");
        },
        onError: (e) =>
          toast({
            title: "Couldn't change the applicants",
            description: workforceErrorText(e, "Please try again."),
            variant: "destructive",
          }),
      },
    );
  };
  const closedCounts = CLOSED_STAGES.map((s) => [s, counts[s] ?? 0] as const).filter(([, n]) => n > 0);
  const bulkStages = ALL_STAGES.filter((s) => s !== "rejected" && (rights.canDecide || !DECISION_STAGES.includes(s)));

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="applicants-page">
        <PageHeader
          icon={<Users size={22} className="text-[#006496]" aria-hidden />}
          title="Applicants"
          description="Everyone who applied to an opening: screen them, move them through the stages, interview and hand the chosen ones to Staff Onboarding."
        >
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs"
            onClick={() => queryClient.invalidateQueries({ predicate: isWorkforcePageQuery })}
            disabled={fetching}
          >
            <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
          </Button>
          {rights.canEdit && (
            <Button
              size="sm"
              className="gap-1.5 bg-[#006496] text-xs text-white hover:bg-[#004f78]"
              onClick={() => setDialog({ kind: "add" })}
              data-testid="add-applicant"
            >
              <UserPlus size={13} /> Add applicant
            </Button>
          )}
        </PageHeader>

        <SubtabBar base={APPLICANTS_BASE} items={items} value={view} testId="applicant-views" ownKeys={OWN_KEYS} />

        <Card>
          <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
            <div className="relative min-w-[12rem] flex-1">
              <Search
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                className="h-9 rounded-xl pl-9"
                placeholder="Search by name, email, phone or company"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search applicants"
                data-testid="applicants-search"
              />
            </div>
            <NativeSelect
              value={params.opening}
              onChange={(v) => setParams({ opening: v, page: "1" })}
              label="Job opening"
              className="w-full sm:w-48"
              testId="applicants-opening"
            >
              <option value="">Every opening</option>
              {(openings.data?.items ?? []).map((o) => (
                <option key={o.id} value={String(o.id)}>
                  {o.title}
                </option>
              ))}
            </NativeSelect>
            {!board && (
              <NativeSelect
                value={params.stage}
                onChange={(v) => setParams({ stage: v, page: "1" })}
                label="Stage"
                className="w-full sm:w-36"
                testId="applicants-stage"
              >
                <option value="">Every stage</option>
                {ALL_STAGES.map((s) => (
                  <option key={s} value={s}>
                    {STAGE_LABEL[s]}
                  </option>
                ))}
              </NativeSelect>
            )}
            <NativeSelect
              value={params.source}
              onChange={(v) => setParams({ source: v, page: "1" })}
              label="Source"
              className="w-full sm:w-36"
              testId="applicants-source"
            >
              <option value="">Every source</option>
              {SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABEL[s]}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect
              value={params.score}
              onChange={(v) => setParams({ score: v, page: "1" })}
              label="AI score"
              className="w-full sm:w-44"
              testId="applicants-score"
            >
              <option value="">Any AI score</option>
              {SCORE_RANGES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect
              value={params.applied}
              onChange={(v) => setParams({ applied: v, page: "1" })}
              label="Applied"
              className="w-full sm:w-40"
              testId="applicants-applied"
            >
              {APPLIED_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </NativeSelect>
          </CardContent>
        </Card>

        {list.isError && (
          <p
            role="alert"
            className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700"
            data-testid="applicants-error"
          >
            {workforceErrorText(list.error, "The applicants could not be loaded.")}
          </p>
        )}

        {board ? (
          <>
            <ApplicantBoard
              rows={rows}
              counts={counts}
              loading={list.isLoading}
              canEdit={rights.canEdit}
              onOpen={(row) => navigate(applicantPath(row.id))}
              onMove={(row, to) => requestMove(row, to)}
              onReject={(row) => setDialog({ kind: "reject", row })}
            />
            {closedCounts.length > 0 && (
              <p
                className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600"
                data-testid="closed-counts"
              >
                Off the board:
                {closedCounts.map(([s, n]) => (
                  <Link
                    key={s}
                    href={`${applicantsViewPath("list")}?stage=${s}`}
                    className="font-semibold text-[#006496] hover:underline"
                  >
                    {STAGE_LABEL[s]} {n}
                  </Link>
                ))}
              </p>
            )}
          </>
        ) : (
          <>
            {selected.size > 0 && rights.canEdit && (
              <div
                className="flex flex-wrap items-center gap-2 rounded-2xl border border-sky-200 bg-sky-50 px-3.5 py-2.5"
                data-testid="bulk-actions"
              >
                <span className="text-sm font-semibold text-slate-800">{selected.size} selected</span>
                <NativeSelect
                  value={bulkStage}
                  onChange={setBulkStage}
                  label="Move to"
                  className="w-40"
                  testId="bulk-stage"
                >
                  <option value="">Move to…</option>
                  {bulkStages.map((s) => (
                    <option key={s} value={s}>
                      {STAGE_LABEL[s]}
                    </option>
                  ))}
                </NativeSelect>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!bulkStage || bulk.isPending}
                  onClick={() => runBulk("stage")}
                  data-testid="bulk-move"
                >
                  Move
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1.5"
                  disabled={bulk.isPending}
                  onClick={() => runBulk("screen")}
                  data-testid="bulk-screen"
                >
                  <Bot size={13} /> Screen with AI
                </Button>
                {rights.canDecide && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 text-red-600 hover:text-red-700"
                    disabled={bulk.isPending}
                    onClick={() => setDialog({ kind: "bulkReject" })}
                    data-testid="bulk-reject"
                  >
                    <XCircle size={13} /> Reject
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              </div>
            )}
            <ApplicantTable
              rows={rows}
              loading={list.isLoading}
              total={list.data?.total ?? 0}
              page={page}
              pageSize={pageSize}
              onPage={(p) => setParams({ page: String(p) })}
              onPageSize={(s) => {
                setPageSize(s);
                setParams({ page: "1" });
              }}
              onOpen={(row) => navigate(applicantPath(row.id))}
              selected={rights.canEdit ? selected : undefined}
              onSelect={rights.canEdit ? onSelect : undefined}
              emptyHint="Applicants arrive from the careers page, or add one with Add applicant."
              actions={(row) => (
                <RowActions>
                  <RowAction
                    label="Open"
                    icon={<Eye size={15} />}
                    color="blue"
                    onClick={() => navigate(applicantPath(row.id))}
                    testId={`ap-open-${row.id}`}
                    aria={`Open ${row.name}`}
                  />
                  {rights.seesEmails && row.email && (
                    <RowAction
                      label="Compose email"
                      icon={<Mail size={15} />}
                      color="violet"
                      onClick={() => setDialog({ kind: "compose", row })}
                      testId={`ap-email-${row.id}`}
                      aria={`Email ${row.name}`}
                    />
                  )}
                  {rights.canInterview && !["rejected", "withdrawn", "hired"].includes(row.stage) && (
                    <RowAction
                      label="Schedule interview"
                      icon={<CalendarPlus size={15} />}
                      color="emerald"
                      onClick={() => setDialog({ kind: "schedule", row })}
                      testId={`ap-schedule-${row.id}`}
                      aria={`Schedule an interview with ${row.name}`}
                    />
                  )}
                  {rights.canDecide && !["rejected", "hired", "withdrawn"].includes(row.stage) && (
                    <RowAction
                      label="Reject"
                      icon={<XCircle size={15} />}
                      color="red"
                      onClick={() => setDialog({ kind: "reject", row })}
                      testId={`ap-reject-${row.id}`}
                      aria={`Reject ${row.name}`}
                    />
                  )}
                </RowActions>
              )}
            />
          </>
        )}
      </div>

      {dialog?.kind === "add" && (
        <ApplicantDialog
          onClose={close}
          salaryVisible={salaryVisible}
          defaultOpening={params.opening ? Number(params.opening) : null}
        />
      )}
      {dialog?.kind === "move" && (
        <MoveStageDialog applicant={dialog.row} to={dialog.to} canDecide={rights.canDecide} onClose={close} />
      )}
      {dialog?.kind === "reject" && <RejectDialog applicant={dialog.row} onClose={close} />}
      {dialog?.kind === "schedule" && <ScheduleInterviewDialog applicant={dialog.row} onClose={close} />}
      {dialog?.kind === "compose" && (
        <ComposeEmailDialog
          onClose={close}
          module="recruitment"
          refType="applicant"
          refId={dialog.row.id}
          defaultTo={dialog.row.email ? [dialog.row.email] : []}
          defaultSubject={`Your application${dialog.row.opening?.title ? ` for ${dialog.row.opening.title}` : ""}`}
          context={`${dialog.row.name}${dialog.row.opening?.title ? ` · applied for ${dialog.row.opening.title}` : ""}`}
          readOnly={!rights.canEmail}
        />
      )}
      {dialog?.kind === "bulkReject" && (
        <BulkRejectDialog ids={ids} onClose={close} onDone={() => setSelected(new Set())} />
      )}
    </HrLayout>
  );
}

/**
 * Recruitment -> Applicants (/hr/recruitment/applicants, Phase 4): ONE row of views (Board | List), each its own address;
 * an applicant's own page is /applicants/<id>/<tab>.
 */
export default function Applicants() {
  const [location] = useLocation();
  const search = useSearch();
  const record = applicantAddress(location);
  if (record) {
    if (!record.tab) return <Redirect to={`${applicantPath(record.id)}${search ? `?${search}` : ""}`} replace />;
    return <ApplicantPage key={record.id} id={record.id} tab={record.tab} />;
  }
  return <ApplicantsHome />;
}
