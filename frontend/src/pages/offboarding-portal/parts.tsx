import type { ReactNode } from "react";
import { Languages } from "lucide-react";
import { ApiError } from "@/lib/api-client/custom-fetch";
import { cn } from "@/lib/utils";
import type { ExitLanguage, ExitTranslate } from "./i18n";

// The small parts the two offboarding portals share (mobile first: 44 px touch targets, one column on a phone).

export const isExpired = (err: unknown) => err instanceof ApiError && err.status === 401;

/** The server's own sentence for a refusal ({error}), else `fallback`. */
export function portalErrorText(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? null) as { error?: unknown } | null;
    if (data && typeof data.error === "string" && data.error.trim()) return data.error.trim();
  }
  return fallback;
}

/** English / Tamil (the onboarding portal's switch). */
export function LanguageSwitch({
  value,
  onChange,
  t,
}: {
  value: ExitLanguage;
  onChange: (l: ExitLanguage) => void;
  t: ExitTranslate;
}) {
  return (
    <div
      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-0.5"
      role="radiogroup"
      aria-label={t("language")}
    >
      <Languages size={14} className="ml-1.5 text-slate-400" aria-hidden />
      {(
        [
          ["en", "English"],
          ["ta", "தமிழ்"],
        ] as const
      ).map(([code, label]) => (
        <button
          key={code}
          type="button"
          role="radio"
          aria-checked={value === code}
          onClick={() => onChange(code)}
          className={cn(
            "min-h-9 rounded-lg px-2.5 text-xs font-semibold transition-colors",
            value === code ? "bg-[#006496] text-white" : "text-slate-600 hover:text-slate-900",
          )}
          data-testid={`lang-${code}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const TONES = {
  green: "bg-emerald-50 text-emerald-800 ring-emerald-200",
  amber: "bg-amber-50 text-amber-800 ring-amber-200",
  red: "bg-red-50 text-red-800 ring-red-200",
  blue: "bg-sky-50 text-sky-800 ring-sky-200",
  grey: "bg-slate-100 text-slate-600 ring-slate-200",
} as const;

export type PortalTone = keyof typeof TONES;

export function PortalPill({ tone, children, testId }: { tone: PortalTone; children: ReactNode; testId?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1",
        TONES[tone],
      )}
      data-testid={testId}
    >
      {children}
    </span>
  );
}

export const CLEARANCE_TONE: Record<string, PortalTone> = {
  pending: "amber",
  cleared: "green",
  issue_found: "red",
  not_applicable: "grey",
};

/** A labelled field of the portals' forms. */
export function PortalField({
  label,
  htmlFor,
  error,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string | null;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-xs font-semibold text-slate-600">
        {label}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-slate-500">{hint}</p>
      ) : null}
    </div>
  );
}

export const INPUT =
  "min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#006496] focus:ring-2 focus:ring-[#006496]/20 disabled:bg-slate-50 disabled:text-slate-500";
export const PRIMARY_BUTTON =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#006496] px-4 text-sm font-semibold text-white hover:bg-[#004f78] disabled:opacity-50";
export const SECONDARY_BUTTON =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";

/** Saves a Blob as a file (a document's PDF). */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** "₹30,000". */
export function inr(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}
