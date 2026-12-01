"""
The month filter of the employee's compensation lists (owner brief 2026-12-02, "claim deadline + monthly filter"):

    GET /api/employee/compensation/ot?month=YYYY-MM
    GET /api/employee/compensation?month=YYYY-MM
    GET /api/employee/compensation/claims?month=YYYY-MM

  * ?month=YYYY-MM: the items EARNED in that month (a claim: by its work date), every status (the history).
  * no month = the DEFAULT view: the current month's items (and anything dated later: an upcoming company window, the next
    birthday), PLUS the previous month's items that are still OPEN (claimable / available, or a request still waiting)
    while today is on or before that month's claim deadline (comp_window.ExpiryRules.month_claim_by: the 8th of this month
    by default). An item of an older month that never expires (the rule switched off for it) and is still open stays in
    the default view too.
  * every reply adds `view` (MonthView.to_json) and every item `earnedMonth` ("2026-11"):
        view: {month: "2026-12", label: "December 2026", isDefault: true,
               previous: {month: "2026-11", label: "November 2026", claimBy: "2026-12-08", count: 3} | null,
               months: [{key: "2026-12", label: "December 2026", count: 4}, ...]}
    previous: only in the default view, while the previous month's claim deadline has not passed and something of it is
    listed (claimBy null = it never expires); months: the months of the last MONTHS_LISTED (this one and the 11 before)
    with any item, newest first, counted the way ?month= lists them; the current month is always there (count 0 when
    empty) so a switcher always has its default.
A month that is not YYYY-MM is a 400 {error, code: "invalid"} (MonthError).
"""

from __future__ import annotations

import datetime as dt
import re
from collections import Counter
from dataclasses import dataclass

from . import comp_window as win

MONTHS_LISTED = 12
_MONTH = re.compile(r"^(\d{4})-(\d{2})$")


class MonthError(ValueError):
    """A ?month= that is not YYYY-MM (the sentence to show)."""


def month_key(d: dt.date | None) -> str | None:
    return f"{d.year:04d}-{d.month:02d}" if d else None


def month_label(d: dt.date) -> str:
    return d.strftime("%B %Y")


def parse_month(raw) -> dt.date | None:
    """'2026-11' -> 1 Nov 2026; None / '' -> None (the default view). Raises MonthError otherwise."""
    if raw in (None, ""):
        return None
    found = _MONTH.match(str(raw).strip())
    if found is None or not 1 <= int(found.group(2)) <= 12 or not 2000 <= int(found.group(1)) <= 2100:
        raise MonthError("month must be YYYY-MM (for example 2026-11).")
    return dt.date(int(found.group(1)), int(found.group(2)), 1)


def to_date(value) -> dt.date | None:
    """A date, or an ISO date string ('2026-11-12' / '2026-11-12T...'), as a date; None otherwise."""
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    try:
        return dt.date.fromisoformat(str(value)[:10]) if value else None
    except ValueError:
        return None


@dataclass
class MonthView:
    """One request's view: the month asked for (None = the default view) and the rules its deadlines come from."""

    today: dt.date
    picked: dt.date | None
    rules: win.ExpiryRules
    kinds: tuple = win.KINDS  # the rule kinds the list holds (the previous month's deadline is the latest of them)

    @classmethod
    def from_query(cls, q, today: dt.date, rules: win.ExpiryRules, kinds=win.KINDS) -> MonthView:
        """From ?month= (raises MonthError)."""
        return cls(today=today, picked=parse_month(q.get("month")), rules=rules, kinds=tuple(kinds))

    # ── the months ──
    @property
    def is_default(self) -> bool:
        return self.picked is None

    @property
    def current(self) -> dt.date:
        return win.month_first(self.today)

    @property
    def first(self) -> dt.date:
        """The month shown: the one picked, else this month."""
        return self.picked or self.current

    @property
    def previous(self) -> dt.date:
        return win.previous_month(self.current)

    @property
    def months_from(self) -> dt.date:
        """The first day of the oldest month the `months` list counts."""
        d = self.current
        for _ in range(MONTHS_LISTED - 1):
            d = win.previous_month(d)
        return d

    @property
    def since(self) -> dt.date:
        """The earliest earned day a list must read: the oldest month counted, or the month picked when older."""
        return min(self.months_from, self.first)

    @property
    def previous_claim_by(self) -> dt.date | None:
        return self.rules.month_claim_by(self.previous, self.kinds)

    @property
    def previous_open(self) -> bool:
        """The previous month can still be claimed today (its deadline has not passed, or it never expires)."""
        end = self.previous_claim_by
        return end is None or self.today <= end

    # ── the filter ──
    def keep(self, earned: dt.date | None, *, open_: bool, never_expires: bool = False) -> bool:
        """Is an item earned on `earned` listed? `open_`: still claimable / available, or a request still waiting;
        `never_expires`: the rule does not cover it (no claim deadline)."""
        if not self.is_default:
            return earned is not None and win.month_first(earned) == self.picked
        if earned is None or earned >= self.current:
            return True
        if not open_:
            return False
        if never_expires:
            return True
        return win.month_first(earned) == self.previous and self.previous_open

    # ── the `view` block ──
    def to_json(self, listed_earned=(), counted_earned=()) -> dict:
        """`listed_earned`: the earned day of every item listed (the previous month's count); `counted_earned`: the earned
        day of every item of the months counted, whatever the view (the `months` list)."""
        previous = None
        if self.is_default and self.previous_open:
            count = sum(1 for d in listed_earned if d is not None and win.month_first(d) == self.previous)
            if count:
                end = self.previous_claim_by
                previous = {
                    "month": month_key(self.previous),
                    "label": month_label(self.previous),
                    "claimBy": end.isoformat() if end else None,
                    "count": count,
                }
        low, high = self.months_from, win.month_end(self.current)
        counts = Counter(win.month_first(d) for d in counted_earned if d is not None and low <= d <= high)
        counts.setdefault(self.current, 0)
        return {
            "month": month_key(self.first),
            "label": month_label(self.first),
            "isDefault": self.is_default,
            "previous": previous,
            "months": [
                {"key": month_key(m), "label": month_label(m), "count": counts[m]} for m in sorted(counts, reverse=True)
            ],
        }


def empty_view(today: dt.date, q=None) -> dict:
    """The `view` block of a reply that lists nothing (a production employee); a bad month is the default."""
    try:
        picked = parse_month((q or {}).get("month"))
    except MonthError:
        picked = None
    return MonthView(today=today, picked=picked, rules=win.ExpiryRules(enabled=False)).to_json()
