"""The fixed vocabulary of Staff Onboarding: statuses and their order, sections and portal steps, document requirement
defaults (the owner's table), recruitment sources, education levels. Pure data, no Django."""

from __future__ import annotations

import copy

MODULE = "onboarding"  # the HR Automation module (queue, activity, letters, email catalog)
REF_TYPE = "onboarding_candidate"  # ref_type of the candidate's queue jobs, portal links, letters and activity
PORTAL_PURPOSE = "onboarding"

# ─────────────────────────── statuses ───────────────────────────

STATUSES = (
    ("registered", "Registered"),
    ("invitation_sent", "Invitation sent"),
    ("portal_accessed", "Portal accessed"),
    ("in_progress", "Form in progress"),
    ("submitted", "Submitted"),
    ("under_verification", "Under verification"),
    ("correction_required", "Correction required"),
    ("resubmitted", "Resubmitted"),
    ("verified", "Verified"),
    ("letters_issued", "Letters issued"),
    ("acknowledgement_pending", "Acknowledgement pending"),
    ("ready_to_join", "Ready to join"),
    ("joined", "Joined"),
    ("ready_for_approval", "Ready for final approval"),
    ("inserted", "Inserted into HRMS"),
    ("cancelled", "Cancelled"),
    ("did_not_join", "Did not join"),
)
STATUS_KEYS = tuple(k for k, _ in STATUSES)
STATUS_LABEL = dict(STATUSES)
# who owns each status (the owner's table)
STATUS_OWNER = {
    "registered": "HR",
    "invitation_sent": "System",
    "portal_accessed": "Candidate",
    "in_progress": "Candidate",
    "submitted": "Candidate",
    "under_verification": "HR",
    "correction_required": "Candidate",
    "resubmitted": "HR",
    "verified": "HR",
    "letters_issued": "System / HR",
    "acknowledgement_pending": "Candidate",
    "ready_to_join": "Candidate",
    "joined": "HR",
    "ready_for_approval": "HR",
    "inserted": "Completed",
    "cancelled": "Closed",
    "did_not_join": "Closed",
}

CLOSED = ("inserted", "cancelled", "did_not_join")
CANCELLED = ("cancelled", "did_not_join")
OPEN = tuple(s for s in STATUS_KEYS if s not in CLOSED)
# the candidate has not submitted yet: the whole form is editable
PRE_SUBMIT = ("registered", "invitation_sent", "portal_accessed", "in_progress")
# HR may verify sections / documents and send corrections
REVIEWABLE = (
    "submitted",
    "under_verification",
    "correction_required",
    "resubmitted",
    "verified",
    "letters_issued",
    "acknowledgement_pending",
    "ready_to_join",
    "joined",
    "ready_for_approval",
)
# everything is verified: letters, joining and the final approval
POST_VERIFY = ("verified", "letters_issued", "acknowledgement_pending", "ready_to_join", "joined", "ready_for_approval")

# the Overview tiles
TILES = {
    "awaitingSubmission": PRE_SUBMIT,
    "underVerification": ("submitted", "under_verification", "resubmitted"),
    "correctionRequired": ("correction_required",),
    "readyToInsert": ("ready_for_approval",),
    "onboarded": ("inserted",),
}

# ─────────────────────────── sections and portal steps ───────────────────────────

SECTIONS = (
    ("personal", "Personal details"),
    ("emergency", "Emergency contact"),
    ("education", "Education"),
    ("experience", "Experience"),
    ("bank", "Bank details"),
    ("statutory", "Statutory details"),
)
SECTION_KEYS = tuple(k for k, _ in SECTIONS)
SECTION_LABEL = dict(SECTIONS)
SECTION_STATUSES = ("not_started", "in_progress", "submitted", "verified", "correction")

# the portal's steps (9) and the section each one fills; "contact" is part of the personal section
STEPS = (
    ("personal", "Personal details", "personal"),
    ("contact", "Contact & address", "personal"),
    ("emergency", "Emergency contact", "emergency"),
    ("education", "Education", "education"),
    ("experience", "Experience", "experience"),
    ("bank", "Bank details", "bank"),
    ("statutory", "Statutory (Aadhaar, PAN, UAN, ESI)", "statutory"),
    ("documents", "Documents & photo", None),
    ("review", "Review & submit", None),
)
STEP_SECTION = {key: section for key, _label, section in STEPS if section}

# ─────────────────────────── documents ───────────────────────────

REQUIREMENTS = ("mandatory", "optional", "not_applicable")
DOCUMENT_STATUSES = ("missing", "uploaded", "verified", "correction", "waived")
PHOTO_KEY = "photo"

DEFAULT_DOCUMENTS = (
    {
        "key": "photo",
        "label": "Passport-size photograph",
        "fresher": "mandatory",
        "experienced": "mandatory",
        "helpText": "A recent photo with a plain background (JPG or PNG). It becomes your employee photo.",
    },
    {
        "key": "identity_proof",
        "label": "Identity proof",
        "fresher": "mandatory",
        "experienced": "mandatory",
        "helpText": "Voter ID, driving licence or passport.",
    },
    {
        "key": "address_proof",
        "label": "Address proof",
        "fresher": "mandatory",
        "experienced": "mandatory",
        "helpText": "Ration card, electricity bill, voter ID or passport showing your current address.",
    },
    {
        "key": "dob_proof",
        "label": "Date of birth proof",
        "fresher": "mandatory",
        "experienced": "mandatory",
        "helpText": "Birth certificate or 10th mark sheet.",
    },
    {
        "key": "aadhaar",
        "label": "Aadhaar card",
        "fresher": "optional",
        "experienced": "optional",
        "helpText": "Front and back in one file, where applicable.",
    },
    {
        "key": "pan",
        "label": "PAN card",
        "fresher": "optional",
        "experienced": "optional",
        "helpText": "Where applicable.",
    },
    {
        "key": "resume",
        "label": "Updated resume",
        "fresher": "mandatory",
        "experienced": "mandatory",
        "helpText": "PDF preferred.",
    },
    {
        "key": "marksheets",
        "label": "10th / 12th mark sheets",
        "fresher": "optional",
        "experienced": "optional",
        "helpText": "As required for the role.",
    },
    {
        "key": "degree",
        "label": "Degree / Diploma certificates",
        "fresher": "optional",
        "experienced": "optional",
        "helpText": "As required for the role.",
    },
    {
        "key": "bank_proof",
        "label": "Bank passbook / Cancelled cheque",
        "fresher": "mandatory",
        "experienced": "mandatory",
        "helpText": "The page that shows your name, account number and IFSC.",
    },
    {
        "key": "experience_certificate",
        "label": "Previous experience certificate",
        "fresher": "not_applicable",
        "experienced": "mandatory",
        "helpText": "From your last employer.",
    },
    {
        "key": "relieving_letter",
        "label": "Relieving letter",
        "fresher": "not_applicable",
        "experienced": "optional",
        "helpText": "If applicable.",
    },
    {
        "key": "salary_slip",
        "label": "Previous salary slip",
        "fresher": "not_applicable",
        "experienced": "optional",
        "helpText": "Your latest salary slip.",
    },
    {
        "key": "uan_pf",
        "label": "UAN details / PF declaration",
        "fresher": "not_applicable",
        "experienced": "optional",
        "helpText": "If you were a PF member before.",
    },
    {
        "key": "esi",
        "label": "ESI details",
        "fresher": "not_applicable",
        "experienced": "optional",
        "helpText": "If you were covered under ESI before.",
    },
)

# a verified document becomes this EmployeeDocument category at "Insert into HRMS" (photo -> Employee.photo_url instead)
EMPLOYEE_DOCUMENT_CATEGORY = {
    "pan": "pan_card",
    "aadhaar": "aadhaar_card",
    "marksheets": "educational_certificate",
    "degree": "educational_certificate",
    "dob_proof": "voter_id_or_birth_certificate",
    "bank_proof": "bank_passbook",
    "experience_certificate": "experience_letter",
    "relieving_letter": "experience_letter",
}
OTHER_DOCUMENT_CATEGORY = "staff_letter"


def default_document_requirements() -> list[dict]:
    return copy.deepcopy(list(DEFAULT_DOCUMENTS))


# ─────────────────────────── registration vocabulary ───────────────────────────

SOURCES = (
    ("naukri", "Naukri"),
    ("indeed", "Indeed"),
    ("linkedin", "LinkedIn"),
    ("referral", "Referral"),
    ("walk_in", "Walk-in"),
    ("campus", "Campus"),
    ("consultant", "Consultant"),
    ("other", "Other"),
)
SOURCE_KEYS = tuple(k for k, _ in SOURCES)
EXPERIENCE_TYPES = ("fresher", "experienced")
EDUCATION_LEVELS = ("10th", "12th", "diploma", "ug", "pg", "other")
GENDERS = ("male", "female", "other")
MARITAL_STATUSES = ("single", "married", "divorced", "widowed", "other")
BLOOD_GROUPS = ("A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-")
LANGUAGES = ("en", "ta")

TASKS = (
    ("biometric_enrolment", "Biometric enrolment"),
    ("id_card", "ID card"),
    ("mobile_activation", "Mobile app activation"),
)
TASK_KEYS = tuple(k for k, _ in TASKS) + ("other",)
