"""The fixed vocabulary of Recruitment & Workforce: requisition statuses, opening statuses, applicant stages and sources,
interview modes. Pure data, no Django."""

from __future__ import annotations

MODULE = "recruitment"  # the HR Automation module (queue, activity, compose, email catalog)
REF_REQUISITION = "requisition"
REF_OPENING = "job_opening"
REF_APPLICANT = "applicant"
REF_INTERVIEW = "interview"
APPROVAL_KIND = "requisition_approve"

EMPLOYMENT_TYPES = ("staff", "production")

# ─────────────────────────── headcount ───────────────────────────

HEADCOUNT_STATUSES = ("short", "balanced", "over")

# ─────────────────────────── hiring requirements ───────────────────────────

REQ_STATUSES = (
    ("draft", "Draft"),
    ("submitted", "Waiting for HR"),
    ("hr_approved", "HR approved"),
    ("md_review", "Waiting for the MD"),
    ("approved", "Approved"),
    ("open", "Open (hiring)"),
    ("on_hold", "On hold"),
    ("filled", "Filled"),
    ("cancelled", "Cancelled"),
    ("rejected", "Rejected"),
)
REQ_STATUS_KEYS = tuple(k for k, _ in REQ_STATUSES)
REQ_STATUS_LABEL = dict(REQ_STATUSES)
REQ_EDITABLE = ("draft", "submitted")
REQ_WAITING = ("submitted", "hr_approved", "md_review")
REQ_OPEN = ("approved", "open")  # counted as open positions (their remaining count) in the headcount
REQ_CAN_OPEN = ("approved", "open")  # a job opening may be created from it
REQ_HOLDABLE = ("submitted", "hr_approved", "md_review", "approved", "open")
REQ_CANCELLABLE = ("draft", "submitted", "hr_approved", "md_review", "approved", "open", "on_hold")
REQ_REOPENABLE = ("on_hold", "cancelled", "rejected", "filled")
REQ_CLOSED = ("filled", "cancelled", "rejected")
# the tabs of Hiring Requirements (and the `tab` filter): every status belongs to exactly one besides "all"
REQ_TABS = {
    "open": ("approved", "open", "on_hold"),
    "waiting": ("draft", "submitted", "hr_approved", "md_review"),
    "filled": ("filled",),
    "closed": ("cancelled", "rejected"),
}
REASONS = (
    ("new_position", "New position"),
    ("replacement", "Replacement"),
    ("expansion", "Expansion"),
    ("temporary", "Temporary"),
)
REASON_KEYS = tuple(k for k, _ in REASONS)
REASON_LABEL = dict(REASONS)
PRIORITIES = ("low", "normal", "high", "urgent")
RAISED_ROLES = ("hr", "hod", "md", "system")

# ─────────────────────────── job openings ───────────────────────────

# a published opening is stored as the legacy "open" (every older reader counts it); the API answers "published"
PUBLISHED_DB = "open"
OPENING_STATUSES = (
    ("draft", "Draft"),
    ("published", "Published"),
    ("paused", "Paused"),
    ("closed", "Closed"),
    ("filled", "Filled"),
)
OPENING_STATUS_KEYS = tuple(k for k, _ in OPENING_STATUSES)
OPENING_STATUS_LABEL = dict(OPENING_STATUSES)
OPENING_TABS = {"published": ("published",), "drafts": ("draft", "paused"), "closed": ("closed", "filled")}
CHANNELS = ("careers", "naukri", "indeed", "linkedin", "referral", "walk_in")

# ─────────────────────────── applicants ───────────────────────────

STAGES = (
    ("applied", "Applied"),
    ("screening", "Screening"),
    ("shortlisted", "Shortlisted"),
    ("interview", "Interview"),
    ("selected", "Selected"),
    ("offered", "Offered"),
    ("hired", "Hired"),
    ("rejected", "Rejected"),
    ("withdrawn", "Withdrawn"),
    ("on_hold", "On hold"),
)
STAGE_KEYS = tuple(k for k, _ in STAGES)
STAGE_LABEL = dict(STAGES)
ACTIVE_STAGES = ("applied", "screening", "shortlisted", "interview", "selected", "offered", "on_hold")
CLOSED_STAGES = ("hired", "rejected", "withdrawn")
BEFORE_INTERVIEW = ("applied", "screening", "shortlisted")
# the old Interviews page's status (applied | attended | selected | rejected), kept in step with the stage
LEGACY_STATUS = {
    "applied": "applied",
    "screening": "applied",
    "shortlisted": "applied",
    "interview": "attended",
    "selected": "selected",
    "offered": "selected",
    "hired": "selected",
    "rejected": "rejected",
    "withdrawn": "rejected",
}
# and the other way: the old page's PATCH applicants/<id>/status moves the stage
STAGE_FROM_LEGACY = {"applied": "applied", "attended": "interview", "selected": "selected", "rejected": "rejected"}

SOURCES = (
    ("careers", "Careers page"),
    ("naukri", "Naukri"),
    ("indeed", "Indeed"),
    ("linkedin", "LinkedIn"),
    ("referral", "Referral"),
    ("walk_in", "Walk-in"),
    ("consultant", "Consultant"),
    ("other", "Other"),
)
SOURCE_KEYS = tuple(k for k, _ in SOURCES)
SOURCE_LABEL = dict(SOURCES)

# ─────────────────────────── interviews ───────────────────────────

MODES = (("in_person", "In person"), ("phone", "Phone"), ("video", "Video"))
MODE_KEYS = tuple(k for k, _ in MODES)
MODE_LABEL = dict(MODES)
INTERVIEW_STATUSES = ("scheduled", "completed", "cancelled", "no_show")
RECOMMENDATIONS = ("strong_yes", "yes", "maybe", "no")

# ─────────────────────────── screening ───────────────────────────

AI_RECOMMENDATIONS = ("shortlist", "consider", "reject")
SUMMARY_LANGUAGES = (("en", "English"), ("ta", "Tamil"))
RESUME_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}
RESUME_MAX_BYTES = 5 * 1024 * 1024
