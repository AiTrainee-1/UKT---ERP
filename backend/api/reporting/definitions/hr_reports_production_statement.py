"""HR Reports (category ``hr``): hr-production-salary-statement, the printed Production Salary Statement.

Owner 2026-11-06: "Just like all the improvements and upgrades we made to the Staff Payroll module yesterday, I want to
implement the same enhancements across all Production Payroll pages as well - Weekly, Biweekly and Monthly." The Staff
Payroll Export menu prints the Report Center's Salary Statement (hr-salary-statement); the Production Payroll pages now
print this report, in the same printed format, for one pay period of one pay cycle.

The figures are NOT worked out here: the rows come from the same builder as Production Payroll > Salary
(``payroll_statement_views.statement_rows`` for the very rows ``scope_payrolls`` lists for the cycle and period), so the
two can never disagree. Production pay itself (salary per shift x shifts) is untouched.

Columns (owner 2026-12-05: "match our printed Wages Statement", the company's own weekly sheet "HO - 26.11.2026 TO
02.12.2026"): S.NO, EmpName, Designation, EmpId | Wages / Shift | one column per day of the period with the shifts it earned
("26" over "Thu"; a BiWeekly / Monthly window, or any period longer than 16 days, gets one column per WEEK instead) |
T.Shift | Wages: Shift Salary, Others | Allowance: Tiffin Expenses, Incentive Amount | Gross Wages | Deductions: ESI, PF,
Advance, Others | Total Deduct | Net Salary | Remarks | Sign (empty: the worker signs there) | Unit (Excel only). Wages /
Shift = the Overall Shift Salary; the Wages group (owner 2026-12-05, the salary structure) = what its Per-Day Shift Salary
and Others parts earned (T.Shift x each part, adding up to T.Shift x Wages / Shift; a payroll generated before the
structure, or a worker with no split recorded, earned it all as Shift Salary). Tiffin Expenses = the Tiffin Allowance
(production_tiffin.py); Incentive Amount = HR's Excess - Detection; Gross Wages = Shift Salary + Others + Tiffin +
Incentive (the statement's E salary); Advance = the advance and term-loan repayments recovered from this period's pay; Others = the late
deduction, any deduction HR added and TDS. A day the payslip does not pay (after a change of pay cycle) is blank. The
files print the title "Wages Statement From dd-mm-yyyy To dd-mm-yyyy", the company's name on each unit's band and the
group headings Allowance / Deductions over their columns. The same format
rules as the staff statement (its docstring has every owner decision): unit by unit (head office first, units by name, no
unit last; a unit login sees its own unit only), each unit on a fresh PDF page with "(contd.)" bands, same-name
departments merged into one heading per unit, department sub totals with one blank row between departments, the unit's
totals block (head count + every money column) and Final Summary, the grand TOTAL, the signatures (Prepared By, Checked
By, HRM, Auditor, MD), the PF, ESI & TDS details at the very end, ESI and NET rounded UP to the next rupee (Total
Deduction adds the rounded ESI), ACTIVE employees only, the day columns not added up.

Which period: the Pay cycle filter (Weekly / BiWeekly / Monthly) and the Pay period dates. The Payroll tab sends the
period's own first and last day. In the Report Center any day of the period is enough (From = To): the period of that
cycle that holds the dates is printed. Dates that touch two or more generated periods are refused with the periods named
(pick dates inside one); left empty, the latest generated period of the cycle is printed. The filters echo (screen, file
header, audit log) names the period printed.

Gated on ``production_payroll.exports`` (the Payroll tab's Export; a role that never set it follows ``production_payroll``,
so nothing changed for an existing role).

The period workflow (owner 2026-11-16, production_period_workflow.py): a worker parked in the period's New Joiners (joined
during the period, or moved here from another cycle, not added to the payroll yet) is NOT on the statement (scope_payrolls
leaves them out, as the staff statement leaves a parked new joiner out); a note says how many are waiting.

Weekly source of truth (owner 2026-12-04, production_consolidation.py): payroll is generated weekly for every worker and
each weekly row is stamped with the worker's pay category. Weekly prints the week's workers stamped WEEKLY (the ones the
Weekly page pays). BiWeekly / Monthly print the category's consolidated WINDOW (2 / 4 weekly periods from the category's
first week; any day of it is enough): ONE line per worker with the weeks added up (Remarks says how many weeks), the PF,
ESI & TDS details one line per week. An old per-cycle BiWeekly / Monthly period (history, generated before 4 Dec 2026)
still prints as before when its dates are given.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from django.db.models import Exists, OuterRef, Q

from api.models import Employee, Payroll
from api.payroll_insights import KIND_PRODUCTION, dec, ddmmyyyy, period_label, production_period, slip_key, slips_for
from api.payroll_insights_views import Scope, scope_payrolls
from api.payroll_statement_views import NO_DEPARTMENT, statement_rows
from api.production_cycles import CONSOLIDATED, CYCLE_LABELS, CYCLES

from .. import filters as F
from ..filters import ReportParamError
from ..registry import register
from ..types import CURRENCY, F_DATE_RANGE, INTEGER, NUMBER, TEXT, ColumnSpec, FilterSpec, ReportResult, ReportSpec
from .employees_master_base import join_date_of
from .hr_reports_salary_statement import (
    PAYMENT_OPTIONS,
    STATUTORY_SUM_KEYS,
    UNIT_COLUMN,
    round_up,
    statement_lines,
    statutory_section,
    unit_blocks,
)
from .hr_reports_salary_statement_files import StatementLayout

REPORT_ID = "hr-production-salary-statement"
CATEGORY = "hr"
# The Payroll tab's Export (production_payroll.exports, which follows production_payroll until a role sets it).
MODULES = ("production_payroll.exports",)

# The columns that always add up (sub totals, unit totals, TOTAL); each day (or week) column adds up too. The rate does not.
SUM_KEYS = (
    "shifts", "shiftSalary", "othersWages", "tiffin", "incentive", "eSalary", "esi", "pf", "advance", "others",
    "totalDeduction", "net",
)  # fmt: skip
# The longest period printed one column per day; a longer one (a BiWeekly / Monthly window) gets one column per week.
MAX_DAY_COLUMNS = 16
WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def _money_col(key: str, label: str, width: float = 1.3) -> ColumnSpec:
    return ColumnSpec(key, label, CURRENCY, width, total="sum" if key in SUM_KEYS else None)


def period_heads(start: date | None, end: date | None) -> list[tuple[str, str, date, date]]:
    """The shift columns of a period: (key, label, first day, last day) per day ("d1", "26\nThu") for a period of up to
    MAX_DAY_COLUMNS days, else per week of 7 days from the first day ("w1", "Week 1\n26 Nov")."""
    from datetime import timedelta

    if start is None or end is None or end < start:
        return []
    days = (end - start).days + 1
    if days <= MAX_DAY_COLUMNS:
        out = []
        for i in range(days):
            d = start + timedelta(days=i)
            out.append((f"d{i + 1}", f"{d.day}\n{WEEKDAYS[d.weekday()]}", d, d))
        return out
    out = []
    first = start
    i = 0
    while first <= end:
        last = min(end, first + timedelta(days=6))
        i += 1
        out.append((f"w{i}", f"Week {i}\n{first.day} {MONTHS[first.month - 1]}", first, last))
        first = last + timedelta(days=1)
    return out


def file_columns(heads) -> tuple[ColumnSpec, ...]:
    """The printed Wages Statement's columns (the module docstring), with the period's shift columns `heads`."""
    return (
        ColumnSpec("sno", "S.NO", INTEGER, 0.6, align="center"),
        ColumnSpec("name", "EmpName", TEXT, 3),
        ColumnSpec("designation", "Designation", TEXT, 2.2),
        ColumnSpec("code", "EmpId", TEXT, 1.1),
        _money_col("rate", "Wages / Shift", 1.1),
        *(ColumnSpec(key, label, NUMBER, 0.8, total="sum", align="right") for key, label, _a, _b in heads),
        ColumnSpec("shifts", "T.Shift", NUMBER, 1, total="sum"),
        # the Wages group (2026-12-05): what the Per-Day Shift Salary and Others parts of the rate earned
        _money_col("shiftSalary", "Shift Salary", 1.2),
        _money_col("othersWages", "Others", 1.1),
        _money_col("tiffin", "Tiffin Expenses", 1.2),
        _money_col("incentive", "Incentive Amount", 1.2),
        _money_col("eSalary", "Gross Wages"),
        _money_col("esi", "ESI", 1.1),
        _money_col("pf", "PF", 1.1),
        _money_col("advance", "Advance", 1.1),
        _money_col("others", "Others", 1.1),
        _money_col("totalDeduction", "Total Deduct"),
        _money_col("net", "Net Salary"),
        ColumnSpec("remarks", "Remarks", TEXT, 1.8),
        ColumnSpec("sign", "Sign", TEXT, 2.4),
        UNIT_COLUMN,
    )


# The report's columns before a run knows its period (the catalog): a Thursday-to-Wednesday week's seven day columns
COLUMNS = file_columns(period_heads(date(2026, 11, 26), date(2026, 12, 2)))


def sum_keys_of(heads) -> tuple[str, ...]:
    return (*(key for key, _l, _a, _b in heads), *SUM_KEYS)


def group_columns_of(columns) -> list[dict]:
    """What the department grouping adds up for its own sub totals."""
    return [{"key": c.key, "total": c.total} for c in columns]


# The files' cards: each unit's totals block (the head count and every money column; Net Salary highlighted) and the Final
# Summary (Total Employees, Gross Wages, Tiffin Expenses, Total Deduct, Net Pay).
FIGURE_ROWS = (
    (("Total Employees", None), ("Gross Wages", "eSalary"), ("Tiffin Expenses", "tiffin"),
     ("Incentive Amount", "incentive"), ("Net Salary", "net")),
    (("ESI", "esi"), ("PF", "pf"), ("Advance", "advance"), ("Others", "others"), ("Total Deduct", "totalDeduction")),
)  # fmt: skip
FINAL_FIGURES = (
    ("Total Employees", None),
    ("Gross Wages", "eSalary"),
    ("Tiffin Expenses", "tiffin"),
    ("Total Deduct", "totalDeduction"),
    ("Net Pay", "net"),
)
HEADER_GROUPS = (
    ("Wages", ("shiftSalary", "othersWages")),
    ("Allowance", ("tiffin", "incentive")),
    ("Deductions", ("esi", "pf", "advance", "others")),
)


def wages_title(start: date | None, end: date | None) -> str:
    if start is None or end is None:
        return "Wages Statement"
    return f"Wages Statement From {ddmmyyyy(start)} To {ddmmyyyy(end)}"


def layout_for(heads, start: date | None, end: date | None, *, company_name: str | None = None) -> StatementLayout:
    """The files' layout for a period: its sums (the shift columns included), cards, title, band and header groups. The
    company's name is read from the settings only when a run asks for it (`company_name=None`): never while the module is
    imported, because Django imports it (via the URLs) for every manage.py command, `migrate` included, before a new
    column of the settings table exists (2026-12-05: reading it at import stopped the server and `migrate` on deploy)."""
    if company_name is None:
        from api.reporting.branding import company

        company_name = company().name
    return StatementLayout(
        sum_keys=sum_keys_of(heads),
        statutory_sum_keys=STATUTORY_SUM_KEYS,
        figure_rows=FIGURE_ROWS,
        final_figures=FINAL_FIGURES,
        highlight="Net Salary",
        title=wages_title(start, end),
        band_prefix=company_name,
        header_groups=HEADER_GROUPS,
        roomy_rows=True,
    )


# The Thursday-to-Wednesday week's layout (the catalog's; a run builds its own with layout_for). Built WITHOUT touching
# the database: this line runs when the module is imported.
LAYOUT = layout_for(period_heads(date(2026, 11, 26), date(2026, 12, 2)), None, None, company_name="")

CYCLE_OPTIONS = tuple((c, CYCLE_LABELS[c]) for c in CYCLES)
PERIOD_FILTER = FilterSpec(
    "dateRange",
    F_DATE_RANGE,
    "Pay period",
    default="none",
    required=False,
    max_days=120,
    help="Any day of the pay period is enough (From = To). Left empty: the latest period generated for the cycle.",
)

# Where _run leaves the unit blocks and the layout for the PDF / Excel builders (ReportContext._cache: one run, one export)
PLAN_KEY = "production_statement_units"
LAYOUT_KEY = "production_statement_layout"


def report_values(v: dict) -> dict:
    """One worker's line in the report's columns, from the Production Salary Statement's own row `v`: every figure as the
    statement has it, except that ESI and NET are rounded UP to the next whole rupee and Total Deduction adds up the
    rounded ESI (PF + ESI + TDS + Advance + Others as printed), as on the staff statement."""
    esi = round_up(v.get("esi"))
    keep = (
        "code", "name", "designation", "rate", "shiftSalaryRate", "othersRate", "days", "worked", "absent", "shifts",
        "shiftSalaryAmount", "othersAmount", "eSalary", "pf", "tds", "advance", "others", "remarks",
    )  # fmt: skip
    return {
        **{k: v.get(k) for k in keep},
        "esi": esi,
        "net": round_up(v.get("net")),
        "totalDeduction": float(dec(v.get("totalDeduction")) - dec(v.get("esi")) + Decimal(str(esi))),
    }


def wages_values(v: dict, shift_cells: dict) -> dict:
    """One worker's line of the printed Wages Statement from their Production Salary Statement row `v` and their shifts per
    day (or week) column: Shift Salary and Others (what the Per-Day Shift Salary and Others parts of the rate earned),
    Tiffin Expenses, Incentive Amount (HR's Excess - Detection) and Gross Wages (= E salary) as the row has them, ESI and Net Salary rounded UP to the next rupee, Total Deduct adding up the rounded ESI, and Others
    holding TDS too (the PF, ESI & TDS details list TDS on its own)."""
    esi = round_up(v.get("esi"))
    return {
        "code": v.get("code"),
        "name": v.get("name"),
        "designation": v.get("designation"),
        "rate": v.get("rate"),
        **shift_cells,
        "shifts": v.get("shifts"),
        "shiftSalary": v.get("shiftSalaryAmount", v.get("wages")),
        "othersWages": v.get("othersAmount") or 0.0,
        "tiffin": v.get("tiffin") or 0.0,
        "incentive": v.get("bonus") or 0.0,
        "eSalary": v.get("eSalary"),
        "esi": esi,
        "pf": v.get("pf"),
        "advance": v.get("advance"),
        "others": float(dec(v.get("others")) + dec(v.get("tds"))),
        "totalDeduction": float(dec(v.get("totalDeduction")) - dec(v.get("esi")) + Decimal(str(esi))),
        "net": round_up(v.get("net")),
        "remarks": v.get("remarks"),
        "sign": "",
    }


def day_shifts(payroll, slip, heads) -> dict:
    """{column key: shifts} of one weekly row from its stored day-by-day breakdown: a day the row pays shows what it earned
    (0 included), a day it does not pay stays blank; a week column adds up the row's days inside that week."""
    from api.payroll_insights import breakdown_of

    days = {}
    for d in (breakdown_of(slip) or {}).get("days") or []:
        try:
            days[date.fromisoformat(str(d.get("date"))[:10])] = float(d.get("shiftsEarned") or 0)
        except (TypeError, ValueError):
            continue
    out: dict = {}
    for key, _label, first, last in heads:
        inside = [v for day, v in days.items() if first <= day <= last]
        out[key] = round(sum(inside), 2) if inside else None
    return out


def merge_shift_cells(parts: list[dict]) -> dict:
    """The shift cells of several weekly rows of one worker (a window) added up column by column (blank stays blank)."""
    out: dict = {}
    for part in parts:
        for key, value in part.items():
            if value is None:
                out.setdefault(key, None)
            else:
                out[key] = round((out.get(key) or 0.0) + value, 2)
    return out


# ── Which pay period ─────────────────────────────────────────────────────────


def _cycle_q(cycle: str) -> Q:
    """The production rows of a cycle, as scope_payrolls (and the Production Payroll pages) list them: generated on the
    cycle, or older rows with no cycle stamped whose employee is on it now."""
    return Q(pay_cycle=cycle) | Q(pay_cycle__isnull=True, employee__production_pay_cycle=cycle)


def resolve_period(ctx, cycle: str) -> tuple[date | None, date | None]:
    """(first day, last day) of the pay period to print (see the module docstring), or (None, None) when the cycle has no
    generated period at all in the caller's scope. Raises ReportParamError when the dates touch several periods."""
    generated = Payroll.objects.filter(salary_mode=Payroll.SALARY_MODE_SHIFT, period_start__isnull=False).filter(
        _cycle_q(cycle), ctx.emp_q("employee__")
    )
    d_from, d_to = ctx.date_from, ctx.date_to
    if d_from is None and d_to is None:
        latest = generated.order_by("-period_end", "-period_start").values_list("period_start", "period_end").first()
        return latest if latest else (None, None)
    d_from, d_to = d_from or d_to, d_to or d_from
    periods = sorted(
        set(generated.filter(period_start__lte=d_to, period_end__gte=d_from).values_list("period_start", "period_end"))
    )
    if (d_from, d_to) in periods:
        return d_from, d_to
    if len(periods) == 1:
        return periods[0]
    if not periods:
        return d_from, d_to  # nothing generated for these dates: an empty statement that says so
    names = ", ".join(period_label(a, b) for a, b in periods[:6]) + (" ..." if len(periods) > 6 else "")
    raise ReportParamError(
        f"These dates touch {len(periods)} {CYCLE_LABELS[cycle]} pay periods ({names}). Pick dates inside one period.",
        "dateFrom",
    )


def _window_of(ctx, cycle: str) -> tuple[date, date] | None:
    """BiWeekly / Monthly (2026-12-04): the consolidated window to print, or None to print an old per-cycle period instead
    (its dates were given, or nothing newer exists). No dates: the window holding the latest weekly row stamped with the
    category, when it is newer than every old per-cycle period. Raises ReportParamError for dates touching two windows."""
    from api.production_consolidation import windows_for
    from api.production_period import InvalidPeriodConfig
    from api.user_settings import settings_for

    try:
        wins = windows_for(settings_for(ctx.request), cycle)
    except InvalidPeriodConfig:
        return None
    stamped = Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle="weekly", pay_category=cycle, period_start__isnull=False
    ).filter(ctx.emp_q("employee__"))
    old = Payroll.objects.filter(
        salary_mode=Payroll.SALARY_MODE_SHIFT, pay_cycle=cycle, period_start__isnull=False
    ).filter(ctx.emp_q("employee__"))
    d_from, d_to = ctx.date_from, ctx.date_to
    if d_from is None and d_to is None:
        latest = stamped.order_by("-period_end").values_list("period_end", flat=True).first()
        latest_old = old.order_by("-period_end").values_list("period_end", flat=True).first()
        if latest is None or (latest_old is not None and latest_old >= latest):
            return None
        return wins.window_of(latest)
    d_from, d_to = d_from or d_to, d_to or d_from
    if old.filter(period_start__lte=d_to, period_end__gte=d_from).exists():
        return None  # an old per-cycle period of history holds these dates
    first, last = wins.window_of(d_from), wins.window_of(d_to)
    if first != last:
        raise ReportParamError(
            f"These dates touch two {CYCLE_LABELS[cycle]} windows ({period_label(*first)} and {period_label(*last)}). "
            "Pick dates inside one window.",
            "dateFrom",
        )
    return first


def _window_run(ctx, cycle: str, window: tuple[date, date]) -> ReportResult:
    """The consolidated window's statement: one line per worker, the weeks added up (production_consolidation)."""
    from api.production_consolidation import combine_values, statement_payrolls

    label = CYCLE_LABELS[cycle]
    start, end = window
    ctx.params["date_from"], ctx.params["date_to"] = start, end
    emp_ids = set(
        Employee.objects.filter(ctx.emp_q(), status="active", employment_type="production").values_list("id", flat=True)
    )
    payrolls = [p for p in statement_payrolls(ctx.request, cycle, window) if p.employee_id in emp_ids]
    payment = ctx.params.get("paymentStatus")
    if payment:
        payrolls = [p for p in payrolls if p.status == payment]
    payrolls = payrolls[: ctx.row_limit]
    info = production_period(start, end, cycle)
    statement, no_slip, mismatched = statement_rows(payrolls, KIND_PRODUCTION, info) if payrolls else ({}, 0, 0)
    reps, combined, weekly = combine_values(payrolls, statement) if payrolls else ([], {}, {})
    heads = period_heads(start, end)
    columns = file_columns(heads)
    sum_keys = sum_keys_of(heads)
    slips = slips_for(payrolls) if payrolls else {}
    by_id = {p.id: p for p in payrolls}
    values = {}
    for rep in reps:
        weeks = [by_id[w["payrollId"]] for w in weekly.get(rep.id, []) if w["payrollId"] in by_id]
        cells = merge_shift_cells([day_shifts(p, slips.get(slip_key(p)), heads) for p in weeks])
        values[rep.id] = wages_values(combined[rep.id], cells)
    blocks = unit_blocks(reps, values, sum_keys, group_columns_of(columns))
    ordered = [
        {**r["values"], "_payrollId": r["payrollId"]}
        for block in blocks
        for group in block.groups
        for r in group["rows"]
    ]
    rows = statement_lines(blocks, sum_keys)
    if ctx.purpose in ("xlsx", "pdf"):
        ctx._cache[PLAN_KEY] = blocks
        ctx._cache[LAYOUT_KEY] = layout_for(heads, start, end)
    weeks = sorted({(p.period_start, p.period_end) for p in payrolls})
    notes = [
        f"Production Salary Statement From {ddmmyyyy(start)} To {ddmmyyyy(end)} ({label} window): the WEEKLY payroll of "
        f"the {label} workers added up per worker (payroll is generated and finalized week by week on the Weekly page; "
        f"the {label} page pays the window). Each line is the sum of the worker's weeks"
        + (f" ({', '.join(period_label(a, b) for a, b in weeks)})" if weeks else "")
        + "; Remarks says how many weeks.",
        "Sub totals, the unit totals and the total line add up the shift columns (each week and T.Shift) and the money "
        "columns (Shift Salary to Net Salary); the rate is not added up.",
        "Only ACTIVE workers in the window's payroll are listed (held workers and workers waiting in New Joiners are "
        "not); nothing is calculated or saved here.",
        *column_notes(),
    ]
    if not payrolls:
        notes.append(f"No {label} weekly payroll is in this window yet for this selection.")
    if no_slip:
        notes.append(
            f"{no_slip} weekly payroll(s) have no stored day-by-day breakdown, so their day counts come from the payroll "
            "record instead."
        )
    if mismatched:
        notes.append(
            f"For {mismatched} weekly payroll(s) Net Salary is the saved payroll figure, which differs from Gross Wages - "
            "Total Deduct: the payroll was edited after it was generated."
        )
    sections = []
    if ctx.purpose in ("xlsx", "pdf") and payrolls:
        # PF, ESI & TDS one line per worker per week (each week's slip holds its own wages and rates)
        week_order = [{"_payrollId": w["payrollId"]} for v in ordered for w in weekly.get(v["_payrollId"], [])]
        sections = [statutory_section(payrolls, week_order, slips, production=True)]
    return ReportResult(rows=rows, columns=list(columns), notes=notes, sections=sections)


def _parked_count(ctx, cycle: str, start: date, end: date) -> int:
    """Payrolls of the period, in the report's scope, parked in New Joiners (not on the statement until added)."""
    return (
        Payroll.objects.filter(
            salary_mode=Payroll.SALARY_MODE_SHIFT,
            period_start=start,
            period_end=end,
            new_joiner_parked=True,
            employee__status="active",
        )
        .filter(_cycle_q(cycle), ctx.emp_q("employee__"))
        .count()
    )


def _no_payroll_count(ctx, cycle: str, start: date, end: date) -> int:
    """Active production employees on the cycle, in the report's scope, who had joined by the period's last day and have
    no payroll for the period."""
    has_payroll = Payroll.objects.filter(
        employee_id=OuterRef("pk"), salary_mode=Payroll.SALARY_MODE_SHIFT, period_start=start, period_end=end
    )
    missing = (
        Employee.objects.filter(ctx.emp_q(), status="active", employment_type="production", production_pay_cycle=cycle)
        .annotate(has_payroll=Exists(has_payroll))
        .filter(has_payroll=False)
        .values_list("join_date", flat=True)
    )
    count = 0
    for text in missing:
        joined, _state = join_date_of(SimpleNamespace(join_date=text))  # it only reads the text field
        if joined is None or joined <= end:
            count += 1
    return count


# ── The report ────────────────────────────────────────────────────────────────


def build_statement_pdf(ctx, out) -> bytes:
    from .hr_reports_salary_statement_files import statement_pdf

    return statement_pdf(out, ctx._cache.get(PLAN_KEY), ctx._cache.get(LAYOUT_KEY) or LAYOUT)


def build_statement_xlsx(ctx, out) -> bytes:
    from .hr_reports_salary_statement_files import statement_xlsx

    return statement_xlsx(out, ctx._cache.get(PLAN_KEY), ctx._cache.get(LAYOUT_KEY) or LAYOUT)


def _run(ctx) -> ReportResult:
    cycle = ctx.params.get("cycle") or CYCLES[0]
    label = CYCLE_LABELS[cycle]
    if cycle in CONSOLIDATED:
        window = _window_of(ctx, cycle)
        if window is not None:
            return _window_run(ctx, cycle, window)
    start, end = resolve_period(ctx, cycle)
    payrolls: list = []
    if start is not None:
        # The filters echo (screen, file header, audit log) is read from these params after the run: it names the
        # period printed, also when the dates were left empty or named only a day of it.
        ctx.params["date_from"], ctx.params["date_to"] = start, end
        # Weekly (2026-12-04): the workers the Weekly page pays (stamped Weekly); the week also holds the other categories
        scope = Scope(
            kind=KIND_PRODUCTION,
            cycle=cycle,
            period_start=start,
            period_end=end,
            category="weekly" if cycle == "weekly" else None,
        )
        qs = (
            scope_payrolls(ctx.request, scope)
            .defer("employee__password_hash")
            .filter(ctx.emp_q("employee__"))
            # active employees only, as on the staff statement
            .filter(employee__status="active")
        )
        payment = ctx.params.get("paymentStatus")
        if payment:
            qs = qs.filter(status=payment)
        payrolls = list(qs[: ctx.row_limit])

    info = production_period(start, end, cycle) if start is not None else None
    statement, no_slip, mismatched = statement_rows(payrolls, KIND_PRODUCTION, info) if payrolls else ({}, 0, 0)
    heads = period_heads(start, end)
    columns = file_columns(heads)
    sum_keys = sum_keys_of(heads)
    slips = slips_for(payrolls) if payrolls else {}
    values = {p.id: wages_values(statement[p.id], day_shifts(p, slips.get(slip_key(p)), heads)) for p in payrolls}
    blocks = unit_blocks(payrolls, values, sum_keys, group_columns_of(columns))
    ordered = [
        {**r["values"], "_payrollId": r["payrollId"]}
        for block in blocks
        for group in block.groups
        for r in group["rows"]
    ]
    rows = statement_lines(blocks, sum_keys)
    if ctx.purpose in ("xlsx", "pdf"):
        ctx._cache[PLAN_KEY] = blocks  # the files draw the units from these
        ctx._cache[LAYOUT_KEY] = layout_for(heads, start, end)

    notes = []
    if start is None:
        notes.append(f"No {label} production payroll has been generated yet for this selection.")
    else:
        notes += [
            f"Production Salary Statement From {ddmmyyyy(start)} To {ddmmyyyy(end)} ({label} pay period): production "
            "payroll unit by unit (the head office first, employees with no unit last), one line per worker under the "
            "department heading, in employee-code order, with the serial number running on across the unit's "
            "departments. The pay and deductions are the same figures as Production Payroll > Salary.",
            "Sub totals, the unit totals and the total line add up the shift columns (each day and T.Shift) and the "
            "money columns (Shift Salary to Net Salary); the rate is not added up.",
            "Only ACTIVE employees whose payroll has been generated for the period are listed (the saved payroll is "
            "read; nothing is calculated or saved here). Staff are on Salary Statement.",
            *column_notes(),
        ]
        if not payrolls:
            notes.append(f"No {label} production payroll has been generated for this period and selection.")
        waiting = _parked_count(ctx, cycle, start, end)
        if waiting:
            notes.append(
                f"{waiting} worker(s) of this period are waiting in New Joiners on the {label} page (joined during the "
                "period or moved here from another pay cycle) and are not listed until HR adds them to the payroll."
            )
        missing = _no_payroll_count(ctx, cycle, start, end)
        if missing:
            notes.append(
                f"{missing} active production employee(s) on the {label} cycle in this selection have no payroll "
                "generated for this period and are not listed. Generate the period on Production Payroll to include "
                "them."
            )
    if no_slip:
        notes.append(
            f"{no_slip} payroll(s) have no stored day-by-day breakdown, so their day counts come from the payroll record "
            "instead."
        )
    if mismatched:
        notes.append(
            f"For {mismatched} payroll(s) Net Salary is the saved payroll figure, which differs from Gross Wages - Total "
            "Deduct: the payroll was edited after it was generated."
        )
    if any(g["label"].startswith(NO_DEPARTMENT) for block in blocks for g in block.groups):
        notes.append(f"Employees with no department are listed under '{NO_DEPARTMENT}', last.")
    sections = [statutory_section(payrolls, ordered, slips, production=True)] if ctx.purpose in ("xlsx", "pdf") else []
    return ReportResult(rows=rows, columns=list(columns), notes=notes, sections=sections)


def column_notes() -> list[str]:
    """How each column is worked out."""
    return [
        "Wages / Shift is the worker's Overall Shift Salary (Per-Day Shift Salary + Others). Each day column is the "
        "shifts the day earned (a BiWeekly / "
        "Monthly window has one column per week instead); a day the payslip does not pay (after a change of pay cycle) is "
        "blank and Remarks says PART PERIOD or INCL. CATCH-UP. T.Shift is the shifts earned in the period.",
        "Wages: Shift Salary and Others are what the Per-Day Shift Salary and Others parts of the rate earned (T.Shift x "
        "each part); together they are T.Shift x Wages / Shift. A payroll generated before 5 Dec 2026, or a worker with "
        "no split recorded, has the whole rate as Per-Day Shift Salary and 0 Others.",
        "Tiffin Expenses is the Tiffin Allowance (Settings > Production Payroll > Tiffin Allowance): the amount per day "
        "for every day that earned the minimum shifts. Incentive Amount is HR's Excess minus Detection (the Excess tab). "
        "Gross Wages = Shift Salary + Others + Tiffin Expenses + Incentive Amount.",
        "PF and ESI are deducted only from Co Emp workers (Employees > Co Emp), by the rules of Settings > PF & ESI, from "
        "the Per-Day Shift Salary part of the period pay. TDS is deducted only from workers on the TDS list: the TDS percentage "
        "set for them of the period pay (it is 0 for everybody else).",
        "Advance is the advance and term-loan repayments recovered from this period's pay (a balance still owed is not "
        "part of this period's pay).",
        "Others is the late deduction, any deduction HR added and TDS; Total Deduct = ESI + PF + Advance + Others; Net "
        "Salary = Gross Wages - Total Deduct, the pay for the period. Sign is left empty for the worker's signature.",
        "ESI and Net Salary are rounded up to the next whole rupee (89.11 -> 90), and Total Deduct adds up the rounded "
        "ESI; every other column keeps the payroll's exact figure.",
    ]


register(
    ReportSpec(
        id=REPORT_ID,
        title="Production Salary Statement",
        description="One pay period of a production cycle (Weekly, BiWeekly, Monthly), unit by unit: each worker's rate, "
        "days, shifts, gross, deductions and NET by department, with sub totals and totals.",
        category=CATEGORY,
        modules=MODULES,
        icon="FileSpreadsheet",
        tags=(
            "production",
            "salary",
            "statement",
            "payroll",
            "shift",
            "weekly",
            "biweekly",
            "monthly",
            "cycle",
            "net",
            "pf",
            "esi",
            "tds",
            "advance",
            "department",
            "unit",
            "printed",
            "register",
        ),
        filters=(
            F.select("cycle", "Pay cycle", CYCLE_OPTIONS, default=CYCLES[0], required=True),
            PERIOD_FILTER,
            *F.scope(employment=False),  # production only; no employee-status filter: active employees only
            F.select("paymentStatus", "Payment status", PAYMENT_OPTIONS, placeholder="Cleared and pending"),
        ),
        columns=COLUMNS,
        run=_run,
        pdf_builder=build_statement_pdf,
        xlsx_builder=build_statement_xlsx,
        landscape=True,
        screen_limit=5_000,
        pdf_max_rows=3_000,
    )
)
