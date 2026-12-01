import { useMemo, type ReactNode } from "react";
import { Redirect, useLocation } from "wouter";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { ClipboardList, Inbox, Plus, RefreshCw, UserX } from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { canApprove, isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useListBranches } from "@/lib/api-client/custom-hooks";
import { invalidateForms, isFormsQuery, useFormStats, useForms } from "@/lib/api-client/custom-hooks/forms";
import { useOrgDepartments } from "@/lib/departments";
import { moduleForPath } from "@/lib/permission-modules";
import { useLevel } from "@/lib/tab-access";
import { FormBuilder } from "./FormBuilder";
import { FormsTab } from "./FormsTab";
import { StatTiles } from "./parts";
import { SubmissionReview } from "./SubmissionReview";
import { NotRespondedTab, SubmissionsTab } from "./SubmissionsTab";
import { sumStats } from "./logic";
import {
  FORMS_BASE,
  FORMS_TABS,
  FORMS_TAB_LABEL,
  FORMS_TITLE,
  formsScreen,
  newFormPath,
  parseFormsTab,
  type FormsTab as Tab,
} from "./routes";

/** The page's key (Account Management -> Roles & Permissions -> Reports -> Forms); decisions also need `forms_verify`. */
export const FORMS_KEY = "reports.forms";
export const FORMS_APPROVAL = "forms_verify";

const URL_DEFAULTS = { tab: "", form: "", status: "", q: "", page: "" };

const TAB_ICON: Record<Tab, ReactNode> = {
  forms: <ClipboardList size={13} />,
  submissions: <Inbox size={13} />,
  "not-responded": <UserX size={13} />,
};

/** Who may do what on the page (the server decides again on every call). */
function useFormsAccess() {
  const { user } = useAuth();
  const [location] = useLocation();
  const level = useLevel()(FORMS_KEY);
  const pageViewOnly = isRouteViewOnly(user, location, moduleForPath(location));
  const canEdit = level === "edit" && !pageViewOnly;
  return { canEdit, canDecide: canEdit && canApprove(user, FORMS_APPROVAL) };
}

/**
 * Forms (/hr/Forms-creation, owner brief 2026-12-01): collect and verify employee details through a link; HR approves
 * each field, then "Apply to profile" writes only the approved ones. ONE row of tabs (Forms | Submissions | Not
 * responded, in the address as ?tab=), the six figures above the lists, the form picker and filters as dropdowns. The
 * builder and a submission's review are pages of their own under the same address.
 */
function FormsHome() {
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const fetching = useIsFetching({ predicate: isFormsQuery }) > 0;
  const { canEdit } = useFormsAccess();
  const tab = parseFormsTab(url.tab);
  const forms = useForms();
  const list = useMemo(() => forms.data ?? [], [forms.data]);
  const asked = Number(url.form) || null;
  // the form the Submissions / Not responded tabs show: the one in the address, else the first open one, else the first
  const formId = useMemo(() => {
    if (asked && list.some((f) => f.id === asked)) return asked;
    return (list.find((f) => f.status === "open") ?? list[0])?.id ?? null;
  }, [asked, list]);
  const stats = useFormStats(tab === "forms" ? null : formId);
  const { data: branches } = useListBranches();
  const { all: departments } = useOrgDepartments();
  const lookups = useMemo(
    () => ({
      branches: new Map((branches ?? []).map((b) => [b.id, b.name])),
      departments: new Map(departments.map((d) => [d.id, d.name])),
    }),
    [branches, departments],
  );
  const picked = list.find((f) => f.id === formId) ?? null;
  const page = Math.max(1, Number(url.page) || 1);

  const tiles =
    tab === "forms" ? (
      <StatTiles stats={sumStats(list.map((f) => f.stats))} loading={forms.isLoading} />
    ) : (
      <StatTiles
        stats={stats.data ?? picked?.stats ?? null}
        loading={stats.isLoading && !picked?.stats}
        active={tab === "not-responded" ? "not-responded" : url.status}
        sub={
          stats.data?.audience !== null && stats.data?.audience !== undefined
            ? `of ${stats.data.audience} employees`
            : undefined
        }
        onPick={(status) =>
          setUrl(
            status === null ? { tab: "not-responded", status: "", page: "" } : { tab: "submissions", status, page: "" },
          )
        }
      />
    );

  return (
    <HrLayout>
      <div className="min-w-0 space-y-5" data-testid="forms-page">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900">
              <ClipboardList size={22} className="text-[#006496]" aria-hidden /> {FORMS_TITLE}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Collect and verify employee details through a link. HR checks each field before it reaches the profile.
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Button
              variant="outline"
              size="sm"
              className="h-9 gap-1.5 text-xs"
              onClick={() => invalidateForms(queryClient)}
              disabled={fetching}
              data-testid="forms-refresh"
            >
              <RefreshCw size={13} className={fetching ? "animate-spin" : ""} /> Refresh
            </Button>
            {canEdit && (
              <Button
                size="sm"
                className="h-9 gap-1.5 text-xs"
                onClick={() => navigate(newFormPath())}
                data-testid="forms-new"
              >
                <Plus size={14} /> New form
              </Button>
            )}
          </div>
        </div>

        {/* the page's one row of tabs (owner rule): each section on its own tab, filters below as dropdowns */}
        <div className="max-w-full overflow-x-auto" data-testid="forms-tabs">
          <PillTabs
            items={FORMS_TABS.map((t) => ({
              value: t,
              label: FORMS_TAB_LABEL[t],
              icon: TAB_ICON[t],
              ...(t === "forms" && list.length ? { count: list.length } : {}),
            }))}
            value={tab}
            onChange={(next) => setUrl({ tab: next === "forms" ? "" : next, status: "", q: "", page: "" })}
            baseColor="#4f46e5"
            size="sm"
          />
        </div>

        {tiles}

        {forms.isError && (
          <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            The forms could not be loaded. Press Refresh to try again.
          </p>
        )}

        {tab === "forms" && <FormsTab forms={list} loading={forms.isLoading} canEdit={canEdit} lookups={lookups} />}
        {tab === "submissions" && (
          <SubmissionsTab
            key={formId ?? 0}
            forms={list}
            formId={formId}
            onForm={(id) => setUrl({ form: String(id), page: "" })}
            filters={{ status: url.status, q: url.q, page }}
            onFilters={(patch) =>
              setUrl({
                ...(patch.status !== undefined ? { status: patch.status } : {}),
                ...(patch.q !== undefined ? { q: patch.q } : {}),
                ...(patch.page !== undefined ? { page: patch.page > 1 ? String(patch.page) : "" } : {}),
              })
            }
          />
        )}
        {tab === "not-responded" && (
          <NotRespondedTab
            key={formId ?? 0}
            forms={list}
            formId={formId}
            onForm={(id) => setUrl({ form: String(id), page: "" })}
            filters={{ q: url.q, page }}
            onFilters={(patch) =>
              setUrl({
                ...(patch.q !== undefined ? { q: patch.q } : {}),
                ...(patch.page !== undefined ? { page: patch.page > 1 ? String(patch.page) : "" } : {}),
              })
            }
          />
        )}
      </div>
    </HrLayout>
  );
}

/** Every address of the page: the tabs, the builder (new / edit) and a submission's review; anything else -> the page. */
export default function FormsCreationPage() {
  const [location] = useLocation();
  const { canEdit, canDecide } = useFormsAccess();
  const screen = formsScreen(location);
  if (screen.kind === "builder") {
    if (!screen.id && !canEdit) return <Redirect to={FORMS_BASE} replace />;
    return <FormBuilder key={screen.id ?? "new"} id={screen.id} canEdit={canEdit} />;
  }
  if (screen.kind === "review") return <SubmissionReview id={screen.submissionId} canDecide={canDecide} />;
  if (screen.kind === "unknown") return <Redirect to={FORMS_BASE} replace />;
  return <FormsHome />;
}
