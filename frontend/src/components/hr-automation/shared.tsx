import { useId, useRef, type ClipboardEvent, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { Pill } from "@/pages/hr/settlement/table-kit";
import { EMAIL_STATUS_TONE, type Tone } from "@/lib/statusTones";
import { cn } from "@/lib/utils";
import type { HrAutomationModuleFilter, HrEmailRow, HrQueueStatus } from "@/lib/api-client/custom-hooks";

/**
 * The parts the HR Automation components share (Phase 1, 2026-11-28): module and status words, address checks, the
 * address "chips" field, file limits and small formatters. Plain sentence-case wording, as the rest of the HRMS.
 */

export const MODULE_LABEL: Record<string, string> = {
  onboarding: "Staff onboarding",
  offboarding: "Staff offboarding",
  recruitment: "Recruitment",
  other: "Other",
  all: "All modules",
};

export const moduleLabel = (m: string | null | undefined): string => (m ? (MODULE_LABEL[m] ?? m) : "—");

/** The modules a filter offers (in the owner's order). */
export const MODULE_CHOICES: HrAutomationModuleFilter[] = ["all", "onboarding", "offboarding", "recruitment", "other"];

export const EMAIL_STATUS_LABEL: Record<string, string> = { sent: "Sent", failed: "Failed", blocked: "Not sent" };

export function EmailStatusPill({ status, testId }: { status: string; testId?: string }) {
  return (
    <Pill tone={EMAIL_STATUS_TONE[status] ?? "neutral"} testId={testId}>
      {EMAIL_STATUS_LABEL[status] ?? status}
    </Pill>
  );
}

export const QUEUE_STATUS_LABEL: Record<HrQueueStatus, string> = {
  scheduled: "Scheduled",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

export const QUEUE_STATUS_TONE: Record<HrQueueStatus, Tone> = {
  scheduled: "info",
  sending: "accent",
  sent: "success",
  failed: "danger",
  cancelled: "neutral",
  skipped: "caution",
};

/** What a record of each kind is called in a sentence. */
export const REF_TYPE_LABEL: Record<string, string> = {
  employee: "Employee",
  resignation: "Resignation",
  applicant: "Applicant",
  screening_candidate: "Screening candidate",
  onboarding_candidate: "Onboarding candidate",
  test: "Test",
};

// ── addresses ──

const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;

export const isEmail = (value: string): boolean => EMAIL_RE.test(value.trim());

/** Splits pasted / typed text into addresses (commas, semicolons, spaces or new lines between them). */
export function splitEmails(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((s) => s.trim().replace(/^<|>$/g, ""))
    .filter(Boolean);
}

/** A list the server sent as an array or a comma-joined string, as an array. */
export function listOf(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === "string")
    return value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return [];
}

export const attachmentNamesOf = (row: Pick<HrEmailRow, "attachmentNames">): string[] => listOf(row.attachmentNames);

/** Adds addresses to a list, leaving out the ones already in it (compared without regard to case). */
export function addEmails(list: string[], incoming: string[]): string[] {
  const seen = new Set(list.map((e) => e.toLowerCase()));
  const out = [...list];
  for (const e of incoming) {
    const key = e.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(e);
    }
  }
  return out;
}

/** One address field (To / Cc / Bcc): the chips and the text still being typed. */
export type AddressValue = { chips: string[]; draft: string };

export const emptyAddress = (chips: string[] = []): AddressValue => ({ chips, draft: "" });

/** Every address of a field, the half-typed one included. */
export const allAddresses = (v: AddressValue): string[] => addEmails(v.chips, splitEmails(v.draft));

/**
 * An address field as mail programs draw it: each address a chip (red when it is not a valid address), the text box after
 * them. Enter, a comma, a space or leaving the box turns the text into chips; pasting a list adds them all; Backspace in an
 * empty box takes off the last chip.
 */
export function AddressField({
  label,
  value,
  onChange,
  placeholder,
  error,
  testId,
  disabled,
}: {
  label: string;
  value: AddressValue;
  onChange: (next: AddressValue) => void;
  placeholder?: string;
  error?: string | null;
  testId: string;
  disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const commit = (draft = value.draft) => {
    const parts = splitEmails(draft);
    if (parts.length === 0) {
      if (draft !== "") onChange({ ...value, draft: "" });
      return;
    }
    onChange({ chips: addEmails(value.chips, parts), draft: "" });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === " " && value.draft.trim())) {
      e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && value.draft === "" && value.chips.length > 0) {
      onChange({ ...value, chips: value.chips.slice(0, -1) });
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/[\s,;]/.test(text)) return;
    e.preventDefault();
    commit(`${value.draft} ${text}`);
  };
  const invalid = value.chips.filter((c) => !isEmail(c));
  return (
    <div className="space-y-1">
      <div
        className={cn(
          "flex min-h-9 flex-wrap items-center gap-1.5 rounded-xl border bg-white px-2 py-1 text-sm transition-colors",
          "focus-within:border-[#006496]/50 focus-within:ring-2 focus-within:ring-[#006496]/15",
          error || invalid.length > 0 ? "border-red-300" : "border-slate-200",
          disabled && "opacity-60",
        )}
        onClick={() => input.current?.focus()}
        data-testid={testId}
      >
        <label htmlFor={id} className="w-8 shrink-0 text-xs font-medium text-slate-500">
          {label}
        </label>
        {value.chips.map((chip) => {
          const ok = isEmail(chip);
          return (
            <span
              key={chip}
              className={cn(
                "inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
                ok ? "border-slate-200 bg-slate-50 text-slate-700" : "border-red-200 bg-red-50 text-red-700",
              )}
              data-testid={`${testId}-chip`}
              data-valid={ok ? "true" : "false"}
              title={ok ? chip : `${chip} is not a valid email address`}
            >
              <span className="truncate [overflow-wrap:anywhere]">{chip}</span>
              {!disabled && (
                <button
                  type="button"
                  aria-label={`Take off ${chip}`}
                  className="rounded-full text-slate-400 hover:text-slate-700"
                  onClick={(e) => {
                    e.stopPropagation();
                    onChange({ ...value, chips: value.chips.filter((c) => c !== chip) });
                  }}
                >
                  <X size={11} aria-hidden />
                </button>
              )}
            </span>
          );
        })}
        <input
          id={id}
          ref={input}
          type="text"
          inputMode="email"
          aria-label={`${label} addresses`}
          autoComplete="off"
          value={value.draft}
          disabled={disabled}
          placeholder={value.chips.length === 0 ? placeholder : undefined}
          onChange={(e) => onChange({ ...value, draft: e.target.value })}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => commit()}
          className="h-7 min-w-[8rem] flex-1 bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400"
          data-testid={`${testId}-input`}
        />
      </div>
      {(error || invalid.length > 0) && (
        <p role="alert" className="text-xs font-medium text-red-600" data-testid={`${testId}-error`}>
          {error ?? `Not a valid email address: ${invalid.join(", ")}`}
        </p>
      )}
    </div>
  );
}

// ── attachments ──

export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_EXTENSIONS = ["pdf", "doc", "docx", "xls", "xlsx", "jpg", "jpeg", "png", "txt", "csv"] as const;
export const LIMITS_TEXT = "Up to 10 files, 10 MB each: PDF, Word, Excel, JPG, PNG, TXT or CSV.";

const extensionOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

/** The files that may be added to `current`, and a sentence for every one that may not. */
export function checkFiles(current: File[], incoming: File[]): { accepted: File[]; problems: string[] } {
  const accepted: File[] = [];
  const problems: string[] = [];
  const names = new Set(current.map((f) => `${f.name}:${f.size}`));
  for (const file of incoming) {
    if (names.has(`${file.name}:${file.size}`)) continue;
    if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) {
      problems.push(`${file.name}: this kind of file cannot be attached.`);
    } else if (file.size > MAX_FILE_BYTES) {
      problems.push(`${file.name}: larger than 10 MB.`);
    } else if (current.length + accepted.length >= MAX_FILES) {
      problems.push(`${file.name}: no more than ${MAX_FILES} files can be attached.`);
    } else {
      accepted.push(file);
      names.add(`${file.name}:${file.size}`);
    }
  }
  return { accepted, problems };
}

export function formatBytes(bytes: number | null | undefined): string {
  const n = bytes ?? 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// ── dates ──

/** "28 Nov 2026, 3:05 pm" (the HRMS's own date and time). */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const date = d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
  return `${date}, ${time}`;
}

/** A plain-text email shown as a page (an email logged before the engine kept its HTML). */
export function textAsHtml(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;font-size:14px;color:#1e293b;white-space:pre-wrap;margin:16px">${escaped}</body></html>`;
}
