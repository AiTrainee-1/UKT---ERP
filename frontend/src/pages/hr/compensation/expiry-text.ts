import { dayMonth, parseIso } from "./logic";

// The claim window of compensation (owner briefs 2026-12-01 / 2026-12-02; backend comp_window.py), in the page's words:
// compensation earned in a month can be requested until its claim deadline (`claimBy`, the same day as `expiresOn`), and
// used on a day of that month (`usableFrom` .. `usableUntil`). The server sends its own sentence (`expiryLabel`) and the
// dates; these put them into words the same way everywhere on the Compensation pages.

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** What a claim window says about itself (every key optional: an older server sends fewer). */
export type ClaimWindowKeys = {
  expiresOn?: string | null;
  claimBy?: string | null;
  usableFrom?: string | null;
  usableUntil?: string | null;
  expiryLabel?: string | null;
};

/** "for a November day" (the usable days are one month) / "for a day from 1 Nov to 2 Dec"; null when not known. */
export function usableText(w: Pick<ClaimWindowKeys, "usableFrom" | "usableUntil">): string | null {
  const from = parseIso(w.usableFrom);
  const until = parseIso(w.usableUntil);
  if (from && until && from.year === until.year && from.month === until.month) {
    const month = MONTHS[from.month - 1];
    return `for ${/^[AEIOU]/.test(month) ? "an" : "a"} ${month} day`;
  }
  if (from && until) return `for a day from ${dayMonth(w.usableFrom)} to ${dayMonth(w.usableUntil)}`;
  return null;
}

/**
 * "Claim by 8 Dec (for a November day)": the server's own label when it sends one, else built from the claim deadline and
 * the usable days. Null when it never expires.
 */
export function claimByLabel(w: ClaimWindowKeys): string | null {
  if (w.expiryLabel && w.expiryLabel.trim()) return w.expiryLabel.trim();
  const by = w.claimBy ?? w.expiresOn;
  if (!by) return null;
  const usable = usableText(w);
  return `Claim by ${dayMonth(by)}${usable ? ` (${usable})` : ""}`;
}

/** "Expired on 8 Dec" ("Expired" when the server sends no date). */
export const expiredOnText = (expiresOn: string | null | undefined): string =>
  expiresOn ? `Expired on ${dayMonth(expiresOn)}` : "Expired";

/** Has the window ended before `today` (YYYY-MM-DD)? False when it never expires. */
export const hasExpired = (expiresOn: string | null | undefined, today: string): boolean =>
  !!expiresOn && expiresOn < today;
