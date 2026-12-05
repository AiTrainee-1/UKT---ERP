"""Production Tiffin Allowance: the rule (Settings -> Production Payroll -> Tiffin Allowance) and the Tiffin Allowance tab of
every production pay cycle (owner 2026-12-05; how the allowance is worked out and paid is api/production_tiffin.py).

    GET /api/production-tiffin-settings               the rule (company-wide; the built-in default until it is saved)
    PUT /api/production-tiffin-settings               {enabled?, minShifts?, amountPerDay?, categories?}: save it
    GET /api/payroll/production/tiffin?cycle=&periodStart=&periodEnd=[&category=]
                                                       each worker of the period: the shifts of every day, the days that
                                                       earn the allowance, what the payroll holds and what the rule gives

READ-ONLY apart from the rule: the tab reads the payroll rows and their stored day-by-day breakdowns, nothing is worked out
again and nothing is saved. A saved rule changes no payroll either: a draft week follows it when it is generated again (the
tab says "Regenerate" where the payroll holds a different amount), a finalized or paid week keeps what it paid ("Locked").
The rule is one answer for the whole company, so a branch login may read it but not change it.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .audit_utils import log_action
from .auth import require_hr
from .branch_scope import get_branch_scope
from .models import Payroll
from .payroll_insights import KIND_PRODUCTION, breakdown_of, ddmmyyyy, full_name, slip_key, slips_for
from .payroll_insights_views import ScopeError, consolidated_window, parse_scope, scope_payrolls
from .production_tiffin import (
    CATEGORY_LABELS,
    TiffinRule,
    TiffinRuleError,
    describe,
    money,
    parse_rule,
    row_category,
    save_rule,
    stored_block,
)
from .view_common import error_response as _error

ZERO = Decimal("0")

# The states of a worker's line on the tab (the page colours and explains each)
STATE_INCLUDED = "included"  # the payroll holds what the rule gives (some days earned it)
STATE_NONE = "none"  # no day reached the minimum shifts: nothing to pay, nothing paid
STATE_REGENERATE = "regenerate"  # a draft holding a different amount: generating the week again brings it in line
STATE_LOCKED = "locked"  # a finalized / paid week holding a different amount: it keeps what it paid
STATE_NOT_APPLICABLE = "not_applicable"  # the rule does not cover the worker's pay category
STATE_OFF = "off"  # the rule is switched off


def _actor(request: Request) -> str:
    from .auth import get_hr_display_name

    return get_hr_display_name(request) or "HR"


def _rule_json(rule: TiffinRule) -> dict:
    return {**rule.json(), "summary": describe(rule), "categoryLabels": CATEGORY_LABELS}


@api_view(["GET", "PUT"])
@require_hr
def production_tiffin_settings(request: Request) -> Response:
    """GET / PUT /api/production-tiffin-settings: the Tiffin Allowance rule (module notes)."""
    rule = TiffinRule.current()
    if request.method == "GET":
        return Response({"rule": _rule_json(rule), "companyWide": True, "canEdit": get_branch_scope(request) is None})
    if get_branch_scope(request) is not None:
        return Response(
            {
                "error": "company_wide_rule",
                "message": "The Tiffin Allowance is one rule for the whole company. Ask an administrator to change it.",
            },
            status=403,
        )
    try:
        wanted = parse_rule(request.data, rule)
    except TiffinRuleError as exc:
        return _error(str(exc), 400)
    saved = save_rule(wanted, _actor(request), timezone.now())
    log_action(
        request,
        "update",
        "Settings",
        1,
        f"Production Payroll -> Tiffin Allowance: {describe(rule)} -> {describe(saved)}",
        old_values=rule.stored(),
        new_values=saved.stored(),
    )
    return Response({"rule": _rule_json(saved), "companyWide": True, "canEdit": True})


# ─────────────────────────────────────────────────────────────────────────────
#  The tab
# ─────────────────────────────────────────────────────────────────────────────


def _frozen(payroll: Payroll) -> bool:
    from .production_period_workflow import row_frozen

    return payroll.payment_status == Payroll.PAYMENT_PAID or row_frozen(payroll)


def _day_rows(slip, rule: TiffinRule, category: str | None) -> tuple[list[dict], list[str], Decimal, dict | None]:
    """A weekly row's days from its stored breakdown: {date, shifts, inProgress, tiffin (what the row was paid for the
    day)}, the dates the CURRENT rule gives the allowance for, that amount, and the row's stored "tiffin" block."""
    bd = breakdown_of(slip) or {}
    days = bd.get("days") or []
    out = []
    for d in days:
        out.append(
            {
                "date": str(d.get("date"))[:10],
                "shifts": float(d.get("shiftsEarned") or 0),
                "inProgress": bool(d.get("inProgress")),
                "status": d.get("status") or "",
                "tiffin": float(d.get("tiffin") or 0),
            }
        )
    now = rule.work_out(days, category)
    return out, list(now.dates), now.amount, stored_block(bd)


def _state(rule: TiffinRule, applicable: bool, included: Decimal, earned: Decimal, frozen: bool) -> str:
    if included != earned:
        return STATE_LOCKED if frozen else STATE_REGENERATE
    if included > ZERO:
        return STATE_INCLUDED
    if not rule.enabled:
        return STATE_OFF
    if not applicable:
        return STATE_NOT_APPLICABLE
    return STATE_NONE


def _unit(emp) -> dict:
    branch = getattr(emp, "branch", None)
    if branch is None:
        return {"id": None, "code": "", "name": "No unit"}
    return {"id": branch.id, "code": branch.code or "", "name": branch.name or ""}


def worker_lines(payrolls: list[Payroll], rule: TiffinRule) -> list[dict]:
    """One line per worker: their weekly rows of the period added up (a BiWeekly / Monthly window has several)."""
    slips = slips_for(payrolls) if payrolls else {}
    by_worker: dict[int, list[Payroll]] = {}
    for p in payrolls:
        by_worker.setdefault(p.employee_id, []).append(p)
    lines = []
    for rows in by_worker.values():
        rows.sort(key=lambda p: (p.period_start or date.min, p.id))
        emp = rows[0].employee
        days: list[dict] = []
        eligible_now: list[str] = []
        earned = included = ZERO
        frozen_rows = 0
        states = []
        weeks = []
        rates = set()
        for p in rows:
            category = row_category(p) or getattr(emp, "production_pay_cycle", None)
            row_days, dates, amount, block = _day_rows(slips.get(slip_key(p)), rule, category)
            held = money(p.tiffin_allowance or 0)
            frozen = _frozen(p)
            frozen_rows += 1 if frozen else 0
            applicable = rule.applies_to(category)
            states.append(_state(rule, applicable, held, amount, frozen))
            days.extend(row_days)
            eligible_now.extend(dates)
            earned += amount
            included += held
            if block and block.get("amountPerDay") and held > ZERO:
                rates.add(float(block["amountPerDay"]))
            weeks.append(
                {
                    "payrollId": p.id,
                    "periodStart": p.period_start.isoformat() if p.period_start else None,
                    "periodEnd": p.period_end.isoformat() if p.period_end else None,
                    "category": category,
                    "status": p.status,
                    "paymentStatus": p.payment_status,
                    "frozen": frozen,
                    "included": float(held),
                    "earned": float(amount),
                    "eligibleDays": len(dates),
                    "storedDays": (block or {}).get("eligibleDays"),
                    "state": states[-1],
                }
            )
        # the worker's line takes the state that needs attention first
        for wanted in (STATE_REGENERATE, STATE_LOCKED, STATE_INCLUDED, STATE_NOT_APPLICABLE, STATE_OFF, STATE_NONE):
            if wanted in states:
                state = wanted
                break
        paid_dates = [d["date"] for d in days if d["tiffin"] > 0]
        lines.append(
            {
                "employeeId": emp.id,
                "code": emp.employee_code,
                "name": full_name(emp),
                "department": getattr(getattr(emp, "department", None), "name", None) or "No department",
                "designation": getattr(getattr(emp, "designation", None), "name", None) or "",
                "unit": _unit(emp),
                "category": weeks[-1]["category"],
                "periodStart": weeks[0]["periodStart"],
                "periodEnd": weeks[-1]["periodEnd"],
                "days": sorted(days, key=lambda d: d["date"]),
                "totalShifts": round(sum(d["shifts"] for d in days), 2),
                "eligibleDates": sorted(eligible_now),
                "eligibleDays": len(eligible_now),
                "paidDates": sorted(paid_dates),
                "amountPerDay": (sorted(rates)[0] if len(rates) == 1 else None)
                if rates
                else float(rule.amount_per_day),
                "earned": float(earned),
                "included": float(included),
                "difference": float(earned - included),
                "state": state,
                "frozen": frozen_rows == len(rows),
                "weeks": weeks,
            }
        )
    lines.sort(key=lambda r: (r["unit"]["code"] or "~", r["department"], r["code"] or ""))
    return lines


def _period_payrolls(request: Request, scope) -> list[Payroll]:
    if consolidated_window(scope):
        from .production_consolidation import statement_payrolls

        return statement_payrolls(request, scope.cycle, (scope.period_start, scope.period_end))
    from .production_period_workflow import MAIN_Q

    if scope.cycle == "weekly" and scope.category is None:
        scope.category = "weekly"  # the Weekly page lists the workers it pays (as its statement)
    return list(scope_payrolls(request, scope).filter(MAIN_Q))


@api_view(["GET"])
@require_hr
def production_tiffin_rows(request: Request) -> Response:
    """GET /api/payroll/production/tiffin?cycle=&periodStart=&periodEnd=[&category=&departmentId=&branchId=]
    The Tiffin Allowance tab: every worker of the period's payroll, their shifts day by day, the days that earn the
    allowance under the rule saved now, and what their payroll holds (module notes)."""
    try:
        scope = parse_scope(request, KIND_PRODUCTION)
    except ScopeError as exc:
        return _error(str(exc), 400)
    payrolls = _period_payrolls(request, scope)
    if scope.department_id is not None:
        payrolls = [p for p in payrolls if p.employee.department_id == scope.department_id]
    if scope.branch_id is not None:
        payrolls = [p for p in payrolls if p.employee.branch_id == scope.branch_id]
    rule = TiffinRule.current()
    lines = worker_lines(payrolls, rule)
    counts = {key: sum(1 for r in lines if r["state"] == key) for key in (
        STATE_INCLUDED, STATE_NONE, STATE_REGENERATE, STATE_LOCKED, STATE_NOT_APPLICABLE, STATE_OFF)}  # fmt: skip
    return Response(
        {
            "cycle": scope.cycle,
            "period": {
                "start": scope.period_start.isoformat(),
                "end": scope.period_end.isoformat(),
                "fromLabel": ddmmyyyy(scope.period_start),
                "toLabel": ddmmyyyy(scope.period_end),
            },
            "consolidated": consolidated_window(scope),
            "rule": _rule_json(rule),
            "rows": lines,
            "totals": {
                "workers": len(lines),
                "eligibleWorkers": sum(1 for r in lines if r["eligibleDays"] > 0),
                "eligibleDays": sum(r["eligibleDays"] for r in lines),
                "earned": float(sum((Decimal(str(r["earned"])) for r in lines), ZERO)),
                "included": float(sum((Decimal(str(r["included"])) for r in lines), ZERO)),
            },
            "counts": counts,
        }
    )
