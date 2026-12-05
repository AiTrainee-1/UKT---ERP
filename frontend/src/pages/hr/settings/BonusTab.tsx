import { useState, type ReactNode } from "react";
import { Factory, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PillTabs } from "@/components/ui/pill-tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { useBonusSettings, useSaveBonusSettings } from "@/pages/hr/bonus/api";
import { bonusPath, PAGE_TITLE, type BonusCategory } from "@/pages/hr/bonus/routes";
import { BONUS_SECTIONS, BONUS_SUB_TAB_OF, type BonusSubTab } from "./BonusTab.meta";
import { CategoryPanel } from "./bonus/CategoryPanel";
import { lastChangedText } from "./bonus/form";
import { SETTINGS_SUBTAB_MODULE } from "./constants";
import { NothingOpen, SubtabViewOnlyNote, useSubtabAccess } from "./kit/subtabs";
import { addressSetting, saveErrorText, useSubTabFromAddress } from "./payroll/form";
import { BranchNotice, TextLink } from "./payroll/ui";

const SUB_TABS: { value: BonusSubTab; label: string; icon: ReactNode }[] = [
  { value: "staff", label: BONUS_SECTIONS.staff, icon: <Users size={13} /> },
  { value: "production", label: BONUS_SECTIONS.production, icon: <Factory size={13} /> },
];
const SUB_TAB_VALUES = SUB_TABS.map((t) => t.value);

/**
 * Settings -> Bonus (owner 2026-12-04): two pages, "Staff bonus settings" and "Production bonus settings", each with every
 * rule of its category's bonus (rate and its allowed band, wage ceiling, eligibility limit, minimum days, wage base,
 * leavers, financial year, rounding) and its own Save. The staff values used to be on Staff Payroll -> Bonus and the
 * production ones on Production Payroll -> Pay & Bonus; each page follows that sub-tab's permission until a role sets it.
 */
export default function BonusTab({ readOnly = false }: { readOnly?: boolean }) {
  const [asked, setAsked] = useState<BonusSubTab>(() => BONUS_SUB_TAB_OF[addressSetting()] ?? "staff");
  useSubTabFromAddress(BONUS_SUB_TAB_OF, setAsked);
  const sub = useSubtabAccess(SUB_TAB_VALUES, SETTINGS_SUBTAB_MODULE.bonus, asked, readOnly);

  return (
    <div className="space-y-4" data-testid="bonus-settings-tab">
      <PillTabs
        items={SUB_TABS.filter((t) => sub.visible.includes(t.value))}
        value={sub.shown}
        onChange={(v) => setAsked(v as BonusSubTab)}
        baseColor="#0f172a"
        pillBg="#f1f5f9"
      />
      <SubtabViewOnlyNote show={sub.viewOnly} />
      {sub.none ? <NothingOpen /> : <CategorySettings key={sub.shown} category={sub.shown} readOnly={sub.readOnly} />}
    </div>
  );
}

function CategorySettings({ category, readOnly }: { category: BonusCategory; readOnly: boolean }) {
  const { toast } = useToast();
  const query = useBonusSettings(category);
  const save = useSaveBonusSettings(category);

  if (query.isLoading) {
    return (
      <div className="space-y-3" data-testid="bonus-settings-loading">
        <Skeleton className="h-40 w-full rounded-2xl" />
        <Skeleton className="h-64 w-full rounded-2xl" />
      </div>
    );
  }
  if (!query.data) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-red-50 p-4 text-sm text-red-800">
        Could not load the {category} bonus settings.
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  const data = query.data;

  const onSave = async (changes: Parameters<typeof save.mutateAsync>[0]) => {
    try {
      await save.mutateAsync(changes);
      toast({
        title: `${BONUS_SECTIONS[category]} saved`,
        description: `The ${PAGE_TITLE[category].toLowerCase()} page's figures use them at once; a register already generated changes only when Generate is run again.${
          data.scope === "branch" ? " They apply to your branch's employees only." : ""
        }`,
      });
      return true;
    } catch (err) {
      toast({ title: "Failed to save the bonus settings", description: saveErrorText(err), variant: "destructive" });
      return false;
    }
  };

  return (
    <div className="space-y-4">
      {data.scope === "branch" && (
        <BranchNotice>
          You are signed in to {data.branchName ?? "a branch"}. What you save here is kept apart from the company values
          and applies to your branch's {category === "staff" ? "staff" : "production workers"} only; the values you do
          not change keep following the company's.
        </BranchNotice>
      )}
      <p className="text-[13px] text-slate-500" data-testid={`bonus-settings-used-on-${category}`}>
        Used on <TextLink to={bonusPath(category)}>{PAGE_TITLE[category]}</TextLink>. Current year: {data.fyMonths}.
        {lastChangedText(data.updatedBy, data.updatedAt)}
      </p>
      <CategoryPanel category={category} data={data} readOnly={readOnly} saving={save.isPending} onSave={onSave} />
    </div>
  );
}
