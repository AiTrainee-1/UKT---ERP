import logging

from django.db.models import Q
from django.http import HttpResponse
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .auth import require_hr, require_auth, get_token_employee_id
from .user_settings import settings_for
from .branch_scope import get_branch_scope, scope_to_branch
from .models import SalarySlip, PayrollSettings, LeaveBalance
from .production_cycles import normalize_cycle
from .view_common import paginate

MONTHS = ["","January","February","March","April","May","June",
          "July","August","September","October","November","December"]

logger = logging.getLogger(__name__)


def _balance_json(lb: LeaveBalance) -> dict:
    return {
        "leaveType": lb.leave_type.name,
        "leaveCode": lb.leave_type.code,
        "allocated": float(lb.allocated),
        "used": float(lb.used),
        "remaining": float(lb.remaining),
    }


def leave_balances_for(slips) -> dict[tuple[int, int], list[dict]]:
    """{(employee_id, year): that slip's `leaveBalances`} for many slips in ONE query, so a list of slips does not ask
    for the balances once per slip. Leave-type order within a key, as the single-slip lookup (on the
    (employee, leave type, year) unique index) returns them."""
    out: dict[tuple[int, int], list[dict]] = {(s.employee_id, s.year): [] for s in slips}
    if not out:
        return out
    rows = (
        LeaveBalance.objects.select_related("leave_type")
        .filter(employee_id__in={k[0] for k in out}, year__in={k[1] for k in out})
        .order_by("employee_id", "leave_type_id", "year")
    )
    for lb in rows:
        key = (lb.employee_id, lb.year)
        if key in out:
            out[key].append(_balance_json(lb))
    return out


def slip_json(s: SalarySlip, include_settings: bool = False, balances: dict | None = None) -> dict:
    """`balances`: leave_balances_for() of the whole list being serialized (None = look this slip's up)."""
    from .payroll_insights import emergency_loan_of

    emp = s.employee

    if balances is not None:
        balances = balances.get((s.employee_id, s.year), [])
    else:
        balances = [
            _balance_json(lb)
            for lb in LeaveBalance.objects.select_related("leave_type").filter(employee=emp, year=s.year)
        ]

    data = {
        "id": s.id,
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "departmentName": emp.department.name if emp.department_id else None,
        "designationTitle": emp.designation.title if emp.designation_id else None,
        "fatherName": emp.father_name or "",
        "motherName": emp.mother_name or "",
        "joinDate": emp.join_date or "",
        "pfNumber": emp.pf_number or "",
        "esiNumber": emp.esi_number or "",
        "bankAccount": emp.bank_account or "",
        "bankIfsc": emp.bank_ifsc or "",
        "bankName": emp.bank_name or "",
        "employmentType": emp.employment_type,
        "payrollRunId": s.payroll_run_id,
        "month": s.month,
        "year": s.year,
        "weekNumber": s.week_number,
        # Production pay cycle the slip was generated on (weekly | biweekly | monthly), null for staff / older slips.
        "payCycle": s.pay_cycle,
        # The dates a production slip covers (null for a monthly staff slip).
        "periodStart": s.period_start.isoformat() if s.period_start else None,
        "periodEnd": s.period_end.isoformat() if s.period_end else None,
        "slipNumber": s.slip_number,
        "basic": float(s.basic),
        "hra": float(s.hra),
        "allowances": float(s.allowances),
        "incentives": float(s.incentives),
        "bonuses": float(s.bonuses),
        "otAmount": float(s.ot_amount),
        "grossSalary": float(s.gross_salary),
        "pfDeduction": float(s.pf_deduction),
        "esiDeduction": float(s.esi_deduction),
        # TDS (employees on the TDS list only): the amount and the percentage it was taken at; 0 / null for everybody else
        "tdsDeduction": float(s.tds_deduction),
        "tdsPercent": float(s.tds_percent) if s.tds_percent is not None else None,
        "advanceDeduction": float(s.advance_deduction),
        # (2026-12-05) the Emergency Term Loan EMI(s): a deduction of its own (0 when none / production)
        "emergencyLoanDeduction": float(emergency_loan_of(s)),
        "otherDeductions": float(s.other_deductions),
        "totalDeductions": float(s.total_deductions),
        "netSalary": float(s.net_salary),
        "workingDays": s.working_days,
        "presentDays": float(s.present_days),
        "absentDays": float(s.absent_days),
        "paidLeaveDays": float(s.paid_leave_days),
        "unpaidLeaveDays": float(s.unpaid_leave_days),
        "lateDays": s.late_days,
        "completedSessions": s.completed_sessions,
        "leaveBalances": balances,
        "generatedAt": s.generated_at.isoformat() if s.generated_at else None,
        "emailedAt": s.emailed_at.isoformat() if s.emailed_at else None,
    }

    if include_settings:
        ps = PayrollSettings.get()
        data["slipCompanyName"]    = ps.slip_company_name
        data["slipCompanyAddress"] = ps.slip_company_address
        data["minWageRate"]        = float(ps.min_wage_rate)
        data["signatureImage"]     = ps.signature_image or ""

    return data


def _filtered_slip_qs(request: Request, params=None):
    """
    Shared queryset filter behind both the Salary Slip list endpoint and the
    bulk download/email endpoints -bulk operations always act on exactly the
    same filtered set the HR user sees on the Salary Slip page.

    `params` defaults to the GET query string (`request.query_params`); the
    bulk email endpoint is a POST and passes `request.data` instead, since
    filters travel in the JSON body there. Either way `request` itself is
    still the real DRF request, needed for branch scoping.
    """
    if params is None:
        params = request.query_params
    emp_id     = params.get("employeeId")
    month      = params.get("month")
    year       = params.get("year")
    week_num   = params.get("weekNumber")
    emp_type   = params.get("employmentType")
    pay_cycle  = params.get("payCycle")

    # Nothing built from these slips (the list, the PDFs, the email / WhatsApp sends) shows the employee's photo: the
    # base64 data URL (up to ~2 MB per employee) is never loaded with every slip.
    qs = (
        SalarySlip.objects
        .select_related("employee", "employee__department", "employee__designation")
        .defer("employee__photo_url")
        .order_by("-year", "-month", "employee__employee_code")
    )
    qs = scope_to_branch(qs, request, field="employee__branch_id")
    if emp_id:   qs = qs.filter(employee_id=emp_id)
    # The slip lists (the Payslip tabs, the bulk PDF / email / WhatsApp) cover active employees only (owner 2026-11-10);
    # one employee's own slips (employeeId) are all listed.
    else:        qs = qs.filter(employee__status="active")
    if month:    qs = qs.filter(month=int(month))
    if year:     qs = qs.filter(year=int(year))
    # Was `week_number__isnull=True/False` -that split predates period-based
    # production payroll. Weekly production slips do set week_number, but
    # period-based production slips (period_start/period_end, the current
    # production engine) leave week_number NULL too -identical to a plain
    # staff slip -so the old check silently misclassified every period-based
    # production slip as "staff" (and, since one production employee gets
    # several period slips a month, wildly inflated the Staff tab's employee/
    # slip counts). employee__employment_type is the one unambiguous source
    # of truth for this split, already used everywhere else in the app.
    if emp_type == "staff":
        qs = qs.filter(employee__employment_type="staff")
    elif emp_type == "production":
        qs = qs.filter(employee__employment_type="production")
        # Excludes stale legacy week_number-based slips left over from before
        # production payroll moved to period-based generation -those rows
        # never got cleaned up, so without this filter an employee shows up
        # multiple times under the same month/year label: once for each
        # current pay period that label happens to cover, PLUS once more for
        # the old leftover weekly slip, which reads as duplication/corruption
        # even though nothing is actually wrong with the underlying data.
        # Matches the exact same scoping production_payroll_views.py already
        # applies to the Payroll list (`salary_mode="shift", period_start__
        # isnull=False`) -this just applies the equivalent rule to SalarySlip.
        if not week_num:
            qs = qs.filter(period_start__isnull=False)
    if week_num: qs = qs.filter(week_number=int(week_num))
    if pay_cycle:
        # One production pay cycle (Weekly / BiWeekly / Monthly): the slips of the workers that page PAYS. Since 2026-12-04
        # every slip is a weekly one (production_consolidation.py) stamped with the worker's pay category
        # (breakdown_details.payCategory): a BiWeekly / Monthly page lists the weekly slips stamped with it. A slip from
        # before the stamp: the cycle it was generated on, or (before the cycles) its employee's cycle now.
        cycle = normalize_cycle(pay_cycle)
        unstamped = Q(breakdown_details__payCategory__isnull=True) | Q(breakdown_details__payCategory=None)
        qs = qs.filter(
            Q(breakdown_details__payCategory=cycle)
            | (unstamped & (Q(pay_cycle=cycle) | Q(pay_cycle__isnull=True, employee__production_pay_cycle=cycle)))
        ) if cycle else qs.none()
    return qs


@api_view(["GET"])
@require_hr
def salary_slips(request: Request) -> Response:
    qs = _filtered_slip_qs(request)

    ps = settings_for(request)
    settings_data = {
        "slipCompanyName":    ps.slip_company_name,
        "slipCompanyAddress": ps.slip_company_address,
        "minWageRate":        float(ps.min_wage_rate),
        "signatureImage":     ps.signature_image or "",
    }

    slips = list(qs)
    balances = leave_balances_for(slips)
    result = []
    for s in slips:
        d = slip_json(s, include_settings=False, balances=balances)
        d.update(settings_data)
        result.append(d)

    return Response(result)


@api_view(["GET"])
@require_auth
def salary_slip_detail(request: Request, pk: int) -> Response:
    try:
        s = (
            SalarySlip.objects
            .select_related("employee", "employee__department", "employee__designation")
            .get(pk=pk)
        )
    except SalarySlip.DoesNotExist:
        return Response({"error": "Not found"}, status=404)
    # Employees can only view their own salary slips
    token_emp_id = get_token_employee_id(request)
    if token_emp_id and s.employee_id != token_emp_id:
        return Response({"error": "Access denied"}, status=403)
    branch_id = get_branch_scope(request)
    if branch_id is not None and s.employee.branch_id != branch_id:
        return Response({"error": "Access denied"}, status=403)
    return Response(slip_json(s, include_settings=True))


def _send_slip_email(
    s: SalarySlip, ps: PayrollSettings, to_email: str | None = None, sent_by_id: int | None = None
):
    """
    Send one salary slip's email through the central email service (email_service), which also logs it
    for the Gmail Control page. Returns the EmailMessageLog row: `status == "sent"` on success, otherwise
    `error_message` says why and `http_status` is what an endpoint should answer with. Shared by the
    single-employee and bulk email endpoints so they never diverge in behavior.
    """
    from django.utils import timezone

    from . import email_service
    from .company_documents_views import build_salary_slip_pdf

    emp = s.employee
    emp_name = f"{emp.first_name} {emp.last_name}".strip()
    log = email_service.send_email(
        "salary_slip",
        to_email=to_email or emp.email,
        params={
            "employee_name": emp_name,
            "month_year": f"{MONTHS[s.month]} {s.year}",
            "net_salary": f"₹{float(s.net_salary):,.2f}",
        },
        ps=ps,
        recipient_name=emp_name,
        employee=emp,
        attachments=lambda: [(f"salary_slip_{s.slip_number}.pdf", build_salary_slip_pdf(s), "application/pdf")],
        ref_id=s.id,
        sent_by_id=sent_by_id,
    )
    if log.status == email_service.EMAIL_SENT:
        s.emailed_at = timezone.now()
        s.save(update_fields=["emailed_at"])
    return log


@api_view(["POST"])
@require_hr
def email_salary_slip(request: Request, pk: int) -> Response:
    """Send a salary slip via email using stored SMTP settings."""
    try:
        s = (
            SalarySlip.objects
            .select_related("employee", "employee__department", "employee__designation")
            .get(pk=pk)
        )
    except SalarySlip.DoesNotExist:
        return Response({"error": "Slip not found"}, status=404)

    ps = settings_for(request)
    if not ps.smtp_host or not ps.smtp_username or not ps.smtp_password:
        logger.warning("Salary slip %s email refused: SMTP settings not configured", pk)
        return Response({"error": "SMTP settings not configured. Please save SMTP settings first."}, status=400)

    log = _send_slip_email(s, ps, request.data.get("toEmail"), sent_by_id=request.jwt_user.get("hrUserId"))
    if log.status != "sent":
        logger.warning("Salary slip %s email failed: %s", pk, log.error_message)
        return Response({"error": log.error_message}, status=log.http_status)
    return Response({"ok": True, "sentTo": log.recipient_email})


def _send_slip_whatsapp(request: Request, s: SalarySlip, sent_by_id: int | None = None):
    """The single-send endpoint's WhatsApp send -mirrors _send_slip_email's
    role. Always returns a WhatsAppMessageLog row (see
    whatsapp_service.send_document): the PDF travels in the header of the
    approved Meta template hrms_salary_slip (uploaded to Meta when its turn
    in the queue comes)."""
    from . import whatsapp_service
    from .company_documents_views import build_salary_slip_pdf

    emp = s.employee
    pdf_bytes = build_salary_slip_pdf(s)
    emp_name = f"{emp.first_name} {emp.last_name}".strip()
    return whatsapp_service.send_document(
        request, emp, "salary_slip", pdf_bytes, f"salary_slip_{s.slip_number}.pdf",
        body_params={"employee_name": emp_name, "month_year": f"{MONTHS[s.month]} {s.year}"},
        document_ref_id=s.id, sent_by_id=sent_by_id,
    )


@api_view(["POST"])
@require_hr
def whatsapp_salary_slip(request: Request, pk: int) -> Response:
    """Send a salary slip via WhatsApp: the approved Meta template hrms_salary_slip with the PDF in its header."""
    from . import whatsapp_service

    if not whatsapp_service.is_configured():
        logger.warning("Salary slip %s WhatsApp refused: %s", pk, whatsapp_service.sending_block_reason())
        return Response({"error": "WhatsApp is not configured on this server (missing credentials in .env)."}, status=400)

    try:
        s = (
            SalarySlip.objects
            .select_related("employee", "employee__department", "employee__designation")
            .get(pk=pk)
        )
    except SalarySlip.DoesNotExist:
        return Response({"error": "Slip not found"}, status=404)

    log = _send_slip_whatsapp(request, s, sent_by_id=request.jwt_user.get("hrUserId"))
    if not whatsapp_service.accepted(log):
        logger.warning("Salary slip %s WhatsApp failed: %s", pk, log.error_message)
        return Response({"error": log.error_message}, status=400)
    return Response({"ok": True, "sentTo": log.phone_number, "status": log.status, "queued": log.status == "queued"})


def whatsapp_slip_pdf(slip_id: int) -> bytes:
    """The salary slip PDF of a queued bulk WhatsApp message, built when the WhatsApp dispatcher's turn for it comes
    (whatsapp_service.DOCUMENT_BUILDERS), so queueing a few hundred slips never builds a few hundred PDFs in one request."""
    from .company_documents_views import build_salary_slip_pdf

    s = (
        SalarySlip.objects
        .select_related("employee", "employee__department", "employee__designation")
        .defer("employee__photo_url")
        .get(pk=slip_id)
    )
    return build_salary_slip_pdf(s)


@api_view(["POST"])
@require_hr
def salary_slip_bulk_whatsapp(request: Request) -> Response:
    """
    POST /api/salary-slips/bulk-whatsapp
    Body: { month, year, employmentType?, weekNumber? } -same filters as the
    list endpoint and salary_slip_bulk_email. QUEUES every matching slip for
    WhatsApp to its employee's phone number and answers at once: the paced
    dispatcher (whatsapp_dispatcher.py) sends them one at a time, behind the
    time-critical messages, and builds each PDF when its turn comes. Whatever
    is not sent by the end of today expires and is never sent later (owner
    rule, 2026-11-06); `message` says how much can go today. The progress
    endpoint reads the batch's rows.
    """
    from . import whatsapp_bulk_progress as progress
    from . import whatsapp_service

    slips = list(_filtered_slip_qs(request, params=request.data))
    if not slips:
        return Response({"error": "No salary slips match the selected filters"}, status=404)

    # Fail fast, rather than writing one failed row per slip (up to several hundred) for the same reason.
    if not whatsapp_service.is_configured():
        return Response({"error": "WhatsApp is not configured on this server (missing credentials in .env)."}, status=400)
    if not whatsapp_service.engine_enabled():
        return Response(
            {"error": "WhatsApp sending is switched off (master switch) on the WhatsApp Control page."}, status=400
        )
    # ... or the type is switched off, or its Meta template (hrms_salary_slip) is not approved yet
    problem = whatsapp_service.switch_off_reason("salary_slip") or whatsapp_service.template_problem("salary_slip")
    if problem:
        return Response({"error": problem}, status=400)

    sent_by_id = request.jwt_user.get("hrUserId")
    batch_id = progress.new_batch("salary_slip")
    for s in slips:
        emp = s.employee
        whatsapp_service.queue_document(
            request, emp, "salary_slip",
            {
                "employee_name": f"{emp.first_name} {emp.last_name}".strip(),
                "month_year": f"{MONTHS[s.month]} {s.year}",
            },
            build="salary_slip", build_args={"slip_id": s.id},
            filename=f"salary_slip_{s.slip_number}.pdf",
            document_ref_id=s.id, sent_by_id=sent_by_id, batch_id=batch_id,
        )
    snap = progress.snapshot(batch_id)
    return Response({
        "ok": True,
        "batchId": batch_id,
        "total": snap["total"],
        "queued": snap["queued"],
        # Already through (under tests a queued row is delivered at once; on a server nothing has gone yet).
        "sent": snap["succeeded"],
        "failed": snap["failed"],
        "failures": snap["failures"],
        "message": progress.queued_message(snap["queued"]),
    })


@api_view(["GET"])
@require_hr
def salary_slip_bulk_whatsapp_progress(request: Request) -> Response:
    from . import whatsapp_bulk_progress as progress
    return Response(progress.snapshot(request.query_params.get("batchId") or None))


@api_view(["GET"])
@require_hr
def salary_slip_bulk_pdf(request: Request) -> Response:
    """
    GET /api/salary-slips/bulk-pdf?month=&year=&employmentType=&weekNumber=
    Combines every matching salary slip into ONE PDF, 2 slips per A4 page,
    for printing and physical distribution. Same filters as the list
    endpoint, so it always matches what's currently shown on the page.
    """
    from . import salary_slip_bulk_progress as progress
    from .salary_slip_bulk_pdf import build_bulk_salary_slip_pdf

    slips = list(_filtered_slip_qs(request))
    if not slips:
        return Response({"error": "No salary slips match the selected filters"}, status=404)

    progress.start(len(slips), "pdf")
    pdf_bytes = build_bulk_salary_slip_pdf(slips, on_progress=progress.step)
    progress.finish()

    month = request.query_params.get("month") or ""
    year = request.query_params.get("year") or ""
    filename = f"Salary-Slips-{month}-{year}.pdf" if month and year else "Salary-Slips.pdf"
    response = HttpResponse(pdf_bytes, content_type="application/pdf")
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


@api_view(["POST"])
@require_hr
def salary_slip_bulk_email(request: Request) -> Response:
    """
    POST /api/salary-slips/bulk-email
    Body: { month, year, employmentType?, weekNumber? } -same filters as the
    list endpoint. Emails every matching slip to its employee's address.
    """
    from . import salary_slip_bulk_progress as progress

    slips = list(_filtered_slip_qs(request, params=request.data))
    if not slips:
        return Response({"error": "No salary slips match the selected filters"}, status=404)

    ps = settings_for(request)
    if not ps.smtp_host or not ps.smtp_username or not ps.smtp_password:
        return Response({"error": "SMTP settings not configured. Please save SMTP settings first."}, status=400)

    progress.start(len(slips), "email")
    sent_by_id = request.jwt_user.get("hrUserId")
    sent, failed, failures = 0, 0, []
    for s in slips:
        emp_name = f"{s.employee.first_name} {s.employee.last_name}".strip()
        log = _send_slip_email(s, ps, sent_by_id=sent_by_id)
        ok = log.status == "sent"
        if ok:
            sent += 1
        else:
            failed += 1
            failures.append(
                {"employeeName": emp_name, "employeeCode": s.employee.employee_code, "error": log.error_message}
            )
        progress.step(emp_name, ok)
    progress.finish()

    return Response({"ok": True, "sent": sent, "failed": failed, "failures": failures})


@api_view(["GET"])
@require_hr
def salary_slip_bulk_progress_view(request: Request) -> Response:
    from . import salary_slip_bulk_progress as progress
    return Response(progress.snapshot())


@api_view(["GET"])
@require_auth
def employee_salary_slips(request: Request) -> Response:
    """Allow employees to view their own salary slips via mobile app."""
    emp_id = request.jwt_user.get("employeeId")
    if not emp_id:
        return Response({"error": "Employee access required"}, status=403)
    qs = (
        SalarySlip.objects
        .select_related("employee", "employee__department", "employee__designation")
        .defer("employee__photo_url")
        .filter(employee_id=emp_id)
        .order_by("-year", "-month")
    )
    from .employee_transparency import slips_casual_leave_short

    balances: dict = {}
    # additive (2026-11-28): each row's Casual Leave in short ({applicable, used, daysUsed, paidDays, amountPaid,
    # fromStoredSlip}; the full block is on /my/salary-slips/<id>/breakdown), one query for the whole page
    casual: dict = {}

    def prepare(rows):
        balances.update(leave_balances_for(rows))
        casual.update(slips_casual_leave_short(rows))

    return paginate(
        request,
        qs,
        lambda s: {**slip_json(s, balances=balances), "casualLeave": casual.get(s.id)},
        prepare=prepare,
    )
