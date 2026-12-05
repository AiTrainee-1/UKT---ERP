"""The full & final settlement: Prepare (auto-filled from the existing modules WITHOUT writing payroll), HR's edits, the
approval chain, payment, the F&F bank file. Salary figures are only ever shown to accounts that pass
hr_automation.variables.salary_visible (views answer 403 salary_hidden otherwise); no amount goes into an activity line.

Prepare works out, each item with its basis in plain words:
    earned salary     the Missed Payroll engine's preview (missed_payroll/engine.compute_staff: the regular staff payroll
                      worked out in a transaction that is always rolled back) for the last working day's month and the
                      month before, when the regular payroll has no row for them; its PF / ESI / TDS come with it (OT and
                      Excess are inside the payroll's gross already)
    leave encashment  Casual Leave balance (cl_balance) x the daily rate, when Settings switches it on
    compensation      the compensation balance (compensation_claims.balance_figures, in shifts) x the daily rate, when on
    bonus             Bonus rows calculated / approved and not paid
    gratuity          service >= Settings' minimum years: 15 / 26 x the last (Basic + DA) x the years (a part year over six
                      months counts as a year unless Settings says completed years only)
    advance / loan    every approved Advance with an outstanding balance, as a SUGGESTED deduction (not counted until HR
                      confirms it), suggested within half of the earnings (Code on Wages s.18: the deductions limit)
    notice recovery   short notice x the daily rate, only when neither waived nor early-released
Every amount is rounded to the paisa; HR edits / adds / removes items with a note while the settlement is a draft.

Statuses: draft -> hr_prepared -> each enabled step of Settings' chain (accounts_verified, auditor_reviewed,
management_approved) -> paid -> closed. A rejected step sends it back to draft. A step with an external email is reviewed
on a secure link (portal purpose settlement_review); HR accounts with the approval right settlement_approve may decide any
step too.
"""

from __future__ import annotations

import logging
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from types import SimpleNamespace

from django.db import transaction
from django.utils import timezone

from ..hr_automation import activity
from ..hr_automation.errors import HrAutomationError
from . import constants as C
from . import records

logger = logging.getLogger(__name__)

ZERO = Decimal("0")
CENT = Decimal("0.01")
MONTHS = (
    "",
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
)


def d2(value) -> Decimal:
    return Decimal(str(value or 0)).quantize(CENT, rounding=ROUND_HALF_UP)


def now():
    return timezone.now()


# ─────────────────────────── the chain ───────────────────────────


def chain() -> list[dict]:
    """Settings' enabled chain steps, in order."""
    out = []
    for step in records.settings_row().settlement_chain or C.default_settlement_chain():
        key = step.get("key")
        if key in C.STEP_STATUS and step.get("enabled", True):
            out.append({**step, "label": step.get("label") or C.STEP_LABEL[key]})
    return out


def pipeline() -> list[str]:
    return ["draft", "hr_prepared", *[C.STEP_STATUS[s["key"]] for s in chain()], "paid", "closed"]


def next_step(s) -> dict | None:
    """The chain step waiting now (None while a draft, once approved, paid or closed)."""
    if s is None or s.status in ("draft", "paid", "closed"):
        return None
    steps = chain()
    done = pipeline()
    try:
        position = done.index(s.status)
    except ValueError:
        position = 1
    for step in steps:
        if done.index(C.STEP_STATUS[step["key"]]) > position:
            return step
    return None


def approved(s) -> bool:
    """Every enabled chain step is done (ready to pay)."""
    return s is not None and s.status not in ("draft",) and next_step(s) is None


# ─────────────────────────── preparing ───────────────────────────


def _months_to_check(end: date) -> list[tuple[int, int]]:
    prev = end.replace(day=1) - timedelta(days=1)
    return [(prev.month, prev.year), (end.month, end.year)]


def _staff_preview(emp, month: int, year: int) -> dict:
    """The Missed Payroll engine's dry run (always rolled back); raises engine.Refused with the reason."""
    from ..missed_payroll import engine

    return engine.compute_staff(emp, month, year)


def daily_rate(emp, end: date) -> Decimal | None:
    from ..payroll_views import staff_daily_rate

    try:
        return staff_daily_rate(emp, end.month, end.year)
    except Exception:
        logger.exception("Daily rate of employee %s could not be worked out", emp.pk)
        return None


def service_years(join: date | None, end: date, rounding: str) -> tuple[int, int, int]:
    """(years counted, completed years, months beyond them)."""
    if not join or end <= join:
        return 0, 0, 0
    months = (end.year - join.year) * 12 + (end.month - join.month) - (1 if end.day < join.day else 0)
    years, rest = divmod(max(0, months), 12)
    counted = years + (1 if rounding == "six_months" and rest > 6 else 0)
    return counted, years, rest


def _join_date(emp) -> date | None:
    from ..cl_balance import parse_join_date

    try:
        return parse_join_date(emp.join_date)
    except Exception:
        return None


def auto_items(r) -> list[dict]:
    """The items Prepare works out: [{kind, code, label, amount, basis, confirmed}] (amounts as Decimals)."""
    from ..models import Advance, Bonus

    emp = r.employee
    end = records.effective_lwd(r)
    s = records.settings_row()
    items: list[dict] = []

    def add(code, amount, basis, *, label=None, kind=None, confirmed=True):
        k = kind or C.ITEM_CODES[code][0]
        items.append(
            {
                "kind": k,
                "code": code,
                "label": label or C.ITEM_CODES[code][1],
                "amount": d2(amount),
                "basis": basis,
                "confirmed": confirmed,
            }
        )

    # earned salary of the last month(s): the regular staff payroll, worked out and rolled back
    from ..missed_payroll import engine

    for month, year in _months_to_check(end):
        name = f"{MONTHS[month]} {year}"
        existing = engine.staff_row(emp.pk, month, year)
        if existing is not None:
            continue  # the regular payroll already has (or paid) this month
        try:
            figures = _staff_preview(emp, month, year)
        except engine.Refused as exc:
            add(
                "current_month" if (month, year) == (end.month, end.year) else "earned_salary",
                0,
                f"{name}: the payroll could not be worked out ({exc}). Enter it by hand.",
            )
            continue
        slip = figures.get("slip") or {}
        gross = d2(figures.get("gross"))
        code = "current_month" if (month, year) == (end.month, end.year) else "earned_salary"
        add(
            code,
            gross,
            f"{name}: the staff payroll worked out up to the last working day {end.isoformat()} (the "
            "regular payroll's attendance, OT and Excess; nothing was saved).",
            label=f"Earned salary, {name}",
        )
        for code_, field, label in (
            ("pf", "pf_deduction", "PF"),
            ("esi", "esi_deduction", "ESI"),
            ("tds", "tds_deduction", "TDS"),
        ):
            amount = d2(slip.get(field))
            if amount > 0:
                add(
                    code_, amount, f"{label} on the {name} salary, as the payroll deducts it.", label=f"{label}, {name}"
                )
        other = d2(slip.get("other_deductions"))
        if other > 0:
            add(
                "other",
                other,
                f"Other payroll deductions of {name} (late / permission pricing as the payroll works it out).",
                label=f"Other payroll deductions, {name}",
                kind="deduction",
            )

    rate = daily_rate(emp, end)
    rate_text = f"daily rate {rate} (monthly salary / the company month's days)" if rate else ""
    if s.leave_encashment_enabled:
        from .. import cl_balance

        try:
            remaining = Decimal(str(cl_balance.balance(emp, end.year)["remaining"]))
        except Exception:
            remaining = ZERO
        if remaining > 0 and rate:
            add("leave_encashment", remaining * rate, f"{remaining} Casual Leave day(s) left x {rate_text}.")
    if s.comp_encashment_enabled:
        from ..compensation_claims import balance_figures

        shifts = Decimal(str((balance_figures([emp.pk]).get(emp.pk) or {}).get("available") or 0))
        if shifts > 0 and rate:
            add(
                "leave_encashment",
                shifts * rate,
                f"{shifts} compensation day(s) available x {rate_text}.",
                label="Compensation balance encashment",
            )
    for bonus in Bonus.objects.filter(employee=emp, status__in=["calculated", "approved"]):
        add(
            "bonus",
            bonus.bonus_amount,
            f"Bonus {bonus.financial_year} ({bonus.status}), not paid yet.",
            label=f"Bonus {bonus.financial_year}",
        )

    counted, years, rest = service_years(_join_date(emp), end, s.gratuity_rounding)
    if years >= int(s.gratuity_min_years or 0) and counted > 0:
        base = d2((emp.salary_basic or 0)) + d2(emp.salary_da or 0)
        if base > 0:
            add(
                "gratuity",
                base * Decimal(15) / Decimal(26) * counted,
                f"15 / 26 x last Basic + DA ({base}) x {counted} year(s) of service ({years} years {rest} months"
                + ("; a part year over six months counts" if s.gratuity_rounding == "six_months" else "")
                + ").",
            )
        else:
            add(
                "gratuity",
                0,
                f"{years} years {rest} months of service: eligible, but Basic + DA are not set on the "
                "employee. Enter the gratuity by hand.",
            )

    shortness = records.short_by(r)
    if shortness and not r.notice_waiver and not r.early_release and rate:
        add(
            "notice_recovery",
            rate * shortness,
            f"Notice short by {shortness} day(s) x {rate_text} (neither waived nor early-released).",
        )

    earnings = sum((i["amount"] for i in items if i["kind"] == "earning"), ZERO)
    deductions = sum((i["amount"] for i in items if i["kind"] == "deduction" and i["confirmed"]), ZERO)
    room = max(ZERO, d2(earnings / 2) - deductions)
    for adv in Advance.objects.filter(employee=emp, status="approved", outstanding__gt=0).order_by("id"):
        outstanding = d2(adv.outstanding)
        suggested = min(outstanding, room)
        room -= suggested
        code = "loan_recovery" if adv.advance_type == "term" else "advance_recovery"
        add(
            code,
            suggested,
            f"{dict(Advance.ADVANCE_TYPES).get(adv.advance_type, 'Advance')} #{adv.pk}: outstanding "
            f"{outstanding}; suggested within half of the earnings (Code on Wages s.18). HR confirms the recovery.",
            confirmed=False,
        )
    # Emergency Term Loans being repaid (2026-12-05, api/emergency_loan/): suggested the same way, after the advances
    from ..models import EmergencyLoan

    for loan in EmergencyLoan.objects.filter(
        employee=emp, status=EmergencyLoan.STATUS_APPROVED, outstanding__gt=0
    ).order_by("id"):
        outstanding = d2(loan.outstanding)
        suggested = min(outstanding, room)
        room -= suggested
        add(
            "emergency_loan_recovery",
            suggested,
            f"Emergency Term Loan {loan.loan_number}: outstanding {outstanding}; suggested within half of the earnings "
            "(Code on Wages s.18). HR confirms the recovery.",
            confirmed=False,
        )
    return items


def totals(settlement) -> tuple[Decimal, Decimal, Decimal]:
    earnings = deductions = ZERO
    for item in settlement.items.all():
        if not item.confirmed:
            continue
        if item.kind == "earning":
            earnings += item.amount
        else:
            deductions += item.amount
    return d2(earnings), d2(deductions), d2(earnings - deductions)


def recalc(settlement) -> None:
    from ..models import FinalSettlement

    e, d, n = totals(settlement)
    settlement.total_earnings, settlement.total_deductions, settlement.net_amount = e, d, n
    FinalSettlement.objects.filter(pk=settlement.pk).update(total_earnings=e, total_deductions=d, net_amount=n)


def due_dates(r) -> tuple[date | None, bool, date | None]:
    """(wages due, gratuity eligible, gratuity due)."""
    s = records.settings_row()
    end = records.effective_lwd(r)
    if not end:
        return None, False, None
    branch = r.employee.branch_id if r.employee_id else None
    wages = records.add_working_days(end, int(s.wages_due_working_days or 0), branch)
    _counted, years, _rest = service_years(_join_date(r.employee), end, s.gratuity_rounding)
    eligible = years >= int(s.gratuity_min_years or 0) and years > 0
    gratuity = end + timedelta(days=int(s.gratuity_due_days or 0)) if eligible else None
    return wages, eligible, gratuity


def _history(settlement, stage: str, by: str, comment: str = "") -> None:
    settlement.history = [
        *(settlement.history or []),
        {"stage": stage, "by": by, "at": now().isoformat(), "comment": comment or ""},
    ]


def prepare(r, *, by: str):
    """Create or refresh the settlement (a draft): auto items worked out again (HR's own items kept)."""
    from ..models import FinalSettlement, FinalSettlementItem

    if not r.accepted_at:
        raise HrAutomationError("The settlement is prepared after the resignation is accepted.", "not_accepted", 409)
    if r.withdrawn_at:
        raise HrAutomationError("The resignation was withdrawn.", "withdrawn", 409)
    if not records.effective_lwd(r):
        raise HrAutomationError("Set the last working day first.", "no_lwd", 409)
    with transaction.atomic():
        settlement, created = FinalSettlement.objects.select_for_update().get_or_create(resignation=r)
        if settlement.status != "draft":
            raise HrAutomationError(
                f"The settlement is {C.SETTLEMENT_LABEL.get(settlement.status, settlement.status).lower()}: send it back "
                "to draft (reject at the current step) before preparing it again.",
                "settlement_locked",
                409,
            )
        items = auto_items(r)
        settlement.items.filter(source="auto").delete()
        start = (settlement.items.order_by("-sort").values_list("sort", flat=True).first() or 0) + 1
        for i, item in enumerate(items):
            FinalSettlementItem.objects.create(
                settlement=settlement,
                kind=item["kind"],
                code=item["code"],
                label=item["label"][:200],
                amount=item["amount"],
                source="auto",
                basis=item["basis"],
                editable=True,
                confirmed=item["confirmed"],
                sort=start + i,
            )
        wages, eligible, gratuity = due_dates(r)
        settlement.lwd = records.effective_lwd(r)
        settlement.wages_due_date = wages
        settlement.gratuity_eligible = eligible
        settlement.gratuity_due_date = gratuity
        settlement.prepared_by = by
        settlement.prepared_at = now()
        _history(settlement, "prepared", by, f"{len(items)} item(s) worked out")
        settlement.save()
        recalc(settlement)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "settlement_prepared",
        "Full & final settlement prepared",
        actor_type="hr",
        actor_name=by,
        detail=f"{len(items)} item(s) worked out from payroll, leave, compensation, bonus, gratuity and advances",
    )
    return settlement


def _amount(value, field="amount") -> Decimal:
    try:
        amount = Decimal(str(value).replace(",", "").strip())
    except Exception:
        raise HrAutomationError("The amount must be a number.", field, field=field)
    if not amount.is_finite() or amount < 0 or amount > Decimal("99999999"):
        raise HrAutomationError("The amount must be between 0 and 9,99,99,999.", field, field=field)
    return d2(amount)


def update_items(r, data, *, by: str):
    """PUT items: [{id?, kind, code, label, amount, confirmed?, note?, remove?: true}] + note. Only while a draft. An
    edited auto item becomes HR's (source manual, its basis kept)."""
    from ..models import FinalSettlementItem

    settlement = records.settlement_of(r)
    if settlement is None:
        raise HrAutomationError("Prepare the settlement first.", "no_settlement", 409)
    if settlement.status != "draft":
        raise HrAutomationError("Only a draft settlement can be edited.", "settlement_locked", 409)
    rows = data.get("items")
    if not isinstance(rows, list):
        raise HrAutomationError("items must be a list.", "items", field="items")
    note = str(data.get("note") or "").strip()[:1000]
    changed = 0
    with transaction.atomic():
        for raw in rows:
            raw = raw if isinstance(raw, dict) else {}
            item = None
            if raw.get("id") not in (None, ""):
                item = settlement.items.filter(pk=raw.get("id")).first()
                if item is None:
                    raise HrAutomationError("A settlement item was not found.", "item", field="items")
                if raw.get("remove"):
                    item.delete()
                    changed += 1
                    continue
            code = str(raw.get("code") or (item.code if item else "other")).strip()
            if code not in C.ITEM_CODES:
                raise HrAutomationError(f"Unknown item code: {code}.", "code", field="items")
            kind = str(raw.get("kind") or (item.kind if item else "") or C.ITEM_CODES[code][0] or "").strip()
            if kind not in C.ITEM_KINDS or (C.ITEM_CODES[code][0] and C.ITEM_CODES[code][0] != kind):
                raise HrAutomationError(
                    f"{code} must be an {C.ITEM_CODES[code][0] or 'earning or deduction'}.", "kind", field="items"
                )
            label = str(raw.get("label") or (item.label if item else C.ITEM_CODES[code][1])).strip()[:200]
            amount = _amount(raw.get("amount", item.amount if item else None))
            confirmed = raw.get("confirmed")
            confirmed = (item.confirmed if item else True) if confirmed is None else bool(confirmed)
            item_note = str(raw.get("note") or note or "").strip()[:1000]
            if item is None:
                FinalSettlementItem.objects.create(
                    settlement=settlement,
                    kind=kind,
                    code=code,
                    label=label,
                    amount=amount,
                    source="manual",
                    basis=str(raw.get("basis") or "").strip()[:1000] or "Added by HR",
                    editable=True,
                    confirmed=confirmed,
                    note=item_note,
                    sort=(settlement.items.order_by("-sort").values_list("sort", flat=True).first() or 0) + 1,
                )
                changed += 1
                continue
            touched = item.amount != amount or item.label != label or item.kind != kind or item.code != code
            if touched or item.confirmed != confirmed or (item_note and item_note != item.note):
                if touched:
                    item.source = "manual"
                item.kind, item.code, item.label, item.amount, item.confirmed = kind, code, label, amount, confirmed
                if item_note:
                    item.note = item_note
                item.save()
                changed += 1
        _history(settlement, "edited", by, note or f"{changed} item(s) changed")
        settlement.save(update_fields=["history", "updated_at"])
        recalc(settlement)
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "settlement_edited",
        "Settlement items edited",
        actor_type="hr",
        actor_name=by,
        detail=note,
    )
    return settlement


def advance(r, data, *, by: str, may_approve: bool, via: str = "hr"):
    """{decision: submit | approve | reject | close, comment}: draft -> hr_prepared (submit), each chain step (approve /
    reject: back to draft), paid -> closed (close). A chain step needs the approval right settlement_approve
    (`may_approve`) or the external reviewer's link (`via` portal)."""
    settlement = records.settlement_of(r)
    if settlement is None:
        raise HrAutomationError("Prepare the settlement first.", "no_settlement", 409)
    decision = str(data.get("decision") or "").strip().lower()
    comment = str(data.get("comment") or "").strip()[:1000]
    if decision not in ("submit", "approve", "reject", "close"):
        raise HrAutomationError("decision must be submit, approve, reject or close.", "decision", field="decision")
    step = next_step(settlement)
    with transaction.atomic():
        if settlement.status == "draft":
            if decision not in ("submit", "approve"):
                raise HrAutomationError("A draft is submitted (approved) by HR first.", "decision", field="decision")
            if not settlement.items.exists():
                raise HrAutomationError("The settlement has no items.", "no_items", 409)
            if settlement.items.filter(confirmed=False).exists():
                raise HrAutomationError("Confirm or remove the suggested recoveries first.", "unconfirmed_items", 409)
            settlement.status = "hr_prepared"
            _history(settlement, "hr_prepared", by, comment)
            what = "Settlement submitted by HR"
        elif decision == "close":
            if settlement.status != "paid":
                raise HrAutomationError("Only a paid settlement is closed.", "not_paid", 409)
            settlement.status = "closed"
            _history(settlement, "closed", by, comment)
            what = "Settlement closed"
        elif step is None:
            raise HrAutomationError("The settlement is not waiting for a review.", "not_waiting", 409)
        else:
            if via != "portal" and not may_approve:
                raise HrAutomationError(
                    "Your account can't approve settlements (approval right settlement_approve).",
                    "approval_not_permitted",
                    403,
                    kind="settlement_approve",
                )
            if decision == "reject":
                if len(comment) < 3:
                    raise HrAutomationError("Write the reason for sending it back.", "remark_required", field="comment")
                settlement.status = "draft"
                _history(settlement, f"{step['key']}_rejected", by, comment)
                what = f"Settlement sent back by {step['label']}"
            elif decision == "approve":
                settlement.status = C.STEP_STATUS[step["key"]]
                _history(settlement, settlement.status, by, comment)
                what = f"{step['label']}: approved"
            else:
                raise HrAutomationError(
                    "decision must be approve or reject at a review step.", "decision", field="decision"
                )
        settlement.save(update_fields=["status", "history", "updated_at"])
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "settlement_" + decision,
        what,
        actor_type="department" if via == "portal" else "hr",
        actor_name=by,
        detail=comment,
    )
    return settlement


def mark_paid(r, data, *, by: str):
    from ..models import FinalSettlement

    settlement = records.settlement_of(r)
    if settlement is None:
        raise HrAutomationError("Prepare the settlement first.", "no_settlement", 409)
    if settlement.status in ("paid", "closed"):
        raise HrAutomationError("The settlement is already paid.", "already_paid", 409)
    if not approved(settlement):
        raise HrAutomationError("The settlement is paid after every approval step.", "not_approved", 409)
    mode = str(data.get("mode") or "").strip()
    if mode not in C.PAYMENT_MODES:
        raise HrAutomationError("mode: " + ", ".join(C.PAYMENT_MODES) + ".", "mode", field="mode")
    try:
        paid_on = records.parse_date(data.get("date")) or records.ist_date(now())
    except ValueError:
        raise HrAutomationError("date must be a date like 2026-12-30.", "date", field="date")
    if paid_on > records.ist_date(now()):
        raise HrAutomationError("The payment date can't be in the future.", "date", field="date")
    settlement.status = "paid"
    settlement.payment_mode = mode
    settlement.payment_ref = str(data.get("ref") or "").strip()[:200]
    settlement.paid_at = paid_on
    settlement.paid_recorded_by = by
    _history(settlement, "paid", by, str(data.get("comment") or "").strip()[:500])
    FinalSettlement.objects.filter(pk=settlement.pk).update(
        status="paid",
        payment_mode=mode,
        payment_ref=settlement.payment_ref,
        paid_at=paid_on,
        paid_recorded_by=by,
        history=settlement.history,
        updated_at=now(),
    )
    activity.log(
        C.MODULE,
        C.REF_TYPE,
        r.pk,
        "settlement_paid",
        f"Settlement paid ({mode.replace('_', ' ')})",
        actor_type="hr",
        actor_name=by,
        detail=f"Paid on {paid_on.isoformat()}",
    )
    return settlement


def bank_file(r) -> bytes:
    """The F&F payment as one row of the payroll bank template (salary_slip_center/bank_file.py). 409 when the settlement
    is not approved, the net is not above zero or the bank details are missing."""
    from ..salary_slip_center import bank_file as bank
    from ..salary_slip_center import engine as slip_engine

    settlement = records.settlement_of(r)
    if settlement is None or not approved(settlement):
        raise HrAutomationError("The bank file is ready once the settlement is approved.", "not_approved", 409)
    emp = r.employee
    issue = slip_engine.bank_issue(emp)
    if issue:
        raise HrAutomationError(f"The bank file can't be made: {issue}.", "bank_details", 409)
    if settlement.net_amount <= 0:
        raise HrAutomationError("The net amount is not above zero.", "net_zero", 409)
    slip = SimpleNamespace(net=settlement.net_amount)
    return bank.build_xlsx([emp], {emp.pk: slip}, set(), "F&F Settlement")


# ─────────────────────────── JSON ───────────────────────────


def item_json(item, show: bool) -> dict:
    return {
        "id": item.pk,
        "kind": item.kind,
        "code": item.code,
        "label": item.label,
        "amount": float(item.amount) if show else None,
        "source": item.source,
        "basis": item.basis if show else None,
        "editable": item.editable,
        "confirmed": item.confirmed,
        "note": item.note,
        "sort": item.sort,
    }


def settlement_json(r, *, show: bool) -> dict | None:
    """`show` False (variables.salary_visible): every amount (and each item's basis, which quotes figures) is null and
    salaryHidden is true."""
    s = records.settlement_of(r)
    if s is None:
        wages, eligible, gratuity = due_dates(r) if r.accepted_at else (None, False, None)
        return {
            "exists": False,
            "status": None,
            "wagesDueDate": records.iso(wages),
            "gratuityEligible": eligible,
            "gratuityDueDate": records.iso(gratuity),
            "salaryHidden": not show,
        }
    step = next_step(s)
    today = records.ist_date(now())
    paid = s.status in ("paid", "closed")
    return {
        "exists": True,
        "id": s.pk,
        "status": s.status,
        "statusLabel": C.SETTLEMENT_LABEL.get(s.status, s.status),
        "pipeline": [{"status": k, "label": C.SETTLEMENT_LABEL[k]} for k in pipeline()],
        "nextStep": {"key": step["key"], "label": step["label"], "external": bool((step.get("email") or "").strip())}
        if step
        else None,
        "approved": approved(s),
        "lwd": records.iso(s.lwd),
        "wagesDueDate": records.iso(s.wages_due_date),
        "wagesOverdue": bool(s.wages_due_date and not paid and today > s.wages_due_date),
        "gratuityEligible": s.gratuity_eligible,
        "gratuityDueDate": records.iso(s.gratuity_due_date),
        "totals": {
            "earnings": float(s.total_earnings),
            "deductions": float(s.total_deductions),
            "net": float(s.net_amount),
        }
        if show
        else None,
        "items": [item_json(i, show) for i in s.items.all().order_by("sort", "id")],
        "unconfirmedCount": s.items.filter(confirmed=False).count(),
        "paymentMode": s.payment_mode or None,
        "paymentRef": s.payment_ref or None,
        "paidAt": records.iso(s.paid_at),
        "paidRecordedBy": s.paid_recorded_by or None,
        "history": list(s.history or []),
        "preparedBy": s.prepared_by or None,
        "preparedAt": records.iso(s.prepared_at),
        "notes": s.notes,
        "salaryHidden": not show,
    }


def summary_json(r, *, show: bool) -> dict:
    """The light block of a list row."""
    s = records.settlement_of(r)
    if s is None:
        return {
            "exists": False,
            "status": None,
            "statusLabel": "Not prepared",
            "wagesDueDate": None,
            "wagesOverdue": False,
            "net": None,
            "salaryHidden": not show,
        }
    today = records.ist_date(now())
    paid = s.status in ("paid", "closed")
    return {
        "exists": True,
        "status": s.status,
        "statusLabel": C.SETTLEMENT_LABEL.get(s.status, s.status),
        "wagesDueDate": records.iso(s.wages_due_date),
        "wagesOverdue": bool(s.wages_due_date and not paid and today > s.wages_due_date),
        "gratuityDueDate": records.iso(s.gratuity_due_date),
        "net": float(s.net_amount) if show else None,
        "salaryHidden": not show,
    }
