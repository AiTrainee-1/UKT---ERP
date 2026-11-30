import { useState, type ReactNode } from "react";
import { Redirect, useLocation, useSearch } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Briefcase, CalendarClock, Eye, MessageSquareText, RefreshCw, Video } from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { SubtabBar } from "@/components/ui/subtab-nav";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import {
  useInterviewSchedule,
  workforceErrorText,
  type InterviewRange,
  type InterviewRow,
} from "@/lib/api-client/custom-hooks";
import { FIRST, FROM, LAST, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { INTERVIEW_MODE_LABEL, INTERVIEW_STATUS_LABEL, formatSlot, joinParts } from "../logic";
import { InterviewStatusPill, NativeSelect, PageHeader } from "../parts";
import { InterviewOutcomeDialog } from "../applicants/dialogs";
import {
  INTERVIEWS_BASE,
  INTERVIEW_TABS,
  INTERVIEW_TAB_LABEL,
  applicantPath,
  interviewTabOf,
  interviewsTabPath,
  type InterviewTab,
} from "../routes";

const TAB_ICON: Record<InterviewTab, ReactNode> = {
  schedule: <CalendarClock size={13} />,
  postings: <Briefcase size={13} />,
};

const RANGES: { value: InterviewRange; label: string }[] = [
  { value: "week", label: "This week" },
  { value: "today", label: "Today" },
  { value: "upcoming", label: "Upcoming" },
  { value: "past", label: "Past" },
];

const URL_DEFAULTS = { range: "week", status: "" };
const OWN_KEYS = { schedule: ["range", "status"], postings: [] } as const;

/** The interviews of a period (this week by default; Today, Upcoming, Past from a dropdown), with the status
 *  filter: when, who for which opening, the round, how and where, the interviewers, the status; a row opens the applicant. */
function ScheduleView({ canEdit }: { canEdit: boolean }) {
  const [, navigate] = useLocation();
  const [params, setParams] = useUrlParams(URL_DEFAULTS);
  const range = (RANGES.some((r) => r.value === params.range) ? params.range : "week") as InterviewRange;
  const query = useInterviewSchedule({ range, status: params.status || undefined });
  const rows = [...(query.data?.items ?? [])].sort((a, b) =>
    range === "past"
      ? (b.scheduledAt ?? "").localeCompare(a.scheduledAt ?? "")
      : (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""),
  );
  const [outcome, setOutcome] = useState<InterviewRow | null>(null);

  return (
    <div className="space-y-4" data-testid="schedule-view">
      <Card>
        <CardContent className="flex flex-wrap gap-3 p-3.5 sm:p-4">
          <NativeSelect
            value={range}
            onChange={(v) => setParams({ range: v })}
            label="When"
            className="w-full sm:w-40"
            testId="schedule-range"
          >
            {RANGES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={params.status}
            onChange={(v) => setParams({ status: v })}
            label="Status"
            className="w-full sm:w-44"
            testId="schedule-status"
          >
            <option value="">Every status</option>
            {Object.entries(INTERVIEW_STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </CardContent>
      </Card>
      <Card data-testid="schedule-table">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>When</TableHead>
                <TableHead>Applicant</TableHead>
                <TableHead className={FROM.xl}>Round</TableHead>
                <TableHead className={FROM.xl}>How · where</TableHead>
                <TableHead className={FROM["2xl"]}>Interviewers</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.isLoading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={7} className="px-4">
                      <Skeleton className="h-9 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : query.isError ? (
                <TableRow>
                  <TableCell colSpan={7} className="px-4 py-8 text-center text-sm text-red-700">
                    {workforceErrorText(query.error, "The interviews could not be loaded.")}
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={7} className="p-4">
                    <EmptyNote
                      icon={Video}
                      title="No interview in this period"
                      hint="Interviews are scheduled from an applicant's page."
                      testId="schedule-empty"
                    />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((iv) => {
                  const applicantId = iv.applicant?.id ?? iv.applicantId;
                  return (
                    <TableRow
                      key={iv.id}
                      className="cursor-pointer"
                      onClick={() => navigate(applicantPath(applicantId, "interviews"))}
                      data-testid={`schedule-row-${iv.id}`}
                    >
                      <TableCell className={`${FIRST} whitespace-nowrap text-sm font-semibold text-slate-900`}>
                        {formatSlot(iv.scheduledAt)}
                        <p className="text-[11px] font-normal text-muted-foreground">{iv.durationMin} minutes</p>
                      </TableCell>
                      <TableCell className="max-w-[12rem]">
                        <p className="truncate text-sm font-medium text-slate-800">{iv.applicant?.name ?? "—"}</p>
                        <p className="truncate text-xs text-muted-foreground">{iv.opening?.title ?? ""}</p>
                      </TableCell>
                      <TableCell className={`${FROM.xl} max-w-[10rem]`}>
                        <p className="truncate text-sm text-slate-700">{iv.title}</p>
                        <p className="text-xs text-muted-foreground">Round {iv.round}</p>
                      </TableCell>
                      <TableCell className={`${FROM.xl} max-w-[12rem]`}>
                        <p className="truncate text-sm text-slate-700" title={iv.locationOrLink}>
                          {joinParts(INTERVIEW_MODE_LABEL[iv.mode] ?? iv.mode, iv.locationOrLink)}
                        </p>
                      </TableCell>
                      <TableCell className={`${FROM["2xl"]} max-w-[12rem] truncate text-sm text-slate-700`}>
                        {(iv.interviewers ?? []).map((p) => p.name).join(", ") || "—"}
                      </TableCell>
                      <TableCell>
                        <InterviewStatusPill status={iv.status} testId={`schedule-status-${iv.id}`} />
                      </TableCell>
                      <TableCell className={`${LAST} text-right`}>
                        <RowActions>
                          <RowAction
                            label="Open the applicant"
                            icon={<Eye size={15} />}
                            color="blue"
                            onClick={() => navigate(applicantPath(applicantId, "interviews"))}
                            testId={`schedule-open-${iv.id}`}
                            aria={`Open ${iv.applicant?.name ?? "the applicant"}`}
                          />
                          {canEdit && (
                            <RowAction
                              label={iv.status === "scheduled" ? "Record the outcome" : "Edit the outcome"}
                              icon={<MessageSquareText size={15} />}
                              color="emerald"
                              onClick={() => setOutcome(iv)}
                              testId={`schedule-outcome-${iv.id}`}
                              aria={`Outcome of ${iv.title}`}
                            />
                          )}
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {outcome && <InterviewOutcomeDialog interview={outcome} onClose={() => setOutcome(null)} />}
    </div>
  );
}

/**
 * Recruitment -> Interviews (/hr/interviews, kept): ONE row of tabs, each its own address: Schedule (the interviews of the
 * new Interview model, this week by default) | Job postings (the old page: jobs, their shareable apply links and their
 * applicants, unchanged).
 */
export default function InterviewsPage({ postings }: { postings: ReactNode }) {
  const { user } = useAuth();
  const [location] = useLocation();
  const search = useSearch();
  const level = useLevel();
  const queryClient = useQueryClient();
  const fetching = useIsFetching() > 0;
  const tab = interviewTabOf(location);
  const key = moduleForPath(location) ?? "recruitment.interviews";
  // the rounds are the applicants' (the server gates /api/recruitment/interviews by recruitment.applicants)
  const canEdit =
    !isRouteViewOnly(user, location, key) && level(key) === "edit" && level("recruitment.applicants") === "edit";

  if (!tab) return <Redirect to={`${interviewsTabPath("schedule")}${search ? `?${search}` : ""}`} replace />;

  const items = INTERVIEW_TABS.map((t) => ({ value: t, label: INTERVIEW_TAB_LABEL[t], icon: TAB_ICON[t] }));
  return (
    <HrLayout>
      <div className="space-y-5" data-testid="interviews-page">
        <PageHeader
          icon={<Video size={22} className="text-[#006496]" aria-hidden />}
          title="Interviews"
          description="Who is interviewed when, and the job postings with their shareable apply links and applicants."
        >
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs"
            onClick={() => queryClient.invalidateQueries()}
            disabled={fetching}
          >
            <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
          </Button>
        </PageHeader>
        <SubtabBar base={INTERVIEWS_BASE} items={items} value={tab} testId="interview-tabs" ownKeys={OWN_KEYS} />
        {tab === "schedule" && <ScheduleView canEdit={canEdit} />}
        {tab === "postings" && postings}
      </div>
    </HrLayout>
  );
}
