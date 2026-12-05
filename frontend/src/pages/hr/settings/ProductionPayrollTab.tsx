import { useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CalendarRange, Factory, IndianRupee, LayoutList, Soup } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import {
  getPayrollSettingsQueryKey,
  getProductionCyclesQueryKey,
  getProductionNextPeriodQueryKey,
  getProductionPeriodsQueryKey,
  useListShifts,
  usePayrollSettings,
  useSaveConsolidatedFirstWeek,
  useUpdatePayrollSettings,
  type PayCycle,
  type PayrollSettingsItem,
} from "@/lib/api-client/custom-hooks";
import { PRODUCTION_SUB_TAB_OF, type ProductionPayrollSubTab } from "./ProductionPayrollTab.meta";
import { SETTINGS_SUBTAB_MODULE } from "./constants";
import { NothingOpen, SubtabViewOnlyNote, useSubtabAccess } from "./kit/subtabs";
import { addressSetting, saveErrorText, useDraft, useSubTabFromAddress, type Draft } from "./payroll/form";
import { dayOf } from "./payroll/preview";
import { BranchNotice } from "./payroll/ui";
import { ConsolidatedCyclePanel } from "./production-payroll/ConsolidatedCyclePanel";
import { CyclePanel } from "./production-payroll/CyclePanel";
import { CYCLE_INFO, CYCLES, isConsolidated, type ConsolidatedCycle, type Day } from "./production-payroll/cycles";
import { PayBonusPanel } from "./production-payroll/PayBonusPanel";
import { ProductionOverview } from "./production-payroll/ProductionOverview";
import { ShiftPanel } from "./production-payroll/ShiftPanel";
import { TiffinPanel } from "./production-payroll/TiffinPanel";
import {
  cyclePayload,
  payBonusPayload,
  savedProduction,
  type CycleForm,
  type ProductionPayload,
} from "./production-payroll/sections";

const SUB_TABS: { value: ProductionPayrollSubTab; label: string; icon: ReactNode }[] = [
  { value: "overview", label: "Overview", icon: <LayoutList size={13} /> },
  { value: "weekly", label: "Weekly", icon: <CalendarDays size={13} /> },
  { value: "biweekly", label: "BiWeekly", icon: <CalendarRange size={13} /> },
  { value: "monthly", label: "Monthly", icon: <Factory size={13} /> },
  { value: "payBonus", label: "Pay & Bonus", icon: <IndianRupee size={13} /> },
  { value: "tiffin", label: "Tiffin Allowance", icon: <Soup size={13} /> },
];
const SUB_TAB_VALUES = SUB_TABS.map((t) => t.value);

/** The Overview sub-tab with its shift list: the list is asked for only while the Overview is open. */
function OverviewPanel({ settings, today }: { settings: PayrollSettingsItem; today: Day }) {
  const shifts = useListShifts();
  return (
    <>
      <ProductionOverview settings={settings} today={today} />
      <ShiftPanel shifts={shifts.data} shiftsLoading={shifts.isLoading} shiftsError={shifts.isError} />
    </>
  );
}

type Saving = PayCycle | "payBonus";

/**
 * Settings -> Production Payroll. An Overview (read-only: how a production payslip is worked out and where each part is
 * set), one sub-tab per pay cycle and Pay & Bonus. Weekly is the payroll source of truth (2026-12-04): its sub-tab saves
 * the week start and first period start (`prodCycles.weekly`) and its schedule tools. BiWeekly / Monthly generate nothing:
 * their sub-tabs save only the FIRST WEEK their 2 / 4-week windows are counted from (`prodCycles[cycle].firstWeek`; null =
 * derived from the old first period start), with the server's preview of the windows. Pay & Bonus (the rate suggested for new production employees; the production
 * statutory bonus moved to Settings -> Bonus, 2026-12-04, and the sub-tab says so). What a late day costs a production worker is on
 * Late Detection -> Production. Saving one group never resets another's unsaved edits.
 */
export default function ProductionPayrollTab({ readOnly = false }: { readOnly?: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const update = useUpdatePayrollSettings();
  const { data: settings, isLoading, isError, refetch } = usePayrollSettings();

  const saved = useMemo(() => savedProduction(settings), [settings]);
  const weekly = useDraft(saved.cycles.weekly);
  const biweekly = useDraft(saved.cycles.biweekly);
  const monthly = useDraft(saved.cycles.monthly);
  const drafts: Record<PayCycle, Draft<CycleForm>> = { weekly, biweekly, monthly };
  const payBonus = useDraft(saved.payBonus);

  const [askedSubTab, setSubTab] = useState<ProductionPayrollSubTab>(
    () => PRODUCTION_SUB_TAB_OF[addressSetting()] ?? "overview",
  );
  useSubTabFromAddress(PRODUCTION_SUB_TAB_OF, setSubTab);
  // each sub-tab has its own permission key: only the visible ones are offered, a View-only one is read-only
  const sub = useSubtabAccess(SUB_TAB_VALUES, SETTINGS_SUBTAB_MODULE.production_payroll, askedSubTab, readOnly);
  const subTab = sub.shown;

  const [saving, setSaving] = useState<Saving | null>(null);
  const branchLogin = settings?.companyWideRulesEditable === false;
  const today = useMemo(() => dayOf(new Date()), []);

  const keepSaved = (fresh: PayrollSettingsItem) => queryClient.setQueryData(getPayrollSettingsQueryKey(), fresh);

  /** The cycle's pages and the "with the saved settings" line must not show the old rule for 30 s after a save. */
  const refreshCycle = (cycle: PayCycle) => {
    void queryClient.invalidateQueries({ queryKey: getProductionNextPeriodQueryKey(cycle) });
    void queryClient.invalidateQueries({ queryKey: getProductionPeriodsQueryKey(cycle) });
    void queryClient.invalidateQueries({ queryKey: getProductionCyclesQueryKey() });
  };

  const runSave = async (
    group: Saving,
    send: () => Promise<PayrollSettingsItem | null>,
    done: () => void,
    ok: { title: string; description: string },
    failTitle: string,
  ) => {
    setSaving(group);
    try {
      const fresh = await send();
      if (fresh) keepSaved(fresh);
      done();
      if (group !== "payBonus") refreshCycle(group);
      toast(ok);
    } catch (err) {
      toast({ title: failTitle, description: saveErrorText(err), variant: "destructive" });
    } finally {
      setSaving(null);
    }
  };

  // The hook types prodCycles as the server answers it (every cycle, every key); a save sends the patch shape.
  const sendSettings = (payload: ProductionPayload) => () =>
    update.mutateAsync(payload as Partial<PayrollSettingsItem>);

  const saveCycle = (cycle: PayCycle) => {
    const draft = drafts[cycle];
    const label = CYCLE_INFO[cycle].label;
    return runSave(
      cycle,
      sendSettings(cyclePayload(cycle, draft.form)),
      () => draft.discard(),
      {
        title: `${label} settings saved`,
        description: `The next week generated on the ${label} payroll page follows them; weeks already generated keep their dates and deductions.`,
      },
      `Failed to save ${label} settings`,
    );
  };

  /**
   * BiWeekly / Monthly: only the first week is sent (PUT {prodCycles: {[cycle]: {firstWeek}}}); null hands the windows
   * back to the first week derived from the old first period start. The hook refreshes the settings and the windows.
   */
  const saveFirstWeek = useSaveConsolidatedFirstWeek();
  const sendFirstWeek = (cycle: ConsolidatedCycle, firstWeek: string | null) => async () => {
    await saveFirstWeek.mutateAsync({ cycle, firstWeek });
    return null;
  };
  const saveConsolidated = (cycle: ConsolidatedCycle) => {
    const draft = drafts[cycle];
    const label = CYCLE_INFO[cycle].label;
    const firstWeek = draft.form.firstWeek.trim() || null;
    return runSave(
      cycle,
      sendFirstWeek(cycle, firstWeek),
      () => draft.discard(),
      {
        title: `${label} first week saved`,
        description: `The ${label} windows after the last finalized one are counted from it; finalized and paid windows keep their weeks.`,
      },
      `Failed to save the ${label} first week`,
    );
  };
  const backToDerivedFirstWeek = (cycle: ConsolidatedCycle) => {
    const label = CYCLE_INFO[cycle].label;
    return runSave(
      cycle,
      sendFirstWeek(cycle, null),
      () => drafts[cycle].discard(),
      {
        title: `${label} uses the derived first week`,
        description: `The ${label} windows are counted from the first week derived from the old first period start.`,
      },
      `Failed to change the ${label} first week`,
    );
  };

  const branchOnly = branchLogin ? " They apply to your branch's employees only." : "";
  const savePayBonus = () =>
    runSave(
      "payBonus",
      sendSettings(payBonusPayload(payBonus.form, payBonus.changed)),
      () => payBonus.discard(),
      {
        title: "Pay & Bonus settings saved",
        description: `New production employees start from the suggested rate at once.${branchOnly}`,
      },
      "Failed to save Pay & Bonus settings",
    );

  // the Tiffin Allowance sub-tab keeps its own draft and Save (its own API), so it never counts here
  const dirtyOf = (tab: ProductionPayrollSubTab): boolean =>
    tab === "overview" || tab === "tiffin" ? false : tab === "payBonus" ? payBonus.dirty : drafts[tab].dirty;
  const unsavedElsewhere = SUB_TABS.filter((t) => t.value !== subTab && dirtyOf(t.value)).map((t) => t.label);

  return (
    <div className="space-y-4">
      {branchLogin && (
        <BranchNotice>
          You are signed in to a branch. The Weekly weeks and the BiWeekly / Monthly first weeks are one schedule for
          the whole company: you see them here, an administrator changes them. The suggested rate you save is kept apart
          from the company values and applies to your branch's employees.
        </BranchNotice>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <PillTabs
          items={SUB_TABS.filter((t) => sub.visible.includes(t.value))}
          value={subTab}
          onChange={(v) => setSubTab(v as ProductionPayrollSubTab)}
          baseColor="#0f172a"
          pillBg="#f1f5f9"
        />
        {unsavedElsewhere.length > 0 && (
          <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">
            Not saved yet: {unsavedElsewhere.join(", ")}
          </span>
        )}
      </div>
      <SubtabViewOnlyNote show={sub.viewOnly} />

      {sub.none ? (
        <NothingOpen />
      ) : isLoading ? (
        <div className="space-y-3" data-testid="production-payroll-settings-loading">
          <Skeleton className="h-40 w-full rounded-2xl" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      ) : isError || !settings ? (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800">
          Could not load the production payroll settings.
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          {subTab === "overview" && <OverviewPanel settings={settings} today={today} />}

          {CYCLES.map((cycle) =>
            subTab !== cycle ? null : isConsolidated(cycle) ? (
              <ConsolidatedCyclePanel
                key={cycle}
                cycle={cycle}
                draft={drafts[cycle]}
                saved={saved.cycles[cycle]}
                weeklyWeekStart={saved.cycles.weekly.weekStart}
                savedProblem={settings.prodCycles?.[cycle]?.firstWeekProblem ?? null}
                branchLogin={branchLogin}
                readOnly={sub.readOnly}
                saving={saving === cycle}
                busy={saving !== null}
                onSave={() => saveConsolidated(cycle)}
                onUseDerived={() => backToDerivedFirstWeek(cycle)}
              />
            ) : (
              <CyclePanel
                key={cycle}
                cycle={cycle}
                draft={drafts[cycle]}
                saved={saved.cycles[cycle]}
                branchLogin={branchLogin}
                today={today}
                readOnly={sub.readOnly}
                saving={saving === cycle}
                busy={saving !== null}
                onSave={() => saveCycle(cycle)}
              />
            ),
          )}

          {subTab === "tiffin" && <TiffinPanel readOnly={sub.readOnly} />}

          {subTab === "payBonus" && (
            <PayBonusPanel
              draft={payBonus}
              saved={saved.payBonus}
              settings={settings}
              readOnly={sub.readOnly}
              saving={saving === "payBonus"}
              busy={saving !== null}
              onSave={savePayBonus}
            />
          )}
        </>
      )}
    </div>
  );
}
