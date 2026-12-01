import { useId, useRef, type ReactNode } from "react";
import { Check, FileUp, Lock, MessageSquareWarning, Pencil, X } from "lucide-react";
import type { PublicField } from "@/lib/api-client/custom-hooks/forms";
import { cn } from "@/lib/utils";
import {
  EMPTY_ANSWER,
  FILE_ACCEPT,
  changeStart,
  fileSizeText,
  onRecord,
  recordHint,
  recordText,
  type Answer,
} from "./logic";

// The employee form's field parts (also drawn by the HR builder's live preview): the public portals' look (44 px touch
// targets, 16 px text so a phone never zooms, the label over the box, the problem under it in red).

export const BRAND = "#006496";
const BOX =
  "w-full rounded-xl border bg-white px-3 text-base text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/20 disabled:bg-slate-50 disabled:text-slate-600 sm:text-[15px]";

const INPUT_TYPE: Partial<Record<PublicField["type"], { type: string; inputMode?: "tel" | "email" | "decimal" }>> = {
  number: { type: "text", inputMode: "decimal" },
  date: { type: "date" },
  phone: { type: "tel", inputMode: "tel" },
  email: { type: "email", inputMode: "email" },
};

/** The box of one field (no label): text, number, date, dropdown, choices, file. */
export function FieldControl({
  field,
  answer,
  onChange,
  error,
  disabled,
  id,
  testId,
}: {
  field: PublicField;
  answer: Answer;
  onChange: (patch: Partial<Answer>) => void;
  error?: string | null;
  disabled?: boolean;
  id: string;
  testId: string;
}) {
  const border = error ? "border-red-300" : "border-slate-300";
  const described = error ? `${id}-error` : field.help ? `${id}-help` : undefined;
  const fileRef = useRef<HTMLInputElement>(null);

  if (field.type === "textarea") {
    return (
      <textarea
        id={id}
        value={answer.value}
        onChange={(e) => onChange({ value: e.target.value })}
        disabled={disabled}
        rows={3}
        aria-invalid={!!error || undefined}
        aria-describedby={described}
        className={cn(BOX, border, "min-h-24 py-2.5 leading-relaxed")}
        data-testid={testId}
      />
    );
  }
  if (field.type === "dropdown") {
    return (
      <select
        id={id}
        value={answer.value}
        onChange={(e) => onChange({ value: e.target.value })}
        disabled={disabled}
        aria-invalid={!!error || undefined}
        aria-describedby={described}
        className={cn(BOX, border, "h-11 pr-8")}
        data-testid={testId}
      >
        <option value="">Choose…</option>
        {field.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === "checkbox") {
    return (
      <CheckRow
        label={field.label}
        checked={answer.checked}
        onChange={(checked) => onChange({ checked })}
        disabled={disabled}
        testId={testId}
        id={id}
      />
    );
  }
  if (field.type === "multi_checkbox") {
    return (
      <div className="space-y-2" role="group" aria-describedby={described} data-testid={testId}>
        {field.options.map((o, i) => (
          <CheckRow
            key={o}
            label={o}
            checked={answer.values.includes(o)}
            onChange={(on) => onChange({ values: on ? [...answer.values, o] : answer.values.filter((v) => v !== o) })}
            disabled={disabled}
            testId={`${testId}-option-${i}`}
          />
        ))}
      </div>
    );
  }
  if (field.type === "file") {
    return (
      <div>
        <input
          ref={fileRef}
          id={id}
          type="file"
          accept={FILE_ACCEPT}
          className="sr-only"
          disabled={disabled}
          onChange={(e) => {
            onChange({ file: e.target.files?.[0] ?? null });
            e.target.value = "";
          }}
          data-testid={testId}
        />
        {answer.file ? (
          <div
            className={cn(
              "flex min-h-11 items-center gap-3 rounded-xl border bg-slate-50 px-3 py-2",
              error ? "border-red-300" : "border-slate-200",
            )}
            data-testid={`${testId}-chosen`}
          >
            <FileUp size={18} className="shrink-0 text-[#006496]" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">{answer.file.name}</p>
              <p className="text-xs text-slate-500">{fileSizeText(answer.file.size)}</p>
            </div>
            <button
              type="button"
              onClick={() => onChange({ file: null })}
              disabled={disabled}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-white hover:text-red-600"
              aria-label="Remove the file"
              data-testid={`${testId}-remove`}
            >
              <X size={16} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={disabled}
            className={cn(
              "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed bg-white px-3 py-2.5 text-[15px] font-semibold text-[#006496] hover:bg-sky-50 disabled:opacity-60",
              error ? "border-red-300" : "border-slate-300",
            )}
            aria-describedby={described}
            data-testid={`${testId}-pick`}
          >
            <FileUp size={17} aria-hidden /> Choose a file
          </button>
        )}
        <p className="mt-1 text-[11.5px] text-slate-500">PDF, JPG, PNG or WEBP, up to 5 MB.</p>
      </div>
    );
  }
  const kind = INPUT_TYPE[field.type] ?? { type: "text" };
  return (
    <input
      id={id}
      type={kind.type}
      inputMode={kind.inputMode}
      value={answer.value}
      onChange={(e) => onChange({ value: e.target.value })}
      disabled={disabled}
      aria-invalid={!!error || undefined}
      aria-describedby={described}
      autoComplete="off"
      maxLength={field.validation.maxLength ?? undefined}
      className={cn(BOX, border, "h-11")}
      data-testid={testId}
    />
  );
}

export function CheckRow({
  label,
  checked,
  onChange,
  disabled,
  testId,
  id,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  testId: string;
  id?: string;
}) {
  return (
    <label
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-xl border bg-white px-3 py-2 text-[15px] text-slate-800",
        checked ? "border-[#006496]/40 bg-sky-50/60" : "border-slate-200",
        disabled ? "opacity-70" : "cursor-pointer",
      )}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="h-5 w-5 shrink-0 accent-[#006496]"
        data-testid={testId}
      />
      <span className="min-w-0">{label}</span>
    </label>
  );
}

/**
 * One field as the employee sees it: its label (with "required"), the help, HR's remark when it was sent back, and either
 * the box, or - when something is on record - that value (masked when sensitive) with Correct / Change.
 */
export function FieldCard({
  field,
  answer = EMPTY_ANSWER,
  onChange,
  error,
  remark,
  disabled,
  testId,
}: {
  field: PublicField;
  answer?: Answer;
  onChange: (next: Answer) => void;
  error?: string | null;
  /** HR's remark on this field (a correction or a rejection). */
  remark?: string;
  disabled?: boolean;
  testId: string;
}) {
  const id = useId();
  const verify = onRecord(field);
  const hint = recordHint(field);
  const showBox = !field.readOnly && (!verify || answer.choice === "change");
  const patch = (p: Partial<Answer>) => onChange({ ...answer, ...p });
  const label = (
    <span className="text-[14px] font-semibold text-slate-800">
      {field.label}
      {field.required && (
        <span className="ml-0.5 text-red-600" aria-hidden>
          *
        </span>
      )}
      {field.required && <span className="sr-only"> (required)</span>}
    </span>
  );
  return (
    <div className="min-w-0 space-y-2" data-testid={testId} data-field-id={field.id}>
      {field.type === "checkbox" && !verify && !field.readOnly ? null : verify || field.readOnly ? (
        <p>{label}</p>
      ) : (
        <label htmlFor={id} className="block">
          {label}
        </label>
      )}
      {field.help && (
        <p id={`${id}-help`} className="-mt-1 text-[12.5px] leading-snug text-slate-500">
          {field.help}
        </p>
      )}
      {remark && (
        <p
          className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-900"
          data-testid={`${testId}-remark`}
        >
          <MessageSquareWarning size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            <b>HR:</b> {remark}
          </span>
        </p>
      )}
      {field.readOnly && (
        <div
          className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2.5"
          data-testid={`${testId}-readonly`}
        >
          <p className="min-w-0 break-words text-[15px] font-semibold text-slate-900">{recordText(field) || "—"}</p>
          <span className="inline-flex shrink-0 items-center gap-1 pt-0.5 text-[11.5px] text-slate-400">
            <Lock size={11} aria-hidden /> Kept by HR
          </span>
        </div>
      )}
      {hint && (
        <p className="-mt-1 break-words text-[12.5px] text-slate-500" data-testid={`${testId}-hint`}>
          On record: <b className="font-semibold text-slate-700">{recordText(field)}</b>. Leave it empty to keep it.
        </p>
      )}
      {verify && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-2.5" data-testid={`${testId}-record`}>
          <p className="flex items-center gap-1.5 text-[11.5px] font-medium text-slate-500">
            On record
            {field.sensitive && (
              <span className="inline-flex items-center gap-1 text-slate-400">
                <Lock size={11} aria-hidden /> hidden for your safety
              </span>
            )}
          </p>
          <p className="mt-0.5 break-words text-[15px] font-semibold text-slate-900" data-testid={`${testId}-existing`}>
            {recordText(field)}
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2" role="group" aria-label={`Is ${field.label} correct?`}>
            <ChoiceButton
              active={answer.choice === "correct"}
              tone="ok"
              onClick={() => patch({ choice: "correct" })}
              disabled={disabled}
              testId={`${testId}-correct`}
            >
              <Check size={16} aria-hidden /> Correct
            </ChoiceButton>
            <ChoiceButton
              active={answer.choice === "change"}
              tone="change"
              onClick={() =>
                patch(answer.choice === "change" ? {} : { ...EMPTY_ANSWER, ...changeStart(field), choice: "change" })
              }
              disabled={disabled}
              testId={`${testId}-change`}
            >
              <Pencil size={15} aria-hidden /> Change
            </ChoiceButton>
          </div>
        </div>
      )}
      {showBox && (
        <div className={verify ? "space-y-1" : undefined}>
          {verify && (
            <label htmlFor={id} className="block text-[12.5px] font-medium text-slate-600">
              {field.sensitive ? "Enter the full correct value" : "The correct value"}
            </label>
          )}
          <FieldControl
            field={field}
            answer={answer}
            onChange={patch}
            error={error}
            disabled={disabled}
            id={id}
            testId={`${testId}-input`}
          />
        </div>
      )}
      {error && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-[12.5px] font-medium text-red-600"
          data-testid={`${testId}-error`}
        >
          {error}
        </p>
      )}
    </div>
  );
}

function ChoiceButton({
  active,
  tone,
  onClick,
  disabled,
  testId,
  children,
}: {
  active: boolean;
  tone: "ok" | "change";
  onClick: () => void;
  disabled?: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        "flex h-11 items-center justify-center gap-1.5 rounded-xl border text-[15px] font-semibold transition-colors disabled:opacity-60",
        !active && "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
        active && tone === "ok" && "border-emerald-500 bg-emerald-50 text-emerald-800",
        active && tone === "change" && "border-amber-500 bg-amber-50 text-amber-900",
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}

/** A section: its title, its line of help, then its fields. */
export function SectionBlock({
  title,
  description,
  action,
  children,
  testId,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="space-y-4" data-testid={testId}>
      <header className="flex flex-wrap items-end justify-between gap-2 border-b border-slate-100 pb-2">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold text-slate-900">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-slate-500">{description}</p>}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
