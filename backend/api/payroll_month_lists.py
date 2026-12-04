"""The Staff Payroll pages' lists of one month (owner 2026-12-03). Rules: payroll_month_workflow.py.

    This Month     GET /api/payroll (MAIN_PAYROLL_Q): the regular payroll, nothing else
    Hold           hold_list: the month's held rows, and anyone whose hold (until Unhold) covers the month but has no row
                   of it yet
    New Joiners    new_joiner_list: active staff not added to the regular payroll yet, who joined by the month's end
                   (any join month), with their parked row of the month when the engine worked it out
    Skipped        skipped_list: active staff who ARE added and not held, with no payroll of the month, and why
                   (only once the month was generated: before that nobody is skipped yet)
    Not Included   not_included_list: every inactive staff employee; `relevant` = a payroll of the month, or worked in
                   it (only those may be moved to Missed Payroll)
Every row carries the employee's Missed Payroll entry of the month (if they were moved there) and whether they may be
moved now: Move to Missed Payroll is offered only once the month is finalized (missed_payroll/service.move).
Read only: nothing here writes.
"""

from __future__ import annotations

import calendar
from datetime import date
from decimal import Decimal

from django.db.models import Q

from . import payroll_month_workflow as wf
from .branch_scope import scope_to_branch
from .compensation_shared import parse_join_date
from .models import Employee, MissedPayroll, Payroll
from .unit_labels import unit_label

DRY_RUN_LIMIT = 40
PAGES = ("hold", "new_joiners", "skipped", "not_included")


def month_end(month: int, year: int) -> date:
    return date(year, month, calendar.monthrange(year, month)[1])


def _money(value) -> float | None:
    return float(value) if value is not None else None


def _iso(value):
    return value.isoformat() if value else None


def _name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip()


def _bank_issue(emp) -> str | None:
    if not (emp.bank_account or "").strip():
        return "No bank account number"
    if not (emp.bank_ifsc or "").strip():
        return "No IFSC code"
    return None


def _portions(emp) -> dict | None:
    """The salary's two mandatory 50% portions (salary_split.py), from the profile's split or plain halves."""
    total = emp.salary_amount
    if not total:
        return None
    first_parts = (emp.salary_basic, emp.salary_da, emp.salary_retaining_allowance)
    if any(v is not None for v in first_parts):
        first = sum((v or Decimal("0")) for v in first_parts)
        return {"first": float(first), "second": float(total - first), "recorded": True}
    half = (total / 2).quantize(Decimal("0.01"))
    return {"first": float(half), "second": float(total - half), "recorded": False}


def staff_employees(request):
    """The caller's staff employees (branch scope), with what the rows below read."""
    return (
        scope_to_branch(Employee.objects, request)
        .filter(employment_type=Employee.EMPLOYMENT_TYPE_STAFF)
        .select_related("department", "designation", "branch")
        .defer("photo_url", "password_hash", "address")
    )


def _payroll_json(p: Payroll | None) -> dict | None:
    if p is None:
        return None
    return {
        "id": p.id,
        "gross": _money(p.gross_salary),
        "deductions": _money(p.deductions),
        "net": _money(p.final_salary),
        "presentDays": _money(p.present_days),
        "workingDays": p.total_working_days,
        "cleared": p.status == Payroll.STATUS_PAID,
        "onHold": bool(p.on_hold),
        "newJoinerParked": bool(p.new_joiner_parked),
        "paymentStatus": p.payment_status or Payroll.PAYMENT_NOT_PAID,
        "computedAt": _iso(p.updated_at),
    }


def _missed_json(entry: MissedPayroll | None) -> dict | None:
    if entry is None:
        return None
    return {
        "id": entry.id,
        "status": entry.status,
        "net": _money(entry.net) if entry.status != MissedPayroll.STATUS_MOVED else None,
        "movedAt": _iso(entry.moved_at),
        "movedBy": entry.moved_by or None,
        "movedFrom": entry.moved_from or None,
    }


class _Ctx:
    """What every row of one page needs about the month."""

    def __init__(self, month: int, year: int):
        self.month, self.year = month, year
        self.label = wf.month_label(month, year)
        self.finalized = wf.is_locked(month, year)
        self.frozen = wf.is_frozen(month, year)
        self.end = month_end(month, year)

    def entries(self, ids) -> dict[int, MissedPayroll]:
        return {
            e.employee_id: e
            for e in MissedPayroll.objects.filter(
                kind=MissedPayroll.KIND_STAFF, month=self.month, year=self.year, employee_id__in=list(ids)
            )
        }

    def rows(self, ids) -> dict[int, Payroll]:
        return {p.employee_id: p for p in wf.staff_month(self.month, self.year).filter(employee_id__in=list(ids))}


def _row(ctx: _Ctx, emp, payroll: Payroll | None, entry: MissedPayroll | None, **extra) -> dict:
    joined = parse_join_date(emp.join_date)
    move_problem = None
    if not ctx.finalized:
        move_problem = f"Finalize {ctx.label} first: Move to Missed Payroll is for after the month is finalized."
    elif entry is not None:
        move_problem = "Already on the Missed Payroll page."
    return {
        "employeeId": emp.id,
        "code": emp.employee_code,
        "name": _name(emp),
        "status": (emp.status or "active").lower(),
        "departmentId": emp.department_id,
        "department": emp.department.name if emp.department_id and emp.department else "",
        "designation": emp.designation.title if emp.designation_id and emp.designation else "",
        "branchId": emp.branch_id,
        "unit": (unit_label(emp.branch) or emp.branch.name) if emp.branch_id and emp.branch else "",
        "joinDate": joined.isoformat() if joined else None,
        "salary": _money(emp.salary_amount) if emp.salary_amount else None,
        "bankIssue": _bank_issue(emp),
        "payroll": _payroll_json(payroll),
        "missed": _missed_json(entry),
        "canMove": move_problem is None,
        "moveProblem": move_problem,
        **extra,
    }


def _sorted(rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda r: (r["department"] or "~", r["name"].lower(), r["code"] or ""))


def _envelope(ctx: _Ctx, page: str, rows: list[dict], **extra) -> dict:
    return {
        "page": page,
        "month": ctx.month,
        "year": ctx.year,
        "periodLabel": ctx.label,
        "state": wf_state(ctx),
        "finalized": ctx.finalized,
        "frozen": ctx.frozen,
        "count": len(rows),
        "rows": _sorted(rows),
        **extra,
    }


def wf_state(ctx: _Ctx) -> str:
    close = wf.month_close(ctx.month, ctx.year)
    if close is not None:
        return "paid" if close.paid_at else "finalized"
    return "confirmed" if wf.is_confirmed(ctx.month, ctx.year) else "open"


# ─────────────────────────────────────────────────────────────────────────────
#  Hold
# ─────────────────────────────────────────────────────────────────────────────


def _hold_people(request, ctx: _Ctx):
    """(employees, rows) on the Hold page: the month's held rows + active staff held from this month or earlier."""
    emps = staff_employees(request)
    held_rows = {
        p.employee_id: p for p in wf.staff_month(ctx.month, ctx.year).filter(wf.HOLD_Q).filter(employee__in=emps)
    }
    first = date(ctx.year, ctx.month, 1)
    standing_held = set(
        emps.filter(status="active", payroll_standing__hold=True)
        .filter(Q(payroll_standing__hold_from__isnull=True) | Q(payroll_standing__hold_from__lte=first))
        .values_list("id", flat=True)
    )
    ids = set(held_rows) | standing_held
    return emps.filter(id__in=ids), held_rows


def hold_list(request, month: int, year: int) -> dict:
    ctx = _Ctx(month, year)
    emps, held_rows = _hold_people(request, ctx)
    emps = list(emps)
    ids = [e.id for e in emps]
    standings = wf.standing_map(ids)
    entries = ctx.entries(ids)
    # someone held by their standing whose month row is not held any more (paid through Missed Payroll, or released):
    # show that row instead of "not worked out yet"
    any_rows = {
        p.employee_id: p
        for p in Payroll.objects.filter(
            salary_mode=Payroll.SALARY_MODE_MONTHLY,
            month=month,
            year=year,
            week_number=None,
            period_start__isnull=True,
            employee_id__in=[i for i in ids if i not in held_rows],
        )
    }
    out = []
    for emp in emps:
        st = standings.get(emp.id)
        p = held_rows.get(emp.id) or any_rows.get(emp.id)
        held_by_standing = wf.held_in(st, month, year)
        out.append(
            _row(
                ctx,
                emp,
                p,
                entries.get(emp.id),
                holdSince=_iso(st.hold_since) if st and st.hold else _iso(p.hold_changed_at if p else None),
                holdBy=(st.hold_by if st and st.hold else (p.hold_changed_by if p else "")) or None,
                holdReason=(st.hold_reason if st and st.hold else "") or None,
                holdFrom=_iso(st.hold_from) if st and st.hold else None,
                # True: held until Unhold; False: only this month's row is held (a hold placed before 3 Dec 2026, or
                # the employee was unheld after the month was frozen)
                untilUnhold=held_by_standing,
                notWorkedOut=p is None,
            )
        )
    held_net = sum((r["payroll"] or {}).get("net") or 0 for r in out if (r["payroll"] or {}).get("onHold"))
    return _envelope(ctx, "hold", out, netTotal=round(held_net, 2))


# ─────────────────────────────────────────────────────────────────────────────
#  New Joiners
# ─────────────────────────────────────────────────────────────────────────────


def _not_added(emps):
    """Staff employees not added to the regular payroll (no standing row counts as wf.default_added())."""
    if wf.default_added():
        return emps.filter(payroll_standing__isnull=False, payroll_standing__added_at__isnull=True)
    return emps.filter(Q(payroll_standing__isnull=True) | Q(payroll_standing__added_at__isnull=True))


def new_joiner_people(request, ctx: _Ctx) -> list:
    out = []
    for emp in _not_added(staff_employees(request).filter(status="active")):
        joined = parse_join_date(emp.join_date)
        if joined is not None and joined > ctx.end:
            continue  # joins after this month: on a later month's New Joiners
        out.append(emp)
    return out


def new_joiner_list(request, month: int, year: int) -> dict:
    ctx = _Ctx(month, year)
    emps = new_joiner_people(request, ctx)
    ids = [e.id for e in emps]
    rows = ctx.rows(ids)
    entries = ctx.entries(ids)
    out = []
    for emp in emps:
        joined = parse_join_date(emp.join_date)
        add_problem = None
        if not emp.salary_amount or emp.salary_amount <= 0:
            add_problem = "No monthly salary on the profile: set the salary first."
        out.append(
            _row(
                ctx,
                emp,
                rows.get(emp.id),
                entries.get(emp.id),
                joinedThisMonth=bool(joined and joined.year == year and joined.month == month),
                portions=_portions(emp),
                canAdd=add_problem is None,
                addProblem=add_problem,
            )
        )
    return _envelope(ctx, "new_joiners", out)


# ─────────────────────────────────────────────────────────────────────────────
#  Skipped
# ─────────────────────────────────────────────────────────────────────────────


def _engine_reason(emp, month: int, year: int) -> str | None:
    """What the staff engine would say about this employee (a rolled-back dry run; None = it would be paid)."""
    from .payroll_views import _dry_run_skip_reason, _generate_staff_payroll

    return _dry_run_skip_reason(lambda e: _generate_staff_payroll(e, month, year, allow_locked=True), emp)


def skipped_people(request, ctx: _Ctx) -> list:
    """Active staff who are added to the regular payroll and not held for the month, joined by its end, with no payroll
    of it at all (only meaningful once the month was generated)."""
    emps = staff_employees(request).filter(status="active")
    have_row = set(wf.staff_month(ctx.month, ctx.year).values_list("employee_id", flat=True))
    candidates = [e for e in emps if e.id not in have_row]
    standings = wf.standing_map([e.id for e in candidates])
    out = []
    for emp in candidates:
        st = standings.get(emp.id)
        if not wf.is_added(st) or wf.held_in(st, ctx.month, ctx.year):
            continue  # New Joiners / Hold
        joined = parse_join_date(emp.join_date)
        if joined is not None and joined > ctx.end:
            continue
        out.append(emp)
    return out


def skipped_list(request, month: int, year: int) -> dict:
    ctx = _Ctx(month, year)
    generated = wf.staff_month(month, year).exists()
    if not generated:
        return _envelope(ctx, "skipped", [], generated=False)
    emps = skipped_people(request, ctx)
    entries = ctx.entries([e.id for e in emps])
    out, dry_runs = [], 0
    for emp in emps:
        if not emp.salary_amount or emp.salary_amount <= 0:
            code, reason = "no_salary", "No monthly salary on the profile."
            fix = "Add the salary on the employee's profile, then generate the payroll again."
        elif dry_runs < DRY_RUN_LIMIT:
            dry_runs += 1
            engine_says = _engine_reason(emp, month, year)
            if engine_says:
                code, reason, fix = "engine", f"Skipped by the payroll: {engine_says}", None
            else:
                code, reason = "not_generated", "Not worked out yet for this month."
                fix = "Generate the payroll again: this employee would be included."
        else:
            code, reason, fix = "not_generated", "Not in the payroll for this month.", "Generate the payroll again."
        out.append(_row(ctx, emp, None, entries.get(emp.id), reasonCode=code, reason=reason, fix=fix))
    return _envelope(ctx, "skipped", out, generated=True)


# ─────────────────────────────────────────────────────────────────────────────
#  Not Included (inactive staff)
# ─────────────────────────────────────────────────────────────────────────────


def not_included_people(request, ctx: _Ctx):
    """Every inactive staff employee, their payroll row of the month (if any) and the days they worked in it (a punch or
    a day that earned shifts)."""
    from .missed_payroll.lists import _punched

    inactive = list(staff_employees(request).exclude(status="active"))
    ids = [e.id for e in inactive]
    rows = {
        p.employee_id: p
        for p in Payroll.objects.filter(
            salary_mode=Payroll.SALARY_MODE_MONTHLY,
            month=ctx.month,
            year=ctx.year,
            week_number=None,
            period_start__isnull=True,
            employee_id__in=ids,
        )
    }
    worked = _punched(ids, date(ctx.year, ctx.month, 1), ctx.end)
    return inactive, rows, worked


def not_included_list(request, month: int, year: int) -> dict:
    ctx = _Ctx(month, year)
    emps, rows, worked = not_included_people(request, ctx)
    entries = ctx.entries([e.id for e in emps])
    out = []
    for emp in emps:
        relevant = emp.id in rows or emp.id in worked
        row = _row(
            ctx,
            emp,
            rows.get(emp.id),
            entries.get(emp.id),
            daysWorked=len(worked.get(emp.id, ())),
            relevant=relevant,
            reason=(
                f"Inactive: a payroll of {ctx.label} was worked out before they were made inactive."
                if emp.id in rows
                else f"Inactive, but worked in {ctx.label}: inactive employees are left out of the payroll."
                if relevant
                else f"Inactive: no work and no payroll in {ctx.label}."
            ),
        )
        if not relevant and row["canMove"]:
            row["canMove"] = False
            row["moveProblem"] = f"Nothing to pay: no work and no payroll in {ctx.label}."
        out.append(row)
    return _envelope(ctx, "not_included", out, relevantCount=sum(1 for r in out if r["relevant"]))


# ─────────────────────────────────────────────────────────────────────────────
#  The sub-tabs' counts (cheap: no dry run)
# ─────────────────────────────────────────────────────────────────────────────


def counts(request, month: int, year: int) -> dict:
    ctx = _Ctx(month, year)
    emps = staff_employees(request)
    this_month = wf.staff_month(month, year).filter(wf.MAIN_PAYROLL_Q).filter(employee__in=emps).count()
    hold_emps, _ = _hold_people(request, ctx)
    generated = wf.staff_month(month, year).exists()
    skipped = len(skipped_people(request, ctx)) if generated else 0
    not_included, _rows, _worked = not_included_people(request, ctx)
    return {
        "month": month,
        "year": year,
        "state": wf_state(ctx),
        "generated": generated,
        "thisMonth": this_month,
        "hold": hold_emps.count(),
        "newJoiners": len(new_joiner_people(request, ctx)),
        "skipped": skipped,
        "notIncluded": len(not_included),
    }
