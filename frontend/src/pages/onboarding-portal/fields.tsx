import { useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

// The portal's form parts: large touch targets (44 px), 16 px text (no zoom on a phone), the label over the box, the
// problem under it in red; disabled boxes read as plain text when a step is locked.

const BOX =
  "h-11 w-full rounded-xl border bg-white px-3 text-base text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/20 disabled:border-slate-100 disabled:bg-slate-50 disabled:text-slate-700 sm:text-[15px]";

export function Field({
  label,
  error,
  optional,
  optionalText,
  children,
  className,
  htmlFor,
}: {
  label: string;
  error?: string | null;
  optional?: boolean;
  optionalText?: string;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1.5", className)}>
      <label
        htmlFor={htmlFor}
        className="flex items-baseline justify-between gap-2 text-[13px] font-semibold text-slate-700"
      >
        <span>{label}</span>
        {optional && <span className="text-[11px] font-normal text-slate-400">{optionalText}</span>}
      </label>
      {children}
      {error && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

type TextProps = {
  label: string;
  value: string | number | null | undefined;
  onChange: (value: string) => void;
  error?: string | null;
  optional?: boolean;
  optionalText?: string;
  disabled?: boolean;
  testId: string;
  className?: string;
} & Pick<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "inputMode" | "autoComplete" | "placeholder" | "maxLength" | "max" | "min"
>;

export function TextField({
  label,
  value,
  onChange,
  error,
  optional,
  optionalText,
  disabled,
  testId,
  className,
  type = "text",
  ...rest
}: TextProps) {
  const id = useId();
  return (
    <Field
      label={label}
      error={error}
      optional={optional}
      optionalText={optionalText}
      className={className}
      htmlFor={id}
    >
      <input
        id={id}
        type={type}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-invalid={!!error || undefined}
        className={cn(BOX, error ? "border-red-300" : "border-slate-300")}
        data-testid={testId}
        {...rest}
      />
    </Field>
  );
}

export function SelectField({
  label,
  value,
  onChange,
  options,
  error,
  optional,
  optionalText,
  disabled,
  placeholder,
  testId,
  className,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  error?: string | null;
  optional?: boolean;
  optionalText?: string;
  disabled?: boolean;
  placeholder: string;
  testId: string;
  className?: string;
}) {
  const id = useId();
  return (
    <Field
      label={label}
      error={error}
      optional={optional}
      optionalText={optionalText}
      className={className}
      htmlFor={id}
    >
      <select
        id={id}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-invalid={!!error || undefined}
        className={cn(BOX, "pr-8", error ? "border-red-300" : "border-slate-300")}
        data-testid={testId}
      >
        <option value="">{placeholder}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function CheckField({
  label,
  checked,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  testId: string;
}) {
  return (
    <label
      className={cn(
        "flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[14px] text-slate-800",
        disabled ? "opacity-70" : "cursor-pointer",
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="h-5 w-5 shrink-0 accent-[#006496]"
        data-testid={testId}
      />
      <span>{label}</span>
    </label>
  );
}
