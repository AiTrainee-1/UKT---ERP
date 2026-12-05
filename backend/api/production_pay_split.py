"""The production salary structure on the payroll OUTPUTS (owner 2026-12-05): what each part of a production payroll paid.

A production worker's Overall Shift Salary is the Per-Day Shift Salary + Others (salary_revision/production_split.py). Pay is
unchanged (earned shifts x the Overall Shift Salary); a production payroll generated from 5 Dec 2026 records the split of
what it paid in its slip's breakdown (`rateSplit`). Every payslip, statement, report and page shows the two parts from
there. This module reads that record for the outputs, read-only:

    split_of(bd, gross, rate)   one payroll's {shiftSalary, others, overall, shiftSalaryAmount, othersAmount}; a row worked
                                out before the structure existed (no rateSplit) paid the whole rate as Per-Day Shift Salary
                                and 0 Others, exactly what it paid (production_split.of_breakdown). The two amounts always
                                add up to the payroll's own gross when it is given.
    merge(splits)               several rows of one worker as one line (a BiWeekly / Monthly window, a Missed Payroll entry
                                of several parts): the amounts added up, a rate kept only when every row had the same one
                                (else None: "rates differ").
    earning_lines(shifts, s)    the payslip's earnings lines: "Per-Day Shift Salary (6 shifts x 350.00)" always and
                                "Others (6 shifts x 100.00)" when it paid anything (a zero line is left out, as every slip
                                leaves out a zero allowance).
    for_payrolls(payrolls)      {payroll id: split} for many production payrolls from their slips, in one query that reads
                                only the few breakdown keys it needs (never the day-by-day list).

Nothing here touches the database at import time.
"""

from __future__ import annotations

from decimal import Decimal

from .salary_revision import production_split

ZERO = Decimal("0")
_TWO = Decimal("0.01")
RATE_KEYS = ("shiftSalary", "others", "overall")
AMOUNT_KEYS = ("shiftSalaryAmount", "othersAmount")
SHIFT_LABEL = production_split.LABELS[production_split.SHIFT]  # "Per-Day Shift Salary"
OTHERS_LABEL = production_split.LABELS[production_split.OTHERS_KEY]  # "Others"
OVERALL_LABEL = production_split.OVERALL_LABEL  # "Overall Shift Salary"


def _d(value) -> Decimal:
    try:
        return Decimal(str(value)) if value is not None else ZERO
    except Exception:
        return ZERO


def _f(value) -> float | None:
    return None if value is None else float(_d(value).quantize(_TWO))


def _reconcile(out: dict, gross) -> dict:
    """Make the two amounts add up to `gross` (to the paisa): a row whose saved gross no longer matches its breakdown is
    split in the rates' proportion (the whole gross to the Per-Day Shift Salary when the rates are unknown)."""
    g = _d(gross).quantize(_TWO)
    if (_d(out["shiftSalaryAmount"]) + _d(out["othersAmount"])).quantize(_TWO) == g:
        return out
    shift, others = out.get("shiftSalary"), out.get("others")
    total = _d(shift) + _d(others)
    if shift is not None and others is not None and total > 0:
        shift_amount = (g * _d(shift) / total).quantize(_TWO)
    else:
        shift_amount = g
    out["shiftSalaryAmount"], out["othersAmount"] = float(shift_amount), float(g - shift_amount)
    return out


def split_of(bd, gross=None, rate=None) -> dict:
    """The rate split one production payroll / slip paid (see the module docstring). `bd` is the slip's breakdown (or
    None), `gross` the payroll's saved gross wages and `rate` its Overall Shift Salary, used only when the breakdown does
    not say (a row with no breakdown at all: the whole rate and gross as Per-Day Shift Salary)."""
    if isinstance(bd, dict) and bd:
        out = production_split.of_breakdown(bd)
        block = bd.get("rateSplit")
        if isinstance(block, dict) and "shiftSalary" in block:
            for key in RATE_KEYS:  # a merged row keeps "rates differ" (None) instead of a made-up 0
                if block.get(key) is None:
                    out[key] = None
        else:
            if not out["shiftSalary"] and rate:
                out["shiftSalary"] = out["overall"] = float(_d(rate))
            if not out["shiftSalaryAmount"] and gross is not None:
                out["shiftSalaryAmount"] = float(_d(gross))
    else:
        r = _f(rate) if rate else None
        out = {
            "shiftSalary": r,
            "others": 0.0 if r is not None else None,
            "overall": r,
            "shiftSalaryAmount": float(_d(gross)),
            "othersAmount": 0.0,
        }
    return _reconcile(out, gross) if gross is not None else out


def merge(splits) -> dict | None:
    """Several rows' splits as one (see the module docstring); None when there is none."""
    splits = [s for s in splits if s]
    if not splits:
        return None
    out: dict = {}
    for key in RATE_KEYS:
        values = {s.get(key) for s in splits}
        out[key] = values.pop() if len(values) == 1 else None
    for key in AMOUNT_KEYS:
        out[key] = float(sum((_d(s.get(key)) for s in splits), ZERO))
    return out


def _plain(value) -> str:
    d = _d(value)
    return str(int(d)) if d == d.to_integral_value() else f"{d.normalize():f}"


def _times(shifts, rate) -> str:
    count = f"{_plain(shifts)} shift{'' if _d(shifts) == 1 else 's'}"
    return f"{count} x {_d(rate):,.2f}" if rate is not None else count


def earning_lines(shifts, split: dict) -> list[tuple[str, str, Decimal]]:
    """[(key, label, amount)]: the Per-Day Shift Salary line, and the Others line when it paid anything."""
    lines = [
        ("shift_salary", f"{SHIFT_LABEL} ({_times(shifts, split.get('shiftSalary'))})", _d(split["shiftSalaryAmount"]))
    ]
    if _d(split.get("othersAmount")):
        lines.append(("others", f"{OTHERS_LABEL} ({_times(shifts, split.get('others'))})", _d(split["othersAmount"])))
    return lines


def rate_text(split: dict | None) -> str:
    """'450.00 (350.00 + 100.00)', or just the overall rate when Others is 0 / unknown ('-' with no rate)."""
    if not split or split.get("overall") is None:
        return "-"
    text = f"{_d(split['overall']):,.2f}"
    if split.get("others"):
        text += f" ({_d(split['shiftSalary']):,.2f} + {_d(split['others']):,.2f})"
    return text


def for_payrolls(payrolls) -> dict[int, dict | None]:
    """{payroll id: its split} for production payrolls (period rows), from their slips' breakdowns in one query; None for
    a payroll with no slip breakdown."""
    from django.db.models import Q

    from .models import SalarySlip

    rows = [p for p in payrolls if getattr(p, "period_start", None) is not None]
    if not rows:
        return {}
    cond = Q()
    for start, end in {(p.period_start, p.period_end) for p in rows}:
        cond |= Q(period_start=start, period_end=end)
    found: dict[tuple, dict] = {}
    for s in (
        SalarySlip.objects.filter(employee_id__in={p.employee_id for p in rows})
        .filter(cond)
        .values(
            "employee_id",
            "period_start",
            "period_end",
            "breakdown_details__rateSplit",
            "breakdown_details__salaryPerShift",
            "breakdown_details__earnings__salaryPerShift",
            "breakdown_details__earnings__grossSalary",
        )
        .order_by("id")
    ):
        bd = {
            "rateSplit": s["breakdown_details__rateSplit"],
            "salaryPerShift": s["breakdown_details__salaryPerShift"],
            "earnings": {
                "salaryPerShift": s["breakdown_details__earnings__salaryPerShift"],
                "grossSalary": s["breakdown_details__earnings__grossSalary"],
            },
        }
        if bd["rateSplit"] is None:
            bd.pop("rateSplit")
        has_any = any(v is not None for v in (bd.get("rateSplit"), bd["salaryPerShift"], *bd["earnings"].values()))
        found[(s["employee_id"], s["period_start"], s["period_end"])] = bd if has_any else None
    out: dict[int, dict | None] = {}
    for p in rows:
        bd = found.get((p.employee_id, p.period_start, p.period_end))
        out[p.id] = split_of(bd, gross=p.gross_salary) if bd else None
    return out
