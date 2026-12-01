import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearch } from "wouter";
import { Bell, BellRing, CheckCircle2, Hourglass, Inbox, ShieldAlert, UserCheck, Users, XCircle } from "lucide-react";
import HrLayout from "@/components/HrLayout";
import { RefreshButton } from "@/components/PageRefreshBar";
import { PipelineSummary } from "@/components/ApprovalTrail";
import { RejectReasonDialog } from "@/components/RejectReasonDialog";
import { CompensationDetailPanel, compDetailOf } from "@/components/compensation-detail";
import { DateRangeBar, OutsideRangeNote, useDateRange } from "@/components/date-range";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { PillTabs } from "@/components/ui/pill-tabs";
import { isRouteViewOnly, useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { chooseDays, type DateRangeValue } from "@/lib/date-range";
import { downloadBlob, downloadWorkbook, fileSafe, newWorkbook, styleHeaderCell, todayStamp } from "@/lib/exportUtils";
import { moduleForPath } from "@/lib/permission-modules";
import { pickVisible, useLevel, useViewOnlyLock, ViewOnlyTabNote, visibleItems } from "@/lib/tab-access";
import { DetailDialog, DecisionDialog, HandleDialog } from "./requests/dialogs";
import { fetchHubExport, useDecide, useHandleRequest, useHubRequests } from "./requests/api";
import { useHrReminders, withReminders } from "./requests/reminders";
import {
  DEFAULT_PAGE_SIZE,
  EXPORT_HEADERS,
  KIND_KEYS,
  NO_FILTERS,
  buildTabs,
  daysText,
  exportRows,
  filtersActive,
  normalizeHub,
  serverParams,
  tabFromAddress,
  toCsv,
  type Filters,
  type HubItem,
  type HubKind,
} from "./requests/logic";
import Pager from "./requests/Pager";
import { FigureCard, type ActionHandlers } from "./requests/parts";
import RequestList, { EmptyState, ErrorState, ListSkeleton } from "./requests/RequestList";
import Toolbar from "./requests/Toolbar";
import HodsTab from "./requests/hods/HodsTab";
import NotifyTab from "./requests/notify/NotifyTab";
import {
  PAGE_SECTIONS,
  focusFromSearch,
  focusKey,
  requestLinkTarget,
  searchForSection,
  sectionFromSearch,
  type FocusTarget,
  type PageSection,
} from "./requests/sections";

/** How long the search box waits after the last key before it asks the server (one request per pause, not per key). */
const SEARCH_DELAY_MS = 300;

function useDebounced<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

const readTab = () => {
  try {
    return new URLSearchParams(window.location.search).get("kind");
  } catch {
    return null;
  }
};

const SECTION_ICONS: Record<PageSection, ReactNode> = {
  requests: <Inbox size={13} aria-hidden />,
  hods: <Users size={13} aria-hidden />,
  notify: <BellRing size={13} aria-hidden />,
};

// Each section's own permission key (Account Management -> Roles & Permissions); a key with no setting follows "requests".
const SECTION_KEY: Record<PageSection, string> = {
  requests: "requests.list",
  hods: "requests.hods",
  notify: "requests.notify",
};

const SECTION_NOTES: Record<PageSection, string> = {
  requests: "Every request employees and HR raise, and who it is waiting for - auto-refreshes every minute",
  hods: "What is waiting for each Department Head's approval, kind by kind - refreshes every minute",
  notify: "Automatic reminders to every HoD with requests waiting for their approval",
};

/** The `?focus=` instruction is used once: it leaves the address so a refresh does not open the request again. */
const dropFocus = () => {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("focus")) return;
    url.searchParams.delete("focus");
    window.history.replaceState(window.history.state, "", url);
  } catch {
    /* the address just keeps it */
  }
};

const writeTab = (tab: string) => {
  try {
    const url = new URL(window.location.href);
    if (tab === "all") url.searchParams.delete("kind");
    else url.searchParams.set("kind", tab);
    window.history.replaceState(window.history.state, "", url);
  } catch {
    /* the address just is not updated */
  }
};

/** Requests: every kind of request in the HRMS (leave, permission, casual leave, missing punch, on-duty, outpass, general
 *  requests, attendance corrections, Holiday / Sunday work, resignations, advances) in one place, as sub-tabs, with who each
 *  is waiting for. Two more sections sit beside the heading (`?tab=`): HoD's, what is pending with each Department Head,
 *  and Notify, the automatic reminder to them (requests/hods, requests/notify). */
export default function ApprovedRequests() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [location, navigate] = useLocation();
  const search = useSearch();
  const level = useLevel();
  // Only the sections this role may see; one that is hidden is never shown (or loaded), also when ?tab= asks for it.
  const sections = visibleItems(PAGE_SECTIONS, (s) => SECTION_KEY[s.value], level);
  const sectionValues = sections.map((s) => s.value);
  const section = pickVisible(sectionFromSearch(search), sectionValues);
  const canSee = (s: PageSection) => sectionValues.includes(s);
  // A section this role may only VIEW on a page it may edit: lock its change buttons (HrLayout locks a View-only page).
  const sectionViewOnly =
    sections.length > 0 &&
    !isRouteViewOnly(user, location, moduleForPath(location)) &&
    level(SECTION_KEY[section]) === "view";
  useViewOnlyLock(sectionViewOnly, section);

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  // the HR portal's date filter (This Month by default, in the address): only the requests FOR those days, and the figures
  // follow them (the server's from / to; hr_requests_views.py says which date each kind is for)
  const dates = useDateRange();
  const [rawTab, setRawTab] = useState<string | null>(readTab);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // the On-Duty approval asks first (it accepts the captured punches); every rejection asks for its reason
  const [approving, setApproving] = useState<HubItem | null>(null);
  const [rejecting, setRejecting] = useState<HubItem | null>(null);
  // a compensation request being rejected: what it is, shown in the reject dialog (owner brief 2026-12-02)
  const rejectingComp = useMemo(() => (rejecting ? compDetailOf(rejecting) : null), [rejecting]);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [handling, setHandling] = useState<HubItem | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // `?kind=leave&focus=12` (a HoD's link, a notification) opens that request's details once the list is in
  const [focus, setFocus] = useState<FocusTarget | null>(() => focusFromSearch(window.location.search));
  // the request a link opened stays asked for (`focus=`) while its details are open: it may be on no page of the list
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);

  // The server searches, filters, sorts and pages (2026-11-21). The search box asks once typing pauses; any change of
  // tab, filter, search or rows per page starts again at page 1 (worked out here, so no request goes out for the old page).
  const searchText = useDebounced(filters.query, SEARCH_DELAY_MS);
  const effective = useMemo(() => ({ ...filters, query: searchText }), [filters, searchText]);
  const requestTab = rawTab && (KIND_KEYS as readonly string[]).includes(rawTab) ? rawTab : "all";
  const listKey = JSON.stringify([effective, requestTab, pageSize, dates.days]);
  const [paging, setPaging] = useState<{ key: string; page: number }>({ key: listKey, page: 1 });
  const page = paging.key === listKey ? paging.page : 1;
  // forget the old page for good: going back to the same search later starts at page 1 too, not where it was left
  useEffect(() => {
    if (paging.key !== listKey) setPaging({ key: listKey, page: 1 });
  }, [paging.key, listKey]);
  const focusParam = focus ? focusKey(focus) : pinnedKey;

  const params = useMemo(() => {
    const p = serverParams(effective, { tab: requestTab, page, pageSize }, dates.days);
    if (focusParam) p.focus = focusParam;
    return p;
  }, [effective, requestTab, page, pageSize, focusParam, dates.days]);
  const query = useHubRequests(params, canSee("requests"));
  // the reminders employees sent HR from the app show on their rows ("Employee reminded HR on ...")
  const reminders = useHrReminders(canSee("requests"));
  const hub = useMemo(() => withReminders(normalizeHub(query.data), reminders.data), [query.data, reminders.data]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => new Date(), [query.dataUpdatedAt]);

  const decide = useDecide();
  const handle = useHandleRequest();

  const kinds = useMemo(
    () => Object.fromEntries(hub.kinds.map((k) => [k.key, k])) as Record<string, HubKind>,
    [hub.kinds],
  );
  const tabs = useMemo(() => buildTabs(hub.kinds, hub.stats), [hub.kinds, hub.stats]);
  const tab = tabFromAddress(rawTab, hub.kinds);
  const activeKind = tab === "all" ? undefined : kinds[tab];

  // a ?kind= this role cannot open falls back to All (the server listed nothing for it)
  useEffect(() => {
    if (query.data && !query.isPlaceholderData && hub.kinds.length > 0 && tab !== requestTab) setRawTab(tab);
  }, [query.data, query.isPlaceholderData, hub.kinds.length, tab, requestTab]);

  // the page the server sent: already the tab, the filters, the search and the order
  const shown = hub.items;
  const total = hub.total;
  const listTop = useRef<HTMLDivElement>(null);
  const goToPage = (next: number) => {
    setPaging({ key: listKey, page: next });
    // back to the top of the list when it is out of sight (after a click at the bottom of a long page)
    const top = listTop.current?.getBoundingClientRect().top;
    if (top !== undefined && top < 0) listTop.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  // on a phone the sub-tab row scrolls: the open one is brought into view (?kind=advance opens it out of sight otherwise).
  // Only the row itself scrolls, never the page.
  const tabStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = tabStrip.current;
    const pill = box?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!box || !pill || box.scrollWidth <= box.clientWidth) return;
    const at = pill.getBoundingClientRect().left - box.getBoundingClientRect().left;
    box.scrollLeft += at - (box.clientWidth - pill.offsetWidth) / 2;
  }, [tab, tabs.length]);

  // the server sends the linked request itself (focusItem), whatever page or filter it is on
  useEffect(() => {
    if (!focus || !query.data || query.isPlaceholderData) return;
    const key = focusKey(focus);
    setFocus(null);
    dropFocus();
    if (hub.focusItem?.key === key || hub.items.some((i) => i.key === key)) {
      setPinnedKey(key);
      setSelectedKey(key);
    } else
      toast({
        title: "That request is not in the list",
        description: "It may have been removed, or it belongs to a branch or a kind of request your role cannot open.",
      });
  }, [focus, query.data, query.isPlaceholderData, hub.items, hub.focusItem, toast]);

  const selectSection = (next: PageSection) => {
    const qs = searchForSection(search, next);
    navigate(qs ? `${location}?${qs}` : location);
  };

  /** A link from HoD's: a request of this page opens here (the Requests section, its kind, its details), anything else is
   *  followed. The filters are cleared so the request cannot be hidden by them. */
  const openFromHods = (openPath: string) => {
    const target = requestLinkTarget(openPath);
    if (!target) {
      navigate(openPath);
      return;
    }
    const next = new URLSearchParams(searchForSection(search, "requests"));
    next.set("kind", target.kind);
    setFilters((f) => ({ ...NO_FILTERS, sort: f.sort }));
    setRawTab(target.kind);
    setFocus(target);
    navigate(`${location}?${next.toString()}`);
  };

  const selectTab = (next: string) => {
    setRawTab(next);
    setFilters((f) => (f.requestType === "all" ? f : { ...f, requestType: "all" }));
    writeTab(next);
  };

  const closeDetail = () => {
    setSelectedKey(null);
    setPinnedKey(null);
  };

  const kindLabel = (item: Pick<HubItem, "kind">) => kinds[item.kind]?.label ?? item.kind;

  // The server's reason when it refuses (not this role's turn, workflow switched off, ...) beats a bare "Failed".
  // the server's own sentence (`{"error": ...}`) when it sent one, without the "HTTP 400 :" the fetch helper adds
  const errorText = (err: unknown) => {
    const said = (err as { data?: { error?: unknown } } | null)?.data?.error;
    if (typeof said === "string" && said.trim()) return said;
    return err instanceof Error ? err.message : undefined;
  };
  const failed = (title: string, err: unknown) => toast({ title, description: errorText(err), variant: "destructive" });

  /** Approve (no remark needed) or reject (the reason is required: the dialog checks, the server checks again). */
  const decideNow = async (item: HubItem, status: "approved" | "rejected", comment?: string) => {
    setBusyKey(item.key);
    try {
      await decide.mutateAsync({ item, status, comment });
      toast({ title: `${kindLabel(item)} ${status}` });
      return true;
    } catch (err) {
      if (status === "rejected") setRejectError(errorText(err) ?? "The request could not be rejected.");
      else failed("Failed to approve", err);
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const handlers: ActionHandlers = {
    // Approve is one click; an On-Duty approval also accepts the punches already captured, so it asks first
    onApprove: (item) => (item.kind === "on_duty" ? setApproving(item) : void decideNow(item, "approved")),
    onReject: (item) => {
      setRejectError(null);
      setRejecting(item);
    },
    onHandle: (item) => setHandling(item),
    onOpenPage: (_item, kind) => kind.openPath && navigate(kind.openPath),
  };

  // the detail dialog closes before another dialog opens over it
  const detailHandlers: ActionHandlers = {
    ...handlers,
    onReject: (item) => {
      closeDetail();
      handlers.onReject(item);
    },
    onHandle: (item) => {
      closeDetail();
      handlers.onHandle(item);
    },
    onApprove: (item) => {
      if (item.kind === "on_duty") closeDetail();
      handlers.onApprove(item);
    },
  };

  const confirmApproval = async (comment: string) => {
    if (!approving) return;
    if (await decideNow(approving, "approved", comment)) setApproving(null);
  };

  const confirmRejection = async (reason: string) => {
    if (!rejecting) return;
    setRejectError(null);
    if (await decideNow(rejecting, "rejected", reason)) setRejecting(null);
  };

  const submitHandling = async (status: string, notes: string) => {
    if (!handling) return;
    setBusyKey(handling.key);
    try {
      await handle.mutateAsync({ id: handling.id, status, hrNotes: notes.trim() || undefined, handledBy: user?.name });
      toast({ title: "Request updated" });
      setHandling(null);
    } catch (err) {
      failed("Could not update the request", err);
    } finally {
      setBusyKey(null);
    }
  };

  // every request that matches (all pages), asked for when HR exports
  const exportList = useCallback(
    async (format: "xlsx" | "csv") => {
      const labels = Object.fromEntries(hub.kinds.map((k) => [k.key, k.label]));
      const name = `requests-${fileSafe(activeKind?.label ?? "all")}-${todayStamp()}`;
      try {
        const rows = exportRows(await fetchHubExport(params), labels);
        if (format === "csv") {
          downloadBlob(new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }), `${name}.csv`);
          return;
        }
        const wb = await newWorkbook();
        const ws = wb.addWorksheet("Requests");
        ws.columns = EXPORT_HEADERS.map((h) => ({ header: h, width: h === "Details" || h === "Reason" ? 34 : 18 }));
        ws.getRow(1).eachCell((cell) => styleHeaderCell(cell, { fill: "FF006496" }));
        rows.forEach((r) => ws.addRow(r));
        ws.views = [{ state: "frozen", ySplit: 1 }];
        await downloadWorkbook(wb, `${name}.xlsx`);
      } catch (err) {
        failed("Could not export the list", err);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [params, hub.kinds, activeKind],
  );

  // the cards narrow the list to what they count
  const focusWaiting = (status: Filters["status"]) => {
    setRawTab("all");
    writeTab("all");
    setFilters({ ...NO_FILTERS, status });
  };

  const selected = selectedKey
    ? (hub.items.find((i) => i.key === selectedKey) ?? (hub.focusItem?.key === selectedKey ? hub.focusItem : null))
    : null;
  const stats = hub.stats;
  // every waiting request whatever its day (the header's badge); the server says how many are for other days
  const allWaiting = stats.allWaiting ?? stats.waiting;
  const outsideWaiting = stats.outsideWaiting ?? 0;
  const outsideEarliest = stats.outsideEarliest ?? "";
  const changeDates = (next: DateRangeValue) => dates.set(next);
  const oldest = stats.oldestWaiting;
  const oldestDays = oldest
    ? Math.max(0, Math.floor((now.getTime() - Date.parse(oldest.submittedAt)) / 86_400_000))
    : 0;
  const filtered = filtersActive(filters);
  const hasData = !!query.data;

  return (
    <HrLayout>
      <div className="space-y-5" data-testid="requests-hub">
        {/* Header, with the page's three sections beside it */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* The heading, its note and the section tabs are direct children of one block (a grid placing the tabs beside the
              heading), so the MD portal's copy of this page can lay the title row out like its other tall-title pages. */}
          <div className="grid min-w-0 items-center gap-x-6 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)]">
            <h2 className="flex items-center gap-2 text-2xl font-black text-gray-900 sm:col-start-1 sm:row-start-1">
              <Bell size={22} className="text-amber-500" />
              Requests
              {allWaiting > 0 && <Badge className="bg-amber-500 text-xs text-white">{allWaiting} pending</Badge>}
            </h2>
            <p
              className="-mt-2.5 text-sm text-muted-foreground sm:col-start-1 sm:row-start-2"
              data-testid="requests-section-note"
            >
              {sections.length > 0 ? SECTION_NOTES[section] : ""}
            </p>
            <nav
              aria-label="Sections of the Requests page"
              className="min-w-0 max-w-full overflow-x-auto sm:col-start-2 sm:row-span-2 sm:row-start-1"
              data-testid="requests-sections"
              data-tab-row
            >
              <PillTabs
                size="sm"
                baseColor="#4f46e5"
                items={sections.map((s) => ({ ...s, icon: SECTION_ICONS[s.value] }))}
                value={section}
                onChange={(v) => selectSection(v as PageSection)}
              />
            </nav>
          </div>
          <RefreshButton />
        </div>

        {/* Notify shows its own View-only note (and keeps its form read-only) */}
        <ViewOnlyTabNote show={sectionViewOnly && section !== "notify"} />
        {sections.length === 0 && (
          <p
            className="rounded-2xl bg-white p-6 text-center text-sm text-muted-foreground shadow-sm"
            data-testid="requests-nothing-open"
          >
            Nothing on this page is open to your role.
          </p>
        )}

        {canSee("hods") && section === "hods" && (
          <div role="tabpanel" aria-label="HoD's" data-testid="requests-section-hods">
            <HodsTab onOpenRequest={openFromHods} />
          </div>
        )}
        {canSee("notify") && section === "notify" && (
          <div role="tabpanel" aria-label="Notify" data-testid="requests-section-notify">
            <NotifyTab />
          </div>
        )}

        {canSee("requests") && section === "requests" && (
          <div role="tabpanel" aria-label="Requests" className="space-y-5" data-testid="requests-section-requests">
            {/* The dates: the list and the figures under them are about the requests for these days */}
            <div
              className="flex flex-wrap items-center gap-2 rounded-2xl border bg-white p-3"
              data-testid="requests-dates-bar"
            >
              <DateRangeBar value={dates.value} onChange={changeDates} accent="#4f46e5" testId="requests-dates" />
            </div>
            <OutsideRangeNote
              count={outsideWaiting}
              what={outsideWaiting === 1 ? "request waiting" : "requests waiting"}
              rangeLabel={dates.label}
              earliest={outsideEarliest && outsideEarliest < dates.days.from ? outsideEarliest : undefined}
              onShow={() => changeDates(chooseDays(outsideEarliest, dates.today))}
              testId="requests-outside"
            />

            {/* Figures (for the days above) */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="requests-figures">
              <FigureCard
                label="Waiting for HR now"
                value={stats.waitingHr}
                sub={`HR can decide these · ${dates.label}`}
                icon={UserCheck}
                tone="bg-blue-50 text-blue-800"
                onClick={() => focusWaiting("waiting_hr")}
                active={filters.status === "waiting_hr"}
                testId="figure-waiting-hr"
              />
              <FigureCard
                label="Waiting for HOD"
                value={stats.waitingHod}
                sub={
                  stats.waitingOther > 0
                    ? `HR cannot decide yet · ${stats.waitingOther} with someone else`
                    : "HR cannot decide these yet"
                }
                icon={Hourglass}
                tone="bg-amber-50 text-amber-800"
                onClick={() => focusWaiting("waiting_hod")}
                active={filters.status === "waiting_hod"}
                testId="figure-waiting-hod"
              />
              <FigureCard
                label="Approved"
                value={stats.approvedThisMonth}
                sub={`Requests for ${dates.label}`}
                icon={CheckCircle2}
                tone="bg-green-50 text-green-800"
                testId="figure-approved"
              />
              <FigureCard
                label="Rejected"
                value={stats.rejectedThisMonth}
                sub={`Requests for ${dates.label}`}
                icon={XCircle}
                tone="bg-red-50 text-red-800"
                testId="figure-rejected"
              />
              <FigureCard
                label="Oldest waiting"
                value={oldest ? daysText(oldestDays) : "None"}
                sub={oldest ? `${oldest.employeeName} · ${oldest.label}` : `Nothing is waiting · ${dates.label}`}
                icon={ShieldAlert}
                tone={oldestDays >= 3 ? "bg-rose-50 text-rose-800" : "bg-slate-50 text-slate-700"}
                onClick={oldest ? () => focusWaiting("waiting") : undefined}
                testId="figure-oldest"
                className="col-span-2 sm:col-span-1"
              />
            </div>

            {/* Sub-tabs: all, then one per kind with how many are waiting */}
            <div className="space-y-2">
              {/* one row that scrolls sideways on a phone (data-tab-row: the MD skin keeps its pills on one line too) */}
              <div ref={tabStrip} className="overflow-x-auto pb-1" data-testid="requests-tabs" data-tab-row>
                <PillTabs size="sm" items={tabs} value={tab} onChange={selectTab} />
              </div>
              {activeKind && (
                <p className="text-xs text-muted-foreground" data-testid="requests-tab-note">
                  Approval pipeline: <strong className="text-gray-700">{activeKind.pipeline}</strong>
                  {!activeKind.enabled && (
                    <span className="ml-2 font-semibold text-red-600">Switched off: new requests are refused</span>
                  )}
                  {activeKind.mode === "link" && activeKind.openPath && (
                    <>
                      {" "}
                      · decided on its own page:{" "}
                      <button
                        type="button"
                        className="font-semibold text-blue-600 hover:underline"
                        onClick={() => navigate(activeKind.openPath!)}
                      >
                        Open in {activeKind.openLabel}
                      </button>
                    </>
                  )}
                </p>
              )}
            </div>

            <Toolbar
              filters={filters}
              onFilters={setFilters}
              options={hub.options}
              showRequestType={tab === "request"}
              matching={total}
              canExport={total > 0}
              onExport={exportList}
            />

            {/* The list, one page at a time */}
            <div ref={listTop} className="scroll-mt-4" />
            <Card className="overflow-hidden rounded-2xl" aria-busy={query.isFetching || undefined}>
              <CardContent className="p-0">
                {query.isError && !hasData ? (
                  <ErrorState onRetry={() => void query.refetch()} />
                ) : !hasData ? (
                  <ListSkeleton />
                ) : hub.kinds.length === 0 ? (
                  <div
                    className="px-6 py-14 text-center text-sm text-muted-foreground"
                    data-testid="requests-no-access"
                  >
                    Your role cannot open any kind of request.
                  </div>
                ) : shown.length === 0 ? (
                  <EmptyState
                    filtered={filtered}
                    tabLabel={activeKind?.label ?? null}
                    onClear={() => setFilters({ ...NO_FILTERS, sort: filters.sort })}
                  />
                ) : (
                  <RequestList
                    items={shown}
                    kinds={kinds}
                    now={now}
                    busyKey={busyKey}
                    handlers={handlers}
                    onOpen={(item) => setSelectedKey(item.key)}
                  />
                )}
              </CardContent>
            </Card>

            {hasData && total > 0 && (
              <Pager
                page={hub.page}
                pages={hub.pages}
                pageSize={pageSize}
                total={total}
                loading={query.isFetching && query.isPlaceholderData}
                onPage={goToPage}
                onPageSize={setPageSize}
              />
            )}

            {/* on a phone each line keeps its icon beside the text instead of wrapping the text under it */}
            <PipelineSummary
              workflows={hub.kinds.map((k) => k.key)}
              className="max-sm:[&>p]:flex-nowrap max-sm:[&>p]:items-start max-sm:[&>p>svg]:mt-0.5"
            />
          </div>
        )}
      </div>

      <DetailDialog
        item={selected}
        kind={selected ? kinds[selected.kind] : undefined}
        now={now}
        busy={busyKey === selected?.key}
        handlers={detailHandlers}
        onClose={closeDetail}
      />
      <DecisionDialog
        item={approving}
        mode="approve"
        busy={busyKey !== null}
        onClose={() => setApproving(null)}
        onConfirm={(comment) => void confirmApproval(comment)}
      />
      <RejectReasonDialog
        open={!!rejecting}
        title={rejecting ? `Reject this ${kindLabel(rejecting).toLowerCase()} request?` : "Reject this request?"}
        description={
          rejecting
            ? `${rejecting.employee.name}: ${rejecting.label}${rejecting.summary ? ` (${rejecting.summary})` : ""}.`
            : undefined
        }
        busy={busyKey !== null}
        error={rejectError}
        onCancel={() => setRejecting(null)}
        onConfirm={(reason) => void confirmRejection(reason)}
        testIdPrefix="request-reject"
        details={
          rejectingComp ? (
            <CompensationDetailPanel detail={rejectingComp} compact testId="request-reject-comp" />
          ) : undefined
        }
      />
      <HandleDialog
        item={handling}
        busy={busyKey !== null}
        onClose={() => setHandling(null)}
        onSubmit={(status, notes) => void submitHandling(status, notes)}
      />
    </HrLayout>
  );
}
