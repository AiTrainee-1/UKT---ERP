"""Loan & Advance -> Emergency Term Loan (owner 2026-12-05): a loan HR alone records for an employee in an emergency, kept
apart from the Salary Advance and the Term Loan (their own tables, rules, approval right and payroll line), so neither of
those, their employee apps nor their Automation workflow ever sees one.

  EmergencyLoan            one loan: the amount (no limit), the EMI tenure (1-12 months, HR's choice), the monthly EMI
                           (amount / tenure), the issue date, the first deduction month, what is repaid and outstanding,
                           where HR forwarded it (MD / Auditor / Accounts) and its decision.
  EmergencyLoanRepayment   its EMI schedule and its repayment history: one row per month deducted by payroll (the staff
                           payroll's "Emergency Term Loan" deduction), or a payment HR recorded (cash / GPay / bank).
  EmergencyLoanEvent       what happened to it, never edited: created, edited, forwarded, approved, rejected, reopened, a
                           payment, completed.
  EmergencyLoanSettings    its own rules (Settings -> Loan & Advance -> Emergency Term Loan); one row, defaults without it.

The service and the HR API are api/emergency_loan/.
"""

from django.db import models

from .core import Employee


class EmergencyLoan(models.Model):
    # the same words as the Salary Advance / Term Loan so the HR page reads them alike: pending = waiting for HR's
    # approval, approved = active (EMIs deducted), rejected, closed = completed (fully repaid)
    STATUS_PENDING = "pending"
    STATUS_APPROVED = "approved"
    STATUS_REJECTED = "rejected"
    STATUS_CLOSED = "closed"
    STATUS_CHOICES = [
        (STATUS_PENDING, "Pending"),
        (STATUS_APPROVED, "Active"),
        (STATUS_REJECTED, "Rejected"),
        (STATUS_CLOSED, "Completed"),
    ]

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="emergency_loans")
    # "ETL/2026/0001": numbered per year of creation, shown on the page, the report and the payslip line
    loan_number = models.TextField(unique=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    tenure_months = models.IntegerField()
    emi_amount = models.DecimalField(max_digits=12, decimal_places=2)
    issued_on = models.DateField()
    repayment_start_month = models.IntegerField()
    repayment_start_year = models.IntegerField()
    purpose = models.TextField(blank=True, default="", db_default="")
    notes = models.TextField(blank=True, default="", db_default="")
    status = models.TextField(choices=STATUS_CHOICES, default=STATUS_PENDING, db_default=STATUS_PENDING)
    total_repaid = models.DecimalField(max_digits=12, decimal_places=2, default=0, db_default=0)
    outstanding = models.DecimalField(max_digits=12, decimal_places=2, default=0, db_default=0)
    # {"md": {"at", "by", "note"}, "auditor": {...}, "accounts": {...}}: the Normal Method's manual forwarding, which HR
    # marks when it hands the record (report / bank file) to the MD, the Auditor and Accounts
    forwarding = models.JSONField(default=dict, db_default={}, blank=True)
    created_by = models.TextField(blank=True, default="", db_default="")
    approved_by = models.TextField(blank=True, default="", db_default="")
    approved_at = models.DateTimeField(null=True, blank=True)
    decided_at = models.DateTimeField(null=True, blank=True)
    decision_remark = models.TextField(blank=True, default="", db_default="")
    closed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "emergency_loans"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["employee", "status"], name="emergency_loan_emp_status")]


class EmergencyLoanRepayment(models.Model):
    METHOD_PAYROLL = "payroll"
    METHOD_CASH = "cash"
    METHOD_GPAY = "gpay"
    METHOD_BANK = "bank"
    METHODS = [
        (METHOD_PAYROLL, "Payroll Deduction"),
        (METHOD_CASH, "Hand Cash"),
        (METHOD_GPAY, "GPay"),
        (METHOD_BANK, "Bank Transfer"),
    ]

    loan = models.ForeignKey(EmergencyLoan, on_delete=models.CASCADE, related_name="repayments")
    instalment = models.IntegerField(
        null=True, blank=True
    )  # the EMI's number (1..tenure); null on a payment HR recorded
    month = models.IntegerField()
    year = models.IntegerField()
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    payment_method = models.TextField(choices=METHODS, default=METHOD_PAYROLL, db_default=METHOD_PAYROLL)
    is_processed = models.BooleanField(default=False, db_default=False)
    processed_at = models.DateTimeField(null=True, blank=True)
    paid_on = models.DateField(null=True, blank=True)  # a payment HR recorded: the day it was received
    notes = models.TextField(blank=True, default="", db_default="")
    created_by = models.TextField(blank=True, default="", db_default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "emergency_loan_repayments"
        ordering = ["year", "month", "id"]
        indexes = [models.Index(fields=["month", "year"], name="emergency_repay_month")]


class EmergencyLoanEvent(models.Model):
    ACTION_CREATED = "created"
    ACTION_EDITED = "edited"
    ACTION_FORWARDED = "forwarded"
    ACTION_UNFORWARDED = "unforwarded"
    ACTION_APPROVED = "approved"
    ACTION_REJECTED = "rejected"
    ACTION_REOPENED = "reopened"
    ACTION_PAYMENT = "payment"
    ACTION_COMPLETED = "completed"

    loan = models.ForeignKey(EmergencyLoan, on_delete=models.CASCADE, related_name="events")
    action = models.TextField()
    remark = models.TextField(blank=True, default="", db_default="")
    data = models.JSONField(default=dict, db_default={}, blank=True)
    actor_name = models.TextField(blank=True, default="", db_default="")
    at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "emergency_loan_events"
        ordering = ["-at", "-id"]


class EmergencyLoanSettings(models.Model):
    """The Emergency Term Loan rules (one row; api/emergency_loan/rules.py has the defaults and the checks)."""

    max_tenure_months = models.IntegerField(default=12, db_default=12)
    min_amount = models.IntegerField(default=0, db_default=0)  # 0 = no minimum; there is never a maximum
    # the first EMI's month: "next" = the month after the issue date, "same" = the issue date's own month
    first_deduction = models.TextField(default="next", db_default="next")
    # the EMI: "rupee" = amount / tenure rounded UP to whole rupees (the last EMI smaller), "paise" = to the paisa
    emi_rounding = models.TextField(default="rupee", db_default="rupee")
    one_open = models.BooleanField(default=True, db_default=True)  # one waiting / active Emergency Term Loan at a time
    min_service_months = models.IntegerField(default=0, db_default=0)
    updated_by = models.TextField(blank=True, default="", db_default="")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "emergency_loan_settings"
