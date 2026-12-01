import { useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useParams } from "wouter";
import {
  ArrowLeft,
  Banknote,
  Briefcase,
  Building2,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  GraduationCap,
  History,
  LayoutGrid,
  Landmark,
  Pencil,
  Phone,
  User,
  UserCheck,
  Users,
} from "lucide-react";
import HrLayout from "@/components/HrLayout";
import EmployeeAvatar from "@/components/EmployeeAvatar";
import { useQrCodes } from "@/components/idcard/IdCardViews";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { CircleLoader } from "@/components/ui/CircleLoader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PillTabs } from "@/components/ui/pill-tabs";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { ApiError } from "@/lib/api-client/custom-fetch";
import { useIdCards } from "@/lib/api-client/custom-hooks";
import { moduleForPath } from "@/lib/permission-modules";
import { pickVisible, useLevel } from "@/lib/tab-access";
import type { Tone } from "@/lib/statusTones";
import { NativeSelect } from "@/pages/hr/recruitment/onboarding/parts";
import { Pill } from "@/pages/hr/settlement/table-kit";
import { errorText, useProfile } from "./api";
import { ListEditDialog, SalaryEditDialog, SectionEditDialog } from "./dialogs";
import DocumentsTab from "./DocumentsTab";
import { IdCardCapture, IdCardPreview, downloadIdCard } from "./idcard";
import {
  EDIT_PAGE_KEY,
  ID_CARD_KEY,
  LETTERS_KEY,
  SECTION_LABEL,
  SECTION_PERMISSION_KEY,
  TAB_LABEL,
  TAB_SECTIONS,
  dialogFields,
  editableFields,
  fieldsFor,
  formatDate,
  humanize,
  parseTab,
  tabOfSection,
  todayIso,
  visibleTabs,
  withOptions,
  type ListSectionKey,
  type ProfileTab,
  type ScalarSectionKey,
  type SectionKey,
} from "./logic";
import type { ProfileData } from "./normalize";
import { accessOf } from "./parts";
import { EducationTab, FamilyTab, HistoryTab, OverviewTab, SalaryTab, SectionsTab, parentFields } from "./tabs";

const URL_DEFAULTS = { tab: "overview" };
const PARENT_KEYS = ["fatherName", "motherName", "spouseName"];

const TAB_ICON: Record<ProfileTab, ReactNode> = {
  overview: <LayoutGrid size={13} />,
  personal: <User size={13} />,
  contact: <Phone size={13} />,
  employment: <Briefcase size={13} />,
  education: <GraduationCap size={13} />,
  family: <Users size={13} />,
  bank: <Landmark size={13} />,
  salary: <Banknote size={13} />,
  documents: <FileText size={13} />,
  history: <History size={13} />,
};

/** The tab's label in the pill row: the long ones shorten below 1700 px so the ten tabs fit one row on a laptop. */
const SHORT: Partial<Record<ProfileTab, [string, string]>> = {
  contact: ["Contact", " & Emergency"],
  education: ["Education", " & Experience"],
  salary: ["Salary", " & Statutory"],
};
const pillLabel = (tab: ProfileTab): ReactNode => {
  const parts = SHORT[tab];
  if (!parts) return TAB_LABEL[tab];
  return (
    <span title={TAB_LABEL[tab]}>
      {parts[0]}
      <span className="hidden min-[1700px]:inline">{parts[1]}</span>
    </span>
  );
};

const STATUS_TONE: Record<string, Tone> = {
  active: "success",
  inactive: "neutral",
  resigned: "warning",
  terminated: "danger",
  absconded: "danger",
};

const LIST_SECTIONS: readonly SectionKey[] = ["education", "experience", "family"];
const isList = (s: SectionKey): s is ListSectionKey => LIST_SECTIONS.includes(s);

/** The sections the Edit menu offers, in tab order. */
const EDIT_ORDER: (SectionKey | "parents")[] = [
  "personal",
  "contact",
  "emergency",
  "employment",
  "education",
  "experience",
  "parents",
  "family",
  "bank",
  "governmentIds",
  "salary",
  "statutory",
];

/**
 * One employee's profile (/hr/employees/:id; owner brief 2026-12-01): the header (photo, name, code, designation,
 * department, branch, type, status, joined, HOD; Documents, Download ID Card and the per-section Edit menu), then ONE row
 * of ten tabs kept in the address as ?tab= (Overview | Personal | Contact & Emergency | Employment | Education &
 * Experience | Family | Bank & IDs | Salary & Statutory | Documents | History). Each section has its own Edit, drawn only
 * when the server says the login may edit it; sensitive sections arrive masked (or not at all) without their view key.
 */
export default function EmployeeProfilePage() {
  const { id } = useParams<{ id: string }>();
  const employeeId = Number(id);
  const [location, navigate] = useLocation();
  const { user } = useAuth();
  const { toast } = useToast();
  const level = useLevel();
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const query = useProfile(employeeId);

  const tabs = visibleTabs(level);
  const tab = pickVisible(parseTab(url.tab), tabs);
  const openTab = (next: ProfileTab) => setUrl({ tab: next });
  const pageEditable = !isRouteViewOnly(user, location, moduleForPath(location));
  const today = todayIso();

  const showIdCard = level(ID_CARD_KEY) !== "hidden";
  const idCards = useIdCards(employeeId ? [employeeId] : [], showIdCard);
  const idCard = idCards.data?.[0];
  const qrs = useQrCodes(idCard ? [idCard] : []);
  const captureRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [editing, setEditing] = useState<SectionKey | "parents" | null>(null);

  if (query.isLoading) {
    return (
      <HrLayout>
        <div className="flex min-h-[calc(100vh-140px)] items-center justify-center">
          <CircleLoader texts={["UK Textiles", "Employee Details", "Loading"]} />
        </div>
      </HrLayout>
    );
  }

  if (query.isError || !query.data) {
    const missing = query.error instanceof ApiError && query.error.status === 404;
    return (
      <HrLayout>
        <div
          className="flex flex-col items-center justify-center py-24 text-muted-foreground"
          data-testid="profile-error"
        >
          <p className="text-lg font-semibold">{missing ? "Employee not found" : "The profile could not be loaded"}</p>
          {!missing && <p className="mt-1 text-sm">{errorText(query.error, "Please try again.")}</p>}
          <Button className="mt-4" onClick={() => navigate("/hr/employees")}>
            Back to List
          </Button>
        </div>
      </HrLayout>
    );
  }

  const profile: ProfileData = query.data;
  const h = profile.header;
  const sections = profile.sections;

  const dataOf = (s: SectionKey): unknown => sections[s];
  const access = (s: SectionKey) => {
    const a = accessOf(s, dataOf(s), profile.permissions, pageEditable);
    // the server's `editable` says what each section's dialog may send: a section with none offers no Edit
    if (a.canEdit && profile.editable) a.canEdit = (profile.editable[s] ?? []).length > 0;
    else if (a.canEdit && !isList(s) && s !== "salary")
      a.canEdit = editableFields(fieldsFor(s as ScalarSectionKey, sections[s as ScalarSectionKey])).length > 0;
    return a;
  };
  const parentsAccess = access(sections.parentsSection);
  const canEditOf = (s: SectionKey | "parents") => (s === "parents" ? parentsAccess.canEdit : access(s).canEdit);
  const editable = EDIT_ORDER.filter(
    (s) => canEditOf(s) && tabs.includes(s === "parents" ? "family" : (tabOfSection(s) ?? "overview")),
  );
  const fullEdit = pageEditable && level(EDIT_PAGE_KEY) === "edit";
  const historyVisible = tabs.includes("history");

  const startEdit = (s: SectionKey | "parents") => {
    const home = s === "parents" ? "family" : tabOfSection(s);
    if (home && home !== tab) openTab(home);
    setEditing(s);
  };

  const download = async () => {
    const node = captureRef.current;
    if (!node) return;
    setDownloading(true);
    try {
      await downloadIdCard(node, `ID-Card-${h.employeeCode}-${h.firstName}${h.lastName}.png`);
      toast({ title: "ID card downloaded" });
    } catch (err) {
      toast({
        title: "Failed to download ID card",
        description: err instanceof Error ? err.message : undefined,
        variant: "destructive",
      });
    } finally {
      setDownloading(false);
    }
  };

  const statusTone = STATUS_TONE[(h.status ?? "").toLowerCase()] ?? "neutral";
  const facts: { label: string; value: string | null; icon: ReactNode }[] = [
    {
      label: "Branch",
      value: [h.branch, h.unitCode].filter(Boolean).join(" · ") || null,
      icon: <Building2 size={12} />,
    },
    { label: "Type", value: h.employmentType ? humanize(h.employmentType) : null, icon: <Briefcase size={12} /> },
    { label: "Joined", value: formatDate(h.joinDate), icon: <CalendarDays size={12} /> },
    { label: "HOD", value: h.hod ?? h.reportingManager, icon: <UserCheck size={12} /> },
  ];

  const scalarTab = (key: ProfileTab) => (
    <SectionsTab
      profile={profile}
      sections={TAB_SECTIONS[key] as ScalarSectionKey[]}
      access={access}
      onEdit={startEdit}
      today={today}
      testId={`${key}-tab`}
    />
  );

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="employee-profile">
        <nav aria-label="Breadcrumb">
          <ol className="flex flex-wrap items-center gap-1 text-xs font-semibold text-slate-500">
            <li>
              <Link href="/hr/employees" className="hover:text-slate-800 hover:underline">
                Employees
              </Link>
            </li>
            <li aria-hidden>
              <ChevronRight size={12} />
            </li>
            <li aria-current="page" className="text-slate-700">
              {h.name}
            </li>
          </ol>
        </nav>

        <section
          className="clay-card rounded-2xl border border-slate-100 bg-white p-4 sm:p-5"
          data-testid="profile-header"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <Button
                variant="ghost"
                size="icon"
                className="-ml-1 mt-2 h-8 w-8 shrink-0 rounded-lg"
                onClick={() => navigate("/hr/employees")}
                aria-label="Back to employees"
                data-testid="button-back"
              >
                <ArrowLeft size={17} />
              </Button>
              <EmployeeAvatar photoUrl={h.photoUrl} name={h.name} size={60} className="ring-2 ring-slate-100" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-black text-gray-900 sm:text-2xl" data-testid="profile-name">
                    {h.name}
                  </h2>
                  {h.employeeCode && (
                    <Badge variant="outline" className="font-mono" data-testid="profile-code">
                      {h.employeeCode}
                    </Badge>
                  )}
                  {h.status && (
                    <Pill tone={statusTone} testId="profile-status">
                      {humanize(h.status)}
                    </Pill>
                  )}
                </div>
                <p className="mt-0.5 text-sm text-slate-600" data-testid="profile-role">
                  {[h.designation, h.department].filter(Boolean).join(" · ") || "No designation recorded"}
                </p>
                <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="profile-facts">
                  {facts.map((f) => (
                    <div key={f.label} className="flex min-w-0 items-center gap-1.5">
                      <dt className="flex items-center gap-1 text-muted-foreground">
                        {f.icon}
                        {f.label}:
                      </dt>
                      <dd className={f.value ? "font-medium text-slate-800" : "text-slate-400"}>
                        {f.value ?? "Not provided"}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto" data-testid="profile-actions">
              {tabs.includes("documents") && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 max-sm:h-10 max-sm:flex-1"
                  onClick={() => openTab("documents")}
                  data-testid="action-documents"
                >
                  <FolderOpen size={14} aria-hidden /> Documents
                </Button>
              )}
              {showIdCard && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 max-sm:h-10 max-sm:flex-1"
                  onClick={download}
                  disabled={downloading || !idCard}
                  data-testid="action-idcard"
                >
                  <Download size={14} aria-hidden />
                  {downloading ? "Preparing…" : "Download ID Card"}
                </Button>
              )}
              {(editable.length > 0 || fullEdit) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" className="gap-1.5 max-sm:h-10 max-sm:flex-1" data-testid="action-edit">
                      <Pencil size={14} aria-hidden /> Edit <ChevronDown size={13} aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-60">
                    {editable.length > 0 && (
                      <DropdownMenuLabel className="text-xs text-muted-foreground">Edit a section</DropdownMenuLabel>
                    )}
                    {editable.map((s) => (
                      <DropdownMenuItem key={s} onSelect={() => startEdit(s)} data-testid={`edit-menu-${s}`}>
                        <Pencil size={13} className="mr-2" aria-hidden />
                        {s === "parents" ? "Parents" : SECTION_LABEL[s]}
                      </DropdownMenuItem>
                    ))}
                    {fullEdit && (
                      <>
                        {editable.length > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuItem asChild>
                          <Link href={`/hr/employees/${employeeId}/edit`} data-testid="edit-menu-full">
                            <ExternalLink size={13} className="mr-2" aria-hidden /> Open the full edit form
                          </Link>
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        </section>

        {/* the page's ONE row of tabs (owner rule): pills from 1320 px (where all ten fit), a chooser below so a phone never scrolls sideways */}
        <div className="hidden max-w-full overflow-x-auto min-[1320px]:block" data-testid="profile-tabs">
          <PillTabs
            items={tabs.map((t) => ({ value: t, label: pillLabel(t), icon: TAB_ICON[t] }))}
            value={tab}
            onChange={(next) => openTab(parseTab(next))}
            baseColor="#4f46e5"
            size="sm"
          />
        </div>
        <div className="min-[1320px]:hidden">
          <NativeSelect
            value={tab}
            onChange={(next) => openTab(parseTab(next))}
            label="Section of the profile"
            testId="profile-tab-select"
            className="w-full font-semibold sm:w-80"
          >
            {tabs.map((t) => (
              <option key={t} value={t}>
                {TAB_LABEL[t]}
              </option>
            ))}
          </NativeSelect>
        </div>

        {tab === "overview" && (
          <OverviewTab
            profile={profile}
            employeeId={employeeId}
            today={today}
            historyVisible={historyVisible}
            onOpenTab={openTab}
            idCard={
              showIdCard ? (
                <IdCardPreview card={idCard} qr={idCard ? qrs[idCard.code] : undefined} loading={idCards.isLoading} />
              ) : null
            }
          />
        )}
        {tab === "personal" && scalarTab("personal")}
        {tab === "contact" && scalarTab("contact")}
        {tab === "employment" && scalarTab("employment")}
        {tab === "bank" && scalarTab("bank")}
        {tab === "education" && <EducationTab profile={profile} access={access} onEdit={startEdit} />}
        {tab === "family" && <FamilyTab profile={profile} access={access} onEdit={startEdit} today={today} />}
        {tab === "salary" && (
          <SalaryTab profile={profile} employeeId={employeeId} access={access} onEdit={startEdit} today={today} />
        )}
        {tab === "documents" && (
          <DocumentsTab
            employeeId={employeeId}
            employeeName={h.name}
            canUploadFallback={pageEditable && profile.permissions.canEdit.documents === true}
            lettersVisible={level(LETTERS_KEY) !== "hidden"}
            readOnly={!pageEditable || level(SECTION_PERMISSION_KEY.documents) === "view"}
          />
        )}
        {tab === "history" && <HistoryTab employeeId={employeeId} />}
      </div>

      {showIdCard && <IdCardCapture card={idCard} qr={idCard ? qrs[idCard.code] : undefined} captureRef={captureRef} />}

      {editing && (
        <SectionEditor employeeId={employeeId} profile={profile} editing={editing} onClose={() => setEditing(null)} />
      )}
    </HrLayout>
  );
}

/** The Edit dialog of the section being edited. */
function SectionEditor({
  employeeId,
  profile,
  editing,
  onClose,
}: {
  employeeId: number;
  profile: ProfileData;
  editing: SectionKey | "parents";
  onClose: () => void;
}) {
  const sections = profile.sections;
  const allowed = (section: string) => profile.editable?.[section] ?? null;
  if (editing === "salary")
    return (
      <SalaryEditDialog
        employeeId={employeeId}
        data={sections.salary}
        employmentType={profile.header.employmentType}
        onClose={onClose}
      />
    );
  if (editing === "parents")
    return (
      <SectionEditDialog
        employeeId={employeeId}
        section={sections.parentsSection}
        title="Parents"
        fields={parentFields(sections.parents).filter(
          (f) => !allowed(sections.parentsSection) || allowed(sections.parentsSection)!.includes(f.key),
        )}
        data={sections.parents}
        onClose={onClose}
      />
    );
  if (isList(editing))
    return (
      <ListEditDialog
        employeeId={employeeId}
        section={editing}
        title={SECTION_LABEL[editing]}
        rows={sections[editing] ?? []}
        options={profile.options}
        onClose={onClose}
      />
    );
  const s = editing as ScalarSectionKey;
  return (
    <SectionEditDialog
      employeeId={employeeId}
      section={s}
      title={SECTION_LABEL[s]}
      fields={withOptions(dialogFields(s, sections[s], allowed(s)), profile.options).filter(
        // the parents' names are edited on the Family tab
        (f) => !(s === "personal" && PARENT_KEYS.includes(f.key)),
      )}
      data={sections[s]}
      onClose={onClose}
    />
  );
}
