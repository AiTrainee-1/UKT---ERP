"""Who is on the Missed Payroll page for a month, and why the regular payroll missed them (the page's lists).

STAFF (a calendar month; the Staff Payroll's own month; owner 2026-12-03): ENTRIES ONLY. Once the regular staff month is
finalized, HR moves the people it did not pay from Staff Payroll -> Hold / New Joiners / Skipped / Not Included to this
page (service.move); the list is exactly those MissedPayroll entries of the month, whatever their status (moved = waiting
to generate, generated, cleared, done, paid), with the employee, the salary, the page they came from and a plain reason.
Nobody is classified automatically any more. The entry's category comes from the page it was moved from:
    on_hold        Hold                 new_joiner     New Joiners
    not_generated  Skipped              no_salary      Skipped, with no monthly salary on the profile
    inactive       Not Included         (not_cleared:  only on entries made before 2026-12-03)
PRODUCTION (a calendar month; only days NO payroll pays yet, production_coverage.py), worked out automatically as before:
    no_salary / new_joiner (parked in a period's New Joiners, or joined in the month) / not_generated (punched on days no
    payroll pays: no pay cycle, the period not generated ...) / not_cleared (a payroll of a period ending in the month not
    Cleared) / inactive. A worker the regular payroll already pays for the month (and Cleared), or someone joining after
    the month, is not listed. Someone with a Missed Payroll entry keeps the category it was generated for.
"""

from __future__ import annotations

from datetime import date

from django.db.models import Q

from .. import payroll_month_workflow as month_workflow
from .. import production_coverage as coverage
from ..compensation_shared import parse_join_date
from ..models import AttendanceDayRecord, AttendanceLog, Employee, MissedPayroll, Payroll, StaffPayrollStanding
from ..production_cycles import CYCLE_LABELS
from ..unit_labels import unit_label
from . import engine

CATEGORIES = ("not_generated", "no_salary", "on_hold", "new_joiner", "not_cleared", "inactive")
CATEGORY_LABELS = {
    "not_generated": "Not generated",
    "no_salary": "Salary not fixed",
    "on_hold": "On hold",
    "new_joiner": "New joiners",
    "not_cleared": "Not cleared",
    "inactive": "Inactive",
}
# what may be generated here (not_cleared is in the month's payroll already; no_salary needs the salary first)
GENERATABLE = {"not_generated", "on_hold", "new_joiner", "inactive"}

# Staff (2026-12-03): the Staff Payroll page an entry was moved from (MissedPayroll.moved_from), in the pages' order
MOVED_FROM_LABELS = {"hold": "Hold", "new_joiners": "New Joiners", "skipped": "Skipped", "not_included": "Not Included"}
MOVED_FROM = tuple(MOVED_FROM_LABELS)

# The words of a staff entry's status on the page (owner 2026-12-03: "confirming and finalizing individual payroll
# records"): Clear is Confirm, Done is Finalize there; the API keeps clear / done. Production keeps Cleared / Done.
STAFF_STATUS_WORDS = {
    MissedPayroll.STATUS_MOVED: "Waiting to generate",
    MissedPayroll.STATUS_GENERATED: "Generated",
    MissedPayroll.STATUS_CLEARED: "Confirmed",
    MissedPayroll.STATUS_DONE: "Finalized",
    MissedPayroll.STATUS_PAID: "Paid",
}


def status_word(entry: MissedPayroll) -> str:
    """The status as the page says it ("Confirmed" / "Finalized" for staff, "Cleared" / "Done" for production)."""
    if entry.kind == MissedPayroll.KIND_STAFF:
        return STAFF_STATUS_WORDS.get(entry.status, entry.status)
    return entry.get_status_display()


def employees_qs(qs):
    return qs.select_related("department", "designation", "branch").defer("photo_url", "password_hash", "address")


def _name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip()


def _unit(emp) -> str:
    return (unit_label(emp.branch) or emp.branch.name) if emp.branch_id and emp.branch else ""


def _bank_issue(emp) -> str | None:
    if not (emp.bank_account or "").strip():
        return "No bank account number"
    if not (emp.bank_ifsc or "").strip():
        return "No IFSC code"
    return None


def _money(value) -> float | None:
    return float(value) if value is not None else None


def _iso(value):
    return value.isoformat() if value else None


def entry_json(entry: MissedPayroll | None) -> dict | None:
    if entry is None:
        return None
    figures = entry.figures or {}
    moved = entry.status == MissedPayroll.STATUS_MOVED
    return {
        "id": entry.id,
        "status": entry.status,
        "category": entry.category,
        # a moved entry has nothing worked out yet: no figures until Generate
        "gross": None if moved else _money(entry.gross),
        "deductions": None if moved else _money(entry.deductions),
        "net": None if moved else _money(entry.net),
        "payRanges": figures.get("payRanges") or [],
        "payDays": coverage.day_count(engine.ranges_from_json(figures.get("payRanges"))),
        "replacesPayrollId": entry.replaces_id,
        "payrollId": entry.payroll_id,
        "generatedAt": None if moved else _iso(entry.regenerated_at or entry.generated_at),
        "generatedBy": None if moved else (entry.generated_by or None),
        "clearedAt": _iso(entry.cleared_at),
        "clearedBy": entry.cleared_by or None,
        "doneAt": _iso(entry.done_at),
        "doneBy": entry.done_by or None,
        "paidAt": _iso(entry.paid_at),
        "paidBy": entry.paid_by or None,
        "paidOn": _iso(entry.paid_on),
        # staff (2026-12-03): moved here from Staff Payroll -> hold | new_joiners | skipped | not_included
        "movedFrom": entry.moved_from or None,
        "movedAt": _iso(entry.moved_at),
        "movedBy": entry.moved_by or None,
        # the payment batch it was paid in (Mark as Paid, 2026-12-03)
        "batchId": entry.batch_id,
        "batchCode": entry.batch.code if entry.batch_id else None,
    }


def _payroll_json(p: Payroll | None) -> dict | None:
    if p is None:
        return None
    return {
        "id": p.id,
        "net": _money(p.final_salary),
        "cleared": p.status == Payroll.STATUS_PAID,
        "onHold": bool(p.on_hold),
        "newJoinerParked": bool(p.new_joiner_parked),
        "paymentStatus": p.payment_status,
        "periodStart": _iso(p.period_start),
        "periodEnd": _iso(p.period_end),
        "payCycle": p.pay_cycle,
        "source": p.source or None,
    }


def _row(emp, kind: str, category: str, reason: str, detail: str | None, **extra) -> dict:
    joined = parse_join_date(emp.join_date)
    salary = emp.salary_amount if kind == engine.KIND_STAFF else emp.salary_per_shift
    return {
        "id": emp.id,
        "code": emp.employee_code,
        "name": _name(emp),
        "status": (emp.status or "active").lower(),
        "departmentId": emp.department_id,
        "department": emp.department.name if emp.department_id and emp.department else "",
        "designationId": emp.designation_id,
        "designation": emp.designation.title if emp.designation_id and emp.designation else "",
        "branchId": emp.branch_id,
        "unit": _unit(emp),
        "joinDate": joined.isoformat() if joined else None,
        "salary": _money(salary) if salary else None,
        "payCycle": emp.production_pay_cycle if kind == engine.KIND_PRODUCTION else None,
        "bankIssue": _bank_issue(emp),
        "category": category,
        "categoryLabel": CATEGORY_LABELS[category],
        "reason": reason,
        "detail": detail,
        **extra,
    }


def _can_generate(category: str, entry: MissedPayroll | None, salary, month_ok: str | None) -> tuple[bool, str | None]:
    # a production worker moved here from a finalized period (2026-12-03) waits as "moved": it may be generated
    if entry is not None and entry.status not in (MissedPayroll.STATUS_GENERATED, MissedPayroll.STATUS_MOVED):
        return False, {
            MissedPayroll.STATUS_CLEARED: "Cleared: undo Clear to work it out again.",
            MissedPayroll.STATUS_DONE: "Done: already in the month's payroll.",
            MissedPayroll.STATUS_PAID: "Paid.",
        }.get(entry.status, f"{entry.get_status_display()}.")
    if category == "not_cleared":
        return False, "Already in the month's payroll: mark it Cleared on its Payroll Details page."
    if not salary:
        return False, "Set the salary on the employee's profile first."
    if month_ok:
        return False, month_ok
    return category in GENERATABLE, None


def _entries(kind: str, ids, month: int, year: int) -> dict[int, MissedPayroll]:
    return {
        e.employee_id: e
        for e in MissedPayroll.objects.select_related("batch").filter(
            kind=kind, month=month, year=year, employee_id__in=list(ids)
        )
    }


def _punched(ids, start: date, end: date) -> dict[int, set[date]]:
    """employee id -> the days of [start, end] they worked: a punch, or a day record that earned shifts (a day HR set by
    hand, a Casual Leave, an On-Duty day ...)."""
    out: dict[int, set[date]] = {}
    ids = list(ids)
    for emp_id, day in (
        AttendanceLog.objects.filter(employee_id__in=ids, date__range=(start, end))
        .values_list("employee_id", "date")
        .distinct()
    ):
        out.setdefault(emp_id, set()).add(day)
    for emp_id, day in AttendanceDayRecord.objects.filter(
        employee_id__in=ids, date__range=(start, end), shifts_earned__gt=0
    ).values_list("employee_id", "date"):
        out.setdefault(emp_id, set()).add(day)
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  Staff
# ─────────────────────────────────────────────────────────────────────────────


def staff_entries(emps, month: int, year: int) -> dict[int, dict]:
    """employee id -> page row, for the month's staff MissedPayroll entries only (owner 2026-12-03: the people HR moved
    here from the Staff Payroll's Hold / New Joiners / Skipped / Not Included once the month was finalized, plus any entry
    made before that). `emps` is the caller's (branch-scoped) list: anyone in it with no entry is not listed."""
    first, last = engine.month_bounds(month, year)
    label = engine.label(month, year)
    entries = _entries(engine.KIND_STAFF, [e.id for e in emps], month, year)
    emps = [e for e in emps if e.id in entries]
    if not emps:
        return {}
    ids = [e.id for e in emps]
    rows = {
        p.employee_id: p
        for p in Payroll.objects.filter(
            employee_id__in=ids,
            salary_mode=Payroll.SALARY_MODE_MONTHLY,
            month=month,
            year=year,
            week_number=None,
            period_start__isnull=True,
        ).order_by("-id")
    }
    standings = {s.employee_id: s for s in StaffPayrollStanding.objects.filter(employee_id__in=ids)}
    inactive_ids = [e.id for e in emps if (e.status or "").lower() != "active"]
    punched = _punched(inactive_ids, first, last) if inactive_ids else {}
    month_ok = None if engine.month_started(month, year) else f"{label} has not started yet."
    out: dict[int, dict] = {}
    for emp in emps:
        entry, p = entries[emp.id], rows.get(emp.id)
        category = entry.category if entry.category in CATEGORY_LABELS else "not_generated"
        reason, detail = _staff_reason(
            entry, category, emp, p, standings.get(emp.id), label, len(punched.get(emp.id, ()))
        )
        ok, why = staff_can_generate(entry, emp, p, month_ok)
        out[emp.id] = _row(
            emp,
            engine.KIND_STAFF,
            category,
            reason,
            detail,
            payroll=_payroll_json(p),
            entry=entry_json(entry),
            canGenerate=ok,
            cannotGenerate=why,
            payDays=None,
            movedFrom=entry.moved_from or None,
            movedFromLabel=MOVED_FROM_LABELS.get(entry.moved_from) if entry.moved_from else None,
            movedAt=_iso(entry.moved_at),
            movedBy=entry.moved_by or None,
            statusLabel=status_word(entry),
        )
    return out


def staff_can_generate(entry: MissedPayroll, emp, p: Payroll | None, month_ok: str | None) -> tuple[bool, str | None]:
    """May a staff entry be worked out (again) now? Only while it waits to generate or is generated, with a salary, and
    while nobody else pays the month: the regular payroll (This Month, Mark as Paid, Release & pay) or this page."""
    if entry.status not in (MissedPayroll.STATUS_MOVED, MissedPayroll.STATUS_GENERATED):
        return False, {
            MissedPayroll.STATUS_CLEARED: "Confirmed: undo Confirm to work it out again.",
            MissedPayroll.STATUS_DONE: "Finalized: paid separately on this page.",
            MissedPayroll.STATUS_PAID: "Paid.",
        }.get(entry.status, f"{status_word(entry)}.")
    if not emp.salary_amount or emp.salary_amount <= 0:
        return False, "Set the monthly salary on the employee's profile first."
    if month_ok:
        return False, month_ok
    problem = engine.staff_row_problem(p, emp)
    if problem:
        return False, problem
    return True, None


def _staff_reason(
    entry: MissedPayroll, category: str, emp, p: Payroll | None, st, label: str, days_worked: int
) -> tuple[str, str | None]:
    """(why the regular payroll missed them, more about it) in plain words, from the page they were moved from."""
    joined = parse_join_date(emp.join_date)
    origin = entry.moved_from or ""
    if origin == "hold" or (not origin and category == "on_hold"):
        detail = None
        if st is not None and st.hold:
            since = f" since {st.hold_since:%d %b %Y}" if st.hold_since else ""
            detail = f"Held by {st.hold_by or 'HR'}{since}" + (f": {st.hold_reason}" if st.hold_reason else ".")
        elif p is not None and p.hold_changed_by:
            detail = f"Held by {p.hold_changed_by}."
        return f"Salary on hold for {label}: the regular payroll leaves held salaries out.", detail
    if origin == "new_joiners" or (not origin and category == "new_joiner"):
        when = f" (joined {joined:%d %b %Y})" if joined else ""
        detail = "Worked out by the regular payroll, but waiting on New Joiners." if p is not None else None
        return f"New joiner{when} not added to the regular payroll for {label}.", detail
    if category == "no_salary":
        return (
            "No monthly salary on the profile (salary not fixed), so the regular payroll skipped them.",
            "Add the monthly salary on the employee's profile, then generate here.",
        )
    if origin == "not_included" or category == "inactive":
        parts = []
        if days_worked:
            parts.append(f"Worked {days_worked} day{'' if days_worked == 1 else 's'} of {label}.")
        if p is not None and p.source != Payroll.SOURCE_MISSED_PAYROLL:
            parts.append("A payroll of the month was worked out before they were made inactive.")
        return "Inactive employee: the regular payroll leaves inactive employees out.", " ".join(parts) or None
    if category == "not_cleared":
        return f"In the {label} payroll but not marked Cleared on Payroll Details.", None
    return f"Skipped: not in the {label} payroll when it was finalized.", None


# ─────────────────────────────────────────────────────────────────────────────
#  Production
# ─────────────────────────────────────────────────────────────────────────────


def classify_production(emps, month: int, year: int) -> dict[int, dict]:
    first, last = engine.month_bounds(month, year)
    label = engine.label(month, year)
    ids = [e.id for e in emps]
    spans = coverage.spans_for_employees(ids)
    entries = _entries(engine.KIND_PRODUCTION, ids, month, year)
    # (2026-12-03) held / parked rows of FINALIZED periods ending in the month (a held one is listed only once HR moved the
    # worker here from the period's Hold page), and those of periods not finalized yet (the month waits for them)
    replace = engine.rows_to_replace(ids, month, year)
    waiting = engine.rows_waiting(ids, month, year)
    punched = _punched(ids, first, last)
    uncleared: dict[int, int] = {}
    for emp_id in (
        Payroll.objects.filter(
            employee_id__in=ids,
            salary_mode=Payroll.SALARY_MODE_SHIFT,
            period_start__isnull=False,
            month=month,
            year=year,
            new_joiner_parked=False,
            on_hold=False,
            status=Payroll.STATUS_PENDING,
        )
        .exclude(source=Payroll.SOURCE_MISSED_PAYROLL)
        .values_list("employee_id", flat=True)
    ):
        uncleared[emp_id] = uncleared.get(emp_id, 0) + 1
    ended = engine.month_ended(month, year)
    month_ok = None if ended else f"{label} has not ended yet: production pay is worked out once the month is over."
    out: dict[int, dict] = {}
    for emp in emps:
        rows_r = replace.get(emp.id, [])
        parked_r = [r for r in rows_r if r.new_joiner_parked and not r.on_hold]
        entry, row = entries.get(emp.id), (parked_r[0] if parked_r else (rows_r[0] if rows_r else None))
        active = (emp.status or "").lower() == "active"
        unpaid = engine.unpaid_ranges(spans.get(emp.id, []), month, year)
        worked = sorted(d for d in punched.get(emp.id, ()) if any(a <= d <= b for a, b in unpaid))
        joined = parse_join_date(emp.join_date)
        cycle = CYCLE_LABELS.get(emp.production_pay_cycle or "", None)
        detail = None
        pay_ranges = engine.ranges_from_json((entry.figures or {}).get("payRanges")) if entry is not None else None
        if entry is not None:
            category = entry.category or "not_generated"
            reason = _reason_production(category, emp, row, label, cycle)
            if entry.status == MissedPayroll.STATUS_MOVED:
                pay_ranges = coverage.merge([*[(r.period_start, r.period_end) for r in rows_r], *unpaid])
        elif not active:
            if not worked and row is None:
                continue
            category, reason = "inactive", _reason_production("inactive", emp, row, label, cycle)
        elif parked_r:
            category, reason = "new_joiner", _reason_production("new_joiner", emp, parked_r[0], label, cycle)
            pay_ranges = coverage.merge([(r.period_start, r.period_end) for r in parked_r])
        elif worked:
            if not emp.salary_per_shift or emp.salary_per_shift <= 0:
                category, reason = "no_salary", _reason_production("no_salary", emp, row, label, cycle)
                detail = "Add the salary per shift on the employee's profile, then generate here."
            elif joined is not None and joined.year == year and joined.month == month:
                category, reason = "new_joiner", _reason_production("new_joiner", emp, row, label, cycle)
            else:
                category, reason = "not_generated", _reason_production("not_generated", emp, row, label, cycle)
        elif emp.id in uncleared:
            category, reason = "not_cleared", _reason_production("not_cleared", emp, row, label, cycle)
            n = uncleared[emp.id]
            detail = f"{n} payslip{'' if n == 1 else 's'} of periods ending in {label} not Cleared."
        else:
            continue
        if pay_ranges is None:
            pay_ranges = unpaid
        if detail is None and worked and category in ("not_generated", "new_joiner", "inactive"):
            detail = f"Worked {len(worked)} day{'' if len(worked) == 1 else 's'} that no payroll pays yet."
            if category == "not_generated" and cycle:
                # the likeliest reason: the cycle's period holding these days is simply not generated yet
                detail += f" If the {cycle} period with these days is not generated yet, generate it on the Production Payroll instead."
        ok, why = _can_generate(category, entry, emp.salary_per_shift, month_ok)
        if ok:
            why = engine.hold_problem(rows_r, entry) or engine.month_problem(emp, month, year, waiting.get(emp.id, []))
            ok = why is None
        out[emp.id] = _row(
            emp,
            engine.KIND_PRODUCTION,
            category,
            reason,
            detail,
            payroll=_payroll_json(row),
            entry=entry_json(entry),
            canGenerate=ok,
            cannotGenerate=why,
            payDays={
                "ranges": engine.ranges_json(pay_ranges),
                "text": coverage.fmt_ranges(pay_ranges) if pay_ranges else "",
                "days": coverage.day_count(pay_ranges),
                "worked": len(worked),
            },
        )
    return out


def _reason_production(category: str, emp, row: Payroll | None, label: str, cycle: str | None) -> str:
    joined = parse_join_date(emp.join_date)
    if category == "new_joiner" and row is not None:
        return (
            f"New joiner waiting in the {CYCLE_LABELS.get(row.pay_cycle or '', 'period')} period "
            f"{coverage.fmt_range(row.period_start, row.period_end)} (New Joiners)."
        )
    return {
        "no_salary": "No salary per shift on the profile (salary not fixed): the payroll could not work it out.",
        "new_joiner": (
            f"New joiner (joined {joined:%d %b %Y}): worked days of {label} no payroll pays yet."
            if joined
            else f"New joiner: worked days of {label} no payroll pays yet."
        ),
        "not_cleared": f"Paid by the Production Payroll in {label} but not marked Cleared.",
        "not_generated": (
            f"Worked days of {label} that no payroll pays yet ({cycle} cycle)."
            if cycle
            else f"Worked days of {label} that no payroll pays yet: no production pay cycle assigned."
        ),
        "inactive": "Inactive worker: the payroll leaves inactive workers out.",
        "on_hold": f"Salary on hold in a finalized period of {label}: moved here from the period's Hold page.",
    }[category]


# ─────────────────────────────────────────────────────────────────────────────
#  The page
# ─────────────────────────────────────────────────────────────────────────────


def kind_filter(kind: str) -> Q:
    if kind == engine.KIND_PRODUCTION:
        return Q(employment_type=Employee.EMPLOYMENT_TYPE_PRODUCTION)
    return ~Q(employment_type=Employee.EMPLOYMENT_TYPE_PRODUCTION)


def classify(kind: str, emps, month: int, year: int) -> dict[int, dict]:
    if kind == engine.KIND_PRODUCTION:
        return classify_production(emps, month, year)
    return staff_entries(emps, month, year)


def summary(rows: list[dict]) -> dict:
    by_category = {c: 0 for c in CATEGORIES}
    by_status = {s: 0 for s, _l in MissedPayroll.STATUS_CHOICES}
    net = {s: 0.0 for s, _l in MissedPayroll.STATUS_CHOICES}
    for r in rows:
        by_category[r["category"]] = by_category.get(r["category"], 0) + 1
        entry = r.get("entry")
        if entry:
            by_status[entry["status"]] = by_status.get(entry["status"], 0) + 1
            net[entry["status"]] = net.get(entry["status"], 0.0) + (entry["net"] or 0)
    by_origin = {o: 0 for o in MOVED_FROM}
    for r in rows:
        if r.get("movedFrom") in by_origin:
            by_origin[r["movedFrom"]] += 1
    return {
        "total": len(rows),
        "active": sum(1 for r in rows if r["status"] == "active"),
        "inactive": sum(1 for r in rows if r["status"] != "active"),
        "byCategory": by_category,
        "byStatus": by_status,
        "netByStatus": {k: round(v, 2) for k, v in net.items()},
        # staff: how many were moved from each Staff Payroll page (production: all 0)
        "byMovedFrom": by_origin,
    }


def main_generated(kind: str, month: int, year: int) -> bool:
    """Has the regular payroll worked out anyone for the month yet (so the page can say it has not run at all)?"""
    if kind == engine.KIND_PRODUCTION:
        return Payroll.objects.filter(
            salary_mode=Payroll.SALARY_MODE_SHIFT, period_start__isnull=False, month=month, year=year
        ).exists()
    return month_workflow.staff_month(month, year).exclude(source=Payroll.SOURCE_MISSED_PAYROLL).exists()
