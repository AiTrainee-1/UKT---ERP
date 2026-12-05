import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Link } from "wouter";
import {
  Activity,
  BadgeCheck,
  Banknote,
  Briefcase,
  CalendarCheck,
  CalendarDays,
  CalendarX,
  CalendarRange,
  FileClock,
  Fingerprint,
  GraduationCap,
  HeartHandshake,
  History,
  Landmark,
  Phone,
  Receipt,
  Search,
  ShieldAlert,
  ShieldCheck,
  User,
  Users,
} from "lucide-react";
import { EmptyNote, KpiTile, SectionCard } from "@/components/payroll/kit/parts";
import { DataPagination } from "@/components/ui/DataPagination";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  getListLeaveRequestsQueryKey,
  getListSalaryRecordsQueryKey,
  useListLeaveRequests,
  useListSalaryRecords,
} from "@/lib/api-client";
import { useAttendanceEmployeeHistory } from "@/lib/api-client/custom-hooks";
import {
  OTHERS_LABEL,
  OVERALL_LABEL,
  SHIFT_SALARY_LABEL,
  overallOf,
  productionSplitOrDefault,
} from "@/lib/production-split";
import { FIRST_PORTION, SECOND_PORTION } from "@/lib/salary-split";
import { cn } from "@/lib/utils";
import { NativeSelect } from "@/pages/hr/recruitment/onboarding/parts";
import { FIRST, LAST, Pill } from "@/pages/hr/settlement/table-kit";
import { errorText, useProfileHistory } from "./api";
import {
  EDUCATION_LEVELS,
  RELATIONS,
  SECTION_LABEL,
  TAB_LABEL,
  ageOn,
  completenessTone,
  formatDate,
  formatWhen,
  humanize,
  isMasked,
  missingByTab,
  rupees,
  serviceLength,
  type FieldDef,
  type ListSectionKey,
  type ProfileTab,
  type ScalarSectionKey,
  type SectionKey,
  type Values,
} from "./logic";
import type { HistoryEntry, ProfileData } from "./normalize";
import {
  EditButton,
  EmptyLine,
  InfoGrid,
  InfoItem,
  LockedNote,
  MaskedPill,
  ScalarSection,
  type SectionAccess,
} from "./parts";

type IconType = ComponentType<{ size?: number; className?: string }>;
export type AccessOf = (section: SectionKey) => SectionAccess;
export type OnEdit = (section: SectionKey | "parents") => void;

const SECTION_ICON: Record<SectionKey, IconType> = {
  personal: User,
  other: FileClock,
  contact: Phone,
  emergency: ShieldAlert,
  employment: Briefcase,
  education: GraduationCap,
  experience: Briefcase,
  family: Users,
  bank: Landmark,
  governmentIds: Fingerprint,
  salary: Banknote,
  statutory: ShieldCheck,
};

const SECTION_HINT: Partial<Record<SectionKey, string>> = {
  personal: "Who the employee is, as on their ID.",
  contact: "How to reach the employee.",
  emergency: "Who to call in an emergency.",
  employment: "Where the employee works and since when.",
  bank: "Where the salary is paid.",
  governmentIds: "Aadhaar, PAN and other identity numbers.",
  salary: "The salary and its 50% + 50% split.",
  statutory: "PF, ESI, UAN, Co Emp and TDS.",
  other: "Further details on record.",
};

/** "From the Staff Onboarding form (ONB-0012) until HR saves this section" (meta.*Source = onboarding). */
export function SourceNote({ profile, source }: { profile: ProfileData; source: string | null }) {
  if (source !== "onboarding") return null;
  const { onboardingCandidateId: id, onboardingRef: ref } = profile.meta;
  return (
    <p
      className="mb-3 flex flex-wrap items-center gap-1 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-800"
      data-testid="source-onboarding"
    >
      From the Staff Onboarding form{ref ? ` (${ref})` : ""} until HR saves this section.
      {id ? (
        <Link href={`/hr/recruitment/onboarding/candidates/${id}/personal`} className="font-semibold hover:underline">
          Open the candidate
        </Link>
      ) : null}
    </p>
  );
}

/** A dated list under a section (promotions, increments): one line each, newest first. */
function DatedList({
  title,
  rows,
  render,
  testId,
}: {
  title: string;
  rows: unknown;
  render: (r: Values) => ReactNode;
  testId: string;
}) {
  const list = Array.isArray(rows) ? (rows.filter((r) => r && typeof r === "object") as Values[]) : [];
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => String(b.effectiveDate ?? "").localeCompare(String(a.effectiveDate ?? "")));
  return (
    <div className="mt-4 border-t border-slate-100 pt-3" data-testid={testId}>
      <p className="mb-1.5 text-[11px] font-semibold text-muted-foreground">{title}</p>
      <ul className="space-y-1.5">
        {sorted.map((r, i) => (
          <li key={i} className="rounded-xl bg-slate-50/70 px-3 py-2 text-sm text-slate-800">
            <span className="font-medium">{formatDate(text(r.effectiveDate)) ?? "—"}</span>
            <span className="text-muted-foreground"> · </span>
            {render(r)}
            {(text(r.notes) || text(r.by)) && (
              <span className="block text-xs text-muted-foreground">
                {[text(r.notes), text(r.by) ? `by ${text(r.by)}` : null].filter(Boolean).join(" · ")}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── Scalar tabs (Personal, Contact & Emergency, Employment, Bank & IDs) ─────────────────────────────────────────────

/** A tab of label / value sections; two short sections sit side by side on a wide screen. */
export function SectionsTab({
  profile,
  sections,
  access,
  onEdit,
  today,
  testId,
}: {
  profile: ProfileData;
  sections: ScalarSectionKey[];
  access: AccessOf;
  onEdit: OnEdit;
  today: string;
  testId: string;
}) {
  // "Other details" only when the server has some
  const shown = sections.filter(
    (s) => s !== "other" || (profile.sections.other && Object.keys(profile.sections.other).length),
  );
  const pair = shown.length > 1;
  return (
    <div className={cn("grid gap-4", pair && "xl:grid-cols-2")} data-testid={testId}>
      {shown.map((s) => (
        <ScalarSection
          key={s}
          section={s}
          data={profile.sections[s]}
          access={access(s)}
          icon={SECTION_ICON[s]}
          description={SECTION_HINT[s]}
          today={today}
          onEdit={() => onEdit(s)}
          gridClassName={pair ? "xl:grid-cols-2" : undefined}
          note={
            s === "governmentIds" ? <SourceNote profile={profile} source={profile.meta.governmentIdsSource} /> : null
          }
        >
          {s === "employment" && (
            <DatedList
              title="Promotions"
              rows={profile.sections.employment?.promotions}
              testId="employment-promotions"
              render={(r) => (
                <>
                  {[text(r.fromDesignation), text(r.fromDepartment)].filter(Boolean).join(", ") || "—"} →{" "}
                  {[text(r.toDesignation), text(r.toDepartment)].filter(Boolean).join(", ") || "—"}
                </>
              )}
            />
          )}
        </ScalarSection>
      ))}
    </div>
  );
}

// ── Overview ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** "4 present days" etc. for the month so far, from the attendance the old profile page showed. */
function MonthFigures({ employeeId }: { employeeId: number }) {
  const now = new Date();
  const month = useAttendanceEmployeeHistory(employeeId, now.getMonth() + 1, now.getFullYear());
  const params = { employeeId } as never;
  const leaves = useListLeaveRequests(params, { query: { queryKey: getListLeaveRequestsQueryKey(params) } });
  const m = month.data;
  const working = (m?.totalPresent ?? 0) + (m?.totalAbsent ?? 0) + (m?.summary?.onLeave ?? 0);
  const leaveDays = (leaves.data ?? [])
    .filter((r) => r.status === "approved")
    .reduce((sum, r) => sum + Number(r.totalDays ?? 0), 0);
  const label = now.toLocaleDateString("en-IN", { month: "long" });
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="overview-month">
      <KpiTile
        label={`Working days (${label})`}
        value={m ? working : "—"}
        icon={CalendarDays}
        tone="bg-slate-100 text-slate-800"
        loading={month.isLoading}
        testId="kpi-working"
      />
      <KpiTile
        label="Present days"
        value={m?.totalPresent ?? "—"}
        icon={CalendarCheck}
        tone="bg-emerald-50 text-emerald-800"
        loading={month.isLoading}
        testId="kpi-present"
      />
      <KpiTile
        label="Absent days"
        value={m?.totalAbsent ?? "—"}
        icon={CalendarX}
        tone="bg-red-50 text-red-800"
        loading={month.isLoading}
        testId="kpi-absent"
      />
      <KpiTile
        label="Leave days (all time)"
        value={leaveDays}
        icon={CalendarRange}
        tone="bg-violet-50 text-violet-800"
        loading={leaves.isLoading}
        testId="kpi-leave"
      />
    </div>
  );
}

const BAR: Record<ReturnType<typeof completenessTone>, string> = {
  emerald: "bg-emerald-500",
  amber: "bg-amber-500",
  red: "bg-red-500",
  slate: "bg-slate-300",
};

/** How complete the record is, and what is missing (each tab's list opens that tab). */
function CompletenessCard({ profile, onOpenTab }: { profile: ProfileData; onOpenTab: (tab: ProfileTab) => void }) {
  const c = profile.completeness;
  const tone = completenessTone(c.percent);
  const groups = missingByTab(c.missing);
  return (
    <SectionCard
      title="Profile completeness"
      icon={BadgeCheck}
      description="What the record still lacks."
      testId="overview-completeness"
    >
      <div className="flex items-end justify-between gap-2">
        <p className="text-3xl font-black tabular-nums text-slate-900" data-testid="completeness-percent">
          {c.percent === null ? "—" : `${c.percent}%`}
        </p>
        {c.filled !== null && c.total !== null && (
          <p className="text-xs text-muted-foreground">
            {c.filled} of {c.total} filled
          </p>
        )}
      </div>
      <div
        className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100"
        role="progressbar"
        aria-valuenow={c.percent ?? 0}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Profile completeness"
      >
        <div className={cn("h-full rounded-full", BAR[tone])} style={{ width: `${c.percent ?? 0}%` }} />
      </div>
      {groups.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">{c.percent === 100 ? "Everything is on record." : ""}</p>
      ) : (
        <ul className="mt-3 space-y-1.5" data-testid="completeness-missing">
          {groups.map((g) => (
            <li key={g.tab} className="text-xs">
              <button
                type="button"
                className="font-semibold text-indigo-600 hover:underline"
                onClick={() => onOpenTab(g.tab)}
                data-testid={`missing-${g.tab}`}
              >
                {TAB_LABEL[g.tab]}
              </button>
              <span className="text-slate-600">
                : {g.labels.slice(0, 4).join(", ")}
                {g.labels.length > 4 ? ` and ${g.labels.length - 4} more` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/** The last few profile changes (from History, else the profile answer's own recent activity). */
function RecentChanges({
  profile,
  historyVisible,
  onOpenTab,
}: {
  profile: ProfileData;
  historyVisible: boolean;
  onOpenTab: (tab: ProfileTab) => void;
}) {
  const entries = profile.activity.slice(0, 5);
  return (
    <SectionCard
      title="Recent changes"
      icon={Activity}
      description="The latest edits to this profile."
      testId="overview-recent"
      actions={
        historyVisible && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 rounded-lg text-indigo-600"
            onClick={() => onOpenTab("history")}
            data-testid="recent-all"
          >
            <History size={13} aria-hidden /> View all
          </Button>
        )
      }
    >
      {entries.length > 0 ? (
        <ul className="divide-y divide-slate-100">
          {entries.map((e) => (
            <li key={e.id} className="py-2 first:pt-0 last:pb-0">
              <p className="text-sm text-slate-800">
                <span className="font-semibold">{sectionName(e)}</span>
                {e.note ? `: ${e.note}` : e.changes.length ? `: ${e.changes.map((c) => c.label).join(", ")}` : ""}
              </p>
              <p className="text-xs text-muted-foreground">
                {formatWhen(e.at)}
                {e.by ? ` · ${e.by}` : ""}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyLine>No changes recorded yet.</EmptyLine>
      )}
    </SectionCard>
  );
}

export function OverviewTab({
  profile,
  employeeId,
  today,
  historyVisible,
  onOpenTab,
  idCard,
}: {
  profile: ProfileData;
  employeeId: number;
  today: string;
  historyVisible: boolean;
  onOpenTab: (tab: ProfileTab) => void;
  /** The ID card preview (when the login may see it). */
  idCard: ReactNode;
}) {
  const h = profile.header;
  const confirmed =
    h.isConfirmed === false
      ? "On probation"
      : h.confirmationDate
        ? `Confirmed on ${formatDate(h.confirmationDate)}`
        : h.isConfirmed
          ? "Confirmed"
          : null;
  return (
    <div className="space-y-4" data-testid="overview-tab">
      <MonthFigures employeeId={employeeId} />
      <div className="grid gap-4 lg:grid-cols-3">
        <SectionCard
          title="Key facts"
          icon={Briefcase}
          description="The employee at a glance."
          className="lg:col-span-2"
          testId="overview-facts"
        >
          <InfoGrid className="xl:grid-cols-3">
            <InfoItem label="Employee code" value={h.employeeCode} mono />
            <InfoItem label="Department" value={h.department} />
            <InfoItem label="Designation" value={h.designation} />
            <InfoItem label="Branch" value={[h.branch, h.unitCode].filter(Boolean).join(" · ")} />
            <InfoItem label="Employment type" value={h.employmentType ? humanize(h.employmentType) : null} />
            <InfoItem label="Status" value={h.status ? humanize(h.status) : null} />
            <InfoItem
              label="Joined"
              value={
                h.joinDate
                  ? `${formatDate(h.joinDate) ?? h.joinDate} · ${serviceLength(h.joinDate, today) ?? ""}`.replace(
                      / · $/,
                      "",
                    )
                  : null
              }
            />
            <InfoItem label="Confirmation" value={confirmed} />
            <InfoItem label="HOD" value={h.hod} />
            <InfoItem label="Reporting manager" value={h.reportingManager} />
            <InfoItem label="Mobile" value={h.phone} />
            <InfoItem label="Email" value={h.email} />
          </InfoGrid>
        </SectionCard>
        <CompletenessCard profile={profile} onOpenTab={onOpenTab} />
        <div className={cn(idCard ? "lg:col-span-2" : "lg:col-span-3")}>
          <RecentChanges profile={profile} historyVisible={historyVisible} onOpenTab={onOpenTab} />
        </div>
        {idCard}
      </div>
    </div>
  );
}

// ── Education & Experience ────────────────────────────────────────────────────────────────────────────────────────────

const levelLabel = (v: unknown) => EDUCATION_LEVELS.find((o) => o.value === v)?.label ?? (v ? String(v) : "—");
const relationLabel = (v: unknown) => RELATIONS.find((o) => o.value === v)?.label ?? (v ? humanize(String(v)) : "—");
const text = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));

function ListCard({
  section,
  rows,
  access,
  onEdit,
  empty,
  note,
  children,
}: {
  section: ListSectionKey;
  rows: unknown[] | null;
  access: SectionAccess;
  onEdit: () => void;
  empty: string;
  /** Shown above the rows (where they came from). */
  note?: ReactNode;
  children: ReactNode;
}) {
  const label = SECTION_LABEL[section];
  return (
    <SectionCard
      title={label}
      icon={SECTION_ICON[section]}
      testId={`section-${section}`}
      bodyClassName="px-0 pb-0 pt-3"
      actions={
        <>
          {access.masked && !access.hidden && <MaskedPill />}
          {access.canEdit && !access.hidden && <EditButton onClick={onEdit} label={label} testId={`edit-${section}`} />}
        </>
      }
    >
      {access.hidden ? (
        <div className="px-5 pb-5">
          <LockedNote label={label} />
        </div>
      ) : !rows || rows.length === 0 ? (
        <div className="px-5 pb-5">
          <EmptyLine testId={`section-${section}-empty`}>{empty}</EmptyLine>
        </div>
      ) : (
        <>
          {note && <div className="px-5">{note}</div>}
          <div className="border-t border-slate-100">{children}</div>
        </>
      )}
    </SectionCard>
  );
}

export function EducationTab({ profile, access, onEdit }: { profile: ProfileData; access: AccessOf; onEdit: OnEdit }) {
  const edu = profile.sections.education;
  const exp = profile.sections.experience;
  return (
    <div className="space-y-4" data-testid="education-tab">
      <ListCard
        section="education"
        rows={edu}
        access={access("education")}
        onEdit={() => onEdit("education")}
        empty="No qualification recorded yet."
        note={<SourceNote profile={profile} source={profile.meta.educationSource} />}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Qualification</TableHead>
              <TableHead className="hidden md:table-cell">School / college</TableHead>
              <TableHead className="hidden sm:table-cell">Year</TableHead>
              <TableHead className={LAST}>Score</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(edu ?? []).map((r, i) => (
              <TableRow key={String(r.id ?? i)} data-testid={`education-${i}`}>
                <TableCell className={FIRST}>
                  <p className="text-sm font-semibold text-slate-900">{levelLabel(r.level)}</p>
                  <p className="text-xs text-muted-foreground">
                    {[text(r.course), text(r.boardUniversity)].filter(Boolean).join(" · ") || "—"}
                  </p>
                  <p className="text-xs text-muted-foreground md:hidden">{text(r.institution) ?? ""}</p>
                </TableCell>
                <TableCell className="hidden text-sm text-slate-700 md:table-cell">
                  {text(r.institution) ?? "—"}
                </TableCell>
                <TableCell className="hidden text-sm tabular-nums text-slate-700 sm:table-cell">
                  {text(r.yearOfPassing) ?? "—"}
                </TableCell>
                <TableCell className={`${LAST} text-sm text-slate-700`}>{text(r.score) ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ListCard>
      <ListCard
        section="experience"
        rows={exp}
        access={access("experience")}
        onEdit={() => onEdit("experience")}
        empty="No previous job recorded yet."
        note={<SourceNote profile={profile} source={profile.meta.experienceSource} />}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Company</TableHead>
              <TableHead>Period</TableHead>
              <TableHead className="hidden md:table-cell">Last salary</TableHead>
              <TableHead className={cn(LAST, "hidden lg:table-cell")}>Reason for leaving</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(exp ?? []).map((r, i) => (
              <TableRow key={String(r.id ?? i)} data-testid={`experience-${i}`}>
                <TableCell className={FIRST}>
                  <p className="text-sm font-semibold text-slate-900">{text(r.company) ?? "—"}</p>
                  <p className="text-xs text-muted-foreground">{text(r.designation) ?? ""}</p>
                </TableCell>
                <TableCell className="whitespace-nowrap text-sm text-slate-700">
                  {formatDate(text(r.fromDate)) ?? "—"} – {r.toDate ? formatDate(text(r.toDate)) : "now"}
                </TableCell>
                <TableCell className="hidden text-sm tabular-nums text-slate-700 md:table-cell">
                  {rupees(r.lastSalary) ?? "—"}
                </TableCell>
                <TableCell className={cn(LAST, "hidden max-w-[18rem] text-sm text-slate-700 lg:table-cell")}>
                  <span className="line-clamp-2">{text(r.reasonForLeaving) ?? "—"}</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  );
}

// ── Family ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const PARENT_FIELDS: FieldDef[] = [
  { key: "fatherName", label: "Father's name", kind: "text" },
  { key: "motherName", label: "Mother's name", kind: "text" },
  { key: "spouseName", label: "Spouse's name", kind: "text" },
];

/** The parents' fields to show / edit: father and mother always, the spouse when the server keeps one. */
export const parentFields = (parents: Values | null) =>
  PARENT_FIELDS.filter((f) => f.key !== "spouseName" || (parents && "spouseName" in parents));

export function FamilyTab({
  profile,
  access,
  onEdit,
  today,
}: {
  profile: ProfileData;
  access: AccessOf;
  onEdit: OnEdit;
  today: string;
}) {
  const parents = profile.sections.parents;
  const parentsAccess = access(profile.sections.parentsSection);
  const family = profile.sections.family;
  return (
    <div className="space-y-4" data-testid="family-tab">
      <SectionCard
        title="Parents"
        icon={HeartHandshake}
        description="The names on the employee's record."
        testId="section-parents"
        actions={
          parentsAccess.canEdit && (
            <EditButton onClick={() => onEdit("parents")} label="parents" testId="edit-parents" />
          )
        }
      >
        {parentsAccess.hidden ? (
          <LockedNote label="Parents" />
        ) : (
          <InfoGrid>
            {parentFields(parents).map((f) => (
              <InfoItem key={f.key} label={f.label} value={text(parents?.[f.key])} testId={`field-${f.key}`} />
            ))}
          </InfoGrid>
        )}
      </SectionCard>
      <ListCard
        section="family"
        rows={family}
        access={access("family")}
        onEdit={() => onEdit("family")}
        empty="No dependents on record."
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={FIRST}>Name</TableHead>
              <TableHead>Relation</TableHead>
              <TableHead className="hidden md:table-cell">Date of birth</TableHead>
              <TableHead className={LAST}>Cover</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(family ?? []).map((r, i) => {
              const dob = text(r.dateOfBirth);
              const age = ageOn(dob, today);
              return (
                <TableRow key={String(r.id ?? i)} data-testid={`family-${i}`}>
                  <TableCell className={FIRST}>
                    <p className="text-sm font-semibold text-slate-900">{text(r.name) ?? "—"}</p>
                  </TableCell>
                  <TableCell className="text-sm text-slate-700">
                    {text(r.relationLabel) ?? relationLabel(r.relation)}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-sm text-slate-700 md:table-cell">
                    {dob ? `${formatDate(dob) ?? dob}${age !== null ? ` (${age})` : ""}` : "—"}
                  </TableCell>
                  <TableCell className={LAST}>
                    <div className="flex flex-wrap gap-1">
                      {r.isInsuranceNominee === true && <Pill tone="accent">Nominee</Pill>}
                      {r.coveredUnderHealthScheme === true && <Pill tone="info">Health</Pill>}
                      {r.isInsuranceNominee !== true && r.coveredUnderHealthScheme !== true && (
                        <span className="text-sm text-slate-400">—</span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  );
}

// ── Salary & Statutory ────────────────────────────────────────────────────────────────────────────────────────────────

/** The salary's 50% + 50% split under the salary (the old page's summary, same test id). */
function SplitSummary({ breakup }: { breakup: Record<string, unknown> }) {
  return (
    <div className="mt-4 grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2" data-testid="salary-split-summary">
      {[
        { title: "First portion · 50%", fields: FIRST_PORTION },
        { title: "Second portion · 50%", fields: SECOND_PORTION },
      ].map(({ title, fields }) => (
        <div key={title} className="rounded-xl bg-slate-50/70 p-3">
          <p className="mb-1 text-[11px] font-semibold text-muted-foreground">{title}</p>
          {fields.map(({ key, label }) => (
            <div key={key} className="flex justify-between gap-2 py-0.5 text-xs">
              <span className="text-muted-foreground">{label}</span>
              <span className="font-medium tabular-nums text-slate-800">
                {isMasked(breakup[key])
                  ? String(breakup[key])
                  : `₹${Number(breakup[key] ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * A production worker's salary structure (owner 2026-12-05): Per-Day Shift Salary + Others = the Overall Shift Salary one
 * shift pays. Nothing entered yet: the whole rate is counted as the Per-Day Shift Salary (PF / ESI are worked out on it).
 */
function ProductionSplitSummary({ split, rate }: { split: Record<string, unknown> | null; rate: unknown }) {
  const values = productionSplitOrDefault(split, isMasked(rate) ? null : (rate as number | string | null | undefined));
  if (!values) return null;
  const notEntered = split?.recorded !== true;
  const money = (v: string) => `₹${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
  const rows = [
    { key: "shiftSalary", label: SHIFT_SALARY_LABEL, value: values.shiftSalary },
    { key: "others", label: OTHERS_LABEL, value: values.others },
  ];
  return (
    <div className="mt-4 rounded-xl bg-slate-50/70 p-3" data-testid="production-split-summary">
      <p className="mb-1 text-[11px] font-semibold text-muted-foreground">Shift salary</p>
      {rows.map(({ key, label, value }) => (
        <div key={key} className="flex justify-between gap-2 py-0.5 text-xs" data-testid={`production-split-${key}`}>
          <span className="text-muted-foreground">{label}</span>
          <span className="font-medium tabular-nums text-slate-800">{money(value)}</span>
        </div>
      ))}
      <div
        className="mt-1 flex justify-between gap-2 border-t border-slate-200/80 pt-1 text-xs"
        data-testid="production-split-overall"
      >
        <span className="font-semibold text-slate-700">{OVERALL_LABEL}</span>
        <span className="font-semibold tabular-nums text-slate-900">{money(overallOf(values))}</span>
      </div>
      {notEntered && (
        <p className="mt-1.5 text-[11px] text-muted-foreground" data-testid="production-split-not-entered">
          Not entered: the whole rate is counted as the {SHIFT_SALARY_LABEL}.
        </p>
      )}
    </div>
  );
}

type OpenRevision = {
  id: number;
  kind: "staff" | "production";
  status: string;
  statusLabel?: string | null;
  newAmount: number | string | null;
  effectiveDate: string | null;
};

/** The salary change waiting or approved for this employee (Promotion & Increment), with the way to it. */
function OpenRevisionNote({ revision, employeeId }: { revision: OpenRevision; employeeId: number }) {
  const amount = Number(revision.newAmount);
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900"
      data-testid="salary-open-revision"
    >
      <span className="min-w-0 flex-1">
        Salary change {revision.statusLabel ? revision.statusLabel.toLowerCase() : revision.status}
        {Number.isFinite(amount) && !isMasked(revision.newAmount)
          ? `: ₹${amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}${revision.kind === "production" ? "/shift" : ""}`
          : ""}
        {revision.effectiveDate ? ` from ${formatDate(revision.effectiveDate) ?? revision.effectiveDate}` : ""}.
      </span>
      <Link
        href={`/hr/increment/${revision.kind === "production" ? "production" : "staff"}?employee=${employeeId}`}
        className="text-xs font-semibold underline"
      >
        Open Promotion &amp; Increment
      </Link>
    </div>
  );
}

function SalaryHistory({ employeeId }: { employeeId: number }) {
  const params = { employeeId };
  const records = useListSalaryRecords(params, { query: { queryKey: getListSalaryRecordsQueryKey(params) } });
  const rows = records.data ?? [];
  return (
    <SectionCard
      title="Salary history"
      icon={Receipt}
      description="Salaries recorded for past periods."
      testId="salary-history"
      bodyClassName="px-0 pb-0 pt-3"
    >
      {rows.length === 0 ? (
        <div className="px-5 pb-5">
          <EmptyLine>{records.isLoading ? "Loading…" : "No salary records yet."}</EmptyLine>
        </div>
      ) : (
        <div className="border-t border-slate-100">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Period</TableHead>
                <TableHead className="hidden sm:table-cell">Type</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={cn(LAST, "hidden md:table-cell")}>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((rec) => (
                <TableRow key={rec.id}>
                  <TableCell className={`${FIRST} whitespace-nowrap text-sm font-medium`}>
                    {rec.month}/{rec.year}
                  </TableCell>
                  <TableCell className="hidden text-sm capitalize text-muted-foreground sm:table-cell">
                    {rec.type}
                  </TableCell>
                  <TableCell className="text-right text-sm font-semibold tabular-nums">
                    {rupees(rec.amount) ?? "—"}
                  </TableCell>
                  <TableCell>
                    <Pill tone={rec.status === "paid" ? "success" : "warning"}>
                      {humanize(String(rec.status ?? ""))}
                    </Pill>
                  </TableCell>
                  <TableCell className={cn(LAST, "hidden max-w-[16rem] text-sm text-muted-foreground md:table-cell")}>
                    <span className="line-clamp-2">{rec.notes ?? "—"}</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </SectionCard>
  );
}

export function SalaryTab({
  profile,
  employeeId,
  access,
  onEdit,
  today,
}: {
  profile: ProfileData;
  employeeId: number;
  access: AccessOf;
  onEdit: OnEdit;
  today: string;
}) {
  const salary = profile.sections.salary;
  const salaryAccess = access("salary");
  const breakup =
    salary?.salaryBreakup && typeof salary.salaryBreakup === "object"
      ? (salary.salaryBreakup as Record<string, unknown>)
      : null;
  const production = (profile.header.employmentType ?? "") === "production";
  const productionSplit =
    salary?.productionSplit && typeof salary.productionSplit === "object"
      ? (salary.productionSplit as Record<string, unknown>)
      : null;
  const openRevision =
    salary?.salaryRevision && typeof salary.salaryRevision === "object"
      ? (salary.salaryRevision as unknown as OpenRevision)
      : null;
  return (
    <div className="space-y-4" data-testid="salary-tab">
      {openRevision && <OpenRevisionNote revision={openRevision} employeeId={employeeId} />}
      <div className="grid gap-4 xl:grid-cols-2">
        <ScalarSection
          section="salary"
          data={salary}
          access={salaryAccess}
          icon={SECTION_ICON.salary}
          description={
            production
              ? "Production pay = earned shifts × Overall Shift Salary · PF/ESI on Per-Day Shift Salary."
              : SECTION_HINT.salary
          }
          today={today}
          onEdit={() => onEdit("salary")}
          gridClassName="xl:grid-cols-2"
        >
          {breakup && !production && <SplitSummary breakup={breakup} />}
          {production && !salaryAccess.masked && (
            <ProductionSplitSummary split={productionSplit} rate={salary?.salaryPerShift} />
          )}
          <DatedList
            title="Increments"
            rows={salary?.increments}
            testId="salary-increments"
            render={(r) => (
              <>
                {rupees(r.previousSalary) ?? "—"} → {rupees(r.newSalary) ?? "—"}
                {r.percent !== null && r.percent !== undefined && r.percent !== "" ? ` (+${String(r.percent)}%)` : ""}
              </>
            )}
          />
        </ScalarSection>
        <ScalarSection
          section="statutory"
          data={profile.sections.statutory}
          access={access("statutory")}
          icon={SECTION_ICON.statutory}
          description={SECTION_HINT.statutory}
          today={today}
          onEdit={() => onEdit("statutory")}
          gridClassName="xl:grid-cols-2"
        />
      </div>
      {!salaryAccess.hidden && !salaryAccess.masked && <SalaryHistory employeeId={employeeId} />}
    </div>
  );
}

// ── History ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A History row's section, in the server's own words when it gave them. */
export const sectionName = (e: Pick<HistoryEntry, "section" | "sectionLabel"> | string | null) => {
  const row = typeof e === "string" || e === null ? { section: e, sectionLabel: null } : e;
  if (row.sectionLabel) return row.sectionLabel;
  const s = row.section;
  return s ? (SECTION_LABEL[s as SectionKey] ?? (s === "documents" ? "Documents" : humanize(s))) : "Profile";
};

const PAGE_SIZE = 20;

/** The sections History can be narrowed to (the server's `section=`). */
export const HISTORY_SECTIONS: string[] = [
  "personal",
  "contact",
  "emergency",
  "employment",
  "education",
  "experience",
  "family",
  "bank",
  "governmentIds",
  "statutory",
  "salary",
  "documents",
];

/** Narrows the rows shown by a word (a field, a value, who changed it, the summary). */
export function filterHistory(entries: HistoryEntry[], q: string): HistoryEntry[] {
  const word = q.trim().toLowerCase();
  if (!word) return entries;
  return entries.filter((e) => {
    const hay = [e.by, e.note, e.action, sectionName(e), ...e.changes.flatMap((c) => [c.label, c.before, c.after])];
    return hay.some((v) => (v ?? "").toLowerCase().includes(word));
  });
}

export function HistoryTab({ employeeId }: { employeeId: number }) {
  const [q, setQ] = useState("");
  const [section, setSection] = useState("all");
  const [page, setPage] = useState(1);
  const query = useProfileHistory(employeeId, { page, pageSize: PAGE_SIZE, section });
  const entries = useMemo(() => query.data?.entries ?? [], [query.data]);
  const total = query.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rows = filterHistory(entries, q);

  return (
    <div className="space-y-4" data-testid="history-tab">
      <div className="clay-card flex flex-wrap items-center gap-2.5 rounded-2xl border border-slate-100 bg-white px-4 py-3">
        <p className="mr-auto text-sm text-slate-700" data-testid="history-summary">
          <b className="tabular-nums text-slate-900">{total}</b> {total === 1 ? "change" : "changes"}
        </p>
        <div className="relative w-full sm:w-56">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search this page"
            aria-label="Search the changes shown"
            className="h-9 rounded-xl pl-8"
            data-testid="history-search"
          />
        </div>
        <NativeSelect
          value={section}
          onChange={(v) => {
            setSection(v);
            setPage(1);
          }}
          label="Section"
          testId="history-section"
          className="w-full sm:w-48"
        >
          <option value="all">All sections</option>
          {HISTORY_SECTIONS.map((s) => (
            <option key={s} value={s}>
              {sectionName(s)}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Card>
        <CardContent className="p-0">
          {query.isLoading ? (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading history…</p>
          ) : query.isError ? (
            <p role="alert" className="px-4 py-6 text-sm text-red-700">
              {errorText(query.error, "The history could not be loaded.")}
            </p>
          ) : rows.length === 0 ? (
            <div className="p-4">
              <EmptyNote
                icon={History}
                title={entries.length ? "No change matches" : "No changes recorded yet"}
                hint={query.data?.available === false ? "Changes made from this page are recorded here." : undefined}
                testId="history-empty"
              />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={FIRST}>When</TableHead>
                  <TableHead className="hidden md:table-cell">Section</TableHead>
                  <TableHead>Change</TableHead>
                  <TableHead className={cn(LAST, "hidden lg:table-cell")}>By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((e) => (
                  <TableRow key={e.id} data-testid={`history-${e.id}`}>
                    <TableCell className={`${FIRST} align-top`}>
                      <p className="whitespace-nowrap text-sm text-slate-800">{formatWhen(e.at)}</p>
                      <p className="text-xs text-muted-foreground md:hidden">{sectionName(e)}</p>
                      <p className="text-xs text-muted-foreground lg:hidden">{e.by ?? ""}</p>
                    </TableCell>
                    <TableCell className="hidden align-top text-sm text-slate-700 md:table-cell">
                      {sectionName(e)}
                      {e.kind && e.kind !== "profile" && (
                        <span className="block text-[11px] text-muted-foreground">
                          {e.kind === "document" ? "Document" : "Activity log"}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="min-w-0 align-top">
                      {e.changes.length ? (
                        <ul className="space-y-0.5">
                          {e.changes.map((c, i) => (
                            <li key={i} className="text-sm [overflow-wrap:anywhere]">
                              <span className="font-medium text-slate-800">{c.label}</span>
                              <span className="text-muted-foreground">: </span>
                              <span className="text-slate-500 line-through decoration-slate-300">
                                {c.before ?? "empty"}
                              </span>
                              <span className="text-muted-foreground"> → </span>
                              <span className="text-slate-900">{c.after ?? "empty"}</span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-slate-700">
                          {e.note ?? (e.action ? humanize(e.action) : "Changed")}
                        </p>
                      )}
                      {e.note && e.changes.length > 0 && (
                        <p className="mt-0.5 text-xs text-muted-foreground">{e.note}</p>
                      )}
                    </TableCell>
                    <TableCell className={cn(LAST, "hidden align-top text-sm text-slate-700 lg:table-cell")}>
                      {e.by ?? "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {pages > 1 && (
        <DataPagination page={Math.min(page, pages)} totalPages={pages} onPageChange={setPage} totalItems={total} />
      )}
    </div>
  );
}
