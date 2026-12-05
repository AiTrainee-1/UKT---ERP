"""
The catalog of every email the HRMS can send (through the Gmail / SMTP account in Settings).

    HRMS module -> email_service.send_email() -> TEMPLATE (this file) -> SMTP -> recipient

One entry per email type says what it is called, which HRMS module it belongs to, its default
subject and wording, and which {{variables}} that wording may use. Everything else -the Gmail
Control page, the wording editor, the history, the on/off checks- reads this catalog, so adding an
email is one entry here plus one call to `email_service.send_email` from the module that sends it.

Wording uses {{name}} placeholders (the same syntax as the WhatsApp messages). Blank lines separate
paragraphs, a single line break stays a line break, and **double asterisks** make text bold. A line
whose placeholders are all empty is dropped, so an optional detail simply vanishes.

A type may also have a fixed `details` table (label -> variable), such as the visitor's phone and
purpose. `{{details}}` in the wording says where the table goes; without it the table is added at
the end. HR edits the subject and the wording; the layout around them stays the same for every email.

This module deliberately imports nothing from the rest of the app (models import it).
"""

from dataclasses import dataclass

# ── modules (what the "Related HRMS module" column and the filters show) ────────

MODULES = {
    "documents": "Documents",
    "visitors": "Visitors",
    "recruitment": "Recruitment",
    "settlement": "Loan & Advance",
    # the HR Automation engine (2026-11-28, api/hr_automation/): their automatic emails arrive with phases 2 and 3
    "onboarding": "Staff Onboarding",
    "offboarding": "Staff Offboarding",
    # Company Vehicle (2026-11-28): the overdue-return email to HR, sent only when its Settings switch is on
    "vehicles": "Company Vehicle",
    # Promotion & Increment (2026-12-04, api/salary_revision/): the approver's secure approval link
    "increment": "Promotion & Increment",
    "other": "Other",
}

# The switch (an EmailSettings column) that turns a whole module off. A module with no entry is
# controlled only by its per-email switches on the Message Text tab.
MODULE_SWITCHES = {
    "documents": "document_emails_enabled",
    "visitors": "visitor_emails_enabled",
    "recruitment": "recruitment_emails_enabled",
    "onboarding": "onboarding_emails_enabled",
    "offboarding": "offboarding_emails_enabled",
}

# The wording token that marks where a type's details table goes.
DETAILS_TOKEN = "details"


@dataclass(frozen=True)
class Variable:
    name: str
    help: str
    sample: str


@dataclass(frozen=True)
class EmailType:
    key: str
    label: str
    module: str
    subject: str
    body: str
    variables: tuple = ()
    # The banner text under the company name. May use the same {{variables}}. Not editable.
    heading: str = ""
    # Fixed details table: ((label, variable_name), ...). A row whose value is empty is dropped.
    details: tuple = ()
    # What is attached, for the wording editor ("" = nothing).
    attachment: str = ""
    # Banner colour, so a letter keeps the look it always had.
    accent: str = "#0E4B3A"
    description: str = ""

    @property
    def variable_names(self) -> list[str]:
        return [v.name for v in self.variables]


def V(name: str, help: str, sample: str) -> Variable:
    return Variable(name, help, sample)


_TYPES: list[EmailType] = []


def _add(**kwargs) -> None:
    _TYPES.append(EmailType(**kwargs))


COMPANY = V("company_name", "Company name", "UK Textiles")

# ── Documents ─────────────────────────────────────────────────────────────────

_add(
    key="salary_slip",
    label="Salary Slip",
    module="documents",
    description="A salary slip, single or bulk, with the slip PDF attached.",
    subject="Salary Slip – {{month_year}} | {{company_name}}",
    heading="Salary Slip – {{month_year}}",
    attachment="Salary slip (PDF)",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Please find attached your salary slip for **{{month_year}}**.\n\n"
        "Net amount paid: **{{net_salary}}**\n\n"
        "This is a system-generated email. For any discrepancies, please contact HR."
    ),
    variables=(
        V("employee_name", "Employee name", "Asha Kumar"),
        V("month_year", "Month and year of the slip", "August 2026"),
        V("net_salary", "Net amount paid, with the rupee sign", "₹24,500.00"),
        COMPANY,
    ),
)
_add(
    key="offer_letter",
    label="Offer Letter",
    module="documents",
    description="The offer of employment, with the offer letter PDF attached.",
    subject="Offer of Employment – {{designation}} | {{company_name}}",
    heading="Offer of Employment",
    attachment="Offer letter (PDF)",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "We are pleased to share your offer of employment as **{{designation}}** with {{company_name}}. "
        "Please find the detailed offer letter attached."
    ),
    variables=(
        V("employee_name", "Employee name", "Asha Kumar"),
        V("designation", "The role being offered", "Senior Weaver"),
        COMPANY,
    ),
)
_add(
    key="id_card",
    label="ID Card",
    module="documents",
    description="An employee's ID card image, attached to a short note.",
    subject="Your Employee ID Card – {{company_name}}",
    heading="Employee ID Card",
    attachment="ID card (PNG image)",
    body=(
        "Dear **{{employee_name}}**,\n\nPlease find your employee ID card attached.\n\nRegards,\n{{company_name}} HR"
    ),
    variables=(
        V("employee_name", "Employee name", "Asha Kumar"),
        V("employee_code", "Employee code", "UKT0042"),
        COMPANY,
    ),
)
_add(
    key="resignation_letter",
    label="Resignation Acceptance Letter",
    module="documents",
    description="Confirms an approved resignation, with the acceptance letter PDF attached.",
    subject="Resignation Acceptance Letter | {{company_name}}",
    heading="Resignation Acceptance Letter",
    accent="#006496",
    attachment="Acceptance letter (PDF)",
    details=(
        ("Employee Name", "employee_name"),
        ("Employee Code", "employee_code"),
        ("Department", "department"),
        ("Last Working Day", "last_working_day"),
        ("Approved By", "approved_by"),
        ("Approval Date", "approval_date"),
    ),
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "We acknowledge receipt of your resignation and are pleased to confirm that your resignation has been "
        "**accepted with effect from {{last_working_day}}**.\n\n"
        "{{details}}\n\n"
        "We appreciate your valuable contributions during your tenure and wish you all the best in your future "
        "endeavors. Please ensure all handover formalities are completed before your last working day.\n\n"
        "Full and final settlement will be processed as per company policy.\n\n"
        "Warm Regards,\n**HR Department**\n{{company_name}}"
    ),
    variables=(
        V("employee_name", "Employee name", "Asha Kumar"),
        V("employee_code", "Employee code", "UKT0042"),
        V("department", "Department", "Weaving"),
        V("last_working_day", "Last working day", "30 September 2026"),
        V("approved_by", "Who approved the resignation", "HR Management"),
        V("approval_date", "Date the letter was issued", "25 September 2026"),
        COMPANY,
    ),
)

# ── Visitors ──────────────────────────────────────────────────────────────────

_add(
    key="visitor_arrival",
    label="Visitor Arrival",
    module="visitors",
    description="Sent to the employee a visitor came to meet, as soon as the visitor checks in at reception.",
    subject="You have a visitor: {{visitor_name}}",
    heading="Visitor Arrival Notice",
    details=(("Phone", "visitor_phone"), ("Purpose", "purpose")),
    body="Dear **{{employee_name}}**,\n\n**{{visitor_name}}** has arrived at reception to meet you.\n\n{{details}}",
    variables=(
        V("employee_name", "The employee being visited", "Asha Kumar"),
        V("visitor_name", "Visitor's name", "Ravi Nair"),
        V("visitor_phone", "Visitor's phone number", "98765 43210"),
        V("purpose", "Why they came, as written on the form", "Vendor meeting"),
        COMPANY,
    ),
)

# ── Recruitment ───────────────────────────────────────────────────────────────

_add(
    key="screening_rejection",
    label="Application Update (Rejection)",
    module="recruitment",
    description="Tells a resume-screening candidate they were not selected. Sent from Resume Screening.",
    subject="Application Update – {{company_name}}",
    heading="Recruitment Update",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Thank you for participating in our recruitment process and for your interest in {{company_name}}. "
        "We appreciate your time and effort. Unfortunately, you were not selected this time. We wish you all the "
        "best and hope to connect with you again in the future."
    ),
    variables=(V("candidate_name", "Candidate's name", "Meena Iyer"), COMPANY),
)
_add(
    key="interview_invite",
    label="Interview Invitation",
    module="recruitment",
    description="Invites a shortlisted resume-screening candidate to an interview.",
    subject="Interview Invitation – {{company_name}}",
    heading="Interview Invitation",
    details=(("Date & Time", "interview_datetime"), ("Location", "location")),
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "We are pleased to inform you that you have been shortlisted for the next stage of our recruitment process "
        "at {{company_name}}. We would like to invite you for a face-to-face interview at our office.\n\n"
        "{{details}}\n\n"
        "Please bring a copy of your resume and a valid photo ID. We look forward to meeting you."
    ),
    variables=(
        V("candidate_name", "Candidate's name", "Meena Iyer"),
        V("interview_datetime", "Interview date and time", "Monday, 05 October 2026 at 10:30 AM"),
        V("location", "Office address from Settings", "12 Mill Road, Tirupur"),
        COMPANY,
    ),
)

# Recruitment & Workforce (2026-11-30, api/recruitment_plus/): applicants of the job openings.
_R_NAME = V("candidate_name", "Candidate's name", "Meena Iyer")
_R_JOB = V("job_title", "The job opening applied for", "Quality Inspector")
_R_REF = V("application_ref", "Application reference", "APP-2026-0012")
_R_ROUND = V("interview_round", "The interview round", "Round 1")
_R_WHEN = V("interview_datetime", "Interview date and time", "Monday, 07 December 2026 at 10:30 AM")
_R_DURATION = V("interview_duration", "How long it takes", "45 minutes")
_R_MODE = V("interview_mode", "In person, phone or video", "In person")
_R_WHERE = V("interview_location", "Where (or the video link)", "Head office, 12 Mill Road, Tirupur")
_R_PANEL = V("interviewers", "The interviewers", "Suresh Kumar, Priya Sharma")
_R_DETAILS = (
    ("Position", "job_title"),
    ("Round", "interview_round"),
    ("Date & Time", "interview_datetime"),
    ("Duration", "interview_duration"),
    ("Mode", "interview_mode"),
    ("Location / link", "interview_location"),
    ("Interviewers", "interviewers"),
)

_add(
    key="recruitment_application_received",
    label="Application Received",
    module="recruitment",
    description="Thanks a candidate who applied on the careers page (Recruitment settings switch it off).",
    subject="We received your application – {{job_title}} | {{company_name}}",
    heading="Application received",
    details=(("Position", "job_title"), ("Reference", "application_ref")),
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Thank you for applying to {{company_name}}. We have received your application.\n\n"
        "{{details}}\n\n"
        "Our HR team will review it and contact you if your profile matches the position. Please quote the reference "
        "above if you write to us.\n\n"
        "Regards,\nHR Department\n{{company_name}}"
    ),
    variables=(_R_NAME, _R_JOB, _R_REF, COMPANY),
)
_add(
    key="recruitment_interview_invite",
    label="Interview Invitation (Job Opening)",
    module="recruitment",
    description="Invites an applicant to a scheduled interview round, with a calendar file (.ics) attached.",
    subject="Interview invitation – {{job_title}} | {{company_name}}",
    heading="Interview Invitation",
    attachment="Calendar invitation (.ics)",
    details=_R_DETAILS,
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Thank you for your interest in {{company_name}}. We would like to invite you to an interview.\n\n"
        "{{details}}\n\n"
        "The attached calendar file adds it to your calendar. Please bring a copy of your resume and a valid photo ID. "
        "If you can't make it, reply to this email and we will find another time.\n\n"
        "Regards,\nHR Department\n{{company_name}}"
    ),
    variables=(_R_NAME, _R_JOB, _R_REF, _R_ROUND, _R_WHEN, _R_DURATION, _R_MODE, _R_WHERE, _R_PANEL, COMPANY),
)
_add(
    key="recruitment_interview_reminder",
    label="Interview Reminder",
    module="recruitment",
    description="Reminds the candidate and the interviewers of an interview (Recruitment settings: hours before, 0 = off).",
    subject="Reminder: interview with {{candidate_name}} – {{interview_datetime}}",
    heading="Interview reminder",
    details=_R_DETAILS,
    body="Hello,\n\nThis is a reminder of the interview below.\n\n{{details}}\n\nRegards,\nHR Department\n{{company_name}}",
    variables=(_R_NAME, _R_JOB, _R_REF, _R_ROUND, _R_WHEN, _R_DURATION, _R_MODE, _R_WHERE, _R_PANEL, COMPANY),
)
_add(
    key="recruitment_application_rejected",
    label="Application Update (Job Opening)",
    module="recruitment",
    description="Tells an applicant of a job opening they were not selected (sent when HR rejects with the email).",
    subject="Your application – {{job_title}} | {{company_name}}",
    heading="Recruitment Update",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Thank you for applying for the position of **{{job_title}}** at {{company_name}} and for the time you gave us. "
        "After careful consideration we will not be taking your application further this time.\n\n"
        "We will keep your details on file and wish you every success.\n\n"
        "Regards,\nHR Department\n{{company_name}}"
    ),
    variables=(_R_NAME, _R_JOB, _R_REF, COMPANY),
)

# ── Other ─────────────────────────────────────────────────────────────────────

# The reminder to a Department Head about the requests waiting for their approval (HR Requests page -> Notify,
# hod_reminders.py). The text is written on that tab and is the same on WhatsApp, email and the phone notification, so
# the wording here is just that text; HR can still change the subject or wrap the text on the Message Text tab.
_add(
    key="hod_pending_reminder",
    label="HoD Pending Approvals Reminder",
    module="other",
    description=(
        "Reminds a Department Head of the requests waiting for their approval, at the times HR set on Requests -> "
        "Notify. The text itself is written on that tab."
    ),
    subject="Pending approvals awaiting you – UK Textiles HRMS",
    heading="Pending approvals",
    body="{{message}}",
    variables=(
        V(
            "message",
            "The reminder written on Requests -> Notify, filled in for this Department Head",
            "Dear Suresh Kumar,\nYou currently have some pending requests awaiting your approval in the UK Textiles "
            "HRMS application.\nPending requests:\n• Leave Requests: 3\nKindly review and approve the pending requests "
            "at the earliest.\nRegards,\nHR Team – UKT",
        ),
        V("employee_name", "The Department Head's name", "Suresh Kumar"),
        V("total", "How many requests are waiting for them", "3"),
        V("date", "Today's date", "04 Nov 2026"),
        COMPANY,
    ),
)
# Attendance Notify (owner 2026-11-17, /hr/attendance/attendance-notify): the attendance reports HR schedules. The
# report itself (summary counts and the employee list, in HTML with photos or as plain text) follows the wording.
_add(
    key="attendance_report",
    label="Attendance Report (Attendance Notify)",
    module="other",
    description=(
        "The attendance reports scheduled on Attendance -> Attendance Notify: Absent, CL, On Leave, Permission and "
        "Compensation counts and the employee list, optionally with a PDF."
    ),
    subject="{{report_name}} – {{date}} | {{company_name}}",
    heading="Attendance report – {{date}}",
    attachment="Attendance report (PDF), when chosen",
    # the report itself (counts and the employee list) follows the wording
    body="Dear Team,\n\nThe attendance report **{{report_name}}** for **{{date}}** ({{employee_type}}).",
    variables=(
        V("report_name", "The automation's name", "Morning absentees"),
        V("date", "The day (or days) the report is about", "17 Nov 2026"),
        V("employee_type", "Staff, Production or all employees", "Staff"),
        COMPANY,
    ),
)
# ── Settlement (Automation Method, 2026-11-26) ─────────────────────────────────

_SETTLEMENT_VARS = (
    V("type", "Salary Advance or Term Loan", "Salary Advance"),
    V("period", "The month of the requests", "November 2026"),
    V("batch", "The batch of the month", "1"),
    V("approved_count", "Requests approved", "12"),
    V("rejected_count", "Requests rejected", "2"),
    V("total_approved", "Total approved amount, with the rupee sign", "₹1,24,000.00"),
    V("finalized_by", "Who finalized the settlement", "Meena (HR)"),
    V("request_count", "Requests in the settlement", "14"),
    COMPANY,
)
_AUDITOR_VARS = (
    *_SETTLEMENT_VARS,
    V(
        "review_link",
        "The auditor's secure review link (the button carries it too)",
        "https://hrms.example/auditor-review/…",
    ),
)
_add(
    key="settlement_auditor",
    label="Loan & Advance Review Request to Auditor",
    module="settlement",
    description=(
        "The auditor's review request for a month's finalized Salary Advance / Term Loan settlement (Automation Method): "
        "a summary, a secure Review & Confirm Settlement button to the Auditor Review Portal, and the report as PDF "
        "and Excel."
    ),
    subject="Review & confirm: {{type}} settlement – {{period}} (Batch {{batch}}) | {{company_name}}",
    heading="{{type}} settlement – {{period}}",
    attachment="Settlement report (PDF and Excel)",
    accent="#1E3A8A",
    body=(
        "Dear Auditor,\n\n"
        "The **{{type}}** settlement for **{{period}}** (Batch {{batch}}) has been finalized by HR and is ready for "
        "your review.\n\n"
        "{{details}}\n\n"
        "Please open the settlement with the button above: you can check every employee's figures and attendance, add "
        "remarks, reduce or reject a request, and confirm the settlement. The report is also attached as PDF and Excel."
    ),
    variables=_AUDITOR_VARS,
    details=(
        ("Settlement", "type"),
        ("Month", "period"),
        ("Batch", "batch"),
        ("Requests", "request_count"),
        ("Approved", "approved_count"),
        ("Approved amount", "total_approved"),
        ("Rejected", "rejected_count"),
        ("Finalized by", "finalized_by"),
    ),
)
_add(
    key="settlement_accounts",
    label="Loan & Advance Bank File to Accounts",
    module="settlement",
    description="The bank file of a month's approved Salary Advances / Term Loans (Automation Method), Excel.",
    subject="{{type}} bank file – {{period}} (Batch {{batch}}) | {{company_name}}",
    heading="{{type}} bank file – {{period}}",
    attachment="Bank file (Excel, the payroll bank-file format)",
    body=(
        "Dear Accounts Team,\n\n"
        "Please find attached the bank file for the approved **{{type}}** requests of **{{period}}** "
        "(Batch {{batch}}): **{{approved_count}}** payments, **{{total_approved}}** in all.\n\n"
        "The settlement has been reviewed by the auditor."
    ),
    variables=_SETTLEMENT_VARS,
)
# ── the HR Automation engine (2026-11-28, api/hr_automation/) ──────────────────

# An email HR writes by hand from a record's page (Compose: an onboarding candidate, a resignation, an applicant ...). The
# subject and wording are always HR's own (hr_automation.mail.compose_send passes them, with the record's {{variables}}
# already available), so the defaults below only ever show in Gmail Control; the banner line under the company name is
# the heading HR chose, else the company name.
_add(
    key="hr_manual_email",
    label="HR Email (written by HR)",
    module="other",
    description=(
        "An email HR writes and sends by hand from a record's page (Compose), with any files and issued letters attached. "
        "The subject and wording are HR's own each time."
    ),
    subject="{{subject}}",
    heading="{{heading}}",
    attachment="The files and letters HR attached, when any",
    body="{{message}}",
    variables=(
        V("subject", "The subject HR wrote", "Your joining formalities"),
        V("message", "The message HR wrote", "Dear Priya,\nPlease bring your documents on Monday.\nRegards,\nHR"),
        V("heading", "The line under the company name (the company name when HR leaves it blank)", "UK Textiles"),
        COMPANY,
    ),
)
# The one-time code that opens a secure portal link (an onboarding candidate's, an employee's exit clearance ...):
# hr_automation.portal.send_otp. The code is masked in the stored history.
_add(
    key="portal_otp",
    label="Portal Verification Code",
    module="other",
    description=(
        "The 6-digit code that opens a secure portal link (Staff Onboarding, Staff Offboarding), sent to the address the "
        "link was issued for."
    ),
    subject="Your verification code – {{company_name}}",
    heading="Verification code",
    body=(
        "Your verification code is **{{code}}**. It expires in {{minutes}} minutes.\n\n"
        "If you did not ask for this code, you can ignore this email."
    ),
    variables=(
        V("code", "The 6-digit code", "482915"),
        V("minutes", "How many minutes the code works", "10"),
        COMPANY,
    ),
)
# ── Staff Onboarding (Phase 2, 2026-11-28, api/onboarding/) ─────────────────────
# Sent by the HR Automation queue (onboarding/automation.py): the values are the candidate's at the moment of sending.

_O_NAME = V("candidate_name", "Candidate's name", "Arun Kumar")
_O_ID = V("onboarding_id", "Onboarding reference number", "ONB-2026-0012")
_O_DESIG = V("designation", "Designation", "Application Developer")
_O_DEPT = V("department", "Department", "IT")
_O_UNIT = V("unit", "Working unit", "HO")
_O_JOIN = V("expected_joining_date", "Expected joining date", "01 December 2026")
_O_DEADLINE = V("submission_deadline", "Submission deadline", "30 November 2026")
_O_LINK = V("portal_link", "The candidate's secure onboarding portal link", "https://hrms.example/onboarding/…")
_O_DOCS = V(
    "required_documents",
    "The documents the candidate must upload, one per line",
    "• Passport-size photograph\n• Identity proof\n• Updated resume",
)
_O_PENDING = V(
    "pending_items",
    "What is still missing, one per line",
    "• Bank details\n• Bank passbook / Cancelled cheque",
)
_O_CORR = V(
    "correction_items",
    "The items HR sent back, with the reasons, one per line",
    "• Bank passbook / Cancelled cheque: the photo is not clear",
)
_O_CORR_DEADLINE = V("correction_deadline", "The date to resubmit the corrections by", "02 December 2026")
_O_REPORT_TIME = V("reporting_time", "Reporting time on the joining day", "09:00 AM")
_O_REPORT_PLACE = V("reporting_location", "Where to report on the joining day", "Head Office, 12 Mill Road, Tirupur")
_O_CONTACT = V("hr_contact", "HR contact (name, phone, email)", "HR Department, 98765 43210")
_O_CODE = V("employee_code", "Employee code", "30085")
_O_HR_LINK = V(
    "candidate_link", "The candidate's page in the HRMS (for HR)", "https://hrms.example/hr/recruitment/onboarding/…"
)
_O_JOINED = V("joining_date", "Date of joining (the confirmed date once joining is confirmed)", "01 December 2026")
_O_SIGN = "Regards,\nHR Department\n{{company_name}}"

_add(
    key="onboarding_invitation",
    label="Onboarding Invitation",
    module="onboarding",
    description="The welcome email with the secure onboarding portal link, sent as soon as HR registers a candidate.",
    subject="Welcome to {{company_name}} – Complete Your Employee Onboarding",
    heading="Welcome to our team!",
    details=(
        ("Onboarding ID", "onboarding_id"),
        ("Expected joining", "expected_joining_date"),
        ("Submission deadline", "submission_deadline"),
    ),
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "We are pleased to welcome you to {{company_name}} as **{{designation}}** in the {{department}} department.\n\n"
        "To complete your joining formalities, please submit your personal information, photograph and required "
        "documents through our secure employee onboarding portal.\n\n"
        "{{details}}\n\n"
        "Documents to keep ready:\n{{required_documents}}\n\n"
        "Complete your onboarding here: {{portal_link}}\n\n"
        "When you open the link we will email you a one-time code to confirm it is you. Please do not send your "
        "Aadhaar, bank details or other documents by email: use the portal only.\n\n"
        "Please complete the onboarding process before **{{submission_deadline}}**.\n\n"
        "Best regards,\nHR Department\n{{company_name}}"
    ),
    variables=(_O_NAME, _O_ID, _O_DESIG, _O_DEPT, _O_UNIT, _O_JOIN, _O_DEADLINE, _O_DOCS, _O_LINK, COMPANY),
)
_add(
    key="onboarding_reminder",
    label="Onboarding: Pending Submission Reminder",
    module="onboarding",
    description="Reminds a candidate who has not submitted yet (sent only while the form is not submitted).",
    subject="Reminder: complete your onboarding – {{company_name}}",
    heading="Onboarding reminder",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "This is a friendly reminder to complete your employee onboarding for the **{{designation}}** position. We have "
        "not received your details yet.\n\n"
        "Still to complete:\n{{pending_items}}\n\n"
        "Continue here: {{portal_link}}\n\n"
        "Please submit before **{{submission_deadline}}**.\n\n" + _O_SIGN
    ),
    variables=(_O_NAME, _O_DESIG, _O_PENDING, _O_LINK, _O_DEADLINE, COMPANY),
)
_add(
    key="onboarding_deadline_reminder",
    label="Onboarding: Deadline Reminder",
    module="onboarding",
    description="The final reminder before the submission deadline, with the pending sections and documents.",
    subject="Final reminder: onboarding due {{submission_deadline}} – {{company_name}}",
    heading="Final reminder",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Your onboarding submission is due on **{{submission_deadline}}**. Please complete the pending sections and "
        "documents below as soon as possible.\n\n"
        "{{pending_items}}\n\n"
        "Complete it here: {{portal_link}}\n\n"
        "If you need help, contact {{hr_contact}}.\n\n" + _O_SIGN
    ),
    variables=(_O_NAME, _O_DEADLINE, _O_PENDING, _O_LINK, _O_CONTACT, COMPANY),
)
_add(
    key="onboarding_overdue_hr",
    label="Onboarding: Overdue Notification (HR)",
    module="onboarding",
    description="Tells HR a candidate missed the submission (or correction) deadline; the candidate is marked overdue.",
    subject="Onboarding overdue: {{candidate_name}} ({{onboarding_id}})",
    heading="Onboarding overdue",
    body=(
        "Dear HR Team,\n\n"
        "The onboarding of **{{candidate_name}}** ({{onboarding_id}}, {{designation}}, {{department}}) passed its "
        "deadline of **{{deadline}}** and is now marked overdue.\n\n"
        "Still pending:\n{{pending_items}}\n\n"
        "Open the candidate: {{candidate_link}}\n\n"
        "Please follow up with the candidate."
    ),
    variables=(
        _O_NAME,
        _O_ID,
        _O_DESIG,
        _O_DEPT,
        V("deadline", "The deadline that was missed", "30 November 2026"),
        _O_PENDING,
        _O_HR_LINK,
        COMPANY,
    ),
)
_add(
    key="onboarding_submitted",
    label="Onboarding: Submission Confirmation",
    module="onboarding",
    description="Confirms to the candidate that the onboarding details were received (also after a resubmission).",
    subject="We received your onboarding details – {{company_name}}",
    heading="Details received",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Thank you for submitting your onboarding details (Onboarding ID {{onboarding_id}}). Our HR team will now verify "
        "your information and documents.\n\n"
        "We will email you if anything needs to be corrected. You can view what you submitted at any time: "
        "{{portal_link}}\n\n" + _O_SIGN
    ),
    variables=(_O_NAME, _O_ID, _O_LINK, COMPANY),
)
_add(
    key="onboarding_review_hr",
    label="Onboarding: Review Request (HR)",
    module="onboarding",
    description="Tells HR a candidate submitted the onboarding form and it is waiting for verification.",
    subject="Onboarding submitted for review: {{candidate_name}} ({{onboarding_id}})",
    heading="Ready for verification",
    details=(
        ("Onboarding ID", "onboarding_id"),
        ("Employee code", "employee_code"),
        ("Expected joining", "expected_joining_date"),
    ),
    body=(
        "Dear HR Team,\n\n"
        "**{{candidate_name}}** ({{designation}}, {{department}}) has submitted the onboarding details and documents.\n\n"
        "{{details}}\n\n"
        "Review them here: {{candidate_link}}"
    ),
    variables=(_O_NAME, _O_DESIG, _O_DEPT, _O_ID, _O_CODE, _O_JOIN, _O_HR_LINK, COMPANY),
)
_add(
    key="onboarding_correction",
    label="Onboarding: Correction Request",
    module="onboarding",
    description="Sends the candidate the items HR wants corrected, the new deadline and the portal link.",
    subject="Action needed: please correct your onboarding details – {{company_name}}",
    heading="Corrections needed",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Our HR team reviewed your onboarding details. Please correct the following:\n\n"
        "{{correction_items}}\n\n"
        "{{correction_message}}\n\n"
        "Only these items are open for changes; everything already verified stays as it is.\n\n"
        "Correct them here: {{portal_link}}\n\n"
        "Please resubmit before **{{correction_deadline}}**.\n\n" + _O_SIGN
    ),
    variables=(
        _O_NAME,
        _O_CORR,
        V("correction_message", "HR's note with the request (may be empty)", "Please upload a clearer photo."),
        _O_LINK,
        _O_CORR_DEADLINE,
        COMPANY,
    ),
)
_add(
    key="onboarding_correction_reminder",
    label="Onboarding: Correction Reminder",
    module="onboarding",
    description="Reminds the candidate of corrections not yet resubmitted.",
    subject="Reminder: corrections pending – {{company_name}}",
    heading="Corrections pending",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "The corrections we asked for are still pending:\n\n"
        "{{correction_items}}\n\n"
        "Please correct and resubmit before **{{correction_deadline}}**: {{portal_link}}\n\n" + _O_SIGN
    ),
    variables=(_O_NAME, _O_CORR, _O_CORR_DEADLINE, _O_LINK, COMPANY),
)
_add(
    key="onboarding_resubmitted_hr",
    label="Onboarding: Resubmission Notification (HR)",
    module="onboarding",
    description="Tells HR the candidate corrected and resubmitted the onboarding details.",
    subject="Corrections resubmitted: {{candidate_name}} ({{onboarding_id}})",
    heading="Corrections resubmitted",
    body=(
        "Dear HR Team,\n\n"
        "**{{candidate_name}}** has corrected and resubmitted the onboarding details ({{onboarding_id}}).\n\n"
        "Corrected items:\n{{correction_items}}\n\n"
        "Review them here: {{candidate_link}}"
    ),
    variables=(_O_NAME, _O_ID, _O_CORR, _O_HR_LINK, COMPANY),
)
_add(
    key="onboarding_letters",
    label="Onboarding: Company Documents",
    module="onboarding",
    description="Sends the issued company letters (offer, appointment, policies ...) as PDFs with the portal link.",
    subject="Your company documents from {{company_name}}",
    heading="Company documents",
    attachment="The issued letters (PDF)",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Please find attached your company documents:\n\n"
        "{{letters_list}}\n\n"
        "You can also download them from your onboarding portal, where the documents that need your acceptance can be "
        "acknowledged: {{portal_link}}\n\n" + _O_SIGN
    ),
    variables=(
        _O_NAME,
        V("letters_list", "The letters attached, one per line", "• Offer letter (UKT/HR/OFR/2026/0001)"),
        _O_LINK,
        COMPANY,
    ),
)
_add(
    key="onboarding_ack_reminder",
    label="Onboarding: Acknowledgement Reminder",
    module="onboarding",
    description="Reminds the candidate of company documents still waiting for acceptance.",
    subject="Reminder: please acknowledge your company documents – {{company_name}}",
    heading="Acknowledgement pending",
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "The following documents are waiting for your acknowledgement:\n\n"
        "{{pending_acknowledgements}}\n\n"
        "Please review and acknowledge them in your onboarding portal: {{portal_link}}\n\n" + _O_SIGN
    ),
    variables=(
        _O_NAME,
        V(
            "pending_acknowledgements",
            "The letters not yet acknowledged, one per line",
            "• Company policy handbook (UKT/HR/POL/2026/0003)",
        ),
        _O_LINK,
        COMPANY,
    ),
)
_add(
    key="onboarding_joining_reminder",
    label="Onboarding: Joining Reminder",
    module="onboarding",
    description="The day before joining: reporting time, location and the HR contact.",
    subject="See you on {{expected_joining_date}} – joining details | {{company_name}}",
    heading="Joining details",
    details=(
        ("Reporting time", "reporting_time"),
        ("Reporting location", "reporting_location"),
        ("Designation", "designation"),
        ("Department", "department"),
        ("HR contact", "hr_contact"),
    ),
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "We look forward to welcoming you on **{{expected_joining_date}}**.\n\n"
        "{{details}}\n\n"
        "Please bring the originals of the documents you uploaded, for verification.\n\n" + _O_SIGN
    ),
    variables=(_O_NAME, _O_JOIN, _O_REPORT_TIME, _O_REPORT_PLACE, _O_DESIG, _O_DEPT, _O_CONTACT, COMPANY),
)
_add(
    key="onboarding_approval_hr",
    label="Onboarding: Final Approval Reminder (HR)",
    module="onboarding",
    description="Tells HR a candidate passed every check and is ready to be inserted into the HRMS.",
    subject="Ready for final approval: {{candidate_name}} ({{onboarding_id}})",
    heading="Ready for final approval",
    details=(("Onboarding ID", "onboarding_id"), ("Employee code", "employee_code"), ("Joining date", "joining_date")),
    body=(
        "Dear HR Team,\n\n"
        "Every check for **{{candidate_name}}** ({{designation}}, {{department}}) has passed. The candidate is ready to "
        "be inserted into the HRMS.\n\n"
        "{{details}}\n\n"
        "Approve and insert here: {{candidate_link}}"
    ),
    variables=(_O_NAME, _O_DESIG, _O_DEPT, _O_ID, _O_CODE, _O_JOINED, _O_HR_LINK, COMPANY),
)
_add(
    key="onboarding_welcome",
    label="Onboarding: Welcome and Activation",
    module="onboarding",
    description="After Insert into HRMS: the employee code and how to activate the employee app / web account.",
    subject="Welcome to {{company_name}}, {{candidate_name}}! Your employee account",
    heading="Welcome aboard",
    details=(
        ("Employee code", "employee_code"),
        ("Designation", "designation"),
        ("Department", "department"),
        ("Date of joining", "joining_date"),
    ),
    body=(
        "Dear **{{candidate_name}}**,\n\n"
        "Welcome to {{company_name}}! Your employee record has been created.\n\n"
        "{{details}}\n\n"
        "To activate your account, open the {{company_name}} employee app (or the Employee Web App), enter your "
        "employee code and verify with the one-time code sent to your registered mobile number, then set your "
        "password.\n\n"
        "For any help, contact {{hr_contact}}.\n\n"
        "Warm regards,\nHR Department\n{{company_name}}"
    ),
    variables=(_O_NAME, _O_CODE, _O_DESIG, _O_DEPT, _O_JOINED, _O_CONTACT, COMPANY),
)

# ── Staff Offboarding (Phase 3, 2026-11-28, api/offboarding/) ───────────────────
# Sent by the HR Automation queue (offboarding/automation.py): the values are the resignation's at the moment of sending.
# Never a salary figure: the settlement amounts live only in the F&F statement PDF and the exit portal.

_X_NAME = V("employee_name", "Employee's name", "Arun Kumar")
_X_CODE = V("employee_code", "Employee code", "30085")
_X_DESIG = V("designation", "Designation", "Application Developer")
_X_DEPT = V("department", "Department", "IT")
_X_REF = V("resignation_ref", "Resignation reference number", "RES-2026-0012")
_X_DATE = V("resignation_date", "Date of resignation", "28 November 2026")
_X_LWD = V("last_working_date", "Last working day", "28 December 2026")
_X_NOTICE = V("notice_period", "Notice period", "30 days")
_X_PORTAL = V("exit_portal_link", "The employee's secure exit portal link", "https://hrms.example/offboarding/…")
_X_HR_LINK = V(
    "resignation_link", "The resignation's page in the HRMS (for HR)", "https://hrms.example/hr/resignation/…"
)
_X_CONTACT = V("hr_contact", "HR contact (name, phone, email)", "HR Department, 98765 43210")
_X_REASON = V("resignation_reason", "Reason given", "Career growth")
_X_SIGN = "Regards,\nHR Department\n{{company_name}}"

_add(
    key="offboarding_acknowledgement",
    label="Offboarding: Resignation Acknowledgement",
    module="offboarding",
    description="Confirms to the employee that the resignation was received (the acknowledgement letter attached).",
    subject="Your resignation has been received – {{resignation_ref}} | {{company_name}}",
    heading="Resignation received",
    attachment="The resignation acknowledgement letter (PDF), when issued",
    details=(
        ("Reference", "resignation_ref"),
        ("Date of resignation", "resignation_date"),
        ("Notice period", "notice_period"),
        ("Last working day (as per notice)", "last_working_date"),
    ),
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "We have received your resignation. It is now with your Department Head and HR for review.\n\n"
        "{{details}}\n\n"
        "Please continue your duties as usual during the review and the notice period. We will write to you again "
        "when your resignation is accepted and your last working day is confirmed.\n\n" + _X_SIGN
    ),
    variables=(_X_NAME, _X_REF, _X_DATE, _X_NOTICE, _X_LWD, COMPANY),
)
_add(
    key="offboarding_review_request",
    label="Offboarding: Resignation Review Request (HOD / HR)",
    module="offboarding",
    description="Asks the Department Head (or HR / management, by the approval steps) to review a new resignation.",
    subject="Resignation to review: {{employee_name}} ({{employee_code}}) – {{resignation_ref}}",
    heading="Resignation to review",
    details=(
        ("Employee", "employee_name"),
        ("Employee code", "employee_code"),
        ("Department", "department"),
        ("Designation", "designation"),
        ("Date of resignation", "resignation_date"),
        ("Requested last working day", "last_working_date"),
        ("Reason", "resignation_reason"),
    ),
    body=(
        "Dear {{approver}},\n\n"
        "**{{employee_name}}** has submitted a resignation ({{resignation_ref}}). It is waiting for your review.\n\n"
        "{{details}}\n\n"
        "Review it in the HRMS: {{resignation_link}}"
    ),
    variables=(
        V("approver", "Who the email is for (the Department Head's name, or HR)", "Suresh Kumar"),
        _X_NAME,
        _X_CODE,
        _X_DEPT,
        _X_DESIG,
        _X_REF,
        _X_DATE,
        _X_LWD,
        _X_REASON,
        _X_HR_LINK,
        COMPANY,
    ),
)
_add(
    key="offboarding_approval_reminder",
    label="Offboarding: Approval Reminder",
    module="offboarding",
    description="Reminds the approver of a resignation still waiting for their decision (after the set hours).",
    subject="Reminder: resignation waiting for {{waiting_for}} – {{employee_name}} ({{resignation_ref}})",
    heading="Approval pending",
    body=(
        "Dear {{approver}},\n\n"
        "The resignation of **{{employee_name}}** ({{employee_code}}, {{department}}) submitted on {{resignation_date}} "
        "is still waiting for {{waiting_for}}.\n\n"
        "Please review it: {{resignation_link}}"
    ),
    variables=(
        V("approver", "Who the email is for", "Suresh Kumar"),
        V("waiting_for", "Whose decision it waits for", "the Department Head"),
        _X_NAME,
        _X_CODE,
        _X_DEPT,
        _X_REF,
        _X_DATE,
        _X_HR_LINK,
        COMPANY,
    ),
)
_add(
    key="offboarding_accepted",
    label="Offboarding: Resignation Accepted",
    module="offboarding",
    description="Tells the employee the resignation is accepted (the acceptance letter attached) with the exit portal link.",
    subject="Your resignation has been accepted – {{resignation_ref}} | {{company_name}}",
    heading="Resignation accepted",
    attachment="The resignation acceptance letter (PDF)",
    details=(("Reference", "resignation_ref"), ("Last working day", "last_working_date")),
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Your resignation has been accepted. Your acceptance letter is attached.\n\n"
        "{{details}}\n\n"
        "Until your last working day your attendance, salary and employee app continue as usual.\n\n"
        "Your secure Employee Exit Portal shows your exit status, your handover form, the exit interview and, later, "
        "your documents and settlement: {{exit_portal_link}}\n\n"
        "When you open it we email you a one-time code to confirm it is you. Please confirm your personal email there, "
        "so we can reach you after you leave.\n\n" + _X_SIGN
    ),
    variables=(_X_NAME, _X_REF, _X_LWD, _X_PORTAL, COMPANY),
)
_add(
    key="offboarding_lwd_changed",
    label="Offboarding: Last Working Day Changed",
    module="offboarding",
    description="The updated release confirmation when the last working day changes (employee, HR and the HOD).",
    subject="Updated last working day: {{employee_name}} – {{resignation_ref}}",
    heading="Last working day updated",
    attachment="The last working day confirmation (PDF), when issued",
    details=(
        ("Previous last working day", "previous_last_working_date"),
        ("New last working day", "last_working_date"),
        ("Reason", "lwd_change_reason"),
    ),
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Your last working day with {{company_name}} has been updated.\n\n"
        "{{details}}\n\n"
        "The handover, clearance and exit interview dates move with it. Your exit portal: {{exit_portal_link}}\n\n"
        + _X_SIGN
    ),
    variables=(
        _X_NAME,
        _X_REF,
        V("previous_last_working_date", "The last working day before the change", "28 December 2026"),
        _X_LWD,
        V("lwd_change_reason", "Why it changed", "Early release approved"),
        _X_PORTAL,
        COMPANY,
    ),
)
_add(
    key="offboarding_handover_reminder",
    label="Offboarding: Handover Reminder",
    module="offboarding",
    description="Before the last working day: reminds the employee (and the HOD) to record the work handover.",
    subject="Reminder: please complete your handover before {{last_working_date}}",
    heading="Handover reminder",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Your last working day is **{{last_working_date}}**. Please hand over your work, files and responsibilities to "
        "your Department Head (or the person they name) and record the handover in your exit portal: "
        "{{exit_portal_link}}\n\n" + _X_SIGN
    ),
    variables=(_X_NAME, _X_LWD, _X_PORTAL, COMPANY),
)
_add(
    key="offboarding_clearance_request",
    label="Offboarding: Department Clearance Request",
    module="offboarding",
    description="Asks a department to record its no-dues / asset clearance for a leaving employee, with a secure link.",
    subject="Exit clearance needed: {{employee_name}} ({{employee_code}}) – {{clearance_department}}",
    heading="Exit clearance request",
    details=(
        ("Employee", "employee_name"),
        ("Employee code", "employee_code"),
        ("Department", "department"),
        ("Last working day", "last_working_date"),
        ("Clearance for", "clearance_department"),
    ),
    body=(
        "Dear {{clearance_contact}},\n\n"
        "**{{employee_name}}** is leaving {{company_name}}. Please record your department's clearance before the last "
        "working day.\n\n"
        "{{details}}\n\n"
        "What to check: {{clearance_instructions}}\n\n"
        "Record it here (Cleared, Pending, Issue found or Not applicable, with remarks and a file if needed): "
        "{{clearance_link}}\n\n"
        "When you open the link we email you a one-time code.\n\n" + _X_SIGN
    ),
    variables=(
        V("clearance_contact", "The department's contact (name, else the department)", "IT / EDP"),
        V("clearance_department", "The department asked to clear", "IT / EDP"),
        V("clearance_instructions", "What the department checks", "Laptop, desktop, email and system access."),
        V("clearance_link", "The department's secure clearance link", "https://hrms.example/exit-clearance/…"),
        _X_NAME,
        _X_CODE,
        _X_DEPT,
        _X_LWD,
        COMPANY,
    ),
)
_add(
    key="offboarding_exit_interview",
    label="Offboarding: Exit Interview Invitation",
    module="offboarding",
    description="Invites the employee to the confidential exit interview in the exit portal.",
    subject="Your exit feedback – {{company_name}}",
    heading="Exit interview",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Before you leave on {{last_working_date}}, we would value your honest feedback about your time with "
        "{{company_name}}. It takes about five minutes.\n\n"
        "Share it in your exit portal: {{exit_portal_link}}\n\n"
        "Your answers are confidential and are never a condition for your salary or your documents.\n\n" + _X_SIGN
    ),
    variables=(_X_NAME, _X_LWD, _X_PORTAL, COMPANY),
)
_add(
    key="offboarding_clearance_reminder",
    label="Offboarding: Pending Clearance Reminder",
    module="offboarding",
    description="Reminds a department whose clearance is still pending close to the last working day.",
    subject="Reminder: exit clearance pending – {{employee_name}} ({{clearance_department}})",
    heading="Clearance pending",
    body=(
        "Dear {{clearance_contact}},\n\n"
        "The exit clearance of **{{employee_name}}** ({{employee_code}}) from {{clearance_department}} is still pending. "
        "The last working day is **{{last_working_date}}**.\n\n"
        "Please record it here: {{clearance_link}}\n\n" + _X_SIGN
    ),
    variables=(
        V("clearance_contact", "The department's contact", "IT / EDP"),
        V("clearance_department", "The department", "IT / EDP"),
        V("clearance_link", "The department's secure clearance link", "https://hrms.example/exit-clearance/…"),
        _X_NAME,
        _X_CODE,
        _X_LWD,
        COMPANY,
    ),
)
_add(
    key="offboarding_final_day",
    label="Offboarding: Final Working Day Reminder",
    module="offboarding",
    description="The day before the last working day: what is still open (employee and HR).",
    subject="Your last working day is {{last_working_date}}",
    heading="Final working day",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Tomorrow, **{{last_working_date}}**, is your last working day with {{company_name}}.\n\n"
        "Still open:\n{{checklist_items}}\n\n"
        "Please return your ID card and company property and finish anything pending. Your exit portal stays open after "
        "you leave: {{exit_portal_link}}\n\n" + _X_SIGN
    ),
    variables=(
        _X_NAME,
        _X_LWD,
        V("checklist_items", "What is still open, one per line", "• Handover: pending\n• Clearance: 5 of 7 done"),
        _X_PORTAL,
        COMPANY,
    ),
)
_add(
    key="offboarding_exit_checklist",
    label="Offboarding: Exit Checklist (HR / Accounts / IT)",
    module="offboarding",
    description="On the last working day: the exit checklist and a reminder to Confirm Employee Separation.",
    subject="Last working day today: {{employee_name}} ({{employee_code}}) – exit checklist",
    heading="Exit checklist",
    details=(
        ("Employee", "employee_name"),
        ("Employee code", "employee_code"),
        ("Department", "department"),
        ("Last working day", "last_working_date"),
    ),
    body=(
        "Dear Team,\n\n"
        "Today is the last working day of **{{employee_name}}**.\n\n"
        "{{details}}\n\n"
        "Exit checklist:\n{{checklist_items}}\n\n"
        "Accounts: the wages are due by **{{settlement_due_date}}** (within two working days). IT: please close the "
        "system access.\n\n"
        "HR: when ready, Confirm Employee Separation here: {{resignation_link}}"
    ),
    variables=(
        _X_NAME,
        _X_CODE,
        _X_DEPT,
        _X_LWD,
        V("checklist_items", "The checklist, one per line", "• Handover: recorded\n• Clearance: 6 of 7 done"),
        V("settlement_due_date", "When the final wages are due", "30 December 2026"),
        _X_HR_LINK,
        COMPANY,
    ),
)
_add(
    key="offboarding_settlement_reminder",
    label="Offboarding: Settlement Deadline Reminder",
    module="offboarding",
    description="Reminds Accounts / HR of a full & final settlement not paid yet, with its statutory due date.",
    subject="Settlement due {{settlement_due_date}}: {{employee_name}} ({{employee_code}})",
    heading="Settlement payment due",
    body=(
        "Dear Team,\n\n"
        "The full & final settlement of **{{employee_name}}** ({{employee_code}}, last working day {{last_working_date}}) "
        "is **{{settlement_status}}**.\n\n"
        "The wages are due by **{{settlement_due_date}}** (Code on Wages, s.17(2): within two working days). Please do "
        "not hold the wages for a pending clearance.\n\n"
        "Open it: {{resignation_link}}"
    ),
    variables=(
        _X_NAME,
        _X_CODE,
        _X_LWD,
        V("settlement_status", "Where the settlement is", "Prepared by HR"),
        V("settlement_due_date", "When the wages are due", "30 December 2026"),
        _X_HR_LINK,
        COMPANY,
    ),
)
_add(
    key="offboarding_settlement_review",
    label="Offboarding: Settlement Review Request",
    module="offboarding",
    description="Asks an external reviewer (Accounts, the Auditor or Management) to review a settlement on a secure link.",
    subject="Full & final settlement to review: {{employee_name}} ({{employee_code}})",
    heading="Settlement review",
    body=(
        "Dear {{review_step}},\n\n"
        "The full & final settlement of **{{employee_name}}** ({{employee_code}}, {{department}}, last working day "
        "{{last_working_date}}) is waiting for your review.\n\n"
        "Review it here: {{review_link}}\n\n"
        "When you open the link we email you a one-time code.\n\n" + _X_SIGN
    ),
    variables=(
        V("review_step", "The step (Accounts, Auditor, Management)", "Accounts"),
        V("review_link", "The secure review link", "https://hrms.example/settlement-review/…"),
        _X_NAME,
        _X_CODE,
        _X_DEPT,
        _X_LWD,
        COMPANY,
    ),
)
_add(
    key="offboarding_relieved",
    label="Offboarding: Relieved – Exit Documents",
    module="offboarding",
    description="After Confirm Employee Separation: the employment has ended; the exit documents are in the portal.",
    subject="Your exit documents – {{company_name}}",
    heading="Thank you",
    attachment="The release documents issued at separation (PDF)",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "This is to confirm that your employment with {{company_name}} has concluded effective "
        "**{{last_working_date}}**.\n\n"
        "Your available exit documents can be accessed through the secure Employee Exit Portal: {{exit_portal_link}}\n\n"
        "{{documents_list}}\n\n"
        "Any remaining settlement components or documents will be updated in the portal as they become available.\n\n"
        "We sincerely appreciate your contributions to {{company_name}} and wish you success in your future "
        "endeavours. For any clarification about your exit formalities, please contact {{hr_contact}}.\n\n"
        "Best regards,\nHR Department\n{{company_name}}"
    ),
    variables=(
        _X_NAME,
        _X_LWD,
        _X_PORTAL,
        V("documents_list", "The documents issued, one per line", "• Relieving letter (UKT/HR/REL/2026/0012)"),
        _X_CONTACT,
        COMPANY,
    ),
)
_add(
    key="offboarding_payment_confirmation",
    label="Offboarding: Settlement Payment Confirmation",
    module="offboarding",
    description="Tells the former employee the full & final settlement was paid (no amount in the email: see the portal).",
    subject="Your full & final settlement has been paid – {{company_name}}",
    heading="Settlement paid",
    details=(("Paid on", "payment_date"), ("Mode", "payment_mode"), ("Reference", "payment_ref")),
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Your full & final settlement has been paid.\n\n"
        "{{details}}\n\n"
        "The breakdown is in your exit portal: {{exit_portal_link}}\n\n" + _X_SIGN
    ),
    variables=(
        _X_NAME,
        V("payment_date", "The payment date", "30 December 2026"),
        V("payment_mode", "How it was paid", "Bank transfer"),
        V("payment_ref", "The payment reference", "UTR 123456789"),
        _X_PORTAL,
        COMPANY,
    ),
)
_add(
    key="offboarding_documents_ready",
    label="Offboarding: Documents Ready",
    module="offboarding",
    description="Tells a former employee that more exit documents are ready in the exit portal.",
    subject="New documents in your exit portal – {{company_name}}",
    heading="Documents ready",
    attachment="The newly issued documents (PDF)",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "New documents are ready for you:\n\n{{documents_list}}\n\n"
        "Download them from your exit portal: {{exit_portal_link}}\n\n" + _X_SIGN
    ),
    variables=(
        _X_NAME,
        V("documents_list", "The documents, one per line", "• Service certificate (UKT/HR/SRV/2026/0004)"),
        _X_PORTAL,
        COMPANY,
    ),
)
_add(
    key="offboarding_farewell",
    label="Offboarding: Farewell",
    module="offboarding",
    description="The farewell email when the offboarding is completed (the farewell letter attached).",
    subject="Farewell and best wishes from {{company_name}}",
    heading="Farewell",
    attachment="The farewell letter (PDF), when issued",
    body=(
        "Dear **{{employee_name}}**,\n\n"
        "Your exit formalities with {{company_name}} are complete. Thank you for your time with us as "
        "{{designation}} in the {{department}} department.\n\n"
        "Your exit portal stays available for your documents: {{exit_portal_link}}\n\n"
        "We wish you good health, happiness and success in everything you do next.\n\n"
        "Warm regards,\nHR Department\n{{company_name}}"
    ),
    variables=(_X_NAME, _X_DESIG, _X_DEPT, _X_PORTAL, COMPANY),
)

# ── Company Vehicle (2026-11-28, api/vehicles/notifications.py) ─────────────────
# Sent only when Company Vehicle -> Settings -> "Email HR when a vehicle is overdue" is on (OFF by default).
_add(
    key="vehicle_overdue",
    label="Company Vehicle: Overdue Return",
    module="vehicles",
    description="Tells HR when a company vehicle has not come back by its expected return time (plus the grace minutes).",
    subject="Vehicle overdue: {{vehicle_registration}} with {{employee_name}} | {{company_name}}",
    heading="Vehicle not returned",
    details=(
        ("Vehicle", "vehicle_registration"),
        ("Name", "vehicle_name"),
        ("Employee", "employee_name"),
        ("Employee code", "employee_code"),
        ("Driver", "driver_name"),
        ("Taken at", "start_time"),
        ("Expected back", "expected_return"),
        ("Overdue by", "overdue_by"),
        ("Purpose", "purpose"),
        ("Destination", "destination"),
    ),
    accent="#B91C1C",
    body=(
        "Dear HR,\n\n"
        "Company vehicle **{{vehicle_registration}}** has not been returned. It was expected back at "
        "**{{expected_return}}** and is now **{{overdue_by}}** late.\n\n"
        "{{details}}\n\n"
        "Please contact the employee, then mark the trip returned (or extend it) on the Company Vehicle page."
    ),
    variables=(
        V("vehicle_registration", "The vehicle's registration number", "TN 39 AB 1234"),
        V("vehicle_name", "The vehicle's name", "Tata Ace"),
        V("employee_name", "Who has the vehicle", "Arun Kumar"),
        V("employee_code", "Their employee code", "30085"),
        V("driver_name", "The driver, when there is one", "Murugan S"),
        V("start_time", "When the trip started", "28 Nov 2026, 09:00 AM"),
        V("expected_return", "When it was expected back", "28 Nov 2026, 06:00 PM"),
        V("overdue_by", "How late it is", "1 h 20 min"),
        V("purpose", "The trip's purpose", "Bank visit"),
        V("destination", "The trip's destination", "Tirupur"),
        COMPANY,
    ),
)

# ── Promotion & Increment (2026-12-04, api/salary_revision/notify.py) ───────────
# A salary change waits for its approver (staff: the employee's Department Head; production: the Factory Manager): the
# request in short and a secure, single-use, expiring Review & Decide button to the public approval page.
_add(
    key="salary_approval_request",
    label="Salary Change Approval Request",
    module="increment",
    description=(
        "Asks the approver (the employee's Department Head for staff, the Factory Manager for production) to approve or "
        "reject a salary increment, a promotion with a salary change or a salary correction, through a secure, "
        "single-use link."
    ),
    subject="Approval needed: {{request_type}} for {{employee_name}} ({{employee_code}}) | {{company_name}}",
    heading="Salary change waiting for your approval",
    details=(
        ("Employee", "employee_name"),
        ("Employee code", "employee_code"),
        ("Department", "department"),
        ("Request", "request_type"),
        ("Current", "current_salary"),
        ("Proposed", "new_salary"),
        ("Change", "change"),
        ("Effective from", "effective_from"),
        ("Reason", "reason"),
        ("Requested by", "requested_by"),
    ),
    accent="#1E3A8A",
    body=(
        "Dear **{{approver_name}}**,\n\n"
        "A **{{request_type}}** for **{{employee_name}}** ({{employee_code}}) needs your approval as "
        "{{approver_role}}. The salary changes only after you approve it.\n\n"
        "{{details}}\n\n"
        "Please open the request with the button below to approve or reject it. The link works once."
    ),
    variables=(
        V("approver_name", "The approver's name", "Suresh Kumar"),
        V("approver_role", "Department Head or Factory Manager", "Department Head"),
        V("employee_name", "The employee whose salary changes", "Asha Kumar"),
        V("employee_code", "Their employee code", "30012"),
        V("department", "Their department", "Accounts"),
        V("request_type", "Increment, Promotion or Salary correction", "Increment"),
        V("current_salary", "The salary now", "₹24,000.00 a month"),
        V("new_salary", "The proposed salary", "₹26,400.00 a month"),
        V("change", "The change in amount and percent", "+₹2,400.00 (10.00%)"),
        V("effective_from", "From when it applies", "December 2026 payroll onwards"),
        V("reason", "Why HR raised it", "Annual review"),
        V("requested_by", "Who raised it", "HR Admin"),
        V(
            "approval_link",
            "The secure approval link (the button carries it too)",
            "https://hrms.example/salary-approval/…",
        ),
        V("link_expires", "Until when the link works", "11 Dec 2026, 06:00 PM"),
        COMPANY,
    ),
)

_add(
    key="test_email",
    label="Test Email",
    module="other",
    description="The test message HR sends from the Configuration tab to check the Gmail connection.",
    subject="Test email from {{company_name}} HRMS",
    heading="Email Test",
    body=(
        "Hello,\n\n"
        "This is a test email from the {{company_name}} HRMS, sent from the Gmail Control page. "
        "If you can read this, the Gmail account in Settings is working.\n\n"
        "No action is needed."
    ),
    variables=(COMPANY,),
)


# ── lookups ────────────────────────────────────────────────────────────────────

TYPES: dict[str, EmailType] = {t.key: t for t in _TYPES}


def get(key: str) -> EmailType | None:
    return TYPES.get(key)


def label(key: str) -> str:
    t = TYPES.get(key)
    return t.label if t else key


def module_of(key: str) -> str:
    t = TYPES.get(key)
    return t.module if t else "other"


def types_in(module: str) -> tuple[str, ...]:
    return tuple(t.key for t in _TYPES if t.module == module)


def choices() -> tuple[tuple[str, str], ...]:
    return tuple((t.key, t.label) for t in _TYPES)


def categories() -> dict[str, tuple[str, ...]]:
    return {module: types_in(module) for module in MODULES if types_in(module)}


def variable_help(key: str) -> str:
    t = TYPES.get(key)
    if not t or not t.variables:
        return ""
    return ", ".join(f"{{{{{v.name}}}}} {v.help}" for v in t.variables)


def sample_params(key: str) -> dict[str, str]:
    t = TYPES.get(key)
    return {v.name: v.sample for v in t.variables} if t else {}
