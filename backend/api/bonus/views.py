"""Bonus Management endpoints (urls_bonus.py), Staff Bonus and Production Bonus apart (owner brief 2026-12-04).

    GET        /api/bonus/summary                         the hub: each category's years, statuses, totals and rules
    GET        /api/bonus/<category>/calculate            the year's preview (nothing written)
    POST       /api/bonus/<category>/generate             write the year's register (eligible employees)
    GET        /api/bonus/<category>                      the register (financialYear, status, departmentId)
    PATCH      /api/bonus/<category>/<id>                 status (Calculated / Approved / Paid, audited) and notes
    GET        /api/bonus/<category>/<id>/history         every status change of a row
    GET        /api/bonus/<category>/export               the register as Excel
    GET / PUT  /api/bonus-settings/<category>             Settings -> Bonus (the company's, or a branch login's own values)

The addresses of the single Bonus page before the split (/api/bonus, /api/bonus/calculate, /generate, /export, /<id>)
still answer, for both categories at once, each employee with their own category's rules.

Permissions (permission_tree.py): bonus.staff / bonus.production (and their generate / export features) guard the
category addresses and follow the old Bonus keys until a role sets them; settings.bonus.staff / .production guard the
settings and follow the old Settings sub-tabs (Staff Payroll -> Bonus, Production Payroll -> Pay & Bonus). Setting a row
Approved or Paid also needs the "Bonus approval and payment" right (hr_access "bonus_status").
"""

from __future__ import annotations

import io
from decimal import Decimal

from django.db.models import Count, Sum
from django.http import HttpResponse
from django.utils import timezone
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from ..audit_utils import log_action
from ..auth import get_hr_display_name, require_hr
from ..branch_scope import scope_to_branch
from ..models import Bonus, BonusStatusChange
from . import engine, rules as bonus_rules
from .rules import CATEGORIES, CATEGORY_LABEL, RulesCache

STATUSES = dict(Bonus.STATUS_CHOICES)
SUMMARY_YEARS = 3


# ── who may do what ──────────────────────────────────────────────────────────────────────────────────────────────────


def _level(request, key: str) -> str:
    """The login's level on a permission key ("edit" for the super admin)."""
    from ..hr_access import request_actor
    from ..permission_registry import effective_permissions, resolve_permission

    actor = request_actor(request)
    if actor is None:
        return "hidden"
    if actor.is_super_admin:
        return "edit"
    return resolve_permission(effective_permissions(actor), key)


def _branch_name(branch_id) -> str | None:
    from ..models import Branch

    return Branch.objects.filter(pk=branch_id).values_list("name", flat=True).first() if branch_id else None


def _error(message: str, status: int = 400, **extra) -> Response:
    return Response({"error": message, **extra}, status=status)


# ── JSON ─────────────────────────────────────────────────────────────────────────────────────────────────────────────


def _last_changes(rows) -> dict[int, BonusStatusChange]:
    ids = [b.id for b in rows]
    out: dict[int, BonusStatusChange] = {}
    for change in BonusStatusChange.objects.filter(bonus_id__in=ids).order_by("changed_at", "id"):
        out[change.bonus_id] = change
    return out


def bonus_json(b: Bonus, last: BonusStatusChange | None = None) -> dict:
    emp = b.employee
    return {
        "id": b.id,
        "employeeId": b.employee_id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department_id and emp.department else None,
        "employeeStatus": emp.status,
        "leftDuringYear": emp.status != "active",
        "financialYear": b.financial_year,
        "category": b.category,
        "recordsConsidered": b.records_considered,
        "daysWorked": float(b.days_worked) if b.days_worked is not None else None,
        "calculationBase": float(b.calculation_base),
        "bonusPercentApplied": float(b.bonus_percent_applied),
        "bonusAmount": float(b.bonus_amount),
        "status": b.status,
        "notes": b.notes,
        "computedBy": b.computed_by,
        "createdAt": b.created_at.isoformat() if b.created_at else None,
        "statusChangedAt": last.changed_at.isoformat() if last else None,
        "statusChangedBy": last.changed_by if last else None,
    }


def _change_json(c: BonusStatusChange) -> dict:
    return {
        "id": c.id,
        "fromStatus": c.from_status,
        "toStatus": c.to_status,
        "changedBy": c.changed_by,
        "changedAt": c.changed_at.isoformat() if c.changed_at else None,
        "note": c.note,
    }


def _register_qs(request, category: str | None):
    qs = scope_to_branch(
        Bonus.objects.select_related("employee", "employee__department"), request, field="employee__branch_id"
    )
    if category:
        qs = qs.filter(category=category)
    fy = request.query_params.get("financialYear")
    if fy:
        qs = qs.filter(financial_year=fy)
    status = request.query_params.get("status")
    if status:
        qs = qs.filter(status=status)
    dept_id = request.query_params.get("departmentId")
    if dept_id:
        qs = qs.filter(employee__department_id=dept_id)
    return qs


def _operator_rules(request, category: str):
    return bonus_rules.rules_for(category, bonus_rules.editor_branch_id(request))


def _year_of(request, category: str, rules=None) -> str:
    rules = rules or _operator_rules(request, category)
    return (request.query_params.get("financialYear") or "").strip() or engine.current_fy(rules)


# ── the category pages ───────────────────────────────────────────────────────────────────────────────────────────────


@api_view(["GET"])
@require_hr
def calculate(request: Request, category: str) -> Response:
    """The year's preview of one category: every employee it covers, eligible or not, with the calculation trail. Each
    employee follows the rules of their own branch (rules_for_employee), never the operator's."""
    rules = _operator_rules(request, category)
    fy = _year_of(request, category, rules)
    rows, _people = engine.preview(category, request, fy)
    return Response(
        {
            "category": category,
            "financialYear": fy,
            "fyMonths": engine.fy_months_text(fy, int(rules.fy_start_month or 4)),
            "fyOptions": engine.fy_options(rules),
            "rules": bonus_rules.summary_json(rules),
            "results": rows,
            **engine.totals(rows),
        }
    )


@api_view(["POST"])
@require_hr
def generate(request: Request, category: str) -> Response:
    """Body {financialYear}: writes (or updates) the register row of every eligible employee of the category. A Paid row
    is kept as it is."""
    fy = str(request.data.get("financialYear") or "").strip()
    if not fy:
        return _error("financialYear is required")
    result = engine.generate(category, request, fy, get_hr_display_name(request))
    kept = f", {result['keptPaid']} paid row(s) kept" if result["keptPaid"] else ""
    log_action(
        request,
        "create",
        "bonus",
        description=(
            f"Generated the {CATEGORY_LABEL[category].lower()} bonus register for FY {fy} - {result['generated']} "
            f"eligible employee(s){kept}"
        ),
    )
    return Response({"category": category, "financialYear": fy, **result})


@api_view(["GET"])
@require_hr
def register(request: Request, category: str) -> Response:
    rules = _operator_rules(request, category)
    rows = list(_register_qs(request, category).order_by("employee__employee_code", "id"))
    last = _last_changes(rows)
    fy = request.query_params.get("financialYear") or ""
    return Response(
        {
            "category": category,
            "financialYear": fy or None,
            "fyMonths": engine.fy_months_text(fy, int(rules.fy_start_month or 4)) if fy else None,
            "fyOptions": engine.fy_options(rules),
            "currentYear": engine.current_fy(rules),
            "rules": bonus_rules.summary_json(rules),
            "results": [bonus_json(b, last.get(b.id)) for b in rows],
        }
    )


def _update_row(request: Request, b: Bonus) -> Response:
    """Status (audited: a BonusStatusChange row and an Activity Logs line) and notes of one register row."""
    from .. import hr_access

    if _level(request, f"bonus.{b.category}") != "edit":
        return _error("You do not have access to change this bonus register.", 403, code="permission_denied")
    data = request.data
    new_status = data.get("status", b.status)
    if new_status not in STATUSES:
        return _error(f"status must be one of: {', '.join(STATUSES)}")
    note = str(data.get("note") or "").strip()[:500]
    old = {"status": b.status, "notes": b.notes}
    changed_status = new_status != b.status
    if changed_status and (refused := hr_access.approval_refusal(request, "bonus_status")):
        return refused
    by = get_hr_display_name(request)
    fields = []
    if changed_status:
        BonusStatusChange.objects.create(bonus=b, from_status=b.status, to_status=new_status, changed_by=by, note=note)
        b.status = new_status
        fields.append("status")
    if "notes" in data and data["notes"] != b.notes:
        b.notes = data["notes"]
        fields.append("notes")
    if fields:
        b.save(update_fields=fields)
        who = f"{b.employee.employee_code} {b.employee.first_name} {b.employee.last_name}".strip()
        what = f"{STATUSES[old['status']]} -> {STATUSES[new_status]}" if changed_status else "notes changed"
        log_action(
            request,
            "update",
            "bonus",
            record_id=b.id,
            description=f"{CATEGORY_LABEL.get(b.category, 'Staff')} bonus FY {b.financial_year} of {who}: {what}",
            old_values={k: old[k] for k in ("status", "notes") if k in fields},
            new_values={k: getattr(b, k) for k in ("status", "notes") if k in fields},
        )
    return Response(bonus_json(b, _last_changes([b]).get(b.id)))


def _row(request, pk: int, category: str | None):
    qs = scope_to_branch(
        Bonus.objects.select_related("employee", "employee__department"), request, field="employee__branch_id"
    )
    if category:
        qs = qs.filter(category=category)
    return qs.filter(pk=pk).first()


@api_view(["PATCH"])
@require_hr
def detail(request: Request, category: str, pk: int) -> Response:
    b = _row(request, pk, category)
    if not b:
        return _error("Bonus record not found", 404)
    return _update_row(request, b)


@api_view(["GET"])
@require_hr
def history(request: Request, category: str, pk: int) -> Response:
    b = _row(request, pk, category)
    if not b:
        return _error("Bonus record not found", 404)
    changes = BonusStatusChange.objects.filter(bonus=b).order_by("changed_at", "id")
    return Response(
        {
            "id": b.id,
            "status": b.status,
            "computedBy": b.computed_by,
            "createdAt": b.created_at.isoformat() if b.created_at else None,
            "results": [_change_json(c) for c in changes],
        }
    )


def _workbook(rows: list[Bonus], title: str) -> bytes:
    last = _last_changes(rows)
    wb = Workbook()
    ws = wb.active
    ws.title = title[:31]
    headers = [
        "Employee Code",
        "Name",
        "Department",
        "Category",
        "Financial Year",
        "Records Considered",
        "Days Worked",
        "Calculation Base",
        "Bonus %",
        "Bonus Amount",
        "Status",
        "Status Changed",
    ]
    ws.append(headers)
    header_fill = PatternFill("solid", fgColor="006496")
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="left", vertical="center")
    for b in rows:
        change = last.get(b.id)
        ws.append(
            [
                str(b.employee.employee_code or ""),
                f"{b.employee.first_name} {b.employee.last_name}".strip(),
                b.employee.department.name if b.employee.department_id and b.employee.department else "",
                CATEGORY_LABEL.get(b.category, b.category),
                b.financial_year,
                b.records_considered,
                float(b.days_worked) if b.days_worked is not None else None,
                float(b.calculation_base),
                float(b.bonus_percent_applied),
                float(b.bonus_amount),
                b.status,
                (f"{timezone.localtime(change.changed_at):%d %b %Y %H:%M} by {change.changed_by}" if change else ""),
            ]
        )
    for line in ws.iter_rows(min_row=2):
        # rupees always with their paise (7507.50, not 7507.5)
        line[7].number_format = "#,##0.00"
        line[9].number_format = "#,##0.00"
    for col, width in zip("ABCDEFGHIJKL", (16, 26, 20, 12, 14, 16, 12, 16, 10, 14, 12, 30)):
        ws.column_dimensions[col].width = width
    ws.freeze_panes = "A2"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _xlsx(content: bytes, filename: str) -> HttpResponse:
    response = HttpResponse(content, content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response


@api_view(["GET"])
@require_hr
def export(request: Request, category: str) -> HttpResponse:
    fy = request.query_params.get("financialYear")
    rows = list(_register_qs(request, category).order_by("employee__employee_code", "id"))
    label = CATEGORY_LABEL[category]
    content = _workbook(rows, f"{label} Bonus Register")
    log_action(
        request,
        "export",
        "bonus",
        description=f"Exported the {label.lower()} bonus register for FY {fy or 'all'} ({len(rows)} record(s))",
    )
    return _xlsx(content, f"{category}-bonus-register-{fy or 'all'}-{timezone.localdate().isoformat()}.xlsx")


# ── the hub ──────────────────────────────────────────────────────────────────────────────────────────────────────────


def _year_totals(request, category: str) -> dict[str, dict]:
    """{financial year: {employees, total, byStatus: {status: {count, amount}}}} of a category's register."""
    qs = scope_to_branch(Bonus.objects.filter(category=category), request, field="employee__branch_id")
    out: dict[str, dict] = {}
    for row in qs.values("financial_year", "status").annotate(n=Count("id"), amount=Sum("bonus_amount")):
        year = out.setdefault(
            row["financial_year"],
            {"employees": 0, "total": Decimal("0"), "byStatus": {s: {"count": 0, "amount": 0.0} for s in STATUSES}},
        )
        year["employees"] += row["n"]
        year["total"] += row["amount"] or Decimal("0")
        if row["status"] in STATUSES:
            year["byStatus"][row["status"]] = {"count": row["n"], "amount": float(row["amount"] or 0)}
    return out


def _year_status(by_status: dict) -> str:
    """One word for a generated year: paid (every row paid), approved (every row approved or paid), else calculated."""
    counts = {s: by_status[s]["count"] for s in STATUSES}
    total = sum(counts.values())
    if total and counts["paid"] == total:
        return "paid"
    if total and counts["calculated"] == 0:
        return "approved"
    return "calculated"


@api_view(["GET"])
@require_hr
def summary(request: Request) -> Response:
    """The hub: for each category the login may open, its rules, the current and the two previous financial years (the
    register's counts and totals by status) and, when the current year has no register yet, its preview totals."""
    cards = []
    for category in CATEGORIES:
        if _level(request, f"bonus.{category}") == "hidden":
            continue
        rules = _operator_rules(request, category)
        current = engine.current_fy(rules)
        years_of = _year_totals(request, category)
        years = []
        for fy in engine.fy_options(rules, SUMMARY_YEARS):
            got = years_of.get(fy)
            years.append(
                {
                    "financialYear": fy,
                    "fyMonths": engine.fy_months_text(fy, int(rules.fy_start_month or 4)),
                    "generated": bool(got),
                    "status": _year_status(got["byStatus"]) if got else None,
                    "employees": got["employees"] if got else 0,
                    "total": float(got["total"]) if got else 0.0,
                    "byStatus": got["byStatus"] if got else None,
                }
            )
        preview = None
        if current not in years_of:
            rows, _people = engine.preview(category, request, current)
            preview = {"financialYear": current, **engine.totals(rows)}
        cards.append(
            {
                "category": category,
                "label": CATEGORY_LABEL[category],
                "currentYear": current,
                "rules": bonus_rules.summary_json(rules),
                "years": years,
                "preview": preview,
                "canEdit": _level(request, f"bonus.{category}") == "edit",
                "canOpenSettings": _level(request, f"settings.bonus.{category}") != "hidden",
            }
        )
    return Response({"categories": cards})


# ── Settings -> Bonus ────────────────────────────────────────────────────────────────────────────────────────────────


def _settings_json(category: str, branch_id: int | None) -> dict:
    from ..models import BonusBranchOverride, BonusSettings

    rules = bonus_rules.rules_for(category, branch_id)
    company = bonus_rules.company_values(category)
    row = (
        BonusBranchOverride.objects.filter(category=category, branch_id=branch_id).first()
        if branch_id
        else BonusSettings.objects.filter(category=category).first()
    )
    return {
        "category": category,
        "label": CATEGORY_LABEL[category],
        "scope": "branch" if branch_id else "company",
        "branchName": _branch_name(branch_id),
        "settings": bonus_rules.values_json(rules),
        "company": bonus_rules.values_json(company),
        "defaults": bonus_rules.values_json(bonus_rules.DEFAULTS[category]),
        "branchOwn": sorted(bonus_rules.ATTR_KEY[a] for a in rules.overridden),
        "warnings": bonus_rules.warnings_of(rules),
        "fyMonths": engine.fy_months_text(engine.current_fy(rules), int(rules.fy_start_month or 4)),
        "updatedAt": row.updated_at.isoformat() if row and row.updated_at else None,
        "updatedBy": (row.updated_by or None) if row else None,
    }


@api_view(["GET", "PUT"])
@require_hr
def settings_view(request: Request, category: str) -> Response:
    """Settings -> Bonus -> one category. PUT sends only the changed keys ({percent, wageCeiling, ...}); every change is
    logged old -> new. A branch login keeps its own values (only the ones that differ from the company's)."""
    branch_id = bonus_rules.editor_branch_id(request)
    if request.method == "GET":
        return Response(_settings_json(category, branch_id))
    current = bonus_rules.rules_for(category, branch_id)
    updates, problems = bonus_rules.validate(category, request.data, current)
    if problems:
        return _error(problems[0], problems=problems)
    if updates:
        before = {bonus_rules.ATTR_KEY[a]: bonus_rules.values_json(current)[bonus_rules.ATTR_KEY[a]] for a in updates}
        after_rules = bonus_rules.save(category, branch_id, updates, get_hr_display_name(request))
        after = {k: bonus_rules.values_json(after_rules)[k] for k in before}
        where = f"branch {_branch_name(branch_id)}" if branch_id else "company"
        log_action(
            request,
            "update",
            "settings",
            description=(
                f"{CATEGORY_LABEL[category]} bonus settings updated ({where}): "
                + ", ".join(f"{bonus_rules.FIELDS[k].label} {before[k]} -> {after[k]}" for k in before)
            ),
            old_values=before,
            new_values=after,
        )
    return Response(_settings_json(category, branch_id))


# ── the single Bonus page's addresses (before 2026-12-04): both categories at once ──────────────────────────────────


@api_view(["GET"])
@require_hr
def legacy_calculate(request: Request) -> Response:
    cache = RulesCache()
    fy = _year_of(request, "staff")
    rows = []
    for category in CATEGORIES:
        got, _people = engine.preview(category, request, fy, cache)
        rows.extend(got)
    return Response({"financialYear": fy, "results": rows, **engine.totals(rows)})


@api_view(["POST"])
@require_hr
def legacy_generate(request: Request) -> Response:
    fy = str(request.data.get("financialYear") or "").strip()
    if not fy:
        return _error("financialYear is required")
    by = get_hr_display_name(request)
    generated = kept = 0
    for category in CATEGORIES:
        result = engine.generate(category, request, fy, by)
        generated += result["generated"]
        kept += result["keptPaid"]
    log_action(
        request,
        "create",
        "bonus",
        description=f"Generated bonus register for FY {fy} -{generated} eligible employee(s)",
    )
    return Response({"financialYear": fy, "generated": generated, "keptPaid": kept})


@api_view(["GET"])
@require_hr
def legacy_list(request: Request) -> Response:
    rows = list(_register_qs(request, None).order_by("-created_at"))
    last = _last_changes(rows)
    return Response({"results": [bonus_json(b, last.get(b.id)) for b in rows]})


@api_view(["PATCH"])
@require_hr
def legacy_detail(request: Request, pk: int) -> Response:
    b = _row(request, pk, None)
    if not b:
        return _error("Bonus record not found", 404)
    return _update_row(request, b)


@api_view(["GET"])
@require_hr
def legacy_export(request: Request) -> HttpResponse:
    fy = request.query_params.get("financialYear")
    rows = list(_register_qs(request, None).order_by("employee__employee_code", "id"))
    content = _workbook(rows, "Bonus Register")
    log_action(
        request, "export", "bonus", description=f"Exported bonus register for FY {fy or 'all'} ({len(rows)} record(s))"
    )
    return _xlsx(content, f"bonus-register-{fy or 'all'}-{timezone.localdate().isoformat()}.xlsx")
