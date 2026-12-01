import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Link2,
  Lock,
  Plus,
  Search,
  Trash2,
  UserRoundSearch,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { FORM_FIELD_TYPES, type CatalogField, type FieldCatalog } from "@/lib/api-client/custom-hooks/forms";
import { RowAction } from "@/pages/hr/settlement/table-kit";
import { cn } from "@/lib/utils";
import {
  FIELD_TYPE_LABEL,
  NEEDS_OPTIONS,
  TEXTUAL,
  addField,
  addSection,
  catalogGroups,
  fieldFromCatalog,
  moveField,
  moveFieldBy,
  moveSection,
  newField,
  removeField,
  removeSection,
  updateField,
  updateSection,
  usedMappings,
  type DraftField,
  type FormDraft,
} from "./logic";

const CUSTOM = "__custom__";

type Drag = { section: string; field: string } | null;

/**
 * The sections and their fields: a section's title and help, its fields in order (drag a row by its handle, or the up /
 * down buttons), each field opening into its editor (label, help, type, options, required, the profile field it fills,
 * the checks). "Add profile fields" picks several catalog fields at once.
 */
export function FieldsEditor({
  draft,
  onChange,
  catalog,
  problems,
  disabled,
}: {
  draft: FormDraft;
  onChange: (next: FormDraft) => void;
  catalog: FieldCatalog | undefined;
  problems: Record<string, string>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const drag = useRef<Drag>(null);
  const [over, setOver] = useState<string | null>(null);
  const profileOnly = draft.kind === "master_data" && draft.mode !== "custom_fields";

  const drop = (section: string, index: number) => {
    const from = drag.current;
    drag.current = null;
    setOver(null);
    if (from) onChange(moveField(draft, from, { section, index }));
  };

  return (
    <div className="space-y-4" data-testid="builder-fields">
      {profileOnly && (
        <p className="rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-900">
          In this mode every field comes from the employee profile: what each employee sees is worked out from their own
          record when they open the link.
        </p>
      )}
      {draft.sections.map((s, si) => (
        <section
          key={s.key}
          className={cn(
            "rounded-2xl border bg-white p-3 sm:p-4",
            problems[`section:${s.key}`] ? "border-red-200" : "border-slate-200",
          )}
          data-testid={`builder-section-${si}`}
          onDragOver={(e) => {
            if (drag.current) e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            drop(s.key, -1);
          }}
        >
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1 space-y-2">
              <Input
                value={s.title}
                onChange={(e) => onChange(updateSection(draft, s.key, { title: e.target.value }))}
                placeholder={`Section ${si + 1} title`}
                aria-label={`Section ${si + 1} title`}
                className="h-9 font-semibold"
                disabled={disabled}
                data-testid={`section-title-${si}`}
              />
              <Input
                value={s.description}
                onChange={(e) => onChange(updateSection(draft, s.key, { description: e.target.value }))}
                placeholder="A line of help under the title (optional)"
                aria-label={`Section ${si + 1} help`}
                className="h-8 text-xs"
                disabled={disabled}
              />
            </div>
            <div className="flex items-center">
              <RowAction
                label="Move section up"
                icon={<ArrowUp size={14} />}
                color="blue"
                aria="Move the section up"
                onClick={() => onChange(moveSection(draft, s.key, -1))}
                disabled={disabled || si === 0}
                testId={`section-up-${si}`}
              />
              <RowAction
                label="Move section down"
                icon={<ArrowDown size={14} />}
                color="blue"
                aria="Move the section down"
                onClick={() => onChange(moveSection(draft, s.key, 1))}
                disabled={disabled || si === draft.sections.length - 1}
                testId={`section-down-${si}`}
              />
              <RowAction
                label="Remove section"
                icon={<Trash2 size={14} />}
                color="red"
                aria="Remove the section and its fields"
                onClick={() => onChange(removeSection(draft, s.key))}
                disabled={disabled || draft.sections.length === 1}
                testId={`section-remove-${si}`}
              />
            </div>
          </div>
          {problems[`section:${s.key}`] && <p className="mt-1 text-xs text-red-600">{problems[`section:${s.key}`]}</p>}

          <ol className="mt-3 space-y-1.5">
            {s.fields.map((f, fi) => (
              <li
                key={f.key}
                draggable={!disabled}
                onDragStart={(e) => {
                  drag.current = { section: s.key, field: f.key };
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", f.key);
                }}
                onDragEnd={() => {
                  drag.current = null;
                  setOver(null);
                }}
                onDragOver={(e) => {
                  if (!drag.current) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setOver(f.key);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  drop(s.key, fi);
                }}
                className={cn(
                  "rounded-xl border bg-white transition-colors",
                  over === f.key ? "border-indigo-300 bg-indigo-50/40" : "border-slate-200",
                  problems[`field:${f.key}`] && "border-red-200",
                )}
                data-testid={`field-row-${si}-${fi}`}
              >
                <FieldRow
                  field={f}
                  catalog={catalog}
                  open={open === f.key}
                  onToggle={() => setOpen(open === f.key ? null : f.key)}
                  onUp={() => onChange(moveFieldBy(draft, s.key, f.key, -1))}
                  onDown={() => onChange(moveFieldBy(draft, s.key, f.key, 1))}
                  onRemove={() => onChange(removeField(draft, s.key, f.key))}
                  first={si === 0 && fi === 0}
                  last={si === draft.sections.length - 1 && fi === s.fields.length - 1}
                  problem={problems[`field:${f.key}`]}
                  disabled={disabled}
                  testId={`field-${si}-${fi}`}
                />
                {open === f.key && (
                  <FieldEditor
                    field={f}
                    catalog={catalog}
                    used={usedMappings(draft, f.key)}
                    profileOnly={profileOnly}
                    onChange={(patch) => onChange(updateField(draft, s.key, f.key, patch))}
                    disabled={disabled}
                    testId={`field-${si}-${fi}`}
                  />
                )}
              </li>
            ))}
            {s.fields.length === 0 && (
              <li className="rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-muted-foreground">
                No fields yet. Add a question, or fields from the employee profile.
              </li>
            )}
          </ol>

          <div className="mt-3 flex flex-wrap gap-2">
            {!profileOnly && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={() => {
                  const f = newField();
                  onChange(addField(draft, s.key, f));
                  setOpen(f.key);
                }}
                disabled={disabled}
                data-testid={`section-add-question-${si}`}
              >
                <Plus size={13} /> Add question
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => setPicking(s.key)}
              disabled={disabled || !catalog}
              data-testid={`section-add-profile-${si}`}
            >
              <UserRoundSearch size={13} /> Add profile fields
            </Button>
          </div>
        </section>
      ))}

      <Button
        type="button"
        variant="outline"
        className="h-9 w-full gap-1.5 border-dashed"
        onClick={() => onChange(addSection(draft))}
        disabled={disabled}
        data-testid="builder-add-section"
      >
        <Plus size={14} /> Add section
      </Button>

      <CatalogPicker
        open={!!picking}
        onClose={() => setPicking(null)}
        catalog={catalog}
        used={usedMappings(draft)}
        onAdd={(entries) => {
          if (!picking) return;
          let next = draft;
          for (const e of entries) next = addField(next, picking, fieldFromCatalog(e));
          onChange(next);
          setPicking(null);
        }}
      />
    </div>
  );
}

function FieldRow({
  field: f,
  catalog,
  open,
  onToggle,
  onUp,
  onDown,
  onRemove,
  first,
  last,
  problem,
  disabled,
  testId,
}: {
  field: DraftField;
  catalog: FieldCatalog | undefined;
  open: boolean;
  onToggle: () => void;
  onUp: () => void;
  onDown: () => void;
  onRemove: () => void;
  first: boolean;
  last: boolean;
  problem?: string;
  disabled?: boolean;
  testId: string;
}) {
  const entry = f.mapping ? catalog?.fields.find((c) => c.key === f.mapping) : undefined;
  return (
    <div>
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <span
          className={cn("shrink-0 text-slate-400", disabled ? "cursor-not-allowed" : "cursor-grab")}
          title="Drag to move"
          aria-hidden
        >
          <GripVertical size={16} />
        </span>
        <button
          type="button"
          onClick={onToggle}
          className="flex min-w-0 flex-1 flex-col items-start rounded-lg px-1 py-0.5 text-left hover:bg-slate-50"
          aria-expanded={open}
          data-testid={`${testId}-toggle`}
        >
          <span className="flex w-full min-w-0 items-center gap-1.5 text-sm font-semibold text-slate-900">
            <span className="truncate">{f.label.trim() || "Untitled field"}</span>
            {f.required && (
              <span className="text-red-600" title="Required">
                *
              </span>
            )}
          </span>
          <span className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="shrink-0">{FIELD_TYPE_LABEL[f.type]}</span>
            {f.mapping ? (
              <span className="inline-flex min-w-0 items-center gap-1 text-indigo-700">
                <Link2 size={11} className="shrink-0" />
                <span className="truncate">Profile: {entry?.label ?? f.mapping}</span>
                {entry?.sensitive && <Lock size={10} className="shrink-0" aria-label="masked" />}
              </span>
            ) : (
              <span className="truncate">Custom: kept in the submission</span>
            )}
          </span>
        </button>
        <div className="flex shrink-0 items-center">
          <RowAction
            label="Move up"
            icon={<ArrowUp size={14} />}
            color="blue"
            aria="Move the field up"
            onClick={onUp}
            disabled={disabled || first}
            testId={`${testId}-up`}
          />
          <RowAction
            label="Move down"
            icon={<ArrowDown size={14} />}
            color="blue"
            aria="Move the field down"
            onClick={onDown}
            disabled={disabled || last}
            testId={`${testId}-down`}
          />
          <RowAction
            label={open ? "Close" : "Edit field"}
            icon={open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            color="blue"
            aria={open ? "Close the field's editor" : "Edit the field"}
            onClick={onToggle}
            testId={`${testId}-edit`}
          />
          <RowAction
            label="Remove field"
            icon={<Trash2 size={14} />}
            color="red"
            aria="Remove the field"
            onClick={onRemove}
            disabled={disabled}
            testId={`${testId}-remove`}
          />
        </div>
      </div>
      {problem && (
        <p className="px-3 pb-1.5 text-xs text-red-600" data-testid={`${testId}-problem`}>
          {problem}
        </p>
      )}
    </div>
  );
}

const num = (v: string): number | null => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function FieldEditor({
  field: f,
  catalog,
  used,
  profileOnly,
  onChange,
  disabled,
  testId,
}: {
  field: DraftField;
  catalog: FieldCatalog | undefined;
  used: Set<string>;
  profileOnly: boolean;
  onChange: (patch: Partial<DraftField>) => void;
  disabled?: boolean;
  testId: string;
}) {
  const groups = useMemo(() => (catalog ? catalogGroups(catalog) : []), [catalog]);
  const entry = f.mapping ? catalog?.fields.find((c) => c.key === f.mapping) : undefined;
  const fixedChoices = !!entry && entry.choices.length > 0;
  const pickMapping = (key: string) => {
    if (key === CUSTOM) return onChange({ mapping: null });
    const c = catalog?.fields.find((x) => x.key === key);
    if (!c) return;
    onChange({
      mapping: c.key,
      type: c.type,
      options: [...c.choices],
      label: f.label.trim() ? f.label : c.label,
    });
  };
  const v = f.validation;
  const setV = (patch: Partial<DraftField["validation"]>) => onChange({ validation: { ...v, ...patch } });

  return (
    <div className="space-y-3 border-t border-slate-100 bg-slate-50/50 px-3 py-3" data-testid={`${testId}-editor`}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs font-semibold text-slate-700">Label</span>
          <Input
            value={f.label}
            onChange={(e) => onChange({ label: e.target.value })}
            placeholder="What the employee is asked"
            className="h-9"
            disabled={disabled}
            data-testid={`${testId}-label`}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs font-semibold text-slate-700">Help (optional)</span>
          <Input
            value={f.help}
            onChange={(e) => onChange({ help: e.target.value })}
            placeholder="A short hint under the label"
            className="h-9"
            disabled={disabled}
          />
        </label>
        <div className="space-y-1">
          <span className="text-xs font-semibold text-slate-700">Fills the profile field</span>
          <Select value={f.mapping ?? CUSTOM} onValueChange={pickMapping} disabled={disabled || !catalog}>
            <SelectTrigger className="h-9" aria-label="Profile field" data-testid={`${testId}-mapping`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-80">
              {!profileOnly && <SelectItem value={CUSTOM}>None: a custom question (kept in the submission)</SelectItem>}
              {groups.map((g) => (
                <SelectGroup key={g.key}>
                  <SelectLabel className="text-[11px] text-muted-foreground">{g.label}</SelectLabel>
                  {g.fields.map((c) => (
                    <SelectItem key={c.key} value={c.key} disabled={used.has(c.key) && c.key !== f.mapping}>
                      {c.label}
                      {c.sensitive ? " (masked)" : ""}
                      {used.has(c.key) && c.key !== f.mapping
                        ? " (in use)"
                        : !c.employeeEditable
                          ? " (shown only)"
                          : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <span className="text-xs font-semibold text-slate-700">Answer type</span>
          <Select
            value={f.type}
            onValueChange={(t) => onChange({ type: t as DraftField["type"] })}
            disabled={disabled || !!f.mapping}
          >
            <SelectTrigger className="h-9" aria-label="Answer type" data-testid={`${testId}-type`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FORM_FIELD_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {FIELD_TYPE_LABEL[t]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {f.mapping && <p className="text-[11px] text-muted-foreground">Follows the profile field.</p>}
        </div>
      </div>

      {NEEDS_OPTIONS.has(f.type) && (
        <label className="block space-y-1">
          <span className="text-xs font-semibold text-slate-700">Options (one per line)</span>
          <Textarea
            value={f.options.join("\n")}
            onChange={(e) => onChange({ options: e.target.value.split("\n") })}
            rows={4}
            disabled={disabled || fixedChoices}
            placeholder={"Option 1\nOption 2"}
            data-testid={`${testId}-options`}
          />
          {fixedChoices && <p className="text-[11px] text-muted-foreground">The profile field's own choices.</p>}
        </label>
      )}

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <Switch
            checked={f.required}
            onCheckedChange={(required) => onChange({ required })}
            disabled={disabled}
            data-testid={`${testId}-required`}
          />
          Required
        </label>
        {f.type === "number" && (
          <div className="flex items-center gap-2 text-xs text-slate-700">
            <span>From</span>
            <Input
              className="h-8 w-24"
              inputMode="decimal"
              value={v.min ?? ""}
              onChange={(e) => setV({ min: num(e.target.value) })}
              aria-label="Smallest value"
              disabled={disabled}
            />
            <span>to</span>
            <Input
              className="h-8 w-24"
              inputMode="decimal"
              value={v.max ?? ""}
              onChange={(e) => setV({ max: num(e.target.value) })}
              aria-label="Largest value"
              disabled={disabled}
            />
          </div>
        )}
        {TEXTUAL.has(f.type) && (
          <div className="flex items-center gap-2 text-xs text-slate-700">
            <span>Length</span>
            <Input
              className="h-8 w-20"
              inputMode="numeric"
              value={v.minLength ?? ""}
              onChange={(e) => setV({ minLength: num(e.target.value) })}
              aria-label="Shortest length"
              placeholder="min"
              disabled={disabled}
            />
            <span>to</span>
            <Input
              className="h-8 w-20"
              inputMode="numeric"
              value={v.maxLength ?? ""}
              onChange={(e) => setV({ maxLength: num(e.target.value) })}
              aria-label="Longest length"
              placeholder="max"
              disabled={disabled}
            />
          </div>
        )}
      </div>
      {TEXTUAL.has(f.type) && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-700">Pattern (optional, a regular expression)</span>
            <Input
              value={v.regex ?? ""}
              onChange={(e) => setV({ regex: e.target.value || null })}
              placeholder="e.g. ^[A-Z]{4}0[A-Z0-9]{6}$"
              className="h-9 font-mono text-xs"
              disabled={disabled}
              data-testid={`${testId}-regex`}
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-slate-700">Message when it does not match</span>
            <Input
              value={v.regexMessage ?? ""}
              onChange={(e) => setV({ regexMessage: e.target.value || null })}
              placeholder="e.g. Enter the 11-character IFSC"
              className="h-9"
              disabled={disabled}
            />
          </label>
        </div>
      )}
    </div>
  );
}

/** Several profile fields at once, by section, searchable; the ones in the form already are listed but cannot be picked. */
function CatalogPicker({
  open,
  onClose,
  catalog,
  used,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  catalog: FieldCatalog | undefined;
  used: Set<string>;
  onAdd: (entries: CatalogField[]) => void;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const groups = useMemo(() => (catalog ? catalogGroups(catalog) : []), [catalog]);
  const needle = q.trim().toLowerCase();
  const close = () => {
    setQ("");
    setPicked([]);
    onClose();
  };
  const add = () => {
    const entries = (catalog?.fields ?? []).filter((c) => picked.includes(c.key));
    setQ("");
    setPicked([]);
    onAdd(entries);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-lg" data-testid="catalog-picker">
        <DialogHeader>
          <DialogTitle>Add profile fields</DialogTitle>
          <DialogDescription>
            Each one fills that field of the employee&apos;s profile once HR approves and applies it.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-9 pl-8"
            placeholder="Search fields..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
            data-testid="catalog-search"
          />
        </div>
        <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
          {groups.map((g) => {
            const rows = g.fields.filter((c) => !needle || c.label.toLowerCase().includes(needle));
            if (!rows.length) return null;
            return (
              <div key={g.key}>
                <p className="mb-1 text-[11px] font-semibold text-muted-foreground">{g.label}</p>
                <div className="space-y-0.5">
                  {rows.map((c) => {
                    const blocked = used.has(c.key);
                    return (
                      <label
                        key={c.key}
                        className={cn(
                          "flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm",
                          blocked ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-slate-50",
                        )}
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-indigo-600"
                          disabled={blocked}
                          checked={picked.includes(c.key)}
                          onChange={(e) =>
                            setPicked((prev) => (e.target.checked ? [...prev, c.key] : prev.filter((k) => k !== c.key)))
                          }
                          data-testid={`catalog-${c.key}`}
                        />
                        <span className="min-w-0 flex-1 truncate">{c.label}</span>
                        {c.sensitive && <Lock size={12} className="text-slate-400" aria-label="masked" />}
                        <span className="text-[11px] text-muted-foreground">
                          {used.has(c.key)
                            ? "In the form"
                            : !c.employeeEditable
                              ? "Shown only"
                              : FIELD_TYPE_LABEL[c.type]}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {groups.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">The field list is loading.</p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button onClick={add} disabled={picked.length === 0} data-testid="catalog-add">
            Add {picked.length || ""} {picked.length === 1 ? "field" : "fields"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
