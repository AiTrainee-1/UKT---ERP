"""
The claim deadline and the usable days of a compensation (owner briefs 2026-12-01 "compensation expiry" and 2026-12-02
"claim deadline"): date arithmetic on the company-wide rules stored in CompensationConfig (Settings -> Compensation ->
`expiry`), no other database access.

Compensation EARNED on day E (month M):
  * may be REQUESTED (by the employee or HR) until its CLAIM DEADLINE (`claim_by`, the `expiresOn` / `claimBy` keys):
    validity "month" (the owner's rule): day `claim_until_day` (8) of M+1, or the last day of M when that setting is 0;
    validity "days": E + `validity_days`;
  * may only be USED (the day an OT allowance covers, the day an OT shift / Sunday / holiday credit is placed on, the day
    off taken from the balance) on a day of its USABLE RANGE (`use_range`, the `usableFrom` / `usableUntil` keys): the
    days of M; in month mode with the carry forward on, an earning on/after `carry_from_day` (29) runs to `carry_until_day`
    (2) of M+1. Not checked at all while `use_day_in_window` is off. (The carry forward is OFF since 2026-12-02, owner
    decision; the setting stays.)
  * In month mode the claim deadline is never before the last usable day (a carried earning stays requestable for its
    carried days).
The rule covers only the kinds switched on in `types` (otAllowance, otShift, holidayWork, balance), only compensation earned
on/after `applies_from` (null = everything), and nothing at all while `enabled` is off: then there is no deadline (every
function here answers "open" / "allowed" / None). Changes apply from the moment they are saved; what already expired is
never restored. Anything not requested by its claim deadline expires (comp_expiry.py writes the balance's expiry debits;
OT items under the chosen-date rules expire by computation, ot_claims.py). A request sent in time stays valid until it is
decided (unless `pending_survives` is off: the expiry job then cancels it). Birthday Compensation keeps its own rule (the
birthday month) and does not use this module.

Every other limit still applies on top (a working day, not a Payroll Done month, at most 45 days back ...).
"""

from __future__ import annotations

import calendar
import datetime as dt
from dataclasses import dataclass, field

KIND_OT_ALLOWANCE = "otAllowance"
KIND_OT_SHIFT = "otShift"
KIND_HOLIDAY_WORK = "holidayWork"
KIND_BALANCE = "balance"
KINDS = (KIND_OT_ALLOWANCE, KIND_OT_SHIFT, KIND_HOLIDAY_WORK, KIND_BALANCE)
KIND_LABELS = {
    KIND_OT_ALLOWANCE: "OT late-in allowance (Type 1)",
    KIND_OT_SHIFT: "OT shift compensation (Type 2)",
    KIND_HOLIDAY_WORK: "Sunday / holiday work",
    KIND_BALANCE: "Compensation balance credits",
}
VALIDITY_MONTH = "month"
VALIDITY_DAYS = "days"
DEFAULT_CLAIM_UNTIL_DAY = 8  # the owner's rule of 2026-12-02: claim until the 8th of the next month
MAX_CLAIM_UNTIL_DAY = 28


def month_end(d: dt.date) -> dt.date:
    return d.replace(day=calendar.monthrange(d.year, d.month)[1])


def month_first(d: dt.date) -> dt.date:
    return d.replace(day=1)


def previous_month(d: dt.date) -> dt.date:
    """The first day of the month before `d`'s."""
    return (d.replace(day=1) - dt.timedelta(days=1)).replace(day=1)


def _next_month_day(d: dt.date, day: int) -> dt.date:
    first_next = month_end(d) + dt.timedelta(days=1)
    return first_next.replace(day=min(day, calendar.monthrange(first_next.year, first_next.month)[1]))


def _iso(d: dt.date | None) -> str | None:
    return d.isoformat() if d else None


@dataclass(frozen=True)
class ExpiryRules:
    """The stored expiry rules (CompensationConfig.expiry_*); the defaults are the owner's rule of 2026-12-02."""

    enabled: bool = True
    validity: str = VALIDITY_MONTH
    validity_days: int = 30
    claim_until_day: int = DEFAULT_CLAIM_UNTIL_DAY  # month mode: request until this day of M+1 (0 = the end of M)
    carry_enabled: bool = False
    carry_from_day: int = 29
    carry_until_day: int = 2
    use_day_in_window: bool = True
    pending_survives: bool = True
    types: frozenset = field(default_factory=lambda: frozenset(KINDS))
    applies_from: dt.date | None = None

    @classmethod
    def from_config(cls, cfg) -> ExpiryRules:
        types = getattr(cfg, "expiry_types", None)
        if not isinstance(types, dict):
            types = {}
        claim_until = getattr(cfg, "expiry_claim_until_day", DEFAULT_CLAIM_UNTIL_DAY)
        return cls(
            enabled=bool(getattr(cfg, "expiry_enabled", True)),
            validity=getattr(cfg, "expiry_validity", VALIDITY_MONTH) or VALIDITY_MONTH,
            validity_days=int(getattr(cfg, "expiry_validity_days", 30) or 30),
            # 0 is a real value (the end of the earned month): only a missing value takes the default
            claim_until_day=DEFAULT_CLAIM_UNTIL_DAY if claim_until is None else int(claim_until),
            carry_enabled=bool(getattr(cfg, "expiry_carry_enabled", False)),
            carry_from_day=int(getattr(cfg, "expiry_carry_from_day", 29) or 29),
            carry_until_day=int(getattr(cfg, "expiry_carry_until_day", 2) or 2),
            use_day_in_window=bool(getattr(cfg, "expiry_use_day_in_window", True)),
            pending_survives=bool(getattr(cfg, "expiry_pending_survives", True)),
            # a kind missing from the stored map counts as covered (the default)
            types=frozenset(k for k in KINDS if types.get(k, True)),
            applies_from=getattr(cfg, "expiry_applies_from", None),
        )

    @classmethod
    def current(cls) -> ExpiryRules:
        from .models import CompensationConfig

        return cls.from_config(CompensationConfig.get())

    # ── the deadline and the usable days ──
    def applies(self, earned: dt.date | None, kind: str) -> bool:
        """Does the rule cover compensation of `kind` earned on `earned`?"""
        if not self.enabled or earned is None or kind not in self.types:
            return False
        return self.applies_from is None or earned >= self.applies_from

    def usable(self, earned: dt.date | None, kind: str) -> tuple[dt.date, dt.date] | None:
        """(first, last) day it may be used on by the rule (whether or not `use_day_in_window` checks it), or None (no
        rule). The earned month; month mode with the carry forward on: an earning on/after carry_from_day runs to
        carry_until_day of the next month."""
        if not self.applies(earned, kind):
            return None
        end = month_end(earned)
        if self.validity == VALIDITY_MONTH and self.carry_enabled and earned.day >= self.carry_from_day:
            end = _next_month_day(earned, self.carry_until_day)
        return month_first(earned), end

    def claim_by(self, earned: dt.date | None, kind: str) -> dt.date | None:
        """The last day it may be requested on (the claim deadline), or None (it never expires)."""
        usable = self.usable(earned, kind)
        if usable is None:
            return None
        if self.validity == VALIDITY_DAYS:
            return earned + dt.timedelta(days=max(1, int(self.validity_days)))
        day = int(self.claim_until_day)
        deadline = month_end(earned) if day <= 0 else _next_month_day(earned, day)
        return max(deadline, usable[1])

    def window(self, earned: dt.date | None, kind: str) -> tuple[dt.date, dt.date] | None:
        """(first day it may be used on, the claim deadline), or None (no rule: never expires). The last usable day is
        use_range()[1] / usable()[1]: since 2026-12-02 it is no longer the deadline."""
        usable = self.usable(earned, kind)
        if usable is None:
            return None
        return usable[0], self.claim_by(earned, kind)

    def expires_on(self, earned, kind: str) -> dt.date | None:
        """The claim deadline (the `expiresOn` / `claimBy` keys)."""
        return self.claim_by(earned, kind)

    def request_open(self, earned, today: dt.date, kind: str) -> bool:
        """May the compensation still be requested today?"""
        end = self.claim_by(earned, kind)
        return end is None or today <= end

    def is_expired(self, earned, today: dt.date, kind: str) -> bool:
        return not self.request_open(earned, today, kind)

    def use_day_ok(self, earned, day: dt.date, kind: str) -> bool:
        """May the compensation be used on `day`?"""
        usable = self.use_range(earned, kind)
        return usable is None or usable[0] <= day <= usable[1]

    def covers(self, earned, kind: str, *, request_day: dt.date | None = None, use_day: dt.date | None = None) -> bool:
        """Request day open and used day allowed (each check skipped when its day is None)."""
        if request_day is not None and not self.request_open(earned, request_day, kind):
            return False
        return use_day is None or self.use_day_ok(earned, use_day, kind)

    def use_range(self, earned, kind: str) -> tuple[dt.date, dt.date] | None:
        """The days it may be used on, or None (any day: no rule, or the used day is not checked)."""
        usable = self.usable(earned, kind)
        return usable if (usable is not None and self.use_day_in_window) else None

    def month_claim_by(self, first: dt.date, kinds=KINDS) -> dt.date | None:
        """The latest claim deadline of anything of `kinds` earned in the month of `first` (the month's last day
        decides), or None when nothing of those kinds earned then expires."""
        ends = [e for e in (self.claim_by(month_end(first), k) for k in kinds) if e is not None]
        return max(ends) if ends else None

    # ── words ──
    def use_span(self, earned, kind: str) -> str | None:
        """'a November day' | 'a day from 1 Nov to 2 Dec' | None (any day)."""
        usable = self.use_range(earned, kind)
        if usable is None:
            return None
        if usable == (month_first(earned), month_end(earned)):
            name = earned.strftime("%B")
            return f"{'an' if name[0] in 'AEIOU' else 'a'} {name} day"
        return f"a day from {short(usable[0])} to {short(usable[1])}"

    def expiry_text(self, earned, kind: str) -> str | None:
        """'Claim by 8 Dec (for a November day)' (the `expiryLabel` key), or None (it never expires)."""
        end = self.claim_by(earned, kind)
        if end is None:
            return None
        span = self.use_span(earned, kind)
        return f"Claim by {short(end)} (for {span})" if span else f"Claim by {short(end)}"

    def expiry_json(self, earned, kind: str) -> dict:
        """{expiresOn, claimBy, usableFrom, usableUntil, expiryLabel} of compensation of `kind` earned on `earned`.
        expiresOn = claimBy = the claim deadline (null: it never expires); usableFrom / usableUntil = the days it may be
        used on (null: any day)."""
        end = self.claim_by(earned, kind) if earned else None
        usable = self.use_range(earned, kind) if earned else None
        return {
            "expiresOn": _iso(end),
            "claimBy": _iso(end),
            "usableFrom": _iso(usable[0]) if usable else None,
            "usableUntil": _iso(usable[1]) if usable else None,
            "expiryLabel": self.expiry_text(earned, kind) if earned else None,
        }

    def expired_text(self, earned, kind: str, what: str = "this compensation") -> str:
        end = self.claim_by(earned, kind)
        return (
            f"The claim deadline of {what} (earned on {long(earned)}) was {long(end)}, so it has expired: "
            f"{self.rule_text()}"
        )

    def outside_text(self, earned, day: dt.date, kind: str) -> str:
        return (
            f"{long(day)} is outside the window of compensation earned on {long(earned)}: it can only be used on "
            f"{self.use_span(earned, kind) or 'any day'}."
        )

    def rule_text(self) -> str:
        """The rule in one sentence (Settings and refusals)."""
        if not self.enabled:
            return "Compensation does not expire."
        if self.validity == VALIDITY_DAYS:
            text = f"compensation can be requested within {self.validity_days} days of the day it was earned"
        elif int(self.claim_until_day) > 0:
            text = (
                "compensation earned in a month can be requested until the "
                f"{ordinal(self.claim_until_day)} of the next month"
            )
        else:
            text = "compensation can be requested until the end of the month it was earned in"
        if self.use_day_in_window:
            text += ", and used only on a day of the month it was earned in"
            if self.validity == VALIDITY_MONTH and self.carry_enabled:
                text += (
                    f" (earned on the {ordinal(self.carry_from_day)} or later: also until the "
                    f"{ordinal(self.carry_until_day)} of the next month)"
                )
        return text[0].upper() + text[1:] + "."

    def window_json(self, earned, kind: str) -> dict | None:
        if self.claim_by(earned, kind) is None:
            return None
        body = self.expiry_json(earned, kind)
        return {
            "earnedOn": earned.isoformat(),
            "from": body["usableFrom"],
            "to": body["claimBy"],
            **body,
            "label": body["expiryLabel"],
        }

    def examples(self, today: dt.date, kind: str = KIND_BALANCE) -> list[dict]:
        """[{earned, claimBy, useBy, usableFrom, usableUntil, label}] for the stored values, from this month's days (the
        UIs show the rule in words). claimBy null = never expires; useBy = claimBy (kept for older screens)."""
        days = sorted({today.replace(day=12), month_end(today)})
        if self.validity == VALIDITY_MONTH and self.carry_enabled:
            carry = min(self.carry_from_day, month_end(today).day)
            days = sorted(set(days) | {today.replace(day=max(1, carry - 1)), today.replace(day=carry)})
        out = []
        for d in days:
            end = self.claim_by(d, kind)
            usable = self.use_range(d, kind)
            if end is None:
                label = f"Earned {short(d)}: never expires"
            elif usable is None:
                label = f"Earned {short(d)} -> claim by {short(end)}, for any day"
            elif usable == (month_first(d), month_end(d)):
                label = f"Earned {short(d)} -> claim by {short(end)}, for a day in {d.strftime('%B')}"
            else:
                span = f"a day from {short(usable[0])} to {short(usable[1])}"
                label = f"Earned {short(d)} -> claim by {short(end)}, for {span}"
            out.append(
                {
                    "earned": d.isoformat(),
                    "claimBy": _iso(end),
                    "useBy": _iso(end),
                    "usableFrom": _iso(usable[0]) if usable else None,
                    "usableUntil": _iso(usable[1]) if usable else None,
                    "label": label,
                }
            )
        return out


DEFAULT_RULES = ExpiryRules()


def rules_for(cfg=None) -> ExpiryRules:
    """The stored rules (`cfg` when the caller has the config row already)."""
    return ExpiryRules.from_config(cfg) if cfg is not None else ExpiryRules.current()


def ordinal(n: int) -> str:
    n = int(n)
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def short(d: dt.date) -> str:
    """'30 Nov'."""
    return f"{d.day} {d.strftime('%b')}"


def long(d: dt.date) -> str:
    """'Monday 30 Nov 2026'."""
    return f"{d.strftime('%A')} {d.day} {d.strftime('%b %Y')}"


# ── the owner's default rule as plain functions (no database): handy for callers and tests ──


def claim_window(earned: dt.date, rules: ExpiryRules = DEFAULT_RULES, kind: str = KIND_BALANCE):
    return rules.window(earned, kind)


def expires_on(earned: dt.date, rules: ExpiryRules = DEFAULT_RULES, kind: str = KIND_BALANCE):
    return rules.expires_on(earned, kind)


def request_open(earned: dt.date, today: dt.date, rules: ExpiryRules = DEFAULT_RULES, kind: str = KIND_BALANCE):
    return rules.request_open(earned, today, kind)


def use_day_ok(earned: dt.date, day: dt.date, rules: ExpiryRules = DEFAULT_RULES, kind: str = KIND_BALANCE):
    return rules.use_day_ok(earned, day, kind)
