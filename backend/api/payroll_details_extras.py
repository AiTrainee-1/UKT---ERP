"""Read-only blocks of the STAFF payroll details page (owner 2026-12-02, /hr/payroll/details/<id>).

`casual_leave_block`: whether the employee may take Casual Leave (the Settings -> Casual Leave policy's service rule, judged
the way the Casual Leave board judges the month) and the Casual Leave held in the payroll's month (approved and waiting),
with the dates.

`loans_block`: the employee's Salary Advance and Term Loan that matter to the payroll's month, one card each: what was
taken, what falls due in the month and whether THIS payroll deducted it (the repayments its stored breakdown recorded).
`emergency_loan_card`: the same card for the employee's Emergency Term Loan(s) (2026-12-05), its own deduction line.

`overtime_block`: the month's overtime days, their values, claims and approvals, and the overtime the payroll paid.

Nothing here writes or recomputes anything: the payroll's own money figures stay exactly as generated.
"""

from __future__ import annotations

import calendar
from datetime import date, datetime
from decimal import Decimal

from . import cl_balance
from .clock import ist_today
from django.db.models import Q as models_q

from .models import Advance, AdvanceRepayment

TYPE_LABELS = {Advance.ADVANCE_TYPE_GENERAL: "Salary Advance", Advance.ADVANCE_TYPE_TERM: "Term Loan"}
TYPE_KEYS = {Advance.ADVANCE_TYPE_GENERAL: "salaryAdvance", Advance.ADVANCE_TYPE_TERM: "termLoan"}
METHOD_LABELS = dict(AdvanceRepayment.PAYMENT_METHODS)
MONTH_SHORT = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

# Where a card's month stands: everything due from the salary was deducted by this payroll / part of it / none of it / nothing
# was due from the salary this month (a running loan between instalments) / the month's instalment was paid another way.
STATE_DEDUCTED = "deducted"
STATE_PARTLY = "partly"
STATE_NOT_DEDUCTED = "not_deducted"
STATE_NOTHING_DUE = "nothing_due"
STATE_PAID_OTHERWISE = "paid_otherwise"


def _money(value) -> float:
    return float(Decimal(str(value or 0)).quantize(Decimal("0.01")))


def _day_of(moment) -> date | None:
    if moment is None:
        return None
    if isinstance(moment, datetime):
        from django.utils import timezone

        return timezone.localtime(moment).date() if timezone.is_aware(moment) else moment.date()
    return moment


def _month_text(month: int | None, year: int | None) -> str | None:
    return f"{MONTH_SHORT[month - 1]} {year}" if month and year and 1 <= month <= 12 else None


# ── Casual Leave ──────────────────────────────────────────────────────────────────────────────────────────────────────


def _cl_cut_over() -> date:
    """cl_balance.since() without creating the settings row (the details page writes nothing, even with no row saved)."""
    from .models import PayrollSettings
    from .models.payroll import CL_BALANCE_DEFAULT_SINCE

    value = PayrollSettings.objects.filter(pk=1).values_list("cl_balance_since", flat=True).first()
    if isinstance(value, str):
        value = date.fromisoformat(value[:10])
    return value or CL_BALANCE_DEFAULT_SINCE


def casual_leave_block(emp, year: int, month: int, today: date | None = None) -> dict:
    """Casual Leave for the payroll's month: eligibility (staff, join date, the policy's service, judged on the same day the
    Casual Leave board judges that month: today in the running month, the last day of a past month), the balance left in the
    month, and every Casual Leave day held in it (approved and waiting), each with its date and part of the day."""
    from .casual_leave_views import board_reference_date, service_progress

    today = today or ist_today()
    pol = cl_balance.policy()
    first, last = date(year, month, 1), date(year, month, calendar.monthrange(year, month)[1])
    on = board_reference_date(year, month, today)
    staff = (emp.employment_type or "") == "staff"
    joined = cl_balance.parse_join_date(emp.join_date)
    eligible_on = cl_balance.eligible_from(joined, pol) if joined else None

    if not staff:
        eligible, code, reason = False, "not_staff", "Casual Leave is only for staff employees"
    elif joined is None:
        eligible, code, reason = False, "no_join_date", "Join date not set on the profile"
    elif on < eligible_on:
        eligible, code = False, "under_service"
        reason = f"Eligible from {eligible_on.day} {MONTH_SHORT[eligible_on.month - 1]} {eligible_on.year} ({service_progress(joined, on, pol)})"
    else:
        eligible, code, reason = True, None, None

    held = cl_balance.parts([emp.pk], first, last)[emp.pk]
    used = sum((p.days for p in held if p.status == "approved"), Decimal("0"))
    pending = sum((p.days for p in held if p.status != "approved"), Decimal("0"))

    remaining = None
    if eligible:
        ledger = cl_balance.ledger(emp, year, cut_over=_cl_cut_over(), pol=pol)
        if ledger.start is not None:
            remaining = cl_balance.number(ledger.available(month))

    return {
        "eligible": eligible,
        "reasonCode": code,
        "reason": reason,
        "eligibleFrom": eligible_on.isoformat() if eligible_on and staff else None,
        "policy": f"{pol.allocation_text()}, after {pol.service_text()}",
        # what may still be asked for with a date in this month (None when not eligible or no balance is kept that year)
        "remaining": remaining,
        "usedDays": cl_balance.number(used),
        "pendingDays": cl_balance.number(pending),
        "days": [
            {
                "date": p.date.isoformat(),
                "portion": p.portion,
                "portionLabel": cl_balance.PORTION_LABEL[p.portion],
                "days": cl_balance.number(p.days),
                "status": "approved" if p.status == "approved" else "pending",
                # a Casual Leave on a new-rule birthday is a paid birthday leave (uses no balance)
                "birthday": p.birthday,
            }
            for p in sorted(held, key=lambda p: (p.date, p.request_id))
        ],
    }


# ── Salary Advance and Term Loan ──────────────────────────────────────────────────────────────────────────────────────


def _deducted_by_payroll(bd: dict | None) -> dict[int, Decimal]:
    """{repayment id: amount} this payroll deducted, as its stored breakdown recorded them."""
    out: dict[int, Decimal] = {}
    for line in ((bd or {}).get("deductions") or {}).get("advanceDetails") or []:
        if not isinstance(line, dict):
            continue
        try:
            out[int(line["repaymentId"])] = Decimal(str(line.get("amount") or 0))
        except (KeyError, TypeError, ValueError, ArithmeticError):
            continue
    return out


def _state(due_salary: Decimal, deducted: Decimal, paid_otherwise: Decimal) -> str:
    if deducted > 0:
        return STATE_DEDUCTED if deducted >= due_salary else STATE_PARTLY
    if due_salary > 0:
        return STATE_NOT_DEDUCTED
    return STATE_PAID_OTHERWISE if paid_otherwise > 0 else STATE_NOTHING_DUE


def loans_block(emp, year: int, month: int, bd: dict | None) -> dict:
    """{"salaryAdvance": card | None, "termLoan": card | None}. An advance matters to the month when this payroll deducted
    one of its repayments, when one of its repayments falls in the month (approved or repaid advances), or when it is still
    being repaid and was taken by the month's last day. A type with no such advance has no card (None)."""
    last = date(year, month, calendar.monthrange(year, month)[1])
    deducted = _deducted_by_payroll(bd)

    # {repayment id: advance id} of what this payroll deducted (a repayment deleted since is left out: its type is unknown)
    owner_of = dict(
        AdvanceRepayment.objects.filter(pk__in=list(deducted), advance__employee=emp).values_list("id", "advance_id")
    )
    in_payroll_advances = set(owner_of.values())
    month_repayments = list(
        AdvanceRepayment.objects.select_related("advance")
        .filter(advance__employee=emp, month=month, year=year)
        .order_by("id")
    )
    advance_ids = in_payroll_advances | {
        r.advance_id
        for r in month_repayments
        if r.advance.status in (Advance.STATUS_APPROVED, Advance.STATUS_CLOSED) or r.id in deducted
    }
    for adv in Advance.objects.filter(employee=emp, status=Advance.STATUS_APPROVED):
        taken = _day_of(adv.disbursed_at) or _day_of(adv.approved_at) or _day_of(adv.created_at)
        if Decimal(str(adv.total_repaid or 0)) < Decimal(str(adv.amount or 0)) and (taken is None or taken <= last):
            advance_ids.add(adv.id)
    if not advance_ids:
        return {"salaryAdvance": None, "termLoan": None}

    advances = list(Advance.objects.filter(pk__in=advance_ids).order_by("id"))
    by_advance: dict[int, list[AdvanceRepayment]] = {}
    for r in month_repayments:
        by_advance.setdefault(r.advance_id, []).append(r)
    # the next instalment after this month, for a running loan with nothing due in it
    upcoming: dict[int, tuple[int, int]] = {}
    for adv_id, m, y in (
        AdvanceRepayment.objects.filter(advance_id__in=advance_ids, is_processed=False)
        .exclude(month=month, year=year)
        .values_list("advance_id", "month", "year")
    ):
        if (y, m) > (year, month) and (adv_id not in upcoming or (y, m) < upcoming[adv_id]):
            upcoming[adv_id] = (y, m)

    cards: dict[str, dict] = {}
    for adv in advances:
        kind = adv.advance_type if adv.advance_type in TYPE_KEYS else Advance.ADVANCE_TYPE_GENERAL
        reps = by_advance.get(adv.id, [])
        mine = {rep_id: amount for rep_id, amount in deducted.items() if owner_of.get(rep_id) == adv.id}
        due_salary = sum(
            (r.amount for r in reps if r.payment_method == AdvanceRepayment.PAYMENT_PAYROLL or r.id in mine),
            Decimal("0"),
        )
        paid_otherwise = sum(
            (r.amount for r in reps if r.payment_method != AdvanceRepayment.PAYMENT_PAYROLL and r.id not in mine),
            Decimal("0"),
        )
        # a repayment this payroll deducted that is not dated in the month (should not happen) still counts as deducted
        due_salary = max(due_salary, sum(mine.values(), Decimal("0")))
        taken_off = sum(mine.values(), Decimal("0"))
        nxt = upcoming.get(adv.id)
        taken = _day_of(adv.disbursed_at) or _day_of(adv.approved_at) or _day_of(adv.created_at)
        other = [r for r in reps if r.id not in mine and r.payment_method != AdvanceRepayment.PAYMENT_PAYROLL]
        item = {
            "id": adv.id,
            "amount": _money(adv.amount),
            "takenOn": taken.isoformat() if taken else None,
            "status": adv.status,
            "emi": _money(adv.emi_amount) if kind == Advance.ADVANCE_TYPE_TERM and adv.emi_amount else None,
            "months": adv.repayment_months if kind == Advance.ADVANCE_TYPE_TERM else None,
            "startsIn": _month_text(adv.repayment_start_month, adv.repayment_start_year),
            "totalRepaid": _money(adv.total_repaid),
            "outstanding": _money(max(Decimal("0"), Decimal(str(adv.amount or 0)) - Decimal(str(adv.total_repaid or 0)))),
            "monthDue": _money(due_salary + paid_otherwise),
            "deducted": _money(taken_off),
            "paidOtherwise": _money(paid_otherwise),
            # how an instalment of the month paid outside the salary was paid ("Hand Cash", "GPay")
            "otherMethod": METHOD_LABELS.get(other[0].payment_method, other[0].payment_method) if other else None,
            "nextDue": _month_text(nxt[1], nxt[0]) if nxt else None,
            "state": _state(due_salary, taken_off, paid_otherwise),
        }
        key = TYPE_KEYS[kind]
        card = cards.setdefault(
            key,
            {
                "type": kind,
                "label": TYPE_LABELS[kind],
                "amount": 0.0,
                "monthDue": 0.0,
                "deducted": 0.0,
                "paidOtherwise": 0.0,
                "outstanding": 0.0,
                "advances": [],
                "_due_salary": Decimal("0"),
            },
        )
        card["advances"].append(item)
        card["_due_salary"] += due_salary
        for field in ("amount", "monthDue", "deducted", "paidOtherwise", "outstanding"):
            card[field] = round(card[field] + item[field], 2)

    for card in cards.values():
        due_salary = card.pop("_due_salary")
        card["state"] = _state(due_salary, Decimal(str(card["deducted"])), Decimal(str(card["paidOtherwise"])))
    return {"salaryAdvance": cards.get("salaryAdvance"), "termLoan": cards.get("termLoan")}


# ── Emergency Term Loan (owner 2026-12-05, api/emergency_loan/) ─────────────────────────────────────────────────────────


def emergency_loan_card(emp, year: int, month: int, bd: dict | None) -> dict | None:
    """The payroll month's Emergency Term Loan card, in the shape of a loans_block card (type "emergency"; each item also
    has loanNumber / tenureMonths / repaidEmis / remainingEmis), or None when no Emergency Term Loan matters to the month:
    one this payroll deducted, one with an EMI or a payment in the month, or one still being repaid that was issued by the
    month's last day."""
    from .emergency_loan import service as emergency
    from .models import EmergencyLoan, EmergencyLoanRepayment

    last = date(year, month, calendar.monthrange(year, month)[1])
    _, lines = emergency.breakdown_lines(bd)
    deducted: dict[int, Decimal] = {}
    for line in lines:
        try:
            deducted[int(line["repaymentId"])] = Decimal(str(line.get("amount") or 0))
        except (KeyError, TypeError, ValueError, ArithmeticError):
            continue
    loans = list(
        EmergencyLoan.objects.filter(employee=emp)
        .filter(
            models_q(repayments__id__in=list(deducted))
            | models_q(repayments__month=month, repayments__year=year)
            | models_q(status=EmergencyLoan.STATUS_APPROVED, issued_on__lte=last)
        )
        .exclude(status__in=(EmergencyLoan.STATUS_PENDING, EmergencyLoan.STATUS_REJECTED))
        .distinct()
        .prefetch_related("repayments")
        .order_by("id")
    )
    if not loans:
        return None
    card = {
        "type": "emergency",
        "label": "Emergency Term Loan",
        "amount": 0.0,
        "monthDue": 0.0,
        "deducted": 0.0,
        "paidOtherwise": 0.0,
        "outstanding": 0.0,
        "advances": [],
    }
    due_total = Decimal("0")
    for loan in loans:
        rows = list(loan.repayments.all())
        reps = [r for r in rows if r.month == month and r.year == year]
        mine = {r.id: deducted[r.id] for r in rows if r.id in deducted}
        payroll = EmergencyLoanRepayment.METHOD_PAYROLL
        due_salary = sum((r.amount for r in reps if r.payment_method == payroll or r.id in mine), Decimal("0"))
        paid_otherwise = sum((r.amount for r in reps if r.payment_method != payroll and r.id not in mine), Decimal("0"))
        taken_off = sum(mine.values(), Decimal("0"))
        due_salary = max(due_salary, taken_off)
        other = [r for r in reps if r.payment_method != payroll and r.id not in mine]
        upcoming = sorted(
            (r.year, r.month) for r in rows if not r.is_processed and (r.year, r.month) > (year, month)
        )
        fig = emergency.figures(loan, rows)
        item = {
            "id": loan.id,
            "loanNumber": loan.loan_number,
            "amount": _money(loan.amount),
            "takenOn": loan.issued_on.isoformat() if loan.issued_on else None,
            "status": loan.status,
            "emi": _money(loan.emi_amount),
            "months": loan.tenure_months,
            "tenureMonths": loan.tenure_months,
            "repaidEmis": fig.repaid_emis,
            "remainingEmis": fig.remaining_emis,
            "startsIn": _month_text(loan.repayment_start_month, loan.repayment_start_year),
            "totalRepaid": _money(loan.total_repaid),
            "outstanding": _money(loan.outstanding),
            "monthDue": _money(due_salary + paid_otherwise),
            "deducted": _money(taken_off),
            "paidOtherwise": _money(paid_otherwise),
            "otherMethod": dict(EmergencyLoanRepayment.METHODS).get(other[0].payment_method) if other else None,
            "nextDue": _month_text(upcoming[0][1], upcoming[0][0]) if upcoming else None,
            "state": _state(due_salary, taken_off, paid_otherwise),
        }
        card["advances"].append(item)
        due_total += due_salary
        for field in ("amount", "monthDue", "deducted", "paidOtherwise", "outstanding"):
            card[field] = round(card[field] + item[field], 2)
    card["state"] = _state(due_total, Decimal(str(card["deducted"])), Decimal(str(card["paidOtherwise"])))
    return card


# ── Overtime of the month (owner 2026-12-02: the Pay & deductions section's Overtime card) ───────────────────────────


def _duration_text(minutes: int) -> str:
    minutes = max(0, int(minutes or 0))
    hours, rest = divmod(minutes, 60)
    if hours and rest:
        return f"{hours} h {rest} min"
    return f"{hours} h" if hours else f"{rest} min"


def _shift_number(value) -> float:
    return float(Decimal(str(value or 0)).quantize(Decimal("0.01")))


def _expiry_rules():
    """The claim-deadline rules WITHOUT creating the settings row (the details page writes nothing)."""
    from .comp_window import DEFAULT_RULES, ExpiryRules
    from .models import CompensationConfig

    cfg = CompensationConfig.objects.filter(pk=1).first()
    return ExpiryRules.from_config(cfg) if cfg is not None else DEFAULT_RULES


def _claim_compact(c: dict) -> dict:
    """The few keys of compensation_claims.claim_json the payroll page shows for a claim."""
    approval = c.get("approval") or {}
    return {
        "id": c.get("id"),
        "kind": c.get("kind"),
        "kindLabel": c.get("kindLabel"),
        "otDate": c.get("otDate") or c.get("workDate"),
        "what": c.get("what"),
        "minutes": c.get("minutes"),
        "shifts": c.get("shifts"),
        "useDate": c.get("useDate"),
        "status": c.get("status"),
        "statusLabel": c.get("statusLabel"),
        "stage": c.get("stage"),
        "raisedByRole": c.get("raisedByRole"),
        "requestedBy": c.get("requestedBy"),
        "createdAt": c.get("createdAt"),
        "reviewedBy": c.get("reviewedBy"),
        "reviewedAt": c.get("reviewedAt"),
        "reviewComment": c.get("reviewComment"),
        "steps": [
            {
                "label": s.get("label") or s.get("name") or ", ".join(s.get("roles") or []),
                "state": s.get("state"),
                "by": s.get("by"),
                "at": s.get("at"),
                "comment": s.get("comment"),
            }
            for s in (approval.get("steps") or [])
            if isinstance(s, dict)
        ],
    }


def overtime_block(emp, year: int, month: int, ot_amount, today: date | None = None) -> dict:
    """The month's overtime of a staff employee, read as it stands now: every detected OT day (Type 1 late-in allowance,
    Type 2 shift compensation, an older record) with its value, HR's decision and its claim (status, approvals); the
    totals; the claims of the month's OT days with their approval steps; and what the payroll paid as overtime. Worked
    Sundays / holidays are not overtime (off_day rows: OvertimeRecord.objects leaves them out)."""
    from . import comp_window
    from .compensation_claims import claim_queryset, claims_json, latest_claims_for_records, ot_credit
    from .models import HolidayWorkClaim, OvertimeRecord

    today = today or ist_today()
    first, last = date(year, month, 1), date(year, month, calendar.monthrange(year, month)[1])
    records = list(
        OvertimeRecord.objects.select_related("employee").filter(employee=emp, date__range=(first, last)).order_by("date")
    )
    latest = latest_claims_for_records([r.id for r in records])
    claims = list(
        claim_queryset()
        .filter(employee=emp, kind__in=HolidayWorkClaim.OT_KINDS, work_date__range=(first, last))
        .order_by("-created_at", "-id")
    )
    compact = {c["id"]: _claim_compact(c) for c in claims_json(claims, for_role="hr")}
    rules = _expiry_rules()

    rows = []
    totals = {"minutes": 0, "allowanceMinutes": 0, "shifts": Decimal("0"), "type1": 0, "type2": 0}
    counts = {"pending": 0, "approved": 0, "rejected": 0, "unclaimed": 0, "expired": 0, "decided": 0, "none": 0}
    for r in records:
        totals["minutes"] += int(r.ot_minutes or 0)
        claim = latest.get(r.id)
        if r.ot_type == OvertimeRecord.OT_TYPE_ALLOWANCE:
            kind, window_kind = "type1", comp_window.KIND_OT_ALLOWANCE
            minutes = int(r.allowance_minutes or 0)
            value_text = f"{minutes} min late-in allowance" if minutes else "No allowance"
            has_value = minutes > 0
            totals["type1"] += 1
            totals["allowanceMinutes"] += minutes
            shifts = None
        else:
            kind = "type2" if r.ot_type == OvertimeRecord.OT_TYPE_SHIFT else "legacy"
            window_kind = comp_window.KIND_OT_SHIFT
            credit = Decimal(r.shifts) if r.shifts is not None else ot_credit(r)
            shifts = _shift_number(credit)
            value_text = f"{shifts:.2f} shift" if credit > 0 else "Below a quarter shift"
            has_value = credit > 0
            minutes = None
            totals["type2"] += 1
            totals["shifts"] += credit
        decision = None
        if r.status == OvertimeRecord.STATUS_ANNOUNCED:
            decision = (
                "Paid in salary"
                if r.compensation_type == OvertimeRecord.TYPE_PAY
                else "Given as relaxation"
                if r.compensation_type == OvertimeRecord.TYPE_RELAXATION
                else "Decided by HR"
            )
        elif r.status == OvertimeRecord.STATUS_REJECTED:
            decision = "Rejected by HR"
        claim_by = rules.expires_on(r.date, window_kind)
        if claim is not None and claim.status in (HolidayWorkClaim.STATUS_PENDING, HolidayWorkClaim.STATUS_APPROVED):
            state = claim.status
        elif decision:
            state = "decided"
        elif not has_value:
            state = "none"
        elif claim_by is not None and today > claim_by:
            state = "expired"
        elif claim is not None:  # rejected, may be claimed again
            state = "rejected"
        else:
            state = "unclaimed"
        counts[state] += 1
        end = r.shift_end_time
        rows.append(
            {
                "id": r.id,
                "date": r.date.isoformat(),
                "otMinutes": int(r.ot_minutes or 0),
                "otText": _duration_text(r.ot_minutes),
                "shiftEnd": end.strftime("%H:%M") if end else None,
                "lastPunch": r.last_punch_out.strftime("%H:%M") if r.last_punch_out else None,
                "lastPunchNextDay": bool(end and end.hour * 60 + end.minute + int(r.ot_minutes or 0) >= 24 * 60),
                "type": kind,
                "allowanceMinutes": minutes,
                "shifts": shifts,
                "valueText": value_text,
                "decision": decision,
                "state": state,
                "claimBy": claim_by.isoformat() if claim_by else None,
                "claim": compact.get(claim.id) if claim is not None else None,
            }
        )

    return {
        "days": len(records),
        "totalMinutes": totals["minutes"],
        "totalText": _duration_text(totals["minutes"]),
        "type1": {"days": totals["type1"], "allowanceMinutes": totals["allowanceMinutes"]},
        "type2": {"days": totals["type2"], "shifts": _shift_number(totals["shifts"])},
        "claimed": counts["pending"] + counts["approved"],
        "pending": counts["pending"],
        "approved": counts["approved"],
        "rejected": counts["rejected"],
        "unclaimed": counts["unclaimed"],
        "expired": counts["expired"],
        "decidedByHr": counts["decided"],
        # what this payroll paid as overtime (Type 2 days HR assigned as Pay)
        "paidInSalary": _money(ot_amount),
        "records": rows,
        "claims": [compact[c.id] for c in claims if c.id in compact],
    }
