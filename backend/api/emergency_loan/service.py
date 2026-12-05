"""Emergency Term Loan rules in code (owner 2026-12-05; models in api/models/emergency_loan.py, HTTP in views.py).

The life of one loan, all by HR (the Normal Method; there is no Automation workflow for it):

    create (pending) --approve--> approved (EMIs scheduled; the staff payroll deducts them) --repaid--> closed
                     \\-reject--> rejected
    approved with nothing repaid yet, or rejected  --reopen--> pending
    pending --delete--> gone          any but rejected --forward md / auditor / accounts--> marked (undo allowed)
    approved --record payment (cash / GPay / bank)--> outstanding down, the remaining EMIs shortened (the EMI stays)

Payroll (payroll_views._generate_staff_payroll): payroll_lines() = the month's EMIs, deducted as the slip's own
"Emergency Term Loan" line (SalarySlip.emergency_loan_deduction, breakdown deductions.emergencyTermLoan +
emergencyLoanDetails); mark_processed() then counts them repaid. Like the advance repayments, an EMI the same month's
payroll already deducted is taken again when the month is generated again (never twice: the staff payroll is the month's
only one), and is not counted repaid a second time.
"""

from __future__ import annotations

import calendar
import math
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.db import IntegrityError, transaction
from django.db.models import Q, Sum
from django.utils import timezone

from ..clock import ist_today
from ..models import Employee, EmergencyLoan, EmergencyLoanEvent, EmergencyLoanRepayment
from . import rules as rules_mod

MAX_AMOUNT = Decimal("9999999999.99")  # EmergencyLoan.amount: max_digits=12, decimal_places=2
REMARK_MIN = 3
FORWARD_TARGETS = {"md": "MD", "auditor": "Auditor", "accounts": "Accounts"}
PAYMENT_METHODS = {
    EmergencyLoanRepayment.METHOD_CASH: "Hand Cash",
    EmergencyLoanRepayment.METHOD_GPAY: "GPay",
    EmergencyLoanRepayment.METHOD_BANK: "Bank Transfer",
}
OPEN = (EmergencyLoan.STATUS_PENDING, EmergencyLoan.STATUS_APPROVED)
MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
TITLE = "Emergency Term Loan"


class LoanError(Exception):
    """A refusal, answered as {error, code, field?, ...extra} with `status`."""

    def __init__(self, message: str, code: str = "invalid", status: int = 400, field: str | None = None, extra=None):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status
        self.field = field
        self.extra = dict(extra or {})

    def body(self) -> dict:
        out = {"error": self.message, "code": self.code, **self.extra}
        if self.field:
            out["field"] = self.field
        return out


# ─────────────────────────── small helpers ───────────────────────────


def month_label(month: int, year: int) -> str:
    return f"{MONTHS[month - 1]} {year}" if 1 <= month <= 12 else f"{month}/{year}"


def _index(month: int, year: int) -> int:
    return year * 12 + month - 1


def _from_index(i: int) -> tuple[int, int]:
    return i % 12 + 1, i // 12


def _add_months(month: int, year: int, n: int) -> tuple[int, int]:
    return _from_index(_index(month, year) + n)


def inr(value) -> str:
    v = Decimal(value or 0).quantize(Decimal("0.01"))
    whole, _, paise = f"{v:.2f}".partition(".")
    sign = "-" if whole.startswith("-") else ""
    whole = whole.lstrip("-")
    # Indian grouping: 12,34,567
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        groups = []
        while len(head) > 2:
            groups.insert(0, head[-2:])
            head = head[:-2]
        if head:
            groups.insert(0, head)
        whole = ",".join(groups + [tail])
    return f"{sign}₹{whole}" + ("" if paise == "00" else f".{paise}")


def _clean_text(value, limit: int = 1000) -> str:
    return " ".join(str(value or "").split())[:limit]


def _int(value):
    if isinstance(value, bool):
        return None
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return None


def _date(value, field_name: str, label: str) -> date:
    try:
        return date.fromisoformat(str(value).strip()[:10])
    except (TypeError, ValueError):
        raise LoanError(f"Enter the {label} as a date.", field=field_name) from None


def parse_amount(value, field_name: str = "amount", label: str = "loan amount") -> Decimal:
    try:
        amount = Decimal(str(value).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        raise LoanError(f"Enter the {label} in rupees.", field=field_name) from None
    if not amount.is_finite() or amount <= 0:
        raise LoanError(f"The {label} must be more than 0.", field=field_name)
    if amount != amount.quantize(Decimal("0.01")):
        raise LoanError(f"Use at most 2 decimal places for the {label}.", field=field_name)
    if amount > MAX_AMOUNT:
        raise LoanError(f"That {label} is too large.", field=field_name)
    return amount


def emi_for(amount, months: int, rounding: str = "rupee") -> Decimal:
    """amount / months: rounded UP to whole rupees ("rupee"; the schedule's last EMI is then smaller) or to the paisa
    ("paise"; the last EMI takes the rounding difference). 10,000 over 3 months = 3,334 (3,334 + 3,334 + 3,332)."""
    if not months or months <= 0:
        return Decimal("0")
    amount = Decimal(str(amount))
    if rounding == "paise":
        return (amount / months).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return Decimal(math.ceil(amount / months))


def schedule_amounts(amount, months: int, emi) -> list[Decimal]:
    """The EMIs of a loan: `months` instalments of `emi`, the last one whatever is left (so the whole amount is always
    scheduled); fewer instalments when whole-rupee EMIs repay it sooner."""
    remaining = Decimal(str(amount))
    emi = Decimal(str(emi))
    out: list[Decimal] = []
    for i in range(months):
        if remaining <= 0:
            break
        pay = remaining if i == months - 1 else min(emi, remaining)
        out.append(pay.quantize(Decimal("0.01")))
        remaining -= pay
    return out


def service_months(emp: Employee, on: date) -> int | None:
    """Completed months of service on `on` (join date to `on`); None without a join date."""
    try:
        joined = date.fromisoformat(str(emp.join_date or "")[:10])
    except ValueError:
        return None
    months = (on.year - joined.year) * 12 + on.month - joined.month
    if on.day < joined.day:
        months -= 1
    return max(0, months)


def default_start(issued_on: date, r: rules_mod.Rules) -> tuple[int, int]:
    if r.first_deduction == "same":
        return issued_on.month, issued_on.year
    return _add_months(issued_on.month, issued_on.year, 1)


def _month_problem(month: int, year: int) -> str | None:
    """Why the staff payroll of a month can no longer take a new deduction (finalized, or confirmed), else None."""
    from .. import payroll_month_workflow as month_workflow

    if month_workflow.is_locked(month, year):
        return (
            f"{month_label(month, year)} payroll is finalized (Payroll Done): choose a later month for the first EMI."
        )
    if month_workflow.is_frozen(month, year):
        return (
            f"{month_label(month, year)} payroll is confirmed: choose a later month for the first EMI, or undo the "
            "confirmation on the Staff Payroll page first."
        )
    return None


def payroll_generated(emp_id: int, month: int, year: int) -> bool:
    from ..models import SalarySlip

    return SalarySlip.objects.filter(employee_id=emp_id, month=month, year=year, week_number__isnull=True).exists()


def _actor_event(loan: EmergencyLoan, action: str, actor: str, remark: str = "", **data) -> None:
    EmergencyLoanEvent.objects.create(loan=loan, action=action, remark=remark, data=data, actor_name=actor or "")


# ─────────────────────────── reading ───────────────────────────


@dataclass
class Figures:
    scheduled: list[EmergencyLoanRepayment] = field(default_factory=list)
    repaid_emis: int = 0
    remaining_emis: int = 0
    next_due: EmergencyLoanRepayment | None = None


def figures(loan: EmergencyLoan, repayments: list[EmergencyLoanRepayment] | None = None) -> Figures:
    rows = repayments if repayments is not None else list(loan.repayments.all())
    emis = [r for r in rows if r.instalment is not None]
    pending = [r for r in emis if not r.is_processed]
    pending.sort(key=lambda r: (r.year, r.month, r.id))
    return Figures(
        scheduled=emis,
        repaid_emis=sum(1 for r in emis if r.is_processed),
        remaining_emis=len(pending),
        next_due=pending[0] if pending else None,
    )


def deduction_status(loan: EmergencyLoan, month: int, year: int, rows=None) -> str:
    """The loan's deduction in one month: "deducted" | "due" | "paid_directly" | "none"."""
    rows = rows if rows is not None else list(loan.repayments.all())
    in_month = [r for r in rows if r.month == month and r.year == year]
    if any(r.is_processed and r.payment_method == EmergencyLoanRepayment.METHOD_PAYROLL for r in in_month):
        return "deducted"
    if any(not r.is_processed for r in in_month):
        return "due"
    if any(r.is_processed for r in in_month):
        return "paid_directly"
    return "none"


# ─────────────────────────── create / edit ───────────────────────────


def _validated(emp: Employee, data: dict, r: rules_mod.Rules, *, loan: EmergencyLoan | None = None) -> dict:
    """The loan fields of a create / edit body, checked by the rules. `loan` = the pending loan being edited (its values
    stand in for what the body leaves out)."""
    if emp.employment_type != Employee.EMPLOYMENT_TYPE_STAFF:
        raise LoanError(
            "An Emergency Term Loan is for staff employees: its EMIs are deducted from the monthly salary, and "
            "production workers are paid per shift.",
            code="not_staff",
            field="employeeId",
        )
    if loan is None and (emp.status or "active") != "active":
        raise LoanError("This employee is not active.", code="inactive", field="employeeId")

    amount = parse_amount(data.get("amount")) if loan is None or "amount" in data else Decimal(loan.amount)
    if r.min_amount and amount < r.min_amount:
        raise LoanError(
            f"The smallest Emergency Term Loan is {inr(r.min_amount)} (Settings -> Loan & Advance).", field="amount"
        )

    tenure = _int(data.get("tenureMonths")) if loan is None or "tenureMonths" in data else loan.tenure_months
    if tenure is None or not 1 <= tenure <= r.max_tenure_months:
        raise LoanError(f"Choose an EMI tenure of 1 to {r.max_tenure_months} months.", field="tenureMonths")

    today = ist_today()
    if loan is None or "issuedOn" in data:
        issued_on = _date(data.get("issuedOn") or today.isoformat(), "issuedOn", "issue date")
    else:
        issued_on = loan.issued_on
    if issued_on.year < 2000:
        raise LoanError("Enter a real issue date.", field="issuedOn")
    if (issued_on - today).days > 31:
        raise LoanError("The issue date can be at most a month from today.", field="issuedOn")

    if r.min_service_months:
        months = service_months(emp, issued_on)
        if months is None or months < r.min_service_months:
            raise LoanError(
                f"An Emergency Term Loan needs {r.min_service_months} completed months of service "
                f"(Settings -> Loan & Advance); {'no join date is recorded' if months is None else f'{months} so far'}.",
                code="service",
                field="employeeId",
            )

    start = _start_of(data, issued_on, r, loan)
    emi = emi_for(amount, tenure, r.emi_rounding)
    return {
        "amount": amount,
        "tenure_months": tenure,
        "emi_amount": emi,
        "issued_on": issued_on,
        "repayment_start_month": start[0],
        "repayment_start_year": start[1],
        "purpose": _clean_text(data.get("purpose")) if loan is None or "purpose" in data else loan.purpose,
        "notes": _clean_text(data.get("notes")) if loan is None or "notes" in data else loan.notes,
    }


def _start_of(data: dict, issued_on: date, r: rules_mod.Rules, loan: EmergencyLoan | None) -> tuple[int, int]:
    given = data.get("repaymentStartMonth") not in (None, "") or data.get("repaymentStartYear") not in (None, "")
    if given:
        month, year = _int(data.get("repaymentStartMonth")), _int(data.get("repaymentStartYear"))
        if month is None or not 1 <= month <= 12:
            raise LoanError("The first EMI month must be 1 to 12.", field="repaymentStartMonth")
        if year is None or not 2000 <= year <= 2100:
            raise LoanError("The first EMI year must be a 4-digit year.", field="repaymentStartYear")
    elif loan is not None and "issuedOn" not in data:
        month, year = loan.repayment_start_month, loan.repayment_start_year
    else:
        month, year = default_start(issued_on, r)
    if _index(month, year) < _index(issued_on.month, issued_on.year):
        raise LoanError(
            f"The first EMI cannot be before the loan is issued ({month_label(issued_on.month, issued_on.year)}).",
            field="repaymentStartMonth",
        )
    if _index(month, year) > _index(issued_on.month, issued_on.year) + 12:
        raise LoanError("The first EMI must be within 12 months of the issue date.", field="repaymentStartMonth")
    if problem := _month_problem(month, year):
        raise LoanError(problem, code="month_closed", field="repaymentStartMonth")
    return month, year


def _open_loan(emp_id: int, exclude: int | None = None) -> EmergencyLoan | None:
    qs = EmergencyLoan.objects.filter(employee_id=emp_id, status__in=OPEN)
    if exclude:
        qs = qs.exclude(pk=exclude)
    return qs.order_by("-id").first()


def _refuse_second(emp_id: int, r: rules_mod.Rules, exclude: int | None = None) -> None:
    if not r.one_open:
        return
    other = _open_loan(emp_id, exclude)
    if other is not None:
        word = "waiting for approval" if other.status == EmergencyLoan.STATUS_PENDING else "still being repaid"
        raise LoanError(
            f"This employee already has an Emergency Term Loan {other.loan_number} {word}: one at a time "
            "(Settings -> Loan & Advance).",
            code="open_loan",
            field="employeeId",
            extra={"openLoanId": other.pk},
        )


def _next_number(year: int) -> str:
    prefix = f"ETL/{year}/"
    last = (
        EmergencyLoan.objects.filter(loan_number__startswith=prefix)
        .order_by("-loan_number")
        .values_list("loan_number", flat=True)
        .first()
    )
    try:
        n = int(str(last).rsplit("/", 1)[1]) + 1 if last else 1
    except (IndexError, ValueError):
        n = EmergencyLoan.objects.filter(loan_number__startswith=prefix).count() + 1
    return f"{prefix}{n:04d}"


def create(emp: Employee, data: dict, actor: str) -> EmergencyLoan:
    r = rules_mod.rules()
    values = _validated(emp, data, r)
    _refuse_second(emp.pk, r)
    year = timezone.localdate().year
    for _ in range(5):  # two loans created at the same instant take different numbers
        try:
            with transaction.atomic():
                loan = EmergencyLoan.objects.create(
                    employee=emp,
                    loan_number=_next_number(year),
                    outstanding=values["amount"],
                    created_by=actor or "",
                    **values,
                )
                _actor_event(
                    loan,
                    EmergencyLoanEvent.ACTION_CREATED,
                    actor,
                    amount=str(values["amount"]),
                    tenureMonths=values["tenure_months"],
                    emi=str(values["emi_amount"]),
                    start=f"{values['repayment_start_year']:04d}-{values['repayment_start_month']:02d}",
                )
                return loan
        except IntegrityError:
            continue
    raise LoanError("Could not number the loan, please try again.", code="busy", status=409)


EDITABLE = ("amount", "tenureMonths", "issuedOn", "repaymentStartMonth", "repaymentStartYear", "purpose", "notes")


def update(loan: EmergencyLoan, data: dict, actor: str) -> EmergencyLoan:
    if loan.status != EmergencyLoan.STATUS_PENDING:
        raise LoanError(
            "Only a loan still waiting for approval can be edited. Reopen it first (possible until an EMI is repaid).",
            code="not_pending",
            status=409,
        )
    r = rules_mod.rules()
    values = _validated(loan.employee, {k: data[k] for k in EDITABLE if k in data}, r, loan=loan)
    changed = {}
    for attr, value in values.items():
        if getattr(loan, attr) != value:
            changed[attr] = str(value)
            setattr(loan, attr, value)
    if not changed:
        return loan
    loan.outstanding = loan.amount
    loan.save()
    _actor_event(loan, EmergencyLoanEvent.ACTION_EDITED, actor, _clean_text(data.get("remark")), changed=changed)
    return loan


def delete(loan: EmergencyLoan) -> None:
    if loan.status != EmergencyLoan.STATUS_PENDING:
        raise LoanError(
            "Only a loan still waiting for approval can be deleted. Approved, rejected and completed loans are kept.",
            code="not_pending",
            status=409,
        )
    loan.delete()


# ─────────────────────────── decisions ───────────────────────────


def build_schedule(loan: EmergencyLoan) -> None:
    """The EMI rows from the first EMI month: one per month, `tenure` of them (fewer when whole-rupee EMIs repay it
    sooner). Rows already repaid stay; the rest are rebuilt for what is left."""
    loan.repayments.filter(is_processed=False).delete()
    repaid = loan.repayments.filter(is_processed=True).aggregate(s=Sum("amount"))["s"] or Decimal("0")
    done_emis = loan.repayments.filter(is_processed=True, instalment__isnull=False).count()
    left = Decimal(loan.amount) - repaid
    if left <= 0:
        return
    amounts = schedule_amounts(left, max(1, loan.tenure_months - done_emis), loan.emi_amount)
    month, year = loan.repayment_start_month, loan.repayment_start_year
    if done_emis:
        last = loan.repayments.filter(is_processed=True, instalment__isnull=False).order_by("-year", "-month").first()
        month, year = _add_months(last.month, last.year, 1)
    rows = []
    for i, amount in enumerate(amounts):
        m, y = _add_months(month, year, i)
        rows.append(
            EmergencyLoanRepayment(
                loan=loan, instalment=done_emis + i + 1, month=m, year=y, amount=amount, created_by="schedule"
            )
        )
    EmergencyLoanRepayment.objects.bulk_create(rows)


def approve(loan: EmergencyLoan, data: dict, actor: str) -> tuple[EmergencyLoan, str | None]:
    """Approve a waiting loan (optionally moving its first EMI month) and schedule its EMIs. Returns (loan, notice): the
    notice says when the first EMI's month already has a staff payroll, which has to be generated again to deduct it."""
    if loan.status != EmergencyLoan.STATUS_PENDING:
        raise LoanError("Only a loan waiting for approval can be approved.", code="not_pending", status=409)
    r = rules_mod.rules()
    start = loan.repayment_start_month, loan.repayment_start_year
    if data.get("repaymentStartMonth") not in (None, "") or data.get("repaymentStartYear") not in (None, ""):
        start = _start_of(data, loan.issued_on, r, loan)
    elif problem := _month_problem(*start):
        raise LoanError(problem, code="month_closed", field="repaymentStartMonth")
    remark = _clean_text(data.get("remark") or data.get("decisionRemark"))
    now = timezone.now()
    with transaction.atomic():
        loan.repayment_start_month, loan.repayment_start_year = start
        loan.status = EmergencyLoan.STATUS_APPROVED
        loan.approved_by = actor or ""
        loan.approved_at = now
        loan.decided_at = now
        loan.decision_remark = remark
        loan.outstanding = Decimal(loan.amount) - Decimal(loan.total_repaid or 0)
        loan.save()
        build_schedule(loan)
        _actor_event(
            loan,
            EmergencyLoanEvent.ACTION_APPROVED,
            actor,
            remark,
            start=f"{start[1]:04d}-{start[0]:02d}",
            emi=str(loan.emi_amount),
        )
    notice = None
    if payroll_generated(loan.employee_id, *start):
        notice = (
            f"{month_label(*start)} payroll is already generated for this employee: generate it again on the Staff "
            "Payroll page to deduct the first EMI."
        )
    return loan, notice


def reject(loan: EmergencyLoan, data: dict, actor: str) -> EmergencyLoan:
    if loan.status != EmergencyLoan.STATUS_PENDING:
        raise LoanError("Only a loan waiting for approval can be rejected.", code="not_pending", status=409)
    remark = _clean_text(data.get("remark") or data.get("decisionRemark"))
    if len(remark) < REMARK_MIN:
        raise LoanError("Write the reason for rejecting (at least 3 characters).", code="remark", field="remark")
    now = timezone.now()
    loan.status = EmergencyLoan.STATUS_REJECTED
    loan.approved_by = actor or ""
    loan.decided_at = now
    loan.decision_remark = remark
    loan.save()
    _actor_event(loan, EmergencyLoanEvent.ACTION_REJECTED, actor, remark)
    return loan


def reopen(loan: EmergencyLoan, data: dict, actor: str) -> EmergencyLoan:
    """Take a decision back: an approved loan nothing has been repaid on yet (its schedule goes), or a rejected one."""
    if loan.status not in (EmergencyLoan.STATUS_APPROVED, EmergencyLoan.STATUS_REJECTED):
        raise LoanError("Only an approved or rejected loan can be reopened.", code="not_decided", status=409)
    if loan.repayments.filter(is_processed=True).exists():
        raise LoanError(
            "An EMI of this loan has already been repaid (deducted by payroll or paid directly), so it can no longer "
            "be reopened.",
            code="repaid",
            status=409,
        )
    if loan.status == EmergencyLoan.STATUS_REJECTED:
        _refuse_second(loan.employee_id, rules_mod.rules(), exclude=loan.pk)
    remark = _clean_text(data.get("remark"))
    with transaction.atomic():
        loan.repayments.all().delete()
        loan.status = EmergencyLoan.STATUS_PENDING
        loan.approved_by = ""
        loan.approved_at = None
        loan.decided_at = None
        loan.decision_remark = ""
        loan.outstanding = loan.amount
        loan.total_repaid = Decimal("0")
        loan.save()
        _actor_event(loan, EmergencyLoanEvent.ACTION_REOPENED, actor, remark)
    return loan


# ─────────────────────────── forwarding (Normal Method, by hand) ───────────────────────────


def forward(loan: EmergencyLoan, to: str, actor: str, note: str = "", undo: bool = False) -> EmergencyLoan:
    if to not in FORWARD_TARGETS:
        raise LoanError("Forward to the MD, the Auditor or Accounts.", field="to")
    if loan.status == EmergencyLoan.STATUS_REJECTED and not undo:
        raise LoanError("A rejected loan is not forwarded.", code="rejected", status=409)
    marks = dict(loan.forwarding or {})
    if undo:
        if to not in marks:
            return loan
        marks.pop(to)
        action = EmergencyLoanEvent.ACTION_UNFORWARDED
    else:
        marks[to] = {"at": timezone.now().isoformat(), "by": actor or "", "note": _clean_text(note, 500)}
        action = EmergencyLoanEvent.ACTION_FORWARDED
    loan.forwarding = marks
    loan.save(update_fields=["forwarding", "updated_at"])
    _actor_event(loan, action, actor, _clean_text(note, 500), to=to)
    return loan


# ─────────────────────────── payments HR records ───────────────────────────


def _shorten_schedule(loan: EmergencyLoan) -> None:
    """After a direct payment: the EMI stays and the remaining EMIs cover what is left (the last ones shrink or go)."""
    left = Decimal(loan.amount) - Decimal(loan.total_repaid or 0)
    for row in loan.repayments.filter(is_processed=False).order_by("year", "month", "id"):
        pay = min(Decimal(loan.emi_amount), left) if left > 0 else Decimal("0")
        if pay <= 0:
            row.delete()
            continue
        if row.amount != pay:
            row.amount = pay
            row.save(update_fields=["amount"])
        left -= pay
    if left > 0:  # whole-rupee rounding can leave paise for the last scheduled EMI
        last = loan.repayments.filter(is_processed=False).order_by("-year", "-month", "-id").first()
        if last is not None:
            last.amount = Decimal(last.amount) + left
            last.save(update_fields=["amount"])


def _close_if_repaid(loan: EmergencyLoan, actor: str) -> None:
    if loan.outstanding <= 0 and loan.status == EmergencyLoan.STATUS_APPROVED:
        loan.outstanding = Decimal("0")
        loan.status = EmergencyLoan.STATUS_CLOSED
        loan.closed_at = timezone.now()
        loan.save(update_fields=["outstanding", "status", "closed_at", "updated_at"])
        _actor_event(loan, EmergencyLoanEvent.ACTION_COMPLETED, actor)


def record_payment(loan: EmergencyLoan, data: dict, actor: str) -> EmergencyLoan:
    if loan.status != EmergencyLoan.STATUS_APPROVED:
        raise LoanError("A payment can be recorded only on an active loan.", code="not_active", status=409)
    amount = parse_amount(data.get("amount"), label="payment")
    if amount > Decimal(loan.outstanding):
        raise LoanError(f"The payment cannot be more than the {inr(loan.outstanding)} outstanding.", field="amount")
    method = str(data.get("paymentMethod") or "")
    if method not in PAYMENT_METHODS:
        raise LoanError("Choose how it was paid: Hand Cash, GPay or Bank Transfer.", field="paymentMethod")
    paid_on = _date(data.get("paidOn") or ist_today().isoformat(), "paidOn", "payment date")
    if paid_on > ist_today():
        raise LoanError("The payment date cannot be in the future.", field="paidOn")
    if paid_on < loan.issued_on:
        raise LoanError("The payment date cannot be before the loan was issued.", field="paidOn")
    note = _clean_text(data.get("notes") or data.get("remark"), 500)
    with transaction.atomic():
        loan = EmergencyLoan.objects.select_for_update().get(pk=loan.pk)
        EmergencyLoanRepayment.objects.create(
            loan=loan,
            instalment=None,
            month=paid_on.month,
            year=paid_on.year,
            amount=amount,
            payment_method=method,
            is_processed=True,
            processed_at=timezone.now(),
            paid_on=paid_on,
            notes=note,
            created_by=actor or "",
        )
        loan.total_repaid = Decimal(loan.total_repaid or 0) + amount
        loan.outstanding = max(Decimal("0"), Decimal(loan.amount) - Decimal(loan.total_repaid))
        loan.save(update_fields=["total_repaid", "outstanding", "updated_at"])
        _shorten_schedule(loan)
        _actor_event(
            loan,
            EmergencyLoanEvent.ACTION_PAYMENT,
            actor,
            note,
            amount=str(amount),
            method=method,
            paidOn=paid_on.isoformat(),
        )
        _close_if_repaid(loan, actor)
    return loan


# ─────────────────────────── payroll ───────────────────────────


def payroll_lines(emp: Employee, month: int, year: int) -> tuple[Decimal, list[dict]]:
    """The staff payroll's "Emergency Term Loan" deduction for a month: (total, details). The month's EMIs not deducted
    yet plus the ones this same month's payroll already deducted (whole_month: the staff payroll is the employee's only
    payroll of the month, so a second Generate takes them again instead of dropping them). A payment HR recorded is never
    a payroll line."""
    rows = (
        EmergencyLoanRepayment.objects.select_related("loan")
        .filter(
            loan__employee=emp,
            loan__status__in=(EmergencyLoan.STATUS_APPROVED, EmergencyLoan.STATUS_CLOSED),
            month=month,
            year=year,
            payment_method=EmergencyLoanRepayment.METHOD_PAYROLL,
        )
        .order_by("loan_id", "id")
    )
    total = Decimal("0")
    details = []
    for r in rows:
        total += Decimal(r.amount)
        details.append(
            {
                "loanId": r.loan_id,
                "loanNumber": r.loan.loan_number,
                "repaymentId": r.id,
                "instalment": r.instalment,
                "of": len(figures(r.loan).scheduled) or r.loan.tenure_months,
                "amount": float(r.amount),
            }
        )
    return total.quantize(Decimal("0.01")), details


def mark_processed(details: list[dict], actor: str = "payroll") -> None:
    """After the payroll is saved: count its EMIs repaid (once), close a loan they repay in full."""
    for detail in details or []:
        try:
            pk = int(detail["repaymentId"])
        except (KeyError, TypeError, ValueError):
            continue
        row = EmergencyLoanRepayment.objects.select_related("loan").filter(pk=pk).first()
        if row is None or row.is_processed:
            continue
        row.is_processed = True
        row.processed_at = timezone.now()
        row.save(update_fields=["is_processed", "processed_at"])
        loan = row.loan
        loan.total_repaid = Decimal(loan.total_repaid or 0) + Decimal(row.amount)
        loan.outstanding = max(Decimal("0"), Decimal(loan.amount) - Decimal(loan.total_repaid))
        loan.save(update_fields=["total_repaid", "outstanding", "updated_at"])
        _close_if_repaid(loan, actor)


def breakdown_lines(breakdown: dict | None) -> tuple[Decimal, list[dict]]:
    """(amount, details) of a slip's Emergency Term Loan line; 0 and [] on a slip from before it."""
    deductions = ((breakdown or {}).get("deductions")) or {}
    try:
        amount = Decimal(str(deductions.get("emergencyTermLoan") or 0))
    except (InvalidOperation, ValueError):
        amount = Decimal("0")
    details = deductions.get("emergencyLoanDetails")
    return amount, details if isinstance(details, list) else []


def month_end(month: int, year: int) -> date:
    return date(year, month, calendar.monthrange(year, month)[1])


def employee_open_loans(emp_id: int) -> list[EmergencyLoan]:
    return list(EmergencyLoan.objects.filter(employee_id=emp_id).filter(Q(status__in=OPEN)).order_by("-id"))
