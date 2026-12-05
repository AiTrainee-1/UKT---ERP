"""The fixed vocabulary of Staff Offboarding: the stages and their order, clearance departments, separation tasks, the
settlement's statuses / chain / item codes, the exit interview's questions. Pure data, no Django."""

from __future__ import annotations

import copy

MODULE = "offboarding"  # the HR Automation module (queue, activity, letters, email catalog)
REF_TYPE = "resignation"  # ref_type of a resignation's queue jobs, portal links, letters and activity
PORTAL_PURPOSE = "offboarding"  # the employee's exit portal (/offboarding/<token>)
CLEARANCE_PURPOSE = "exit_clearance"  # a department's clearance link (/exit-clearance/<token>)
CLEARANCE_REF_TYPE = "exit_clearance_task"
REVIEW_PURPOSE = "settlement_review"  # an external settlement reviewer's link (/settlement-review/<token>)
REVIEW_REF_TYPE = "final_settlement"
WORKFLOW = "resignation"  # the approval workflow (approval_workflow.py) of the HOD / HR steps

# ─────────────────────────── stages ───────────────────────────

STAGES = (
    ("submitted", "Submitted"),
    ("under_review", "Under review"),
    ("md_review", "Management review"),
    ("accepted", "Accepted"),
    ("notice_period", "Serving notice"),
    ("clearance", "Clearance"),
    ("settlement", "Settlement"),
    ("ready_for_separation", "Ready for separation"),
    ("separated", "Separated"),
    ("completed", "Completed"),
    ("rejected", "Rejected"),
    ("withdrawn", "Withdrawn"),
    ("withdrawal_requested", "Withdrawal requested"),
)
STAGE_KEYS = tuple(k for k, _ in STAGES)
STAGE_LABEL = dict(STAGES)
STAGE_OWNER = {
    "submitted": "Employee",
    "under_review": "HOD / HR",
    "md_review": "Management",
    "accepted": "HR",
    "notice_period": "Employee",
    "clearance": "Departments",
    "settlement": "HR / Accounts",
    "ready_for_separation": "HR",
    "separated": "HR / Accounts",
    "completed": "Completed",
    "rejected": "Closed",
    "withdrawn": "Closed",
    "withdrawal_requested": "HR",
}
CLOSED = ("completed", "rejected", "withdrawn")
OPEN = tuple(s for s in STAGE_KEYS if s not in CLOSED)
REVIEW = ("submitted", "under_review", "md_review")  # before the acceptance
# accepted, serving the notice, not separated yet: the employee is still ACTIVE (owner 2026-11-28)
NOTICE = ("accepted", "notice_period", "clearance", "settlement", "ready_for_separation")
EXITED = ("separated", "completed")

TILES = {
    "approvalPending": ("submitted", "under_review", "md_review", "withdrawal_requested"),
    "noticePeriod": ("accepted", "notice_period"),
    "clearancePending": ("clearance",),
    "readyForSeparation": ("ready_for_separation",),
    "exited": EXITED,
}

PENDING_ACTION = {
    "submitted": "Waiting for the review to start",
    "under_review": "Approve or reject (HOD / HR)",
    "md_review": "Waiting for management's decision",
    "accepted": "Notice period starting",
    "notice_period": "Employee serving notice: handover and clearance follow",
    "clearance": "Waiting for department clearances",
    "settlement": "Prepare and approve the full & final settlement",
    "ready_for_separation": "Confirm Employee Separation",
    "separated": "Finish the settlement and the exit documents",
    "completed": "",
    "rejected": "",
    "withdrawn": "",
    "withdrawal_requested": "Decide the withdrawal request",
}

SOURCES = ("employee", "hr_offline")
NOTICE_BASES = ("calendar", "working")

# ─────────────────────────── clearance ───────────────────────────

CLEARANCE_STATUSES = ("pending", "cleared", "issue_found", "not_applicable")
CLEARANCE_LABEL = {
    "pending": "Pending",
    "cleared": "Cleared",
    "issue_found": "Issue found",
    "not_applicable": "Not applicable",
}
CLEARANCE_DECIDED = ("cleared", "issue_found", "not_applicable")

DEFAULT_CLEARANCE_DEPARTMENTS = (
    {
        "key": "hod",
        "label": "Reporting Department Head",
        "email": "",
        "auto": True,  # the employee's own HOD: their email, filled for each employee
        "required": True,
        "instructions": "Work handover and pending responsibilities.",
    },
    {
        "key": "it",
        "label": "IT / EDP",
        "email": "",
        "auto": False,
        "required": True,
        "instructions": "Laptop, desktop, email and system access.",
    },
    {
        "key": "accounts",
        "label": "Accounts",
        "email": "",
        "auto": False,
        "required": True,
        "instructions": "Outstanding loans, advances and expenses.",
    },
    {
        "key": "admin",
        "label": "Administration",
        "email": "",
        "auto": False,
        "required": True,
        "instructions": "ID card, keys and company assets.",
    },
    {
        "key": "hr",
        "label": "HR Department",
        "email": "",
        "auto": False,
        "required": True,
        "instructions": "Attendance, leave and employee records.",
    },
    {
        "key": "stores",
        "label": "Stores",
        "email": "",
        "auto": False,
        "required": True,
        "instructions": "Company-issued equipment and materials.",
    },
    {
        "key": "security",
        "label": "Security",
        "email": "",
        "auto": False,
        "required": True,
        "instructions": "Access card and gate pass clearance.",
    },
)


def default_clearance_departments() -> list[dict]:
    return copy.deepcopy(list(DEFAULT_CLEARANCE_DEPARTMENTS))


# days before the last working day (the owner's table 12)
DEFAULT_REMINDER_OFFSETS = {"handover": 15, "clearance": 7, "exitInterview": 5, "pendingClearance": 3, "finalDay": 1}
REMINDER_KEYS = tuple(DEFAULT_REMINDER_OFFSETS)

HANDOVER_ITEM_STATUSES = ("pending", "handed_over", "not_applicable")

# ─────────────────────────── separation tasks ───────────────────────────

TASKS = (
    ("biometric_removal", "Remove from the biometric devices"),
    ("id_card", "Collect the ID card"),
    ("asset_return", "Confirm every company asset is returned"),
    ("pf_esi_exit", "PF / ESI exit update"),
    ("form16", "Form 16 (within the statutory timeline)"),
)
TASK_KEYS = tuple(k for k, _ in TASKS) + ("reassign_hod", "other")
REASSIGN_TASK = ("reassign_hod", "Reassign the Department Head responsibilities")

# ─────────────────────────── the settlement ───────────────────────────

SETTLEMENT_STATUSES = (
    ("draft", "Draft"),
    ("hr_prepared", "Prepared by HR"),
    ("accounts_verified", "Verified by Accounts"),
    ("auditor_reviewed", "Reviewed by the Auditor"),
    ("management_approved", "Approved by Management"),
    ("paid", "Paid"),
    ("closed", "Closed"),
)
SETTLEMENT_KEYS = tuple(k for k, _ in SETTLEMENT_STATUSES)
SETTLEMENT_LABEL = dict(SETTLEMENT_STATUSES)
CHAIN_STEPS = ("accounts", "auditor", "management")
STEP_STATUS = {"accounts": "accounts_verified", "auditor": "auditor_reviewed", "management": "management_approved"}
STEP_LABEL = {"accounts": "Accounts verifies", "auditor": "Auditor reviews", "management": "Management approves"}
DEFAULT_CHAIN = (
    {"key": "accounts", "label": "Accounts verifies", "enabled": True, "email": ""},
    {"key": "auditor", "label": "Auditor reviews", "enabled": False, "email": ""},
    {"key": "management", "label": "Management approves", "enabled": True, "email": ""},
)


def default_settlement_chain() -> list[dict]:
    return copy.deepcopy(list(DEFAULT_CHAIN))


ITEM_KINDS = ("earning", "deduction")
ITEM_CODES = {
    "earned_salary": ("earning", "Pending earned salary"),
    "current_month": ("earning", "Current month earned salary"),
    "arrears": ("earning", "Previous salary arrears"),
    "leave_encashment": ("earning", "Leave encashment"),
    "overtime": ("earning", "Approved overtime"),
    "incentives": ("earning", "Pending incentives"),
    "reimbursement": ("earning", "Approved reimbursements"),
    "gratuity": ("earning", "Gratuity"),
    "bonus": ("earning", "Pending bonus"),
    "advance_recovery": ("deduction", "Outstanding salary advance"),
    "loan_recovery": ("deduction", "Outstanding term loan"),
    "emergency_loan_recovery": ("deduction", "Outstanding emergency term loan"),  # 2026-12-05
    "pf": ("deduction", "Provident Fund (PF)"),
    "esi": ("deduction", "ESI"),
    "professional_tax": ("deduction", "Professional tax"),
    "tds": ("deduction", "Income tax (TDS)"),
    "notice_recovery": ("deduction", "Notice period recovery"),
    "asset_recovery": ("deduction", "Asset recovery"),
    "other": (None, "Other"),  # either kind
}
PAYMENT_MODES = ("bank_transfer", "cheque", "cash", "upi", "other")

# ─────────────────────────── the exit interview ───────────────────────────

RATINGS = (
    ("overall", "Overall experience"),
    ("environment", "Work environment"),
    ("manager", "Relationship with reporting manager"),
    ("salary", "Salary and benefits"),
    ("growth", "Career growth opportunities"),
    ("balance", "Work-life balance"),
    ("support", "HR and management support"),
)
RATING_KEYS = tuple(k for k, _ in RATINGS)
EXIT_REASONS = (
    ("career_growth", "Career growth"),
    ("higher_salary", "Better salary"),
    ("relocation", "Relocation"),
    ("higher_studies", "Higher studies"),
    ("health", "Health"),
    ("family", "Family reasons"),
    ("work_environment", "Work environment"),
    ("manager", "Reporting manager"),
    ("work_life_balance", "Work-life balance"),
    ("retirement", "Retirement"),
    ("other", "Other"),
)
EXIT_REASON_KEYS = tuple(k for k, _ in EXIT_REASONS)
EXIT_REASON_LABEL = dict(EXIT_REASONS)
