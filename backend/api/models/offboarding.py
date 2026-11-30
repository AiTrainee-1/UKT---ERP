"""Staff Resignation & Offboarding Automation (Phase 3, owner 2026-11-28): a staff member's exit from the resignation to
the last document. The rules live in api/offboarding/; these are only the tables. The resignation itself is the existing
ResignationRequest (models/recruitment.py, with additive offboarding columns), so the mobile app, the Employee Web App,
the HOD screens and the Requests hub keep working unchanged. Built on the HR Automation engine (hr_automation.py: queue,
portal links, letters, activity), never a copy of it.

    ExitHandover          the employee's work handover (1-1 with the resignation) and the HOD's acknowledgement
    ExitClearanceTask     one department's no-dues / asset clearance, decided in the HRMS or on the department's secure
                          link (/exit-clearance/<token>)
    ExitInterview         the confidential exit feedback (1-1): ratings, reasons, suggestions
    FinalSettlement       the full & final settlement (1-1): status through the approval chain, statutory due dates,
                          totals, payment
    FinalSettlementItem   one earning or deduction of the settlement, with how it was worked out
    OffboardingTask       a follow-up after the separation (biometric removal, ID card, assets, PF / ESI exit, Form 16)
    OffboardingSettings   one row: notice policy, approval, clearance departments, reminders, settlement, letters
"""

from django.db import models

from .core import Employee
from .recruitment import ResignationRequest


def _default_clearance_departments():
    from ..offboarding.constants import default_clearance_departments

    return default_clearance_departments()


def _default_reminder_offsets():
    from ..offboarding.constants import DEFAULT_REMINDER_OFFSETS

    return dict(DEFAULT_REMINDER_OFFSETS)


def _default_settlement_chain():
    from ..offboarding.constants import default_settlement_chain

    return default_settlement_chain()


def _default_letters_on_submit():
    return ["resignation_acknowledgement"]


def _default_letters_on_accept():
    return ["resignation_acceptance"]


def _default_letters_on_separation():
    return ["relieving_letter", "experience_certificate", "service_certificate"]


class ExitHandover(models.Model):
    """items = [{item, handedTo, status: pending | handed_over | not_applicable}]. Editable in the exit portal until the
    HOD's acknowledgement (HR records it), then locked; HR may always record it on the employee's behalf."""

    resignation = models.OneToOneField(ResignationRequest, on_delete=models.CASCADE, related_name="handover")
    summary = models.TextField(blank=True, default="")
    items = models.JSONField(default=list, blank=True)
    handed_to = models.ForeignKey(Employee, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    submitted_at = models.DateTimeField(null=True, blank=True)
    submitted_by = models.TextField(blank=True, default="")
    submitted_via = models.TextField(blank=True, default="")  # portal | hr
    hod_acknowledged_by = models.TextField(blank=True, default="")
    hod_acknowledged_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "exit_handovers"


class ExitClearanceTask(models.Model):
    """One department's clearance of a leaving employee. Created when the notice period starts (from Settings'
    clearance departments); the department gets its own secure link (portal purpose exit_clearance, ref_type
    exit_clearance_task). A decided task (cleared / issue_found / not_applicable) stops its reminders."""

    resignation = models.ForeignKey(ResignationRequest, on_delete=models.CASCADE, related_name="clearance_tasks")
    dept_key = models.TextField()
    label = models.TextField()
    instructions = models.TextField(blank=True, default="")
    assignee_name = models.TextField(blank=True, default="")
    assignee_email = models.TextField(blank=True, default="")
    required = models.BooleanField(default=True)
    status = models.TextField(default="pending")  # pending | cleared | issue_found | not_applicable
    remarks = models.TextField(blank=True, default="")
    file = models.FileField(upload_to="exit_clearance/%Y/%m/", max_length=255, blank=True, default="")
    file_name = models.TextField(blank=True, default="")
    decided_by_name = models.TextField(blank=True, default="")
    decided_via = models.TextField(blank=True, default="")  # portal | hr
    decided_at = models.DateTimeField(null=True, blank=True)
    requested_at = models.DateTimeField(null=True, blank=True)  # the clearance request email went
    reminder_count = models.IntegerField(default=0)
    link_enc = models.TextField(blank=True, default="")  # the task's portal address, Fernet (the link stores a hash)
    custom = models.BooleanField(default=False)  # added by HR for this employee only
    sort = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "exit_clearance_tasks"
        ordering = ["sort", "id"]
        indexes = [models.Index(fields=["resignation", "status"], name="exit_clearance_res_status")]


class ExitInterview(models.Model):
    """Confidential: only HR with the approval right exit_feedback_view reads the answers; analytics are aggregate.
    ratings = {overall, environment, manager, salary, growth, balance, support: 1-5}."""

    resignation = models.OneToOneField(ResignationRequest, on_delete=models.CASCADE, related_name="exit_interview")
    ratings = models.JSONField(default=dict, blank=True)
    primary_reason = models.TextField(blank=True, default="")
    reasons = models.JSONField(default=list, blank=True)
    suggestions = models.TextField(blank=True, default="")
    would_rejoin = models.BooleanField(null=True, blank=True)
    would_recommend = models.BooleanField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    submitted_via = models.TextField(blank=True, default="")  # portal | hr
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "exit_interviews"


class FinalSettlement(models.Model):
    """The full & final settlement. status: draft -> hr_prepared -> (each enabled step of Settings' chain:
    accounts_verified, auditor_reviewed, management_approved) -> paid -> closed; a rejection at a step sends it back to
    draft. Totals count only confirmed items (a suggested advance / loan recovery waits for HR's confirmation)."""

    resignation = models.OneToOneField(ResignationRequest, on_delete=models.CASCADE, related_name="final_settlement")
    status = models.TextField(default="draft")
    lwd = models.DateField(null=True, blank=True)
    wages_due_date = models.DateField(null=True, blank=True)  # LWD + 2 working days (Code on Wages s.17(2))
    gratuity_eligible = models.BooleanField(default=False)
    gratuity_due_date = models.DateField(null=True, blank=True)  # payable date + 30 days, when eligible
    total_earnings = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    total_deductions = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    net_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    payment_mode = models.TextField(blank=True, default="")
    payment_ref = models.TextField(blank=True, default="")
    paid_at = models.DateField(null=True, blank=True)
    paid_recorded_by = models.TextField(blank=True, default="")
    history = models.JSONField(default=list, blank=True)  # [{stage, by, at, comment}]
    prepared_by = models.TextField(blank=True, default="")
    prepared_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    review_link_enc = models.TextField(blank=True, default="")  # the current external reviewer's link (Fernet)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "final_settlements"


class FinalSettlementItem(models.Model):
    settlement = models.ForeignKey(FinalSettlement, on_delete=models.CASCADE, related_name="items")
    kind = models.TextField()  # earning | deduction
    code = models.TextField()  # offboarding/constants.py ITEM_CODES
    label = models.TextField()
    amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    source = models.TextField(default="auto")  # auto (worked out by Prepare) | manual (HR's, or an auto item HR edited)
    basis = models.TextField(blank=True, default="")  # how it was worked out, in plain words
    editable = models.BooleanField(default=True)
    confirmed = models.BooleanField(default=True)  # False = a suggestion (advance / loan recovery) HR has not confirmed
    note = models.TextField(blank=True, default="")  # HR's note on an edit
    sort = models.IntegerField(default=0)

    class Meta:
        db_table = "final_settlement_items"
        ordering = ["sort", "id"]


class OffboardingTask(models.Model):
    resignation = models.ForeignKey(ResignationRequest, on_delete=models.CASCADE, related_name="offboarding_tasks")
    key = models.TextField()  # biometric_removal | id_card | asset_return | pf_esi_exit | form16 | reassign_hod | other
    label = models.TextField()
    status = models.TextField(default="open")  # open | done
    done_by = models.TextField(blank=True, default="")
    done_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "offboarding_tasks"
        ordering = ["id"]


class OffboardingSettings(models.Model):
    """One row (pk=1), company-wide: Recruitment -> Settings -> Offboarding."""

    enabled = models.BooleanField(default=True)
    staff_only = models.BooleanField(default=True)  # always true: production employees are out of scope
    default_notice_days = models.IntegerField(default=30)
    notice_by_designation = models.JSONField(default=list, blank=True)  # [{designationId, days}]
    notice_basis = models.TextField(default="calendar")  # calendar | working (Sundays and holidays out)
    require_md_approval = models.BooleanField(default=False)
    early_release_right = models.TextField(default="resignation")  # an approval kind (hr_access.APPROVAL_KINDS)
    waiver_right = models.TextField(default="resignation")
    clearance_departments = models.JSONField(default=_default_clearance_departments, blank=True)
    exit_interview_enabled = models.BooleanField(default=True)
    reminder_offsets = models.JSONField(default=_default_reminder_offsets, blank=True)  # days before the LWD
    approval_reminder_hours = models.IntegerField(default=24)
    settlement_chain = models.JSONField(default=_default_settlement_chain, blank=True)
    leave_encashment_enabled = models.BooleanField(default=False)
    comp_encashment_enabled = models.BooleanField(default=False)
    gratuity_min_years = models.IntegerField(default=5)
    gratuity_rounding = models.TextField(
        default="six_months"
    )  # six_months (a part year over 6 months counts) | completed
    wages_due_working_days = models.IntegerField(default=2)
    gratuity_due_days = models.IntegerField(default=30)
    exit_portal_days = models.IntegerField(default=90)
    separation_reminder = models.BooleanField(default=True)
    letters_on_submit = models.JSONField(default=_default_letters_on_submit, blank=True)
    letters_on_accept = models.JSONField(default=_default_letters_on_accept, blank=True)
    letters_on_separation = models.JSONField(default=_default_letters_on_separation, blank=True)
    updated_by = models.TextField(blank=True, default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "offboarding_settings"

    @classmethod
    def get(cls) -> "OffboardingSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj
