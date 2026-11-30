"""What the employee apps explain since 2026-11-28 (owner): READ-ONLY, the signed-in employee's own figures.

1. Loan & Advance - how the approved amount was decided (`amountStory`, added to mobile_settlement_views.my_advance_json):
   what was asked, the eligible limit and what it is based on, the Salary Advance rounding (nearest ₹500, ₹250 and up
   rounds up, never above the limit: settlement_automation.service.rounded_for), every review step that changed or
   confirmed it (HR, the management, the auditor - by ROLE, never a reviewer's name inside the Loan & Advance review),
   the final amount, why it is lower than asked, and the remarks. Everything comes from what is stored: the Advance,
   its SettlementBatchItem (the Automation Method's review, with `trail` = the earlier rework rounds) and its batch.
   A request still waiting shows only what is already fixed (the ask, the limit, the rounding); the review steps stay
   private until it is decided (owner 2026-11-28: "Under review" only while it waits).

2. Casual Leave - the balance in detail (`summary`, added to GET /api/casual-leaves/my-eligibility and
   GET /api/casual-leaves/history): every figure is read off the SAME cl_balance.YearLedger the balance comes from (no
   second calculation), so `maxUsableThisMonth` is always the balance's `remaining`.

3. Salary slip - the Casual Leave of the slip's month (`casualLeave`, added to GET /api/my/salary-slips/<id>/breakdown,
   and a short one on every row of GET /api/my/salary-slips): which approved Casual Leave days the STORED slip paid (a
   Casual Leave date counts on a present / half-shift day of the stored day list, min(shifts completed that day, the
   Casual Leave portion) - the Salary Statement's own rule, payroll_statement_views._staff_values), what they were
   paid (days x the stored daily rate) and the split of the stored earned salary into worked days + paid Casual Leave
   + paid holidays, with the loss of pay (LOP). Casual Leave pay is PART of the earned salary, never added to it.
   Payroll is never run: a slip that does not store its days gives the Casual Leave days only (from the approved
   requests) and null money, with a note.
"""

from __future__ import annotations

import dataclasses
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from . import advance_earnings, cl_balance
from .payroll_insights import MONTH_NAMES, dec, inr, money, parse_iso_date, plain, plural

ZERO = Decimal("0")
ONE = Decimal("1")
HALF = Decimal("0.5")
CENT = Decimal("0.01")


def _d2(value) -> Decimal:
    return dec(value).quantize(CENT, rounding=ROUND_HALF_UP)


def _opt_money(value) -> float | None:
    return None if value is None else money(value)


def _iso(value) -> str | None:
    if value is None:
        return None
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def _sentence(text: str) -> str:
    """Ends `text` with a full stop unless it already ends a sentence."""
    text = text.strip()
    return text if not text or text[-1] in ".!?" else text + "."


def _same_text(a, b) -> bool:
    return " ".join(str(a or "").split()) == " ".join(str(b or "").split())


# ═════════════════════════════════════════════════════════════════════════════
#  1. Loan & Advance: how the approved amount was decided
# ═════════════════════════════════════════════════════════════════════════════

ROLE_LABEL = {
    "employee": "You",
    "hr": "HR",
    "md": "Management",
    "auditor": "Auditor",
    "policy": "Company policy",
}
ROUNDING_POLICY = (
    "Company policy: a Salary Advance is rounded to the nearest ₹500 (₹250 and above rounds up, below ₹250 rounds "
    "down), and never above your eligible limit."
)
TERM_NOT_ROUNDED = "Term Loans are not rounded: the approved amount is paid and recovered in monthly EMIs."
NORMAL_NOT_ROUNDED = "This Salary Advance was not rounded: HR approved the amount directly."
# the same request while HR has not decided it yet (lead 2026-11-28: never say "approved" before it is)
NORMAL_PENDING_NOTE = "HR decides this Salary Advance directly; it is not rounded."
OLDER_NOT_ROUNDED = "This Salary Advance was not rounded (it was reviewed before the ₹500 rounding was introduced)."
# the order the review roles act in within one round (the trail is kept oldest first)
_ROLE_ORDER = {"hr": 0, "md": 1, "hr_final": 2, "auditor": 3}


def _item_of(a):
    """The advance's Automation Method review row, or None (getattr: a missing reverse one-to-one raises
    RelatedObjectDoesNotExist, an AttributeError)."""
    return getattr(a, "settlement_item", None)


def _limit(a, item) -> tuple[Decimal | None, str | None, str | None]:
    """(the eligible limit, the plain-English basis, a code) of the request, from what was stored with it."""
    if a.advance_type == "general":
        if item is not None and item.rounding_limit is not None:
            limit = Decimal(item.rounding_limit)
        elif a.earned_limit is not None:
            limit = Decimal(a.earned_limit)
        else:
            return None, "No eligible limit was recorded for this request.", None
        e = advance_earnings.earnings_json(a)
        if e is None:
            return limit, "Your Salary Advance limit when the request was raised.", "earned_salary"
        month = MONTH_NAMES[e["month"] - 1] if 1 <= int(e["month"]) <= 12 else str(e["month"])
        basis = (
            f"{e['percent']}% of the {inr(e['earnedAmount'])} salary you earned from 1 to {e['throughDay']} {month} "
            f"{e['year']} ({plural(e['paidDays'], 'paid day')})."
        )
        return limit, basis, "earned_salary"
    if a.term_limit is None:
        return None, "No limit was recorded for this request.", None
    limit = Decimal(a.term_limit)
    salary = Decimal(a.salary_at_request) if a.salary_at_request else None
    if salary:
        percent = (limit / salary * 100).quantize(ONE, rounding=ROUND_HALF_UP)
        return limit, f"{plain(percent)}% of your fixed monthly salary of {inr(salary)}.", "monthly_salary"
    return (
        limit,
        "Your Term Loan limit when the request was raised (a share of your fixed monthly salary).",
        "monthly_salary",
    )


def _halves(value) -> str:
    """3.5 -> "3½", 0.5 -> "½", 4 -> "4": the way both apps write Casual Leave days."""
    d = Decimal(str(value or 0))
    whole = int(d)
    half = d - whole >= Decimal("0.5")
    return (f"{whole}½" if whole else "½") if half else str(whole)


def _days(value) -> str:
    """'1 day', '3½ days', '½ day'."""
    return f"{_halves(value)} {'day' if Decimal(str(value or 0)) <= 1 else 'days'}"


def _rounding(a, item, requested: Decimal, limit: Decimal | None, workflow: bool, decided: bool) -> dict:
    """The Salary Advance rounding of the request: {applies, final, before, after, rounded, capped, zero, note, action}."""
    from .settlement_automation import service as automation

    out = {
        "applies": False,
        "final": decided,
        "before": None,
        "after": None,
        "rounded": False,
        "capped": False,
        "zero": False,
        "note": None,
        "action": None,
    }
    if a.advance_type != "general":
        out["note"] = TERM_NOT_ROUNDED
        return out
    if not workflow:
        out["note"] = NORMAL_NOT_ROUNDED if decided else NORMAL_PENDING_NOTE
        return out
    if item is not None and item.rounded_amount is not None:
        after = Decimal(item.rounded_amount)
        used_limit = Decimal(item.rounding_limit) if item.rounding_limit is not None else None
        # frozen once HR forwarded the request (stage past HR Review), or once it is decided
        out["final"] = decided or item.batch.stage != item.batch.STAGE_HR_REVIEW
    elif item is not None and decided:
        out["note"] = OLDER_NOT_ROUNDED
        return out
    else:  # waiting in the Automation Method, not in a batch yet: what HR Review will work out
        used_limit = limit
        after = automation.rounded_for(requested, used_limit)
        out["final"] = False
    base = requested if used_limit is None else min(requested, used_limit)
    capped = used_limit is not None and requested > used_limit
    nearest = automation.nearest_500(base)
    parts = []
    if capped:
        parts.append(
            f"You asked for {inr(requested)}, which is above your eligible limit of {inr(used_limit)}, so "
            f"{inr(used_limit)} is used."
        )
    if after <= 0:
        parts.append(
            f"{inr(base)} rounds to ₹0"
            + (f" within your limit of {inr(used_limit)}" if used_limit is not None else "")
            + ", so it cannot be approved."
        )
        action = "rounded_down"
    elif after == base:
        parts.append(f"{inr(base)} is already a multiple of ₹500, so it stays {inr(after)}.")
        action = "capped" if capped else "unchanged"
    elif after > base:
        parts.append(f"{inr(base)} is rounded up to {inr(after)}.")
        if after > requested:
            parts.append(f"That is {inr(after - requested)} more than you asked for, still within your limit.")
        action = "rounded_up"
    elif nearest > after:
        parts.append(
            f"Rounding {inr(base)} up to {inr(nearest)} would go above your limit of {inr(used_limit)}, so it is "
            f"rounded down to {inr(after)}."
        )
        action = "rounded_down"
    else:
        parts.append(f"{inr(base)} is rounded down to {inr(after)}.")
        action = "rounded_down"
    out.update(
        applies=True,
        before=base,
        after=after,
        rounded=after != base,
        capped=capped,
        zero=after <= 0,
        note=" ".join([ROUNDING_POLICY, *parts]),
        action=action,
    )
    return out


def _step(stage, role, action, frm, to, *, reason=None, remark=None, at=None, name=None, round_no=None) -> dict:
    return {
        "stage": stage,
        "role": role,
        "by": ROLE_LABEL.get(role, "HR"),
        # the person, only where the apps already show it (HR's decision in the Normal Method); never inside the review
        "name": name or None,
        "action": action,
        "from": _opt_money(frm),
        "to": _opt_money(to),
        "reason": reason,
        "remark": (" ".join(str(remark).split()) or None) if remark else None,
        "at": _iso(at),
        "round": round_no,
    }


def _verb(frm, to) -> str:
    """approved | reduced | rejected | increased, from the amount before a decision to the amount after it."""
    if to is None:
        return "rejected"
    if frm is None:
        return "approved"
    if Decimal(str(to)) < Decimal(str(frm)):
        return "reduced"
    if Decimal(str(to)) > Decimal(str(frm)):
        return "increased"
    return "approved"


def _decisions(item) -> list[tuple]:
    """Every review decision on the request, oldest first: the earlier rounds kept in `trail`, then the current ones.
    (stage, role, kind, amount | None (= unchanged), remark, at, round)."""
    batch = item.batch
    out: list[tuple] = []
    trail = [t for t in (item.trail or []) if isinstance(t, dict) and t.get("role") in _ROLE_ORDER]
    for t in trail:
        role, action = t.get("role"), str(t.get("action") or "")
        amount = Decimal(str(t["amount"])) if t.get("amount") is not None else None
        out.append((role, action, amount, t.get("remark") or "", t.get("at"), t.get("round")))
    # the current decisions
    hr_at = batch.forwarded_at
    for h in batch.history or []:
        if isinstance(h, dict) and h.get("action") == "md_resubmitted":
            hr_at = h.get("at")
    out.append(("hr", item.hr_action or "approve", item.hr_amount, item.hr_note, hr_at, batch.md_round))
    if item.md_decision:
        # a decision pre-filled from HR's proposal and confirmed as it was carries HR's remark: not the management's own
        md_remark = item.md_remark if item.md_decided_at and not _same_text(item.md_remark, item.hr_note) else ""
        out.append(
            (
                "md",
                item.md_decision,
                item.md_amount,
                md_remark,
                item.md_decided_at or batch.md_confirmed_at,
                batch.md_round,
            )
        )
    if item.final_decision:
        out.append(
            (
                "hr_final",
                item.final_decision,
                item.final_amount,
                item.final_remark,
                item.final_changed_at or batch.finalized_at,
                batch.auditor_round,
            )
        )
    if item.auditor_action or (item.auditor_remark or "").strip():
        out.append(
            (
                "auditor",
                item.auditor_action,
                item.auditor_amount,
                item.auditor_remark,
                item.auditor_at,
                batch.auditor_round,
            )
        )
    return out


_STAGE_OF = {"hr": "hr_review", "md": "md_review", "hr_final": "hr_final", "auditor": "auditor_review"}


def _workflow_steps(item, base: Decimal) -> list[dict]:
    """The review steps of a request decided in the Automation Method, each from the amount before it to the amount
    after it. HR's final settlement is listed only when it changed the management's decision or carries a remark; a
    step repeated unchanged in a later rework round is listed once."""
    steps: list[dict] = []
    current: Decimal | None = base
    seen: set = set()  # one decision kept in the trail AND still current (the same moment) is listed once
    said: set = set()  # a remark carried over to the next reviewer (HR's note pre-filled as the management's, the
    # auditor's reason HR accepted) is shown only where it was first written
    for role, action, amount, remark, at, round_no in _decisions(item):
        action = str(action or "")
        if action in ("reject", "rejected"):
            to = None
        elif role == "hr" and action in ("approve", ""):
            to = base if base > 0 else None
        elif role == "auditor" and action in ("approve", ""):
            to = current  # the auditor approved (or only remarked on) the settlement as it stood
        else:
            to = Decimal(amount) if amount is not None else current
        frm = current
        key = (role, None if to is None else money(to), _iso(at))
        if at is not None and key in seen:
            continue
        seen.add(key)
        text = " ".join(str(remark or "").split())
        if text in said:
            text = ""
        if role == "hr_final" and to == frm and not text:
            current = to
            continue
        if text:
            said.add(text)
        verb = "remark" if role == "auditor" and action == "" else _verb(frm, to)
        if role == "auditor" and action == "approve":
            verb = "approved"
        who = {"md": "md", "auditor": "auditor"}.get(role, "hr")
        steps.append(_step(_STAGE_OF[role], who, verb, frm, to, remark=text, at=at, round_no=round_no))
        current = to
    return steps


def amount_story(a, *, workflow_pending: bool | None = None) -> dict:
    """GET /api/my/advances[/<id>] `amountStory`: how the request's approved amount was (or will be) decided.
    `workflow_pending`: the Automation Method is on (only asked for a waiting request not in a batch yet; None = look
    it up)."""
    item = _item_of(a)
    requested = Decimal(a.requested_amount if a.requested_amount is not None else a.amount)
    decided = a.status in ("approved", "closed", "rejected")
    approved = a.status in ("approved", "closed")
    in_review = item is not None and (item.applied or a.status == "pending")
    if a.status == "pending" and item is None:
        if workflow_pending is None:
            from .settlement_automation import service as automation

            workflow_pending = automation.is_automation()
        in_review = bool(workflow_pending)
    method = "automation" if in_review else "normal"
    limit, basis, basis_code = _limit(a, item)
    rounding = _rounding(a, item if in_review else None, requested, limit, in_review, decided)
    raised_by = "employee" if a.applied_by == "employee" else "hr"

    steps = [
        _step(
            "requested",
            "employee" if raised_by == "employee" else "hr",
            "requested",
            None,
            requested,
            reason=("You asked for this amount." if raised_by == "employee" else "HR raised this request for you."),
            remark=a.purpose,
            at=a.created_at,
        )
    ]
    if rounding["applies"]:
        steps.append(
            _step(
                "rounding",
                "policy",
                rounding["action"],
                requested,
                rounding["after"],
                reason=rounding["note"],
                at=item.batch.forwarded_at if item is not None and rounding["final"] else None,
            )
        )
    if decided and in_review and item is not None and item.applied:
        base = rounding["after"] if rounding["applies"] else requested
        steps += _workflow_steps(item, base)
    elif decided:
        to = Decimal(a.amount) if approved else None
        steps.append(
            _step(
                "hr_review",
                "hr",
                _verb(requested, to),
                requested,
                to,
                remark=a.decision_remark or a.notes,
                at=a.decided_at or a.approved_at,
                name=a.approved_by,
            )
        )
    final_amount = Decimal(a.amount) if approved else None
    if decided:
        if approved:
            text = f"Approved {inr(final_amount)}"
            if final_amount < requested:
                text += f" of the {inr(requested)} asked for."
            elif final_amount > requested:
                text += f", rounded up from the {inr(requested)} asked for."
            else:
                text += ", the amount asked for."
        else:
            text = "Rejected: nothing is paid or deducted."
        steps.append(
            _step(
                "final",
                "hr",
                "approved" if approved else "rejected",
                requested,
                final_amount,
                reason=text,
                at=(a.approved_at or a.decided_at) if approved else (a.decided_at or a.updated_at),
            )
        )

    # the remarks, by who wrote them (each text once)
    remarks, said = [], set()
    for s in steps:
        if s["stage"] in ("requested", "rounding", "final") or not s["remark"]:
            continue
        key = (s["role"], s["remark"])
        if key in said:
            continue
        said.add(key)
        remarks.append({"stage": s["stage"], "role": s["role"], "by": s["by"], "text": s["remark"], "at": s["at"]})

    reduction = None
    if approved and final_amount < requested:
        why = []
        for s in steps[1:-1]:
            if s["from"] is None or s["to"] is None or s["to"] >= s["from"]:
                continue
            if s["stage"] == "rounding":
                why.append(s["reason"].replace(ROUNDING_POLICY, "").strip() + " (company rounding policy)")
            elif s["remark"]:
                why.append(_sentence(f"{s['by']}: {s['remark']}"))
            else:
                why.append(f"{s['by']} approved {inr(s['to'])}.")
        reduction = " ".join(why) or f"Approved {inr(final_amount)} of the {inr(requested)} asked for."
    rejection = None
    if a.status == "rejected":
        # the review step that rejected it first (where its reason was written)
        first = next((s for s in steps[1:-1] if s["action"] == "rejected"), None)
        rejection = (
            (f"{first['by']}: {first['remark']}" if first and first["remark"] else None)
            or (a.decision_remark or "").strip()
            # no reason was written: say nothing rather than "Reason: The request was rejected." (lead 2026-11-28)
            or None
        )

    return {
        "type": a.advance_type,
        "status": a.status,
        "method": method,
        # the figures are settled (a decision was made) - else a waiting request: what is known so far
        "isFinal": decided,
        "raisedBy": raised_by,
        "requested": money(requested),
        "eligibleLimit": _opt_money(limit),
        "limitBasis": basis,
        "limitBasisCode": basis_code,
        "roundingApplies": rounding["applies"],
        "roundingIsFinal": rounding["final"] if rounding["applies"] else None,
        "beforeRounding": _opt_money(rounding["before"]),
        "afterRounding": _opt_money(rounding["after"]),
        "rounded": rounding["rounded"],
        "cappedAtLimit": rounding["capped"],
        "roundsToZero": rounding["zero"],
        "roundingNote": rounding["note"],
        "finalApproved": _opt_money(final_amount),
        "difference": _opt_money(final_amount - requested) if final_amount is not None else None,
        "reductionReason": reduction,
        "rejectionReason": rejection,
        "steps": steps,
        "remarks": remarks,
    }


# ═════════════════════════════════════════════════════════════════════════════
#  2. Casual Leave: the balance in detail
# ═════════════════════════════════════════════════════════════════════════════


def _num(value) -> int | float:
    return cl_balance.number(value)


def _mode(pol: cl_balance.Policy) -> str:
    if not pol.monthly_mode:
        return "yearly"
    return "monthly_carry" if pol.carry_forward else "monthly"


def cl_summary(
    led: cl_balance.YearLedger, balance: dict, *, today: date, policy_text: str, applicable: bool = True
) -> dict:
    """The `summary` block: every figure from `led` (the ledger `balance` = cl_balance.balance_json(led, ...) was made
    from), for the month the balance is shown for (`balance.asOf`)."""
    pol = led.pol
    year = led.year
    ref = int(str(balance["asOf"])[5:7])
    i = ref - 1
    carries = pol.carries_within_year
    head = {
        "applicable": applicable,
        "year": year,
        "tracked": led.start is not None,
        "asOf": balance["asOf"],
        "monthLabel": f"{MONTH_NAMES[i]} {year}",
        "startsOn": balance["since"],
        "cutOver": balance["cutOver"],
        "mode": _mode(pol),
        "allocation": pol.allocation,
        "perMonth": _num(pol.monthly) if pol.monthly_mode else None,
        "perYear": _num(pol.yearly) if not pol.monthly_mode else None,
        "carryForward": carries,
        "yearEnd": balance["yearEnd"],
        "yearEndCap": _num(pol.year_end_cap) if pol.year_end_cap is not None else None,
        "halfDayAllowed": pol.half_day,
        "policyText": policy_text,
    }
    if led.start is None:
        zero = {
            k: 0
            for k in (
                "totalEligible",
                "allocatedSoFar",
                "carriedFromLastYear",
                "carriedForward",
                "allocatedThisMonth",
                "usedThisMonth",
                "pendingThisMonth",
                "utilized",
                "pending",
                "available",
                "maxUsableThisMonth",
                "remainingAfterApproved",
                "remainingAfterPending",
                "remainingForYear",
                "lapsed",
            )
        }
        text = f"You have no Casual Leave balance for {year}." if applicable else "Casual Leave is for staff employees."
        return {**head, **zero, "leftAtYearEnd": 0, "personalText": text, "monthRows": []}

    first = led.start.month - 1

    def own_left(k: int) -> Decimal:
        return max(ZERO, led.allocated[k] - led.used[k] - led.pending[k])

    def carried_into(k: int) -> Decimal:
        if not carries:
            return ZERO
        return max(ZERO, led.carried_in if k == 0 else led._slack(k - 1))

    def in_hand_after(k: int) -> Decimal:
        return max(ZERO, led._slack(k)) if carries else own_left(k)

    over = year < today.year  # the whole year is over
    lapsed = ZERO if carries else sum((own_left(k) for k in range(first, i)), ZERO)
    if over and not carries:
        lapsed += own_left(i)
    if carries:
        for_year = max(ZERO, led._slack(11))
    else:
        for_year = sum((own_left(k) for k in range(i, 12)), ZERO) if not over else ZERO
    without_pending = dataclasses.replace(led, pending=[ZERO] * 12)
    max_now = led.available(ref)
    rows = []
    for k in range(first, i + 1):
        rows.append(
            {
                "month": f"{year:04d}-{k + 1:02d}",
                "label": f"{MONTH_NAMES[k]} {year}",
                "carriedIn": _num(carried_into(k)),
                "allocated": _num(led.allocated[k]),
                "used": _num(led.used[k]),
                "pending": _num(led.pending[k]),
                # left at the end of the month (with carry: what moves on to the next month)
                "balance": _num(in_hand_after(k)),
                # without carry a month's unused days end with the month
                "lapsed": _num(own_left(k)) if not carries and (k < i or over) else 0,
            }
        )
    used, pending = Decimal(str(balance["used"])), Decimal(str(balance["pending"]))
    month = MONTH_NAMES[i]
    text = (
        f"For {year} you get {_days(led.given_through(12))} of Casual Leave"
        + (f" from {led.start.strftime('%d %b %Y')}" if led.start > date(year, 1, 1) else "")
        + f" ({pol.allocation_text()}). You have used {_halves(used)}"
        + (f", {_halves(pending)} {'is' if pending <= 1 else 'are'} waiting for approval" if pending else "")
        + f". You can use up to {_days(max_now)} in {month}."
    )
    if not applicable:
        text = "Casual Leave is for staff employees."
    return {
        **head,
        # the days the year gives: carried in + every month's days from the month the balance starts
        "totalEligible": _num(led.given_through(12)),
        # given so far: carried in + every month's days up to the month shown (balance.total)
        "allocatedSoFar": balance["total"],
        "carriedFromLastYear": _num(led.carried_in),
        # unused days brought into the month shown from the months before it (0 when unused days end with the month)
        "carriedForward": _num(carried_into(i)),
        "allocatedThisMonth": _num(led.allocated[i]),
        "usedThisMonth": _num(led.used[i]),
        "pendingThisMonth": _num(led.pending[i]),
        "utilized": balance["used"],
        "pending": balance["pending"],
        # the days in hand in the month shown after approved and waiting requests
        "available": _num(in_hand_after(i)),
        # what may still be asked for with a date in the month shown: the balance's `remaining`
        "maxUsableThisMonth": _num(max_now),
        # ... were every waiting request rejected (approved ones only)
        "remainingAfterApproved": _num(without_pending.available(ref)),
        "remainingAfterPending": _num(max_now),
        # unused days of the whole year still to come, months not given yet included
        "remainingForYear": _num(for_year),
        "lapsed": _num(lapsed),
        "leftAtYearEnd": balance["leftAtYearEnd"],
        "personalText": text,
        "monthRows": rows,
    }


# ═════════════════════════════════════════════════════════════════════════════
#  3. Salary slip: the Casual Leave of the slip's month
# ═════════════════════════════════════════════════════════════════════════════

SLIP_KIND_STAFF = "staff"
NOTE_NOT_STAFF = "Casual Leave is for staff on a monthly salary: this pay is per shift."
NOTE_OLD_SLIP = (
    "This slip does not record its days, so the Casual Leave pay cannot be shown separately: it is inside the salary "
    "earned."
)
NOTE_MISMATCH = (
    "The stored figures of this slip do not add up to its earned salary, so the Casual Leave pay is not shown "
    "separately: it is inside the salary earned."
)


def cl_days_by_month(employee_id: int, months) -> dict[tuple[int, int], dict[date, Decimal]]:
    """{(year, month): {date: approved Casual Leave days on it}} for the employee's `months` in ONE query: 1 for a full
    day, 0.5 per half, two halves on a date make 1 (payroll_insights.casual_leave_days, the Salary Statement's rule)."""
    from .models import CasualLeaveRequest

    wanted = {(int(y), int(m)) for y, m in months}
    out: dict[tuple[int, int], dict[date, Decimal]] = {k: {} for k in wanted}
    if not wanted:
        return out
    first, last = min(wanted), max(wanted)
    rows = CasualLeaveRequest.objects.filter(
        employee_id=employee_id,
        date__gte=date(first[0], first[1], 1),
        date__lt=date(last[0] + (last[1] == 12), last[1] % 12 + 1, 1),
        status=CasualLeaveRequest.STATUS_APPROVED,
    ).values_list("date", "portion")
    for day, portion in rows:
        days = out.get((day.year, day.month))
        if days is None:
            continue
        part = ONE if portion == CasualLeaveRequest.PORTION_FULL else HALF
        days[day] = min(ONE, days.get(day, ZERO) + part)
    return out


def _blank(applicable: bool, used_days: Decimal, note: str, dates: list) -> dict:
    return {
        "applicable": applicable,
        "used": used_days > 0,
        "daysUsed": _num(used_days),
        "paidDays": None,
        "unpaidDays": None,
        "amountPaid": None,
        "dailyRate": None,
        "workedDays": None,
        "workedPay": None,
        "holidayDays": None,
        "holidayPay": None,
        "earnedPay": None,
        "paidDaysTotal": None,
        "companyDays": None,
        "lopDays": None,
        "lopDeduction": None,
        "monthlySalary": None,
        "fromStoredSlip": False,
        "dates": dates,
        "note": note,
    }


def slip_casual_leave(slip, bd: dict | None, kind: str, cl_days: dict[date, Decimal]) -> dict:
    """The `casualLeave` block of one slip (see the module's docstring). `cl_days`: cl_days_by_month() of its month."""
    period = f"{MONTH_NAMES[slip.month - 1]} {slip.year}" if 1 <= slip.month <= 12 else str(slip.year)
    if kind != SLIP_KIND_STAFF:
        return _blank(False, ZERO, NOTE_NOT_STAFF, [])
    used_days = sum(cl_days.values(), ZERO)
    s = (bd or {}).get("summary") or {}
    e = (bd or {}).get("earnings") or {}
    days = (bd or {}).get("days")
    known = (
        isinstance(days, list)
        and "effectivePaidDays" in s
        and e.get("monthlySalary") is not None
        and e.get("dailyRate") is not None
    )
    if not known:
        dates = [
            {"date": d.isoformat(), "portion": "full" if v >= ONE else "half", "days": _num(v), "paidDays": None}
            for d, v in sorted(cl_days.items())
        ]
        note = (
            f"No Casual Leave in {period}."
            if not used_days
            else f"{plural(used_days, 'day')} of Casual Leave in {period}. {NOTE_OLD_SLIP}"
        )
        return _blank(True, used_days, note, dates)

    stored = {}
    for d in days:
        if isinstance(d, dict):
            day = parse_iso_date(d.get("date"))
            if day is not None:
                stored[day] = d
    dates, cl_paid = [], ZERO
    for day, portion in sorted(cl_days.items()):
        row = stored.get(day)
        paid = ZERO
        if row is not None and row.get("status") in ("present", "half_shift"):
            paid = min(dec(row.get("shiftsCompleted")), portion)
        cl_paid += paid
        dates.append(
            {"date": day.isoformat(), "portion": "full" if portion >= ONE else "half", "days": _num(portion), "paidDays": _num(paid)}
        )  # fmt: skip
    paid_total = dec(s.get("effectivePaidDays"))
    holidays = dec(s.get("holidayDays") or 0) + dec(s.get("paidLeaveDays") or 0)
    cl_paid = min(cl_paid, max(ZERO, paid_total - holidays))
    unpaid = max(ZERO, used_days - cl_paid)
    company = dec(s.get("totalWorkingDays", slip.working_days))
    monthly = dec(e.get("monthlySalary"))
    rate = dec(e.get("dailyRate"))
    earned = dec(slip.gross_salary)
    out = _blank(True, used_days, "", dates)
    out.update(
        paidDays=_num(cl_paid),
        unpaidDays=_num(unpaid),
        dailyRate=money(rate),
        workedDays=_num(paid_total - holidays - cl_paid),
        holidayDays=_num(holidays),
        earnedPay=money(earned),
        paidDaysTotal=_num(paid_total),
        companyDays=_num(company),
        lopDays=_num(max(ZERO, company - paid_total)),
        monthlySalary=money(monthly),
        fromStoredSlip=True,
    )
    # the stored earned salary IS the monthly salary / the days it is divided by x the paid days (to the paisa): when a
    # slip's figures do not say that, nothing is split out of it
    if company <= 0 or abs(_d2(monthly / company * paid_total) - earned) > CENT:
        out["note"] = NOTE_MISMATCH
        return out
    amount_paid = _d2(cl_paid * rate)
    holiday_pay = _d2(holidays * rate)
    out.update(
        amountPaid=money(amount_paid),
        holidayPay=money(holiday_pay),
        # what is left of the earned salary: the days worked (absorbs the paise of the rounded daily rate)
        workedPay=money(earned - amount_paid - holiday_pay),
        lopDeduction=money(max(ZERO, monthly - earned)),
    )
    if not used_days:
        out["note"] = f"No Casual Leave in {period}."
        return out
    note = (
        f"{plural(cl_paid, 'day')} of Casual Leave paid in {period} at {inr(rate)} a day = {inr(amount_paid)}. "
        f"It is part of your salary earned for {plural(paid_total, 'paid day')}, not an extra amount."
    )
    if unpaid:
        note += (
            f" {plural(unpaid, 'day')} of Casual Leave {'is' if unpaid <= 1 else 'are'} not paid on this slip (approved "
            "after the slip was made, or not a working day)."
        )
    out["note"] = note
    return out


SHORT_KEYS = ("applicable", "used", "daysUsed", "paidDays", "amountPaid", "fromStoredSlip")


def slips_casual_leave_short(slips) -> dict[int, dict]:
    """{slip id: the short `casualLeave` of a slip list row} for one employee's slips, in ONE query (none without a staff
    slip)."""
    from .mobile_pay import kind_of_slip
    from .payroll_insights import breakdown_of

    out: dict[int, dict] = {}
    staff = []
    for slip in slips:
        bd = breakdown_of(slip)
        kind = kind_of_slip(slip, bd)
        if kind == SLIP_KIND_STAFF and 1 <= slip.month <= 12:
            staff.append((slip, bd, kind))
        else:
            block = slip_casual_leave(slip, bd, kind, {})
            out[slip.id] = {k: block[k] for k in SHORT_KEYS}
    if staff:
        by_month = cl_days_by_month(staff[0][0].employee_id, {(s.year, s.month) for s, _bd, _k in staff})
        for slip, bd, kind in staff:
            block = slip_casual_leave(slip, bd, kind, by_month.get((slip.year, slip.month), {}))
            out[slip.id] = {k: block[k] for k in SHORT_KEYS}
    return out


def slip_casual_leave_for(slip, bd: dict | None, kind: str) -> dict:
    """The breakdown's `casualLeave` (one query for a staff slip)."""
    if kind != SLIP_KIND_STAFF or not 1 <= slip.month <= 12:
        return slip_casual_leave(slip, bd, kind, {})
    days = cl_days_by_month(slip.employee_id, [(slip.year, slip.month)]).get((slip.year, slip.month), {})
    return slip_casual_leave(slip, bd, kind, days)
