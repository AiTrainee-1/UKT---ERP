import { useEffect, useMemo, useState } from "react";
import { Layers, Loader2, Pencil, Plus, Power, Save } from "lucide-react";
import { EmptyNote } from "@/components/payroll/kit/parts";
import { useUrlParams } from "@/components/payroll/kit/url-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import {
  useCreateCategory,
  useUpdateCategory,
  useUpdateVehicleSettings,
  useVehicleCategories,
  useVehicleSettings,
  vehicleErrorText,
  type ServiceInterval,
  type VehicleCategory,
  type VehicleGroup,
  type VehicleSettings,
} from "@/lib/api-client/custom-hooks";
import { FIRST, LAST, Pill, RowAction, RowActions } from "@/pages/hr/settlement/table-kit";
import { Field, ToggleField } from "@/pages/hr/settings/kit/Field";
import { SaveBar } from "@/pages/hr/settings/kit/SaveBar";
import { SettingBlock } from "@/pages/hr/settings/kit/SettingBlock";
import { useDraft } from "@/pages/hr/settings/identity/useDraft";
import { GROUP_LABEL, SETTINGS_SECTIONS, formatWhen, settingsProblems, type SettingsSection } from "../logic";
import {
  CATEGORY_ICON_CHOICES,
  CategoryIcon,
  FormRow,
  LoadProblem,
  NativeSelect,
  PRIMARY,
  ServerProblem,
} from "../parts";

const URL_DEFAULTS = { section: "categories" };

const DEFAULTS: VehicleSettings = {
  maxTripHours: 72,
  overdueGraceMinutes: 30,
  requirePurpose: true,
  allowTempOnPermanent: false,
  oneActivePerEmployee: false,
  bookingDaysAhead: 30,
  documentAlertDays: 30,
  licenceAlertDays: 30,
  serviceAlertDays: 15,
  serviceAlertKm: 500,
  serviceIntervals: [],
  notifyOverdueEmail: false,
  notifyEmails: "",
};

/** Add or rename a category: its name, two-wheeler or four-wheeler / other, and its icon. */
function CategoryDialog({
  open,
  onClose,
  category,
}: {
  open: boolean;
  onClose: () => void;
  category: VehicleCategory | null;
}) {
  const { toast } = useToast();
  const create = useCreateCategory();
  const update = useUpdateCategory();
  const [name, setName] = useState("");
  const [group, setGroup] = useState<VehicleGroup>("four_wheeler_other");
  const [icon, setIcon] = useState("Car");
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(category?.name ?? "");
    setGroup(category?.group ?? "four_wheeler_other");
    setIcon(category?.icon || (category?.group === "two_wheeler" ? "Bike" : "Car"));
    setShown(false);
    setProblem(null);
  }, [open, category]);
  const saving = create.isPending || update.isPending;
  const submit = () => {
    setShown(true);
    if (!name.trim()) return;
    const done = {
      onSuccess: () => {
        toast({ title: category ? "Category saved" : "Category added", description: name.trim() });
        onClose();
      },
      onError: (e: unknown) => setProblem(vehicleErrorText(e, "The category could not be saved.")),
    };
    if (category) update.mutate({ id: category.id, input: { name: name.trim(), group, icon } }, done);
    else create.mutate({ name: name.trim(), group, icon, isActive: true }, done);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md" data-testid="category-dialog">
        <DialogHeader>
          <DialogTitle>{category ? "Rename category" : "Add category"}</DialogTitle>
          <DialogDescription>
            Categories group the fleet on the dashboard, in the filters and in the reports.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <FormRow label="Name" htmlFor="cat-name" required error={shown && !name.trim() ? "Enter the name." : null}>
            <Input
              id="cat-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Car, Auto, Lorry…"
              className="h-9 rounded-xl"
              data-testid="category-name"
            />
          </FormRow>
          <FormRow label="Group" htmlFor="cat-group">
            <NativeSelect
              id="cat-group"
              value={group}
              onChange={(v) => setGroup(v as VehicleGroup)}
              label="Group"
              className="w-full"
              testId="category-group"
            >
              {(Object.keys(GROUP_LABEL) as VehicleGroup[]).map((g) => (
                <option key={g} value={g}>
                  {GROUP_LABEL[g]}
                </option>
              ))}
            </NativeSelect>
          </FormRow>
          <FormRow label="Icon">
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Icon">
              {CATEGORY_ICON_CHOICES.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  role="radio"
                  aria-checked={icon.toLowerCase() === c.value.toLowerCase()}
                  title={c.label}
                  onClick={() => setIcon(c.value)}
                  className={
                    icon.toLowerCase() === c.value.toLowerCase()
                      ? "flex h-10 w-10 items-center justify-center rounded-xl border-2 border-[#006496] bg-sky-50 text-[#006496]"
                      : "flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:border-slate-300"
                  }
                  data-testid={`category-icon-${c.value}`}
                >
                  <CategoryIcon icon={c.value} size={18} />
                  <span className="sr-only">{c.label}</span>
                </button>
              ))}
            </div>
          </FormRow>
        </div>
        <ServerProblem text={problem} testId="category-error" />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button className={PRIMARY} onClick={submit} disabled={saving} data-testid="category-save">
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            {category ? "Save category" : "Add category"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CategoriesSection({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const categories = useVehicleCategories();
  const update = useUpdateCategory();
  const [editing, setEditing] = useState<VehicleCategory | null>(null);
  const [adding, setAdding] = useState(false);
  const rows = [...(categories.data ?? [])].sort(
    (a, b) => a.group.localeCompare(b.group) || (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name),
  );
  const toggle = (c: VehicleCategory) =>
    update.mutate(
      { id: c.id, input: { isActive: !c.isActive } },
      {
        onSuccess: () =>
          toast({ title: c.isActive ? "Category switched off" : "Category switched on", description: c.name }),
        onError: (e) =>
          toast({ title: "Could not change it", description: vehicleErrorText(e, ""), variant: "destructive" }),
      },
    );
  return (
    <div className="space-y-3" data-testid="settings-categories">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">
          Two-wheelers and four-wheelers / others (car, auto, lorry…). A category switched off keeps its vehicles but is
          not offered for new ones.
        </p>
        {canEdit && (
          <Button className={PRIMARY} size="sm" onClick={() => setAdding(true)} data-testid="category-add">
            <Plus size={14} /> Add category
          </Button>
        )}
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={FIRST}>Category</TableHead>
                <TableHead className="hidden sm:table-cell">Group</TableHead>
                <TableHead className="hidden md:table-cell">Vehicles</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className={`${LAST} text-right`}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {categories.isLoading ? (
                <TableRow>
                  <TableCell colSpan={5} className="px-4">
                    <Skeleton className="h-9 w-full" />
                  </TableCell>
                </TableRow>
              ) : rows.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="p-4">
                    <EmptyNote icon={Layers} title="No categories yet" testId="categories-empty" />
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((c) => (
                  <TableRow key={c.id} data-testid={`category-row-${c.id}`}>
                    <TableCell className={FIRST}>
                      <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-900">
                        <span className="rounded-lg bg-slate-100 p-1.5 text-slate-600">
                          <CategoryIcon icon={c.icon} group={c.group} name={c.name} />
                        </span>
                        {c.name}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-sm text-slate-600 sm:table-cell">
                      {GROUP_LABEL[c.group]}
                    </TableCell>
                    <TableCell className="hidden text-sm tabular-nums text-slate-600 md:table-cell">
                      {c.vehicleCount ?? "—"}
                    </TableCell>
                    <TableCell>
                      <Pill tone={c.isActive ? "success" : "neutral"}>{c.isActive ? "In use" : "Switched off"}</Pill>
                    </TableCell>
                    <TableCell className={`${LAST} text-right`}>
                      {canEdit && (
                        <RowActions>
                          <RowAction
                            label="Rename"
                            icon={<Pencil size={15} />}
                            color="blue"
                            onClick={() => setEditing(c)}
                            testId={`category-edit-${c.id}`}
                            aria={`Rename ${c.name}`}
                          />
                          <RowAction
                            label={c.isActive ? "Switch off" : "Switch on"}
                            icon={<Power size={15} />}
                            color={c.isActive ? "amber" : "emerald"}
                            onClick={() => toggle(c)}
                            testId={`category-toggle-${c.id}`}
                            aria={c.isActive ? `Switch off ${c.name}` : `Switch on ${c.name}`}
                          />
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
      <CategoryDialog
        open={adding || !!editing}
        onClose={() => (setAdding(false), setEditing(null))}
        category={editing}
      />
    </div>
  );
}

/** A whole-number field of the settings form. */
function NumberField({
  id,
  label,
  unit,
  value,
  onChange,
  error,
  hint,
  disabled,
  allowEmpty,
}: {
  id: string;
  label: string;
  unit: string;
  value: number | null;
  onChange: (v: number | null) => void;
  error?: string;
  hint?: string;
  disabled: boolean;
  allowEmpty?: boolean;
}) {
  return (
    <Field label={label} htmlFor={id} unit={unit} error={error} hint={hint} className="max-w-[15rem]">
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={0}
        value={value == null || Number.isNaN(value) ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "" ? (allowEmpty ? null : Number.NaN) : Number(e.target.value))}
        disabled={disabled}
        className="h-9 rounded-xl"
        data-testid={id}
      />
    </Field>
  );
}

type Draft = ReturnType<typeof useDraft<VehicleSettings>> & { saved: VehicleSettings };

/** Settings -> the rules, alerts, service intervals and notifications: one form, saved together (the draft lives in the
 *  tab, so moving between sections keeps what was typed). */
function SettingsForm({
  section,
  canEdit,
  draft,
  settings,
}: {
  section: Exclude<SettingsSection, "categories">;
  canEdit: boolean;
  draft: Draft;
  settings: ReturnType<typeof useVehicleSettings>;
}) {
  const { toast } = useToast();
  const save = useUpdateVehicleSettings();
  const { form, set, discard, dirty, saved } = draft;
  const [shown, setShown] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const problems = settingsProblems(form);
  const err = (k: keyof VehicleSettings) => (shown ? problems[k] : undefined);

  if (settings.isLoading) return <Skeleton className="h-72 w-full rounded-2xl" />;
  if (settings.isError)
    return (
      <LoadProblem
        text={vehicleErrorText(settings.error, "The settings could not be loaded.")}
        testId="settings-error"
      />
    );

  // the server lists every category with its interval (kept on the category); a change keeps the list's order
  const setInterval = (categoryId: number, patch: Partial<ServiceInterval>) =>
    set(
      "serviceIntervals",
      form.serviceIntervals.map((i) => (i.categoryId === categoryId ? { ...i, ...patch } : i)),
    );

  const submit = () => {
    setShown(true);
    setProblem(null);
    if (Object.keys(problems).length > 0) return;
    save.mutate(form, {
      onSuccess: () => {
        toast({ title: "Vehicle settings saved" });
        setShown(false);
        discard();
      },
      onError: (e) => setProblem(vehicleErrorText(e, "The settings could not be saved.")),
    });
  };

  return (
    <div
      className="clay-card rounded-2xl border border-slate-100 bg-white px-5 py-2"
      data-testid={`settings-${section}`}
    >
      {section === "rules" && (
        <>
          <SettingBlock
            title="Longest booking"
            purpose="A temporary booking may not last longer than this. Leave it empty for no limit."
            defaultText="72 hours"
          >
            <NumberField
              id="set-maxTripHours"
              label="Hours at most"
              unit="hours"
              value={form.maxTripHours}
              onChange={(v) => set("maxTripHours", v)}
              error={err("maxTripHours")}
              disabled={!canEdit}
              allowEmpty
            />
          </SettingBlock>
          <SettingBlock
            title="Grace before overdue"
            purpose="A vehicle not returned by its expected time turns red (overdue) once this many minutes have passed."
            defaultText="30 minutes"
          >
            <NumberField
              id="set-overdueGraceMinutes"
              label="Grace"
              unit="minutes"
              value={form.overdueGraceMinutes}
              onChange={(v) => set("overdueGraceMinutes", v ?? Number.NaN)}
              error={err("overdueGraceMinutes")}
              disabled={!canEdit}
            />
          </SettingBlock>
          <SettingBlock title="Bookings ahead" purpose="How far ahead a vehicle may be booked." defaultText="30 days">
            <NumberField
              id="set-bookingDaysAhead"
              label="Days ahead"
              unit="days"
              value={form.bookingDaysAhead}
              onChange={(v) => set("bookingDaysAhead", v ?? Number.NaN)}
              error={err("bookingDaysAhead")}
              disabled={!canEdit}
            />
          </SettingBlock>
          <SettingBlock
            title="Purpose"
            purpose="Whether a booking must say what the vehicle is for."
            defaultText="Required"
          >
            <ToggleField
              id="set-requirePurpose"
              checked={form.requirePurpose}
              onChange={(v) => set("requirePurpose", v)}
              onLabel="A purpose is required"
              offLabel="The purpose is optional"
              disabled={!canEdit}
            />
          </SettingBlock>
          <SettingBlock
            title="Bookings on a permanently assigned vehicle"
            purpose="Normally a permanently assigned vehicle is not offered for temporary bookings. Switch this on to allow it, when its holder releases it."
            defaultText="Not allowed"
          >
            <ToggleField
              id="set-allowTempOnPermanent"
              checked={form.allowTempOnPermanent}
              onChange={(v) => set("allowTempOnPermanent", v)}
              onLabel="Allowed when the holder releases it"
              offLabel="Not allowed"
              disabled={!canEdit}
            />
          </SettingBlock>
          <SettingBlock
            title="One vehicle per employee"
            purpose="Stop an employee from having two vehicles out at the same time."
            defaultText="Off"
          >
            <ToggleField
              id="set-oneActivePerEmployee"
              checked={form.oneActivePerEmployee}
              onChange={(v) => set("oneActivePerEmployee", v)}
              onLabel="One vehicle at a time"
              offLabel="No limit per employee"
              disabled={!canEdit}
            />
          </SettingBlock>
        </>
      )}

      {section === "alerts" && (
        <>
          <SettingBlock
            title="Document alerts"
            purpose="The dashboard lists insurance, FC, pollution, permit and road tax dates this many days before they expire."
            defaultText="30 days"
          >
            <NumberField
              id="set-documentAlertDays"
              label="Warn before"
              unit="days"
              value={form.documentAlertDays}
              onChange={(v) => set("documentAlertDays", v ?? Number.NaN)}
              error={err("documentAlertDays")}
              disabled={!canEdit}
            />
          </SettingBlock>
          <SettingBlock
            title="Driver licence alerts"
            purpose="The dashboard and the Drivers tab warn this many days before a driver's licence expires."
            defaultText="30 days"
          >
            <NumberField
              id="set-licenceAlertDays"
              label="Warn before"
              unit="days"
              value={form.licenceAlertDays}
              onChange={(v) => set("licenceAlertDays", v ?? Number.NaN)}
              error={err("licenceAlertDays")}
              disabled={!canEdit}
            />
          </SettingBlock>
          <SettingBlock
            title="Service due alerts"
            purpose="A service is listed as coming due this many days, or this many km, before the interval of its category runs out (Service intervals)."
            defaultText="15 days or 500 km"
          >
            <div className="flex flex-wrap gap-3">
              <NumberField
                id="set-serviceAlertDays"
                label="Warn before"
                unit="days"
                value={form.serviceAlertDays}
                onChange={(v) => set("serviceAlertDays", v ?? Number.NaN)}
                error={err("serviceAlertDays")}
                disabled={!canEdit}
              />
              <NumberField
                id="set-serviceAlertKm"
                label="Or before"
                unit="km"
                value={form.serviceAlertKm}
                onChange={(v) => set("serviceAlertKm", v ?? Number.NaN)}
                error={err("serviceAlertKm")}
                disabled={!canEdit}
              />
            </div>
          </SettingBlock>
        </>
      )}

      {section === "intervals" && (
        <SettingBlock
          title="Service intervals"
          purpose="When a service is due for each category: after so many days or so many km since the last one (whichever comes first). Leave both empty for no reminder."
        >
          {form.serviceIntervals.length === 0 ? (
            <p className="text-sm text-slate-500">Add a category first.</p>
          ) : (
            <div className="space-y-2" data-testid="intervals">
              {form.serviceIntervals.map((i) => {
                return (
                  <div
                    key={i.categoryId}
                    className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-100 px-3 py-2"
                  >
                    <span className="flex min-w-[8rem] flex-1 items-center gap-2 pb-2 text-sm font-semibold text-slate-800">
                      <CategoryIcon name={i.categoryName} />
                      {i.categoryName ?? `Category ${i.categoryId}`}
                    </span>
                    <NumberField
                      id={`interval-days-${i.categoryId}`}
                      label="Every"
                      unit="days"
                      value={i.days}
                      onChange={(v) => setInterval(i.categoryId, { days: v })}
                      disabled={!canEdit}
                      allowEmpty
                    />
                    <NumberField
                      id={`interval-km-${i.categoryId}`}
                      label="Or every"
                      unit="km"
                      value={i.km}
                      onChange={(v) => setInterval(i.categoryId, { km: v })}
                      disabled={!canEdit}
                      allowEmpty
                    />
                  </div>
                );
              })}
            </div>
          )}
        </SettingBlock>
      )}

      {section === "notifications" && (
        <SettingBlock
          title="Email HR about overdue returns"
          purpose="When a vehicle becomes overdue, an email goes to the addresses below (through the HRMS email service, logged in Gmail Control)."
          defaultText="Off"
          note="Off by default. Emails only go out while this is on."
        >
          <ToggleField
            id="set-notifyOverdueEmail"
            checked={form.notifyOverdueEmail}
            onChange={(v) => set("notifyOverdueEmail", v)}
            onLabel="Overdue emails are on"
            offLabel="No overdue emails"
            disabled={!canEdit}
          />
          <Field
            label="Send to"
            htmlFor="set-notifyEmails"
            hint="Email addresses, separated by commas."
            error={err("notifyEmails")}
          >
            <Input
              id="set-notifyEmails"
              value={form.notifyEmails}
              onChange={(e) => set("notifyEmails", e.target.value)}
              placeholder="hr@company.com, admin@company.com"
              disabled={!canEdit}
              className="h-9 rounded-xl"
              data-testid="set-notifyEmails"
            />
          </Field>
        </SettingBlock>
      )}

      <div className="border-t border-slate-100 py-3">
        <ServerProblem text={problem} testId="settings-save-error" />
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={submit}
          onDiscard={discard}
          saveLabel="Save vehicle settings"
          disabled={!canEdit}
          hint={shown && Object.keys(problems).length > 0 ? "Fix the highlighted fields first." : undefined}
        />
        {saved.updatedAt && (
          <p className="mt-1 px-3 text-[11px] text-slate-400" data-testid="settings-changed">
            Last changed {formatWhen(saved.updatedAt)}
            {saved.updatedBy ? ` by ${saved.updatedBy}` : ""}. Every change is kept in the activity history.
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Company Vehicle -> Settings: one section at a time, picked from a dropdown (never a second row of tabs): the
 * categories, the assignment rules, the alert days, the service intervals per category and the notifications.
 */
export default function SettingsTab({ canEdit }: { canEdit: boolean }) {
  const [url, setUrl] = useUrlParams(URL_DEFAULTS);
  const settings = useVehicleSettings();
  const saved = useMemo(() => settings.data ?? DEFAULTS, [settings.data]);
  const draft = useDraft<VehicleSettings>(saved);
  const section = (SETTINGS_SECTIONS.find((s) => s.value === url.section)?.value ?? "categories") as SettingsSection;
  return (
    <div className="space-y-4" data-testid="settings-tab">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="settings-section" className="text-xs font-semibold text-slate-600">
          Section
        </label>
        <NativeSelect
          id="settings-section"
          value={section}
          onChange={(v) => setUrl({ section: v })}
          label="Settings section"
          className="w-56"
          testId="settings-section"
        >
          {SETTINGS_SECTIONS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      {section === "categories" ? (
        <CategoriesSection canEdit={canEdit} />
      ) : (
        <SettingsForm section={section} canEdit={canEdit} draft={{ ...draft, saved }} settings={settings} />
      )}
    </div>
  );
}
