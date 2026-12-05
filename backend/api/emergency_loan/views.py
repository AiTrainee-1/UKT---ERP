"""HTTP side of the Emergency Term Loan (owner 2026-12-05; rules in service.py / rules.py).

HRMS only: module `settlement.emergency` (Loan & Advance -> Emergency Term Loan; it follows `settlement` until a role sets
it): GET = view, the rest = edit. Approve / reject / reopen are the approval right "Emergency term loans"
(hr_access.APPROVAL_KINDS advance_emergency). A branch-scoped login sees and acts on its branch's employees only. There is
no employee endpoint: employees never apply for one (not in the mobile app, not in the Employee Web App).

    GET    /api/emergency-loans                      {items, rules}: every loan (?status=, ?employeeId=)
    POST   /api/emergency-loans                      {employeeId, amount, tenureMonths, issuedOn, repaymentStartMonth?,
                                                      repaymentStartYear?, purpose?, notes?}            -> pending
    GET    /api/emergency-loans/eligibility?employeeId=   the New loan dialog's employee card and checks
    GET    /api/emergency-loans/<id>                 the loan with its EMI schedule / repayments and its history
    PUT    /api/emergency-loans/<id>                 edit a pending loan (same fields)
    DELETE /api/emergency-loans/<id>                 a pending loan only
    POST   /api/emergency-loans/<id>/approve         {repaymentStartMonth?, repaymentStartYear?, remark?} -> EMIs scheduled
    POST   /api/emergency-loans/<id>/reject          {remark}  (required)
    POST   /api/emergency-loans/<id>/reopen          {remark?} an approved loan nothing is repaid on yet, or a rejected one
    POST   /api/emergency-loans/<id>/forward         {to: md|auditor|accounts, note?, undo?}  the Normal Method's marks
    POST   /api/emergency-loans/forward-bulk         {ids, to, note?}
    POST   /api/emergency-loans/<id>/payments        {amount, paymentMethod: cash|gpay|bank, paidOn, notes?}

Settings -> Loan & Advance -> Emergency Term Loan (module `settings.settlement`):
    GET/PUT /api/emergency-loans/settings            the rules (rules.py)
"""

from __future__ import annotations

from decimal import Decimal

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from .. import hr_access
from ..audit_utils import log_action
from ..auth import get_hr_display_name, require_hr
from ..branch_scope import get_branch_scope
from ..clock import ist_today
from ..models import Employee, EmergencyLoan, EmergencyLoanSettings
from . import rules as rules_mod
from . import service
from .service import LoanError

APPROVAL_KIND = "advance_emergency"
AUDIT_MODULE = "settlement"
STATUS_LABEL = dict(EmergencyLoan.STATUS_CHOICES)


def _refusal(exc: LoanError) -> Response:
    return Response(exc.body(), status=exc.status)


def _iso(dt):
    return dt.isoformat() if dt else None


def _money(value) -> float:
    return float(Decimal(value or 0))


def _ym(month: int, year: int) -> str:
    return f"{year:04d}-{month:02d}"


def repayment_json(r) -> dict:
    return {
        "id": r.id,
        "instalment": r.instalment,
        "month": r.month,
        "year": r.year,
        "amount": _money(r.amount),
        "paymentMethod": r.payment_method,
        "paymentLabel": dict(r.METHODS).get(r.payment_method, r.payment_method),
        "isProcessed": r.is_processed,
        "processedAt": _iso(r.processed_at),
        "paidOn": r.paid_on.isoformat() if r.paid_on else None,
        "notes": r.notes or "",
        "by": r.created_by or "",
    }


def event_json(e) -> dict:
    return {
        "id": e.id,
        "action": e.action,
        "remark": e.remark or "",
        "data": e.data or {},
        "by": e.actor_name or "",
        "at": _iso(e.at),
    }


def loan_json(loan: EmergencyLoan, *, detail: bool = False, month: int | None = None, year: int | None = None) -> dict:
    emp = loan.employee
    rows = list(loan.repayments.all())
    fig = service.figures(loan, rows)
    emis = sorted(fig.scheduled, key=lambda r: (r.year, r.month, r.id))
    today = ist_today()
    m, y = (month, year) if month and year else (today.month, today.year)
    in_month = [r for r in rows if r.month == m and r.year == y]
    marks = loan.forwarding or {}
    data = {
        "id": loan.id,
        "loanNumber": loan.loan_number,
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}".strip(),
        "employeeDepartment": emp.department.name if emp.department_id else None,
        "employeeDesignation": emp.designation.title if emp.designation_id else None,
        "employeeBranchId": emp.branch_id,
        "employeeBranch": emp.branch.name if emp.branch_id else None,
        "employeeType": emp.employment_type,
        "employeeStatus": emp.status,
        "monthlySalary": _money(emp.salary_amount) if emp.salary_amount is not None else None,
        "amount": _money(loan.amount),
        "tenureMonths": loan.tenure_months,
        "emiAmount": _money(loan.emi_amount),
        "issuedOn": loan.issued_on.isoformat() if loan.issued_on else None,
        "repaymentStartMonth": loan.repayment_start_month,
        "repaymentStartYear": loan.repayment_start_year,
        "firstEmi": _ym(emis[0].month, emis[0].year)
        if emis
        else _ym(loan.repayment_start_month, loan.repayment_start_year),
        "lastEmi": _ym(emis[-1].month, emis[-1].year)
        if emis
        else _ym(*service._add_months(loan.repayment_start_month, loan.repayment_start_year, loan.tenure_months - 1)),
        "purpose": loan.purpose or "",
        "notes": loan.notes or "",
        "status": loan.status,
        "statusLabel": STATUS_LABEL.get(loan.status, loan.status),
        "totalRepaid": _money(loan.total_repaid),
        "outstanding": _money(loan.outstanding),
        "scheduledEmis": len(emis),
        "repaidEmis": fig.repaid_emis,
        "remainingEmis": fig.remaining_emis,
        "nextDue": (
            {"month": fig.next_due.month, "year": fig.next_due.year, "amount": _money(fig.next_due.amount)}
            if fig.next_due
            else None
        ),
        # the month asked about (?month=&year=, else this month): what the staff payroll does with this loan in it
        "monthDeduction": {
            "month": m,
            "year": y,
            "status": service.deduction_status(loan, m, y, rows),
            "amount": _money(sum((Decimal(r.amount) for r in in_month if r.instalment is not None), Decimal("0"))),
        },
        "scheduleMonths": sorted({_ym(r.month, r.year) for r in rows}),
        "forwarding": {k: marks.get(k) for k in service.FORWARD_TARGETS},
        "createdBy": loan.created_by or "",
        "createdAt": _iso(loan.created_at),
        "approvedBy": loan.approved_by or "",
        "approvedAt": _iso(loan.approved_at),
        "decidedAt": _iso(loan.decided_at),
        "decisionRemark": loan.decision_remark or "",
        "closedAt": _iso(loan.closed_at),
        "updatedAt": _iso(loan.updated_at),
        # the page's Export Bank File (Accounts pays the loan out): the same fields as the payroll / Loan & Advance rows
        "bankAccount": emp.bank_account or "",
        "bankIfsc": emp.bank_ifsc or "",
        "bankName": emp.bank_name or "",
    }
    if detail:
        data["repayments"] = [repayment_json(r) for r in sorted(rows, key=lambda r: (r.year, r.month, r.id))]
        data["history"] = [event_json(e) for e in loan.events.all()]
    return data


def _loans():
    return EmergencyLoan.objects.select_related(
        "employee", "employee__department", "employee__designation", "employee__branch"
    ).prefetch_related("repayments")


def _scoped(qs, request: Request):
    branch = get_branch_scope(request)
    return qs if branch is None else qs.filter(employee__branch_id=branch)


def _loan(request: Request, pk: int) -> EmergencyLoan | None:
    loan = _loans().filter(pk=pk).first()
    if loan is None or hr_access.out_of_branch(request, loan.employee.branch_id):
        return None
    return loan


def _not_found() -> Response:
    return Response({"error": "Emergency Term Loan not found", "code": "not_found"}, status=404)


def _body(request: Request) -> dict:
    return request.data if hasattr(request.data, "get") else {}


def _who(loan: EmergencyLoan) -> str:
    emp = loan.employee
    return f"{emp.first_name} {emp.last_name} ({emp.employee_code})".strip()


def _month_params(request: Request) -> tuple[int | None, int | None]:
    try:
        month = int(request.query_params.get("month") or 0) or None
        year = int(request.query_params.get("year") or 0) or None
    except ValueError:
        return None, None
    if month is not None and not 1 <= month <= 12:
        return None, None
    if year is not None and not 2000 <= year <= 2100:
        return None, None
    return month, year


# ─────────────────────────── list / create ───────────────────────────


@api_view(["GET", "POST"])
@require_hr
def loans_view(request: Request) -> Response:
    if request.method == "GET":
        qs = _scoped(_loans(), request)
        status = request.query_params.get("status")
        if status in STATUS_LABEL:
            qs = qs.filter(status=status)
        elif status == "approved_all":  # active + completed
            qs = qs.filter(status__in=(EmergencyLoan.STATUS_APPROVED, EmergencyLoan.STATUS_CLOSED))
        emp_id = request.query_params.get("employeeId")
        if emp_id and emp_id.isdigit():
            qs = qs.filter(employee_id=int(emp_id))
        month, year = _month_params(request)
        rows = list(qs.order_by("-created_at", "-id")[:2000])
        return Response(
            {"items": [loan_json(x, month=month, year=year) for x in rows], "rules": rules_mod.rules().to_json()}
        )

    if refused := hr_access.decision_only_refusal(request):
        return refused
    data = _body(request)
    try:
        emp = Employee.objects.select_related("branch").get(pk=int(data.get("employeeId") or 0))
    except (Employee.DoesNotExist, TypeError, ValueError):
        return Response({"error": "Choose the employee.", "code": "employee", "field": "employeeId"}, status=400)
    if hr_access.out_of_branch(request, emp.branch_id):
        return Response({"error": "Choose the employee.", "code": "employee", "field": "employeeId"}, status=400)
    try:
        loan = service.create(emp, data, get_hr_display_name(request))
    except LoanError as exc:
        return _refusal(exc)
    log_action(
        request,
        "create",
        AUDIT_MODULE,
        record_id=loan.pk,
        description=f"Emergency Term Loan {loan.loan_number} of {service.inr(loan.amount)} over "
        f"{loan.tenure_months} months recorded for {_who(loan)}",
    )
    return Response(loan_json(_loans().get(pk=loan.pk), detail=True), status=201)


@api_view(["GET"])
@require_hr
def eligibility_view(request: Request) -> Response:
    """What the New Emergency Term Loan dialog shows for one employee: who they are, the checks the rules make (staff,
    active, service, an open loan) and their earlier Emergency Term Loans. HR sees the checks before saving; the save
    makes them again."""
    try:
        emp = Employee.objects.select_related("department", "designation", "branch").get(
            pk=int(request.query_params.get("employeeId") or 0)
        )
    except (Employee.DoesNotExist, TypeError, ValueError):
        return Response({"error": "Employee not found", "code": "not_found"}, status=404)
    if hr_access.out_of_branch(request, emp.branch_id):
        return Response({"error": "Employee not found", "code": "not_found"}, status=404)
    r = rules_mod.rules()
    today = ist_today()
    problems = []
    if emp.employment_type != Employee.EMPLOYMENT_TYPE_STAFF:
        problems.append(
            {
                "code": "not_staff",
                "message": "Production workers are paid per shift: an Emergency Term Loan is for staff.",
            }
        )
    if (emp.status or "active") != "active":
        problems.append({"code": "inactive", "message": "This employee is not active."})
    months = service.service_months(emp, today)
    if r.min_service_months and (months is None or months < r.min_service_months):
        problems.append(
            {
                "code": "service",
                "message": f"Needs {r.min_service_months} completed months of service; "
                + ("no join date is recorded." if months is None else f"{months} so far."),
            }
        )
    previous = list(_loans().filter(employee=emp).order_by("-created_at", "-id")[:20])
    open_loan = next((x for x in previous if x.status in service.OPEN), None)
    if r.one_open and open_loan is not None:
        problems.append(
            {
                "code": "open_loan",
                "message": f"Already has Emergency Term Loan {open_loan.loan_number} "
                + ("waiting for approval." if open_loan.status == EmergencyLoan.STATUS_PENDING else "being repaid."),
            }
        )
    start_month, start_year = service.default_start(today, r)
    return Response(
        {
            "employee": {
                "id": emp.id,
                "code": emp.employee_code,
                "name": f"{emp.first_name} {emp.last_name}".strip(),
                "department": emp.department.name if emp.department_id else None,
                "designation": emp.designation.title if emp.designation_id else None,
                "branch": emp.branch.name if emp.branch_id else None,
                "type": emp.employment_type,
                "status": emp.status,
                "joinDate": str(emp.join_date) if emp.join_date else None,
                "serviceMonths": months,
                "monthlySalary": _money(emp.salary_amount) if emp.salary_amount is not None else None,
                "bankAccount": emp.bank_account or "",
                "bankIfsc": emp.bank_ifsc or "",
            },
            "eligible": not problems,
            "problems": problems,
            "defaultStart": {"month": start_month, "year": start_year},
            "loans": [loan_json(x) for x in previous],
            "rules": r.to_json(),
        }
    )


# ─────────────────────────── one loan ───────────────────────────


@api_view(["GET", "PUT", "DELETE"])
@require_hr
def loan_view(request: Request, pk: int) -> Response:
    loan = _loan(request, pk)
    if loan is None:
        return _not_found()
    if request.method == "GET":
        month, year = _month_params(request)
        return Response(loan_json(loan, detail=True, month=month, year=year))
    if refused := hr_access.decision_only_refusal(request):
        return refused
    if request.method == "DELETE":
        try:
            service.delete(loan)
        except LoanError as exc:
            return _refusal(exc)
        log_action(
            request,
            "delete",
            AUDIT_MODULE,
            record_id=pk,
            description=f"Emergency Term Loan {loan.loan_number} of {_who(loan)} deleted (it was waiting for approval)",
        )
        return Response(status=204)
    try:
        service.update(loan, _body(request), get_hr_display_name(request))
    except LoanError as exc:
        return _refusal(exc)
    log_action(
        request, "update", AUDIT_MODULE, record_id=pk, description=f"Emergency Term Loan {loan.loan_number} edited"
    )
    return Response(loan_json(_loans().get(pk=pk), detail=True))


def _decide(request: Request, pk: int, fn, word: str) -> Response:
    loan = _loan(request, pk)
    if loan is None:
        return _not_found()
    if refused := hr_access.approval_refusal(request, APPROVAL_KIND):
        return refused
    data = _body(request)
    actor = get_hr_display_name(request)
    notice = None
    try:
        result = fn(loan, data, actor)
        if isinstance(result, tuple):
            loan, notice = result
    except LoanError as exc:
        return _refusal(exc)
    loan = _loans().get(pk=pk)
    hr_access.log_decision(
        request,
        APPROVAL_KIND,
        loan,
        word,
        f"Emergency Term Loan {loan.loan_number} of {service.inr(loan.amount)} for {_who(loan)}",
    )
    body = loan_json(loan, detail=True)
    if notice:
        body["notice"] = notice
    return Response(body)


@api_view(["POST"])
@require_hr
def approve_view(request: Request, pk: int) -> Response:
    return _decide(request, pk, service.approve, "approved")


@api_view(["POST"])
@require_hr
def reject_view(request: Request, pk: int) -> Response:
    return _decide(request, pk, service.reject, "rejected")


@api_view(["POST"])
@require_hr
def reopen_view(request: Request, pk: int) -> Response:
    return _decide(request, pk, service.reopen, "pending")


@api_view(["POST"])
@require_hr
def forward_view(request: Request, pk: int) -> Response:
    if refused := hr_access.decision_only_refusal(request):
        return refused
    loan = _loan(request, pk)
    if loan is None:
        return _not_found()
    data = _body(request)
    to = str(data.get("to") or "")
    undo = bool(data.get("undo"))
    try:
        service.forward(loan, to, get_hr_display_name(request), str(data.get("note") or ""), undo=undo)
    except LoanError as exc:
        return _refusal(exc)
    target = service.FORWARD_TARGETS.get(to, to)
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=pk,
        description=(f"Forward to {target} undone" if undo else f"Forwarded to {target}")
        + f": Emergency Term Loan {loan.loan_number} of {_who(loan)}",
    )
    return Response(loan_json(_loans().get(pk=pk), detail=True))


@api_view(["POST"])
@require_hr
def forward_bulk_view(request: Request) -> Response:
    if refused := hr_access.decision_only_refusal(request):
        return refused
    data = _body(request)
    to = str(data.get("to") or "")
    if to not in service.FORWARD_TARGETS:
        return Response(
            {"error": "Forward to the MD, the Auditor or Accounts.", "code": "invalid", "field": "to"}, status=400
        )
    ids = data.get("ids") if isinstance(data.get("ids"), list) else []
    ids = [i for i in (service._int(x) for x in ids) if i]
    if not ids:
        return Response({"error": "Tick the loans to forward.", "code": "invalid", "field": "ids"}, status=400)
    actor = get_hr_display_name(request)
    note = str(data.get("note") or "")
    done, refused_rows = [], []
    for loan in _scoped(_loans(), request).filter(pk__in=ids):
        try:
            service.forward(loan, to, actor, note)
            done.append(loan.pk)
        except LoanError as exc:
            refused_rows.append({"id": loan.pk, "loanNumber": loan.loan_number, "error": exc.message})
    missing = sorted(set(ids) - set(done) - {r["id"] for r in refused_rows})
    refused_rows += [{"id": i, "loanNumber": None, "error": "Not found"} for i in missing]
    if done:
        log_action(
            request,
            "update",
            AUDIT_MODULE,
            description=f"Forwarded {len(done)} Emergency Term Loan(s) to {service.FORWARD_TARGETS[to]}",
        )
    return Response({"done": done, "refused": refused_rows})


@api_view(["POST"])
@require_hr
def payments_view(request: Request, pk: int) -> Response:
    if refused := hr_access.decision_only_refusal(request):
        return refused
    loan = _loan(request, pk)
    if loan is None:
        return _not_found()
    data = _body(request)
    try:
        service.record_payment(loan, data, get_hr_display_name(request))
    except LoanError as exc:
        return _refusal(exc)
    loan = _loans().get(pk=pk)
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=pk,
        description=f"Payment of {service.inr(data.get('amount'))} recorded on Emergency Term Loan "
        f"{loan.loan_number} of {_who(loan)} (outstanding {service.inr(loan.outstanding)})",
    )
    return Response(loan_json(loan, detail=True), status=201)


# ─────────────────────────── settings ───────────────────────────


@api_view(["GET", "PUT"])
@require_hr
def settings_view(request: Request) -> Response:
    current = rules_mod.rules()
    if request.method == "GET":
        return Response(current.to_json())
    if get_branch_scope(request) is not None:
        # the rules are company-wide, like the Term Loan rules (settlement_automation.views._company_wide)
        return Response(
            {
                "error": "These rules are company-wide: a branch login can look but not change them.",
                "code": "branch_scope",
            },
            status=403,
        )
    data = _body(request)
    try:
        changes = rules_mod.clean(data, current)
    except rules_mod.RulesError as exc:
        return Response({"error": exc.message, "code": "rules", "field": exc.field}, status=400)
    row = EmergencyLoanSettings.objects.order_by("id").first() or EmergencyLoanSettings()
    for field, value in changes.items():
        setattr(row, field, value)
    row.updated_by = get_hr_display_name(request)
    row.save()
    if changes:
        log_action(
            request,
            "update",
            "settings",
            record_id=row.pk,
            description="Emergency Term Loan rules changed: "
            + ", ".join(f"{rules_mod.JSON_KEYS[f]} = {v}" for f, v in changes.items()),
        )
    return Response(rules_mod.rules().to_json())
