"""The Staff Payroll Rules page's own rules (owner 2026-12-03): who is paid, the month's workflow, the pay days, early exits,
paid leave, advances and loans, Excess / Detection and rounding, in plain words with the CURRENT value and the page that
changes each one. READ-ONLY, no HTTP: GET /api/payroll/rules adds these as `policies` for staff (payroll_insights_views).

The Settings page values payroll is calculated with (attendance, late detection, PF / ESI, overtime) are the rules
endpoint's `settings` groups (payroll_insights_rules.staff_settings_groups); these groups add what those do not cover. Each
item is a RuleItem (key, label, value, detail, source, settingsPath) plus pagePath / pageLabel. settingsPath is a Settings
deep link (payroll_insights.SETTINGS, checked against the frontend's setting ids by tests_payroll_insights) or None when the
rule is how payroll works and not a setting; pagePath is the page that manages a rule that is not a setting (Holidays,
Manage Shifts, Missed Payroll, Employees).
"""

from __future__ import annotations

from decimal import Decimal

from . import payroll_month_workflow as month_workflow
from .payroll_insights import SETTINGS, inr, plain, plural

# The pages that manage a rule that is not a setting: (address, the link's words)
HOLIDAYS = ("/hr/leave?tab=holidays", "Open Holidays")
SHIFTS = ("/hr/shifts", "Open Manage Shifts")
MISSED_PAYROLL = ("/hr/missed-payroll", "Open Missed Payroll")
EMPLOYEES = ("/hr/employees", "Open Employees")


def _rule(
    key: str,
    label: str,
    value: str,
    detail: str | None = None,
    path: str | None = None,
    page: tuple[str, str] | None = None,
) -> dict:
    """One PolicyItem: a RuleItem whose settingsPath is a Settings deep link (or None), plus the page that manages the
    rule when it is not a setting (pagePath / pageLabel)."""
    return {
        "key": key,
        "label": label,
        "value": value,
        "detail": detail,
        "source": "settings",
        "settingsPath": path,
        "pagePath": page[0] if page else None,
        "pageLabel": page[1] if page else None,
    }


def _ref(name: str) -> str:
    return SETTINGS[name].path


def _group(key: str, name: str, items: list[dict]) -> dict:
    return {"key": key, "group": name, "items": items}


def _ordinal(n: int) -> str:
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def _clock(t) -> str:
    """time(16, 30) -> '4:30 PM'."""
    hour = t.hour % 12 or 12
    return f"{hour}:{t.minute:02d} {'AM' if t.hour < 12 else 'PM'}"


# ─────────────────────────────────────────────────────────────────────────────
#  The groups
# ─────────────────────────────────────────────────────────────────────────────


def eligibility_items() -> list[dict]:
    added_by_default = month_workflow.default_added()
    return [
        _rule(
            "eligible_staff",
            "Active staff employees",
            "Staff, status Active",
            "Production workers are paid on Production Payroll. An inactive employee is not included: their month is "
            "listed under Not Included, never in This Month.",
            page=EMPLOYEES,
        ),
        _rule(
            "added_to_payroll",
            "Added to the payroll",
            "Every staff employee" if added_by_default else "After Add to Payroll on New Joiners",
            "A new staff employee (however created) is worked out but parked on New Joiners, out of This Month, the "
            "statement and the bank file, until HR presses Add to Payroll. Once added they stay added through every "
            "regeneration.",
        ),
        _rule(
            "hold",
            "Salary on hold",
            "Until Unhold",
            "A held salary is still worked out but sits on the Hold page instead of This Month, the statement and the "
            "bank file, for the held month and every later one, until HR presses Unhold.",
        ),
        _rule(
            "salary_set",
            "Monthly salary on the profile",
            "Required",
            "An employee with no salary amount is skipped with that reason (Skipped). Payroll reads the monthly salary "
            "amount; the 50% + 50% split on the profile is descriptive only.",
            page=EMPLOYEES,
        ),
        _rule(
            "joining_date",
            "Joining date",
            "Paid from the joining date",
            "Days before the joining date are not worked and not paid; declared holidays are paid only from the joining "
            "date on.",
        ),
        _rule(
            "missed_payroll",
            "Missed by a finalized month",
            "Paid from Missed Payroll",
            "An employee left out of a month that is already confirmed or finalized (added, unheld or made active later) "
            "is paid from the Missed Payroll page; a salary added there is never worked out again here.",
            page=MISSED_PAYROLL,
        ),
    ]


def workflow_items() -> list[dict]:
    return [
        _rule(
            "step_generate",
            "1. Generate",
            "Draft: worked out again on every run",
            "Generate (or the automatic run) works out the month for every eligible staff employee from the attendance "
            "recorded so far. Each run replaces the draft figures; Hold, New Joiners and Excess / Detection entries are "
            "kept.",
        ),
        _rule(
            "step_confirm",
            "2. Confirm",
            "Locks who is in the month and what it pays",
            "HR checked the month: every This Month record is marked Cleared. Generate (manual and automatic), Hold, "
            "Add to Payroll and Excess are refused until Undo confirm.",
        ),
        _rule(
            "step_finalize",
            "3. Finalize (Payroll Done)",
            "Locked for good",
            "Needs Confirm first. Nothing in the month can be worked out or changed. It can be unlocked, with a reason, "
            "only while nothing of it is paid.",
        ),
        _rule(
            "step_paid",
            "4. Mark as Paid",
            "Paid on that date",
            "Every employee in This Month gets payment status Paid and a phone notification (never the amount); the "
            "employee apps say Paid only from here. A paid month can never be unlocked.",
        ),
    ]


def pay_day_items(month: int, year: int) -> list[dict]:
    from .models import Holiday
    from .payroll_views import company_month_days, company_month_holidays

    label = month_workflow.month_label(month, year)
    days = company_month_days(year, month)
    holidays = list(Holiday.objects.filter(date__year=year, date__month=month).order_by("date"))
    paid_holidays = company_month_holidays(year, month)
    names = ", ".join(f"{h.name} ({h.date.day} {h.date.strftime('%b')})" for h in holidays)
    return [
        _rule(
            "company_month_days",
            "Days the salary is divided by",
            f"{plural(days, 'day')} in {label}",
            "The calendar month without its Sundays (and without Saturdays for an employee whose shift has Saturday "
            "off). Declared holidays are included, so declaring a holiday never raises the per-day salary.",
        ),
        _rule(
            "per_day_salary",
            "Per-day salary",
            f"Monthly salary / {days}" if days else "Monthly salary / days of the month",
            "Every late, permission and overtime amount is priced at this rate, and each paid holiday is paid at it.",
        ),
        _rule(
            "holidays",
            f"Company holidays in {label}",
            plural(paid_holidays, "paid holiday") if holidays else "None declared",
            (f"{names}. " if names else "")
            + "Each declared holiday on a working day is paid at the per-day salary from the joining date on.",
            page=HOLIDAYS,
        ),
        _rule(
            "saturday_off",
            "Saturday off",
            "Set on each shift",
            "On a shift with Saturday off the Saturdays are left out of the month too (fewer days, a higher per-day "
            "salary). The shift in force on the 15th decides it.",
            page=SHIFTS,
        ),
        _rule(
            "days_paid",
            "Days paid",
            "Days worked + paid leave + paid holidays",
            "A Full Day pays 1, a Half Day 0.5 and a quarter-shift arrival 0.75. Absent days and unpaid leave are not "
            "paid (loss of pay).",
        ),
    ]


def early_exit_items(base) -> list[dict]:
    half_day_before = getattr(base, "early_out_half_day_before", None)
    penalty_on = bool(getattr(base, "early_out_penalty_enabled", False))
    minutes = int(getattr(base, "early_out_penalty_minutes", 75) or 0)
    deduction = Decimal(str(getattr(base, "early_out_penalty_deduction", "0.25") or 0))
    return [
        _rule(
            "early_out_half_day",
            "Half Day when leaving before",
            _clock(half_day_before) if half_day_before else "Off",
            "A last punch before this time (and before the shift end) makes an otherwise Full Day a Half Day (0.50).",
            _ref("early_out_half_day"),
        ),
        _rule(
            "penalty_early_out",
            "Penalty Early Out",
            (f"On: more than {minutes} min early takes {plain(deduction)} of the day" if penalty_on else "Off"),
            "Leaving long before the shift end (but after the Half Day time) takes a part of the day instead of an Early "
            "Out mark.",
            _ref("penalty_early_out"),
        ),
    ]


def leave_items() -> list[dict]:
    from . import cl_balance

    policy = cl_balance.policy()
    if policy.allocation == "yearly":
        allocation = f"{plain(policy.yearly)} days a year"
    else:
        allocation = f"{plain(policy.monthly)} day{'s' if policy.monthly != 1 else ''} a month"
    service = plural(policy.service, "month" if policy.basis == "months" else "day")
    return [
        _rule(
            "casual_leave",
            "Casual Leave (paid)",
            allocation,
            f"After {service} of service. An approved Casual Leave day is paid like a day worked; leave beyond the "
            "balance, and other unpaid leave, is not paid.",
            _ref("cl_days"),
        ),
    ]


def advance_items() -> list[dict]:
    from .models import SettlementSettings

    s = SettlementSettings.objects.filter(pk=1).first() or SettlementSettings()
    return [
        _rule(
            "advance_deduction",
            "Deducted from the salary",
            "The month's instalments",
            "Every approved Salary Advance and Term Loan instalment due in the month is deducted from that month's "
            "salary when it is worked out. Generating the month again never deducts an instalment twice.",
        ),
        _rule(
            "salary_advance_limit",
            "Salary Advance: how much",
            f"Up to {s.sa_percent}% of the salary earned 1st-{_ordinal(s.sa_earned_through)}",
            "Earned the way payroll pays it (per-day salary x days paid so far).",
            _ref("salary_advance_amount"),
        ),
        _rule(
            "salary_advance_window",
            "Salary Advance: when",
            f"{_ordinal(s.sa_window_from)} to {_ordinal(s.sa_window_to)} of the month",
            f"{plural(s.sa_per_month, 'Salary Advance')} an employee may have in a month.",
            _ref("salary_advance_window"),
        ),
        _rule(
            "term_loan_limit",
            "Term Loan: how much",
            f"Up to {s.tl_limit_percent}% of the monthly salary",
            f"Repaid over at most {plural(s.tl_max_months, 'month')} (monthly instalments from the next month's "
            f"salary); the smallest loan is {inr(s.tl_min_amount)}.",
            _ref("term_loan_limit"),
        ),
        _rule(
            "term_loan_when",
            "Term Loan: who may apply",
            f"After {plural(s.tl_min_service_months, 'month')} of service",
            f"{plural(s.tl_per_year, 'Term Loan')} approved in a calendar year"
            + ("; one waiting or active loan at a time." if s.tl_one_open else "."),
            _ref("term_loan_when"),
        ),
    ]


def excess_items() -> list[dict]:
    return [
        _rule(
            "excess",
            "Excess",
            "An amount HR adds to the month",
            "Added to the salary earned for the month (Excess tab), with a remark; kept when the month is generated "
            "again.",
        ),
        _rule(
            "detection",
            "Detection",
            "An amount HR takes off the month",
            "Taken off the salary earned for the month (Excess tab), with a remark; kept when the month is generated "
            "again.",
        ),
        _rule(
            "excess_locked",
            "Once the month is confirmed",
            "No changes",
            "Excess and Detection are refused in a confirmed, finalized or paid month.",
        ),
    ]


def rounding_items() -> list[dict]:
    return [
        _rule(
            "round_esi",
            "Employee ESI",
            "Rounded up to the next rupee",
            "Worked out to the paisa, then any part of a rupee is rounded up.",
        ),
        _rule(
            "round_net",
            "Net salary",
            "Rounded up to the next rupee",
            "The salary statement, the payslip and the bank file all pay the same rounded amount.",
        ),
        _rule(
            "round_rates",
            "Per-day salary and deductions",
            "To the paisa",
            "The per-day salary and each late, permission and overtime amount are worked out to the paisa (half up).",
        ),
    ]


def staff_policy_groups(month: int, year: int, base) -> list[dict]:
    """The Rules page's own groups for a staff month; `base` is the company PayrollSettings row."""
    return [
        _group("eligibility", "Who is paid", eligibility_items()),
        _group("workflow", "Generate, Confirm, Finalize, Paid", workflow_items()),
        _group("pay_days", "Pay days & salary", pay_day_items(month, year)),
        _group("early_exit", "Leaving early", early_exit_items(base)),
        _group("leave", "Paid leave", leave_items()),
        _group("advances", "Advances & loans", advance_items()),
        _group("excess", "Excess / Detection", excess_items()),
        _group("rounding", "Rounding", rounding_items()),
    ]
