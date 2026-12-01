import type { ComponentType, ReactNode } from "react";
import { Lock, Pencil } from "lucide-react";
import { SectionCard } from "@/components/payroll/kit/parts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  SECTION_LABEL,
  displayValue,
  extraFields,
  fieldsFor,
  isMasked,
  rawOf,
  type FieldDef,
  type ScalarSectionKey,
  type SectionKey,
  type Values,
} from "./logic";

// The profile's building blocks, in the house style (payroll kit SectionCard = the clay card with an icon, a title, a
// one-line purpose and its actions; label over value as the onboarding candidate's details): every section of every tab
// is one of these, so the ten tabs read as one page.

type IconType = ComponentType<{ size?: number; className?: string }>;

/** Label / value pairs: one column on a phone, two on a tablet, three on a wide card. */
export function InfoGrid({
  children,
  className,
  testId,
}: {
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <dl
      className={cn("grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2 xl:grid-cols-3", className)}
      data-testid={testId}
    >
      {children}
    </dl>
  );
}

/** One label over its value; nothing on record reads "Not provided", muted. */
export function InfoItem({
  label,
  value,
  mono,
  wide,
  testId,
  emptyText = "Not provided",
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  wide?: boolean;
  testId?: string;
  /** What an empty value reads ("Hidden" in a masked section, where the server sends nothing). */
  emptyText?: string;
}) {
  const empty = value === null || value === undefined || value === "";
  return (
    <div className={cn("min-w-0", wide && "col-span-full")} data-testid={testId}>
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 text-sm [overflow-wrap:anywhere]",
          empty ? "text-slate-400" : "text-slate-800",
          mono && !empty && "font-mono tracking-wide",
        )}
      >
        {empty ? emptyText : value}
      </dd>
    </div>
  );
}

/** The outline "Edit" of a section (only drawn when the server says the login may edit it). */
export function EditButton({ onClick, label, testId }: { onClick: () => void; label: string; testId: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-8 gap-1.5 rounded-lg"
      onClick={onClick}
      aria-label={`Edit ${label}`}
      data-testid={testId}
    >
      <Pencil size={13} aria-hidden /> Edit
    </Button>
  );
}

/** "Masked": the login may not see this section's numbers in full (the server sends them masked). */
export function MaskedPill({ testId }: { testId?: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600"
      title="Your role may not see these numbers in full."
      data-testid={testId}
    >
      <Lock size={11} aria-hidden /> Masked
    </span>
  );
}

/** A section the login may not see at all. */
export function LockedNote({ label, testId }: { label: string; testId?: string }) {
  return (
    <p
      className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-3.5 py-3 text-sm text-slate-500"
      data-testid={testId}
    >
      <Lock size={14} aria-hidden /> {label} is hidden for your role.
    </p>
  );
}

export function EmptyLine({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p
      className="rounded-xl border border-dashed border-slate-200 px-3.5 py-3 text-sm text-slate-500"
      data-testid={testId}
    >
      {children}
    </p>
  );
}

export type SectionAccess = { canEdit: boolean; masked: boolean; hidden: boolean };

/** One field as it reads on a card (a masked value keeps its dots). */
export function FieldValue({
  field,
  data,
  today,
  masked,
}: {
  field: FieldDef;
  data: Values | null;
  today: string;
  masked?: boolean;
}) {
  const raw = rawOf(field, data);
  const text = displayValue(field, raw, today);
  return (
    <InfoItem
      label={field.label}
      value={text}
      mono={field.mono || isMasked(raw)}
      wide={field.wide}
      testId={`field-${field.key}`}
      emptyText={masked ? "Hidden" : "Not provided"}
    />
  );
}

/**
 * A scalar section (Personal, Contact, Employment, Bank, IDs, Statutory ...): its card, the label / value grid of the
 * fields the server sent (plus any it added that the page does not know yet), Masked when the login may not read the
 * numbers, and Edit when it may change them.
 */
export function ScalarSection({
  section,
  data,
  access,
  icon,
  description,
  today,
  onEdit,
  children,
  className,
  gridClassName,
  note,
}: {
  section: ScalarSectionKey;
  data: Values | null;
  access: SectionAccess;
  icon: IconType;
  description?: ReactNode;
  today: string;
  onEdit: () => void;
  /** Drawn under the grid (the salary split). */
  children?: ReactNode;
  className?: string;
  /** Extra classes of the label / value grid (a half-width card keeps two columns on a wide screen). */
  gridClassName?: string;
  /** A line above the grid (where the values came from). */
  note?: ReactNode;
}) {
  const label = SECTION_LABEL[section];
  const fields = [...fieldsFor(section, data), ...extraFields(section, data)];
  return (
    <SectionCard
      title={label}
      description={description}
      icon={icon}
      testId={`section-${section}`}
      className={className}
      actions={
        <>
          {access.masked && !access.hidden && <MaskedPill testId={`section-${section}-masked`} />}
          {access.canEdit && !access.hidden && <EditButton onClick={onEdit} label={label} testId={`edit-${section}`} />}
        </>
      }
    >
      {access.hidden ? (
        <LockedNote label={label} testId={`section-${section}-locked`} />
      ) : !data ? (
        <EmptyLine testId={`section-${section}-empty`}>Nothing recorded yet.</EmptyLine>
      ) : fields.length === 0 ? (
        <EmptyLine testId={`section-${section}-empty`}>Nothing recorded yet.</EmptyLine>
      ) : (
        <>
          {note}
          <InfoGrid testId={`grid-${section}`} className={gridClassName}>
            {fields.map((f) => (
              <FieldValue key={f.key} field={f} data={data} today={today} masked={access.masked} />
            ))}
          </InfoGrid>
        </>
      )}
      {!access.hidden && children}
    </SectionCard>
  );
}

/** The access of one section: hidden (no data and no view right), masked (view right off), editable (edit right on). */
export function accessOf(
  section: SectionKey | "documents",
  data: unknown,
  perms: { canEdit: Partial<Record<string, boolean>>; canView: Partial<Record<string, boolean>>; provided: boolean },
  pageEditable: boolean,
): SectionAccess {
  const viewOff = perms.provided && perms.canView[section] === false;
  const flags = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  // the server says it itself (`hidden: true` / `masked: true`); a list without its view right is hidden
  const hidden =
    flags?.hidden === true ||
    (viewOff && (data === null || data === undefined || Array.isArray(data) || flags?.masked !== true));
  return {
    hidden,
    masked: !hidden && (flags?.masked === true || viewOff),
    canEdit: pageEditable && perms.provided && perms.canEdit[section] === true && !viewOff && !hidden,
  };
}
