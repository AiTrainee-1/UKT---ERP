"""Promotion & Increment (owner 2026-12-04): the request lifecycle.

    draft --submit--> pending --approver approves--> approved --effective date reached--> applied
      |                  |   \--approver rejects--> rejected
      +--HR cancels------+--> cancelled

* Only an approval changes a salary. Staff: the employee's Department Head (hod_scope, the one HOD per employee);
  production: the Factory Manager (SalaryRevisionSettings). No approver = the request cannot be sent (no fallback).
* The approver decides through a secure single-use link (links.py) sent by email and WhatsApp; HR never sees the token.
* An approved change counts for payroll from the pay period holding its effective date (history.py); it is written on
  the employee's profile on that date (immediately when the date has come, else by the daily job, scheduler.py).
* One open request (draft / pending / approved-not-applied) per employee (also a database constraint).
* A change can never be dated inside (or before) a finalized / paid period (periods.py) nor before the last approved
  change; at most a year ahead.
* Every step is in the request's trail and in the audit log (module "increment").
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation

from django.db import IntegrityError, transaction
from django.utils import timezone

from .. import org_category, salary_split
from ..clock import ist_today
from ..models import Department, Designation, Employee, Promotion, SalaryIncrement, SalaryRevisionSettings
from ..models import SalaryApprovalLink as L
from ..models import SalaryRevision as R
from . import links, periods, production_split

TYPE_LABELS = dict(R.TYPES)
ROLE_LABELS = {R.ROLE_HOD: "Department Head", R.ROLE_FACTORY_MANAGER: "Factory Manager"}
MAX_STAFF = Decimal("99999999.99")
MAX_RATE = Decimal("999999.99")
REASON_MAX = 1000
TWO = Decimal("0.01")
LOCK_HINT = "HR -> Promotion & Increment"


class RevisionError(Exception):
    def __init__(self, message: str, code: str = "invalid", status: int = 400, field: str | None = None):
        super().__init__(message)
        self.message, self.code, self.status, self.field = message, code, status, field

    def json(self) -> dict:
        body = {"error": self.message, "code": self.code}
        if self.field:
            body["field"] = self.field
        return body


def full_name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip() or emp.employee_code


def kind_of(emp) -> str:
    return R.KIND_PRODUCTION if emp.employment_type == Employee.EMPLOYMENT_TYPE_PRODUCTION else R.KIND_STAFF


def current_amount(kind: str, emp) -> Decimal | None:
    value = emp.salary_amount if kind == R.KIND_STAFF else emp.salary_per_shift
    return Decimal(str(value)).quantize(TWO) if value is not None else None


def current_split(kind: str, emp) -> dict | None:
    """The split shown for the current salary (camelCase JSON)."""
    if kind == R.KIND_STAFF:
        parts, _recorded = salary_split.effective_split(emp)
        return {salary_split.JSON_KEYS[c]: float(parts[c]) for c in salary_split.COMPONENTS} if parts else None
    return production_split.to_json(production_split.effective_split(emp))


def money(value, kind: str) -> str:
    if value is None:
        return "not set"
    text = salary_split.rupees(value)
    return f"{text} a month" if kind == R.KIND_STAFF else f"{text} a shift"


def change_percent(previous, new) -> Decimal | None:
    if previous is None or Decimal(str(previous)) <= 0:
        return None
    return ((Decimal(str(new)) - Decimal(str(previous))) / Decimal(str(previous)) * 100).quantize(TWO)


def _trail(rev: R, action: str, by: str, note: str = "") -> None:
    rev.trail = [*(rev.trail or []), {"at": timezone.now().isoformat(), "action": action, "by": by, "note": note}]


def _audit(rev: R, action: str, text: str, request=None, actor: str = "", user_type: str = "system") -> None:
    """Every step in the audit log (module "increment"): through the HR request when there is one, else as the approver
    (the public link) or the system (the daily job)."""
    from ..audit_utils import log_action

    description = f"{text} - {rev.employee.employee_code} {full_name(rev.employee)} (request #{rev.pk})"
    if request is not None and getattr(request, "jwt_user", None):
        log_action(request, action, "increment", record_id=rev.pk, description=description)
        return
    try:
        from ..audit_utils import _get_ip
        from ..models import AuditLog

        AuditLog.objects.create(
            user_type=user_type,
            user_name=actor or "system",
            action=action,
            module="increment",
            record_id=rev.pk,
            record_description=description,
            ip_address=_get_ip(request) if request is not None else None,
            branch_id=rev.employee.branch_id,
        )
    except Exception:
        pass


# ─────────────────────────────── the approver ───────────────────────────────


@dataclass(frozen=True)
class Approver:
    employee: Employee | None
    role: str
    problem: str | None

    def json(self) -> dict | None:
        e = self.employee
        if e is None:
            return None
        return {
            "id": e.pk,
            "code": e.employee_code,
            "name": full_name(e),
            "role": self.role,
            "roleLabel": ROLE_LABELS[self.role],
            "hasEmail": bool((e.email or "").strip()),
            "hasPhone": bool((e.phone or "").strip()),
        }


def approver_for(kind: str, emp) -> Approver:
    """Who must approve a salary change of `emp`, or why nobody can (the request is then blocked: no fallback)."""
    name = f"{full_name(emp)} ({emp.employee_code})"
    if kind == R.KIND_STAFF:
        from ..hod_scope import effective_manager

        head = effective_manager(emp)
        if head is None or not head.is_active or head.employee is None:
            return Approver(
                None,
                R.ROLE_HOD,
                f"{name} has no Department Head, so nobody can approve this change. Assign one in User Management -> "
                "HOD Assignment first.",
            )
        if head.employee_id == emp.pk:
            return Approver(
                None,
                R.ROLE_HOD,
                f"{name} is their own Department Head, and nobody approves their own salary. Assign them another "
                "Department Head in User Management -> HOD Assignment first.",
            )
        approver, role = head.employee, R.ROLE_HOD
    else:
        fm = SalaryRevisionSettings.get().factory_manager
        if fm is None:
            return Approver(
                None,
                R.ROLE_FACTORY_MANAGER,
                "No Factory Manager is set, so nobody can approve production rate changes. Set one in User Management -> "
                "Approval Workflow Control -> Factory Manager.",
            )
        if fm.pk == emp.pk:
            return Approver(
                None,
                R.ROLE_FACTORY_MANAGER,
                f"{name} is the Factory Manager, and nobody approves their own salary. Choose another Factory Manager "
                "first.",
            )
        approver, role = fm, R.ROLE_FACTORY_MANAGER
    label = ROLE_LABELS[role]
    if (approver.status or "").lower() != "active":
        return Approver(
            approver,
            role,
            f"The {label.lower()} {full_name(approver)} is inactive, so nobody can approve this change. "
            + (
                "Assign an active Department Head first."
                if role == R.ROLE_HOD
                else "Choose an active Factory Manager first."
            ),
        )
    if not (approver.email or "").strip() and not (approver.phone or "").strip():
        return Approver(
            approver,
            role,
            f"The {label.lower()} {full_name(approver)} has no email address or phone number on their profile, so the "
            "approval link cannot reach them. Add one first.",
        )
    return Approver(approver, role, None)


# ─────────────────────────────── validation ───────────────────────────────


def _amount(raw, kind: str) -> Decimal:
    label = "The new salary" if kind == R.KIND_STAFF else "The new Overall Shift Salary"
    try:
        value = Decimal(str(raw).strip())
    except (InvalidOperation, TypeError, ValueError):
        raise RevisionError(f"{label} must be an amount in rupees.", field="newAmount")
    if not value.is_finite():
        raise RevisionError(f"{label} must be an amount in rupees.", field="newAmount")
    if value != value.quantize(TWO):
        raise RevisionError(f"{label} can have at most two decimal places.", field="newAmount")
    if value <= 0:
        raise RevisionError(f"{label} must be more than zero.", field="newAmount")
    if value > (MAX_STAFF if kind == R.KIND_STAFF else MAX_RATE):
        raise RevisionError(f"{label} is too large.", field="newAmount")
    return value.quantize(TWO)


def _date(raw) -> date:
    try:
        return date.fromisoformat(str(raw).strip()[:10])
    except (TypeError, ValueError):
        raise RevisionError("Choose the effective date.", "effective_date", field="effectiveDate")


def last_effective_date(emp, kind: str, exclude: int | None = None) -> date | None:
    qs = R.objects.filter(employee_id=emp.pk, kind=kind, status__in=R.IN_FORCE_STATUSES)
    if exclude:
        qs = qs.exclude(pk=exclude)
    return qs.order_by("-effective_date").values_list("effective_date", flat=True).first()


def check_effective_date(kind: str, emp, day: date, today: date, exclude: int | None = None) -> None:
    if day > today + timedelta(days=periods.MAX_DAYS_AHEAD):
        raise RevisionError("The effective date can be at most a year ahead.", "effective_date", field="effectiveDate")
    last = last_effective_date(emp, kind, exclude)
    if last and day < last:
        raise RevisionError(
            f"The last approved change takes effect on {periods.fmt_day(last)}; a new change cannot take effect before "
            "it. Choose that date or a later one.",
            "effective_date",
            field="effectiveDate",
        )
    problem = periods.block(kind, emp, day)
    if problem:
        raise RevisionError(problem, "effective_date", field="effectiveDate")


@dataclass
class Clean:
    revision_type: str
    new_amount: Decimal
    new_split: dict | None
    effective_date: date
    reason: str
    new_department: Department | None
    new_designation: Designation | None


def clean(kind: str, emp, data: dict, today: date, exclude: int | None = None) -> Clean:
    """The request as submitted, checked against the employee as they are now. Raises RevisionError."""
    rtype = str(data.get("type") or data.get("revisionType") or "").strip().lower()
    if rtype not in TYPE_LABELS:
        raise RevisionError("Choose increment, promotion or salary correction.", field="type")
    current = current_amount(kind, emp)
    raw_amount = data.get("newAmount")
    if kind == R.KIND_PRODUCTION and raw_amount in (None, "") and data.get("newSplit") not in (None, ""):
        # the production form may send only the two parts: the new Overall Shift Salary is Per-Day Shift Salary + Others
        sent, error = production_split.parse(data.get("newSplit"))
        if error:
            raise RevisionError(error, field="newSplit")
        raw_amount = sent[production_split.SHIFT] + sent[production_split.OTHERS_KEY]
    new_amount = _amount(raw_amount, kind)
    word = "salary" if kind == R.KIND_STAFF else "Overall Shift Salary"

    # the split of the new amount
    if kind == R.KIND_STAFF:
        submitted = data.get("newSplit")
        parts, error = salary_split.resolve(
            new_amount,
            submitted if submitted not in (None, "") else None,
            salary_split.breakup_of(emp),
            total_changed=current is None or new_amount != current,
        )
        if error:
            raise RevisionError(error, field="newSplit")
        new_split = {salary_split.JSON_KEYS[c]: float(parts[c]) for c in salary_split.COMPONENTS}
    else:
        submitted = data.get("newSplit")
        parts, error = production_split.resolve(
            new_amount, submitted if submitted not in (None, "") else None, production_split.stored_of(emp)
        )
        if error:
            raise RevisionError(error, field="newSplit")
        new_split = production_split.to_json(parts)

    # promotion: the new designation / department
    new_dept = new_desig = None
    if rtype == R.TYPE_PROMOTION:
        dept_id, desig_id = data.get("newDepartmentId"), data.get("newDesignationId")
        new_dept = Department.objects.filter(pk=dept_id).first() if dept_id else emp.department
        new_desig = Designation.objects.filter(pk=desig_id).first() if desig_id else emp.designation
        if dept_id and new_dept is None:
            raise RevisionError("That department does not exist.", field="newDepartmentId")
        if desig_id and new_desig is None:
            raise RevisionError("That designation does not exist.", field="newDesignationId")
        if new_dept == emp.department and new_desig == emp.designation:
            raise RevisionError(
                "A promotion needs a new designation or department. For a raise without one, choose Increment.",
                field="newDesignationId",
            )
        mismatch = org_category.employee_mismatch(
            emp.employment_type,
            new_dept if new_dept != emp.department else None,
            new_desig if new_desig != emp.designation else None,
        )
        if mismatch:
            raise RevisionError(mismatch, field="newDesignationId")
        if current is not None and new_amount == current:
            raise RevisionError(
                "This promotion does not change the salary: promote on the Promotion page instead (a promotion without "
                "a salary change needs no approval).",
                "no_salary_change",
                field="newAmount",
            )

    if rtype == R.TYPE_INCREMENT:
        if current is None or current <= 0:
            raise RevisionError(
                f"There is no {word} on the profile to increase. Enter it on the employee's profile first, or raise a "
                "salary correction.",
                field="newAmount",
            )
        if new_amount <= current:
            raise RevisionError(
                f"An increment must raise the {word} above {money(current, kind)}. To lower it or fix a wrong figure, "
                "choose Salary correction.",
                field="newAmount",
            )
    if rtype == R.TYPE_CORRECTION and current is not None and new_amount == current:
        if new_split == current_split(kind, emp):
            raise RevisionError("Nothing changes: the amount and its split are the same as now.", field="newAmount")

    effective = _date(data.get("effectiveDate"))
    check_effective_date(kind, emp, effective, today, exclude)

    reason = str(data.get("reason") or "").strip()
    if not reason:
        raise RevisionError("Enter the reason for this change.", field="reason")
    if len(reason) > REASON_MAX:
        raise RevisionError(f"Keep the reason under {REASON_MAX} characters.", field="reason")
    return Clean(rtype, new_amount, new_split, effective, reason, new_dept, new_desig)


def employee_problem(kind: str, emp) -> tuple[str | None, str | None]:
    """(why no request can be raised for this employee on this page, its code), or (None, None)."""
    if (emp.status or "").lower() != "active":
        return f"{full_name(emp)} is inactive: a salary change needs an active employee.", "inactive"
    if kind_of(emp) != kind:
        other = "Production" if kind == R.KIND_STAFF else "Staff"
        return (
            f"{full_name(emp)} is a {other.lower()} employee: raise their change on Promotion & Increment -> {other}.",
            "wrong_kind",
        )
    return None, None


def open_request(emp, exclude: int | None = None) -> R | None:
    qs = R.objects.filter(employee_id=emp.pk, status__in=R.OPEN_STATUSES)
    if exclude:
        qs = qs.exclude(pk=exclude)
    return qs.order_by("-created_at").first()


def _open_problem(open_rev: R) -> str:
    if open_rev.status == R.STATUS_APPROVED:
        return (
            f"An approved change to {money(open_rev.new_amount, open_rev.kind)} takes effect on "
            f"{periods.fmt_day(open_rev.effective_date)}. Raise the next change after that date."
        )
    state = "a draft" if open_rev.status == R.STATUS_DRAFT else "a request waiting for approval"
    return (
        f"This employee already has {state} (request #{open_rev.pk}). Only one salary change can be open at a time: "
        "finish or cancel it first."
    )


# ─────────────────────────────── actions ───────────────────────────────


def _params(rev: R, approver: Employee) -> dict:
    emp = rev.employee
    change = Decimal(str(rev.new_amount)) - Decimal(str(rev.previous_amount or 0))
    pct = change_percent(rev.previous_amount, rev.new_amount)
    sign = "+" if change >= 0 else "-"
    change_text = f"{sign}{salary_split.rupees(abs(change))}" + (f" ({pct}%)" if pct is not None else "")
    if rev.revision_type == R.TYPE_PROMOTION and rev.new_designation_id:
        what = f"Promotion to {rev.new_designation.title}"
    else:
        what = TYPE_LABELS[rev.revision_type]
    return {
        "approver_name": full_name(approver),
        "approver_role": ROLE_LABELS.get(rev.approver_role, "approver"),
        "employee_name": full_name(emp),
        "employee_code": emp.employee_code,
        "department": emp.department.name if emp.department_id else "",
        "request_type": what,
        "current_salary": money(rev.previous_amount, rev.kind),
        "new_salary": money(rev.new_amount, rev.kind),
        "change": change_text,
        "effective_from": periods.effective_label(rev.kind, rev.effective_date),
        "reason": " ".join(rev.reason.split())[:300],
        "requested_by": rev.requested_by,
    }


def _send_link(rev: R, approver: Approver, by: str, request, hr_user_id: int | None, action: str) -> R:
    link, token = links.issue(rev, approver.employee, by)
    channels = links.send(rev, link, token, request, approver.employee, _params(rev, approver.employee), hr_user_id)
    went = [name for name, c in channels.items() if c.get("status") in ("sent", "queued", "sending", "delivered")]
    note = (
        f"to {full_name(approver.employee)} by {', '.join(went)}"
        if went
        else "not delivered: "
        + "; ".join(f"{name}: {c.get('detail') or c.get('status')}" for name, c in channels.items())
    )
    _trail(rev, action, by, note)
    rev.save(update_fields=["trail", "updated_at"])
    return rev


def _hr_user_id(request) -> int | None:
    uid = (getattr(request, "jwt_user", None) or {}).get("hrUserId") if request is not None else None
    return uid if isinstance(uid, int) else None


def create(kind: str, emp, data: dict, by: str, request=None) -> R:
    problem, code = employee_problem(kind, emp)
    if problem:
        raise RevisionError(problem, code, 409)
    existing = open_request(emp)
    if existing:
        raise RevisionError(_open_problem(existing), "open_request", 409)
    today = ist_today()
    c = clean(kind, emp, data, today)
    submit_now = data.get("submit") is True
    approver = approver_for(kind, emp) if submit_now else None
    if approver is not None and approver.problem:
        raise RevisionError(approver.problem, "no_approver", 409)
    try:
        with transaction.atomic():
            rev = R(
                employee=emp,
                kind=kind,
                revision_type=c.revision_type,
                status=R.STATUS_DRAFT,
                previous_amount=current_amount(kind, emp),
                new_amount=c.new_amount,
                previous_split=current_split(kind, emp),
                new_split=c.new_split,
                effective_date=c.effective_date,
                reason=c.reason,
                requested_by=by,
                requested_by_id=_hr_user_id(request),
            )
            if c.revision_type == R.TYPE_PROMOTION:
                rev.previous_department, rev.previous_designation = emp.department, emp.designation
                rev.new_department, rev.new_designation = c.new_department, c.new_designation
            _trail(rev, "created", by, TYPE_LABELS[c.revision_type])
            rev.save()
    except IntegrityError:
        raise RevisionError(_open_problem(open_request(emp) or rev), "open_request", 409)
    _audit(rev, "create", f"Salary change request created ({TYPE_LABELS[rev.revision_type]})", request)
    if submit_now:
        return submit(rev, by, request)
    return rev


def update_draft(rev: R, data: dict, by: str, request=None) -> R:
    if rev.status != R.STATUS_DRAFT:
        raise RevisionError("Only a draft can be edited.", "not_draft", 409)
    emp = rev.employee
    stored = _draft_values(rev)
    if "newAmount" not in data and "newSplit" not in data:
        stored["newSplit"] = rev.new_split  # the draft's own split stays unless the amount or the split changes
    c = clean(rev.kind, emp, {**stored, **data}, ist_today(), exclude=rev.pk)
    rev.revision_type = c.revision_type
    rev.previous_amount = current_amount(rev.kind, emp)
    rev.previous_split = current_split(rev.kind, emp)
    rev.new_amount, rev.new_split = c.new_amount, c.new_split
    rev.effective_date, rev.reason = c.effective_date, c.reason
    if c.revision_type == R.TYPE_PROMOTION:
        rev.previous_department, rev.previous_designation = emp.department, emp.designation
        rev.new_department, rev.new_designation = c.new_department, c.new_designation
    else:
        rev.previous_department = rev.previous_designation = rev.new_department = rev.new_designation = None
    _trail(rev, "edited", by)
    rev.save()
    _audit(rev, "update", "Salary change draft edited", request)
    return rev


def _draft_values(rev: R) -> dict:
    return {
        "type": rev.revision_type,
        "newAmount": str(rev.new_amount),
        "effectiveDate": rev.effective_date.isoformat(),
        "reason": rev.reason,
        "newDepartmentId": rev.new_department_id,
        "newDesignationId": rev.new_designation_id,
    }


def submit(rev: R, by: str, request=None) -> R:
    """A draft goes to its approver: checked again (the approver, the dates, the employee may have changed since the
    draft), then the link is sent."""
    if rev.status != R.STATUS_DRAFT:
        raise RevisionError("Only a draft can be sent for approval.", "not_draft", 409)
    emp = Employee.objects.select_related("department", "designation").get(pk=rev.employee_id)
    rev.employee = emp
    problem, code = employee_problem(rev.kind, emp)
    if problem:
        raise RevisionError(problem, code, 409)
    check_effective_date(rev.kind, emp, rev.effective_date, ist_today(), exclude=rev.pk)
    approver = approver_for(rev.kind, emp)
    if approver.problem:
        raise RevisionError(approver.problem, "no_approver", 409)
    with transaction.atomic():
        rev = R.objects.select_for_update().select_related("employee").get(pk=rev.pk)
        if rev.status != R.STATUS_DRAFT:
            raise RevisionError("Only a draft can be sent for approval.", "not_draft", 409)
        rev.status = R.STATUS_PENDING
        rev.submitted_at = timezone.now()
        rev.approver = approver.employee
        rev.approver_role = approver.role
        rev.approver_name = full_name(approver.employee)
        _trail(rev, "submitted", by, f"to {rev.approver_name} ({ROLE_LABELS[approver.role]})")
        rev.save()
    _audit(rev, "update", f"Salary change sent for approval to {rev.approver_name}", request)
    return _send_link(rev, approver, by, request, _hr_user_id(request), "link_sent")


def resend(rev: R, by: str, request=None) -> R:
    """A new link (the older ones stop working), to the approver as they are NOW (a new Department Head / Factory
    Manager takes over the request)."""
    if rev.status != R.STATUS_PENDING:
        raise RevisionError("Only a request waiting for approval can be sent again.", "not_pending", 409)
    emp = Employee.objects.select_related("department", "designation").get(pk=rev.employee_id)
    approver = approver_for(rev.kind, emp)
    if approver.problem:
        raise RevisionError(approver.problem, "no_approver", 409)
    rev.employee = emp
    if rev.approver_id != approver.employee.pk:
        _trail(rev, "approver_changed", by, f"from {rev.approver_name} to {full_name(approver.employee)}")
        rev.approver, rev.approver_role = approver.employee, approver.role
        rev.approver_name = full_name(approver.employee)
        rev.save()
    _audit(rev, "update", f"Salary change approval link sent again to {rev.approver_name}", request)
    return _send_link(rev, approver, by, request, _hr_user_id(request), "link_resent")


def cancel(rev: R, reason: str, by: str, request=None) -> R:
    reason = str(reason or "").strip()
    if not reason:
        raise RevisionError("Enter why the request is cancelled.", "reason_required", field="reason")
    with transaction.atomic():
        rev = R.objects.select_for_update().select_related("employee").get(pk=rev.pk)
        if rev.status not in (R.STATUS_DRAFT, R.STATUS_PENDING):
            raise RevisionError(
                "Only a draft or a request waiting for approval can be cancelled. An approved change stays: raise a "
                "salary correction after it takes effect.",
                "not_cancellable",
                409,
            )
        rev.status = R.STATUS_CANCELLED
        rev.cancelled_at, rev.cancelled_by, rev.cancel_reason = timezone.now(), by, reason[:REASON_MAX]
        _trail(rev, "cancelled", by, reason[:REASON_MAX])
        rev.save()
        links.revoke_all(rev)
    _audit(rev, "update", "Salary change request cancelled", request)
    return rev


# ─────────────────────────────── the approver's decision ───────────────────────────────


def approval_block(rev: R) -> str | None:
    """Why the request cannot be APPROVED now (it may still be rejected), or None."""
    return periods.block(rev.kind, rev.employee, rev.effective_date)


def decide(link: L, decision: str, note: str, request=None) -> R:
    """The approver's answer through the link (single use)."""
    decision = str(decision or "").strip().lower()
    if decision not in ("approve", "reject"):
        raise RevisionError("Choose approve or reject.", "invalid_decision")
    note = str(note or "").strip()[:REASON_MAX]
    if decision == "reject" and not note:
        raise RevisionError("Enter the reason for rejecting it.", "note_required", field="note")
    with transaction.atomic():
        link = L.objects.select_for_update().get(pk=link.pk)
        rev = (
            R.objects.select_for_update(of=("self",))
            .select_related("employee", "employee__department")
            .get(pk=link.revision_id)
        )
        if link.used_at is not None:
            raise RevisionError("This link was already used: the request has been decided.", "link_used", 409)
        if rev.status != R.STATUS_PENDING:
            raise RevisionError(
                f"This request is no longer waiting for approval ({rev.get_status_display().lower()}).",
                "not_pending",
                409,
            )
        if link.approver_id and rev.approver_id and link.approver_id != rev.approver_id:
            raise RevisionError(
                "This request now waits for another approver: this link no longer works.", "approver_changed", 409
            )
        current = approver_for(rev.kind, rev.employee)
        if (
            current.employee is None
            or current.employee.pk != link.approver_id
            or (current.employee.status or "").lower() != "active"
        ):
            raise RevisionError(
                f"You are no longer the {ROLE_LABELS.get(rev.approver_role, 'approver').lower()} of this employee, so "
                "this link no longer works. HR will send the request to the new approver.",
                "approver_changed",
                409,
            )
        if decision == "approve":
            blocked = approval_block(rev)
            if blocked:
                raise RevisionError(
                    f"This request can no longer be approved: {blocked} HR has to cancel it and raise a new one.",
                    "period_finalized",
                    409,
                )
        now = timezone.now()
        who = rev.approver_name or "Approver"
        rev.status = R.STATUS_APPROVED if decision == "approve" else R.STATUS_REJECTED
        rev.decided_at, rev.decided_by, rev.decision_note = now, who, note
        _trail(rev, "approved" if decision == "approve" else "rejected", who, note)
        rev.save()
        link.used_at, link.decision = now, decision
        link.save(update_fields=["used_at", "decision"])
        L.objects.filter(revision=rev, revoked_at__isnull=True, used_at__isnull=True).update(revoked_at=now)
    _audit(
        rev,
        "approve" if decision == "approve" else "reject",
        f"Salary change {'approved' if decision == 'approve' else 'rejected'} by {who} through the approval link",
        request,
        actor=who,
        user_type="approver",
    )
    if decision == "approve" and rev.effective_date <= ist_today():
        rev = apply(rev, "On approval")
    return rev


# ─────────────────────────────── applying ───────────────────────────────


def apply(rev: R, by: str) -> R:
    """Write an approved change on the employee's profile (salary, its split, and for a promotion the designation /
    department), and record it in the salary history ledger (SalaryIncrement) and, for a promotion, the promotion
    history. Exactly once: the row is locked and must still be `approved`."""
    with transaction.atomic():
        rev = R.objects.select_for_update().select_related("employee").get(pk=rev.pk)
        if rev.status != R.STATUS_APPROVED:
            return rev
        emp = Employee.objects.select_for_update().get(pk=rev.employee_id)
        fields: dict = {"updated_at": timezone.now()}
        before = current_amount(rev.kind, emp)
        if rev.kind == R.KIND_STAFF:
            parts, _err = salary_split.parse_breakup(rev.new_split) if rev.new_split else (None, None)
            if parts is None or salary_split.validate(rev.new_amount, parts) is not None:
                parts = salary_split.rescale(salary_split.breakup_of(emp), rev.new_amount)
            fields["salary_amount"] = rev.new_amount
            fields.update({salary_split.COLUMNS[c]: parts[c] for c in salary_split.COMPONENTS})
            if emp.initial_salary is None and rev.previous_amount:
                fields["initial_salary"] = rev.previous_amount
        else:
            fields["salary_per_shift"] = rev.new_amount
            fields["production_split"] = rev.new_split
        if rev.revision_type == R.TYPE_PROMOTION:
            fields["department_id"] = rev.new_department_id
            fields["designation_id"] = rev.new_designation_id
        Employee.objects.filter(pk=emp.pk).update(**fields)
        previous = rev.previous_amount if rev.previous_amount is not None else Decimal("0")
        pct = change_percent(previous, rev.new_amount) or Decimal("0")
        pct = max(Decimal("-9999.99"), min(Decimal("9999.99"), pct))
        note = rev.reason
        if rev.revision_type != R.TYPE_INCREMENT:
            note = f"{TYPE_LABELS[rev.revision_type]}: {rev.reason}"
        rev.increment = SalaryIncrement.objects.create(
            employee=emp,
            previous_salary=previous,
            new_salary=rev.new_amount,
            percent=pct,
            effective_date=rev.effective_date,
            notes=note[:2000],
            added_by=f"{rev.requested_by} (approved by {rev.decided_by})",
            pay_basis=SalaryIncrement.PAY_BASIS_MONTHLY
            if rev.kind == R.KIND_STAFF
            else SalaryIncrement.PAY_BASIS_PER_SHIFT,
        )
        if rev.revision_type == R.TYPE_PROMOTION:
            rev.promotion = Promotion.objects.create(
                employee=emp,
                previous_department_id=rev.previous_department_id,
                previous_designation_id=rev.previous_designation_id,
                new_department_id=rev.new_department_id,
                new_designation_id=rev.new_designation_id,
                effective_date=rev.effective_date,
                notes=f"With a salary change to {money(rev.new_amount, rev.kind)}: {rev.reason}"[:2000],
                promoted_by=f"{rev.requested_by} (approved by {rev.decided_by})",
            )
        rev.status = R.STATUS_APPLIED
        rev.applied_at, rev.applied_by = timezone.now(), by
        drift = ""
        if before != (Decimal(str(rev.previous_amount)) if rev.previous_amount is not None else None):
            drift = f"the profile showed {money(before, rev.kind)}, not the {money(rev.previous_amount, rev.kind)} it was raised on"
        _trail(rev, "applied", by, drift)
        rev.save()
    _audit(
        rev,
        "update",
        f"Salary change applied: {money(rev.previous_amount, rev.kind)} -> {money(rev.new_amount, rev.kind)}",
    )
    return rev


def apply_due(today: date | None = None) -> int:
    """Apply every approved change whose effective date has come (the daily job, and a catch-up whenever the pages load).
    Returns how many were applied."""
    today = today or ist_today()
    done = 0
    for pk in R.objects.filter(status=R.STATUS_APPROVED, effective_date__lte=today).values_list("pk", flat=True):
        try:
            rev = apply(R.objects.get(pk=pk), "Effective date")
            done += rev.status == R.STATUS_APPLIED
        except Exception:
            import logging

            logging.getLogger(__name__).exception("Applying salary change %s failed", pk)
    return done
