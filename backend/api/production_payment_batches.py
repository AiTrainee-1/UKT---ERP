"""Production payment batches (owner 2026-12-03): every Mark as Paid of a production pay period makes ONE batch of exactly
the payroll rows it paid, in the same transaction (production_period_workflow.mark_paid), under a unique code numbered per
cycle and month of the period's last day ("PPB-W-2026-11-002": the second Weekly batch of November 2026). The design is
Missed Payroll's (missed_payroll/batches.py):

    * a paid row never leaves its batch and is never in another (ProductionPaymentBatchRow.payroll is a OneToOne), so a
      bank file - made only per batch - can never pay anyone twice;
    * every download of a batch's bank file is written to its history (ProductionPaymentBankExport); downloading again
      creates nothing else;
    * per batch: the Salary Statement (PDF / Excel, and as JSON for the page), the payroll statement (Excel: one line per
      worker with every figure) and the bank file.

A Missed Payroll row is never in a period's batch (it is paid on the Missed Payroll page, in its own batches).

Weekly source of truth (owner 2026-12-04, production_consolidation.py): a BiWeekly / Monthly batch is one Mark as Paid of a
consolidated WINDOW; its rows are the WEEKLY payroll rows of the window (several per worker). The bank file pays each worker
ONE line: the sum of their weekly nets in the batch (bank_check groups by worker, for every batch); the batch's Salary
Statement has one line per worker with the weeks added up (and each week under it); the payroll statement one line per week.
"""

from __future__ import annotations

import io
from datetime import datetime
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import Count, Max

from .branch_scope import scope_to_branch
from .models import (
    Employee,
    Payroll,
    PayrollSettings,
    ProductionPaymentBankExport,
    ProductionPaymentBatch,
    ProductionPaymentBatchRow,
)
from .production_coverage import fmt_range

CYCLE_LETTER = {"weekly": "W", "biweekly": "B", "monthly": "M"}
CODE_TRIES = 10
MONTH_NAMES = (
    "",
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)


class BatchBusy(Exception):
    """Another batch of the same cycle and month was being numbered at the very same moment, every try."""


def batch_code(cycle: str, month: int, year: int, seq: int) -> str:
    """ "PPB-W-2026-11-002": Weekly (W) / BiWeekly (B) / Monthly (M), the month of the period's last day, the number."""
    return f"PPB-{CYCLE_LETTER.get(cycle, 'X')}-{year}-{month:02d}-{seq:03d}"


def _new_batch(cycle: str, start, end, actor: str, paid_on, now) -> ProductionPaymentBatch:
    """A new, empty batch with the next number of its cycle and month. Two at the same moment may pick the same number:
    the unique constraint refuses the second, which takes the next one (in a savepoint, so the payment goes on)."""
    month, year = end.month, end.year
    for _ in range(CODE_TRIES):
        seq = (
            ProductionPaymentBatch.objects.filter(cycle=cycle, month=month, year=year).aggregate(m=Max("seq"))["m"] or 0
        ) + 1
        try:
            with transaction.atomic():
                return ProductionPaymentBatch.objects.create(
                    cycle=cycle,
                    period_start=start,
                    period_end=end,
                    month=month,
                    year=year,
                    seq=seq,
                    code=batch_code(cycle, month, year, seq),
                    created_at=now,
                    created_by=actor,
                    paid_on=paid_on,
                )
        except IntegrityError:
            continue
    raise BatchBusy("Another payment batch was being made at the same moment: try again.")


def make_batch(cycle: str, start, end, rows, actor: str, paid_on, now) -> ProductionPaymentBatch:
    """The batch of one Mark as Paid holding exactly `rows` (Payroll rows just marked paid). Call inside the payment's
    transaction: a row already in a batch makes the OneToOne refuse, and the whole payment is rolled back."""
    batch = _new_batch(cycle, start, end, actor, paid_on, now)
    ProductionPaymentBatchRow.objects.bulk_create(
        [
            ProductionPaymentBatchRow(batch=batch, payroll_id=p.pk, employee_id=p.employee_id, net=p.final_salary)
            for p in rows
        ]
    )
    batch.employee_count = len(rows)
    batch.total_net = sum((Decimal(str(p.final_salary)) for p in rows), Decimal("0"))
    batch.save(update_fields=["employee_count", "total_net"])
    return batch


# ─────────────────────────────────────────────────────────────────────────────
#  Reading
# ─────────────────────────────────────────────────────────────────────────────


def _iso(value):
    return value.isoformat() if value else None


def batch_json(batch: ProductionPaymentBatch, exports: dict | None = None) -> dict:
    """One batch for the page (`exports`: {"count", "last"} of its bank-file downloads, when known)."""
    out = {
        "id": batch.id,
        "code": batch.code,
        "cycle": batch.cycle,
        "periodStart": batch.period_start.isoformat(),
        "periodEnd": batch.period_end.isoformat(),
        "periodLabel": fmt_range(batch.period_start, batch.period_end),
        "month": batch.month,
        "year": batch.year,
        "seq": batch.seq,
        "createdAt": _iso(batch.created_at),
        "createdBy": batch.created_by or None,
        "paidOn": _iso(batch.paid_on),
        "employeeCount": batch.employee_count,
        "totalNet": float(batch.total_net),
    }
    if exports is not None:
        out["bankExports"] = exports.get("count", 0)
        out["lastBankExportAt"] = _iso(exports.get("last"))
    return out


def export_json(row: ProductionPaymentBankExport) -> dict:
    return {
        "id": row.id,
        "exportedAt": _iso(row.exported_at),
        "exportedBy": row.exported_by or None,
        "fileName": row.file_name,
        "rows": row.rows,
        "total": float(row.total),
    }


def export_counts(batch_ids) -> dict[int, dict]:
    """batch id -> {"count", "last"}: how often its bank file was downloaded, and when last."""
    return {
        r["batch_id"]: {"count": r["n"], "last": r["last"]}
        for r in ProductionPaymentBankExport.objects.filter(batch_id__in=list(batch_ids))
        .values("batch_id")
        .annotate(n=Count("id"), last=Max("exported_at"))
    }


def _scope(request):
    """The caller's employees (branch scope)."""
    return scope_to_branch(Employee.objects.all(), request)


def scoped(request):
    """The batches holding someone of the caller's branch scope."""
    return ProductionPaymentBatch.objects.filter(rows__employee__in=_scope(request)).distinct()


def _listed(batches) -> list[dict]:
    batches = list(batches.order_by("-created_at", "-id"))
    counts = export_counts([b.id for b in batches])
    return [batch_json(b, counts.get(b.id, {})) for b in batches]


def period_batches(cycle: str, start, end, request) -> list[dict]:
    """The period's batches (normally one) with someone of the caller's scope, newest first."""
    return _listed(scoped(request).filter(cycle=cycle, period_start=start, period_end=end))


def month_batches(cycle: str, month: int, year: int, request) -> list[dict]:
    """The cycle's batches of one month (of the period's last day), newest first."""
    return _listed(scoped(request).filter(cycle=cycle, month=month, year=year))


def batch_for(request, raw) -> ProductionPaymentBatch | None:
    """The batch `raw` (an id) when it holds someone of the caller's scope, else None."""
    try:
        pk = int(raw)
    except (TypeError, ValueError):
        return None
    return scoped(request).filter(pk=pk).first()


def batch_payrolls(batch: ProductionPaymentBatch, request) -> list[Payroll]:
    """The batch's payroll rows the caller may see, by employee code, with what the files read."""
    return list(
        scope_to_branch(
            Payroll.objects.filter(production_batch_row__batch=batch),
            request,
            field="employee__branch_id",
        )
        .select_related(
            "employee", "employee__department", "employee__designation", "employee__branch", "production_batch_row"
        )
        .defer("employee__photo_url")
        .order_by("employee__employee_code", "id")
    )


def _name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip()


def bank_issue(emp) -> str | None:
    if not (emp.bank_account or "").strip():
        return "No bank account number"
    if not (emp.bank_ifsc or "").strip():
        return "No IFSC code"
    return None


def _unit(emp) -> str:
    from .unit_labels import unit_label

    return (unit_label(emp.branch) or emp.branch.name) if emp.branch_id and emp.branch else ""


def row_json(p: Payroll) -> dict:
    emp = p.employee
    paid = p.production_batch_row.net if hasattr(p, "production_batch_row") else p.final_salary
    return {
        "payrollId": p.id,
        # the week of the row (a BiWeekly / Monthly batch holds several weeks per worker, 2026-12-04)
        "periodStart": p.period_start.isoformat() if p.period_start else None,
        "periodEnd": p.period_end.isoformat() if p.period_end else None,
        "payCategory": p.pay_category or p.pay_cycle,
        "employeeId": emp.id,
        "code": emp.employee_code,
        "name": _name(emp),
        "department": emp.department.name if emp.department_id and emp.department else "",
        "designation": emp.designation.title if emp.designation_id and emp.designation else "",
        "unit": _unit(emp),
        "shifts": float(p.present_days),
        "days": p.total_working_days,
        "gross": float(p.gross_salary),
        "bonus": float(p.bonus),
        "deductions": float(p.deductions),
        "net": float(paid),
        "paymentStatus": p.payment_status,
        "paidAt": _iso(p.payment_paid_at),
        "bankAccount": emp.bank_account or "",
        "bankIfsc": emp.bank_ifsc or "",
        "bankName": emp.bank_name or "",
        "bankIssue": bank_issue(emp),
    }


def batch_detail(batch: ProductionPaymentBatch, request) -> dict:
    """The batch, its rows (who was paid, the NET paid, what keeps them out of a bank file) and its bank-file history."""
    rows = batch_payrolls(batch, request)
    history = list(batch.bank_exports.all())
    check = bank_check(rows, batch)
    return {
        **batch_json(batch, {"count": len(history), "last": history[0].exported_at if history else None}),
        "rows": [row_json(p) for p in rows],
        # one line per worker (2026-12-04): the weeks of a BiWeekly / Monthly batch added up, as the bank file pays them
        "workers": [{**w, "inBankFile": True} for w in check["included"]]
        + [{**w, "inBankFile": False} for w in check["leftOut"]],
        "exports": [export_json(x) for x in history],
    }


def record_export(batch: ProductionPaymentBatch, actor: str, file_name: str, rows: int, total) -> None:
    """One more download of the batch's bank file in its history (nothing else changes)."""
    ProductionPaymentBankExport.objects.create(
        batch=batch, exported_by=actor, file_name=file_name, rows=rows, total=Decimal(str(total))
    )


# ─────────────────────────────────────────────────────────────────────────────
#  Bank file (one batch only)
# ─────────────────────────────────────────────────────────────────────────────


def bank_check(payrolls: list[Payroll], batch: ProductionPaymentBatch) -> dict:
    """Who a batch's bank file pays and who it leaves out, and why: ONE line per worker (2026-12-04), the SUM of the NET
    paid on their rows of the batch (a weekly batch: their one row; a BiWeekly / Monthly window: their weeks), with a bank
    account and an IFSC code. A row not paid in this batch is never counted."""
    included, left_out = [], []
    total = Decimal("0")
    by_emp: dict[int, list[Payroll]] = {}
    for p in sorted(payrolls, key=lambda x: (x.employee.employee_code or "", x.employee_id, x.id)):
        by_emp.setdefault(p.employee_id, []).append(p)
    for own in by_emp.values():
        emp = own[0].employee
        base = {"employeeId": emp.id, "payrollId": own[0].id, "code": emp.employee_code, "name": _name(emp)}
        mine, net = [], Decimal("0")
        for p in own:
            link = getattr(p, "production_batch_row", None)
            if link is None or link.batch_id != batch.id or p.payment_status != Payroll.PAYMENT_PAID:
                continue
            mine.append(p)
            net += Decimal(str(link.net))
        base["payrollIds"] = [p.id for p in mine] or [p.id for p in own]
        base["weeks"] = len(mine)
        if not mine:
            reason = f"Not paid in batch {batch.code}"
        elif bank_issue(emp):
            reason = bank_issue(emp)
        elif net <= 0:
            reason = "Net pay is zero"
        else:
            reason = None
        if reason:
            left_out.append({**base, "reason": reason, "amount": float(net)})
            continue
        total += net
        included.append({**base, "amount": float(net)})
    return {"included": included, "total": float(total), "leftOut": left_out}


def build_bank_xlsx(payrolls: list[Payroll], sheet: str, batch: ProductionPaymentBatch) -> bytes:
    """The batch's bank file, in the bank template every payroll bank file uses (salary_slip_center.bank_file)."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    from .salary_slip_center import bank_file as slip_bank

    result = bank_check(payrolls, batch)
    # one line per worker: the sum of their nets in the batch (2026-12-04)
    paying = {row["employeeId"]: row["amount"] for row in result["included"]}
    wb = Workbook()
    ws = wb.active
    ws.title = sheet[:31]
    for i, width in enumerate(slip_bank.WIDTHS, start=1):
        ws.column_dimensions[get_column_letter(i)].width = width
    green = PatternFill("solid", fgColor="5B8C00")
    for i, text in enumerate(slip_bank.HEADERS, start=1):
        c = ws.cell(row=1, column=i, value=text)
        c.fill = green
        c.font = Font(bold=True, color="FF0000" if i == slip_bank.AMOUNT_COLUMN else "FFFFFF")
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 72
    for i, text in enumerate(slip_bank.INDICATORS, start=1):
        c = ws.cell(row=2, column=i, value=text or None)
        c.fill = green
        c.font = Font(bold=True, color="FFFFFF")
        c.alignment = Alignment(horizontal="center", vertical="center")
    r = 2
    written = set()
    for p in sorted(payrolls, key=lambda x: (x.employee.employee_code or "", x.id)):
        if p.employee_id not in paying or p.employee_id in written:
            continue
        written.add(p.employee_id)
        emp = p.employee
        r += 1
        values = [
            "",
            "",
            emp.employee_code or "",
            (emp.bank_account or "").strip().upper(),
            slip_bank.whole_rupees(paying[p.employee_id]),
            _name(emp).upper(),
            (emp.bank_ifsc or "").strip().upper(),
            (emp.bank_name or "").strip().upper(),
            "",
            "",
        ]
        for i, value in enumerate(values, start=1):
            c = ws.cell(row=r, column=i, value=value)
            c.alignment = Alignment(horizontal="center", vertical="center")
            if i in (3, 4):
                c.number_format = "@"
            if i == slip_bank.AMOUNT_COLUMN:
                c.number_format = "General"
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


# ─────────────────────────────────────────────────────────────────────────────
#  The batch's Salary Statement (JSON for the page, PDF / Excel files) and payroll statement (Excel)
# ─────────────────────────────────────────────────────────────────────────────


def _company() -> str:
    ps = PayrollSettings.objects.filter(pk=1).first()  # read-only: a download never creates the settings row
    name = (getattr(ps, "slip_company_name", "") or getattr(ps, "company_name", "")) if ps else ""
    return (name or "UK TEXTILES").upper()


def title_of(batch: ProductionPaymentBatch) -> str:
    from .production_period_workflow import period_label

    paid = f" (paid on {batch.paid_on:%d-%m-%Y})" if batch.paid_on else ""
    return f"Production Salary Statement {period_label(batch.cycle, batch.period_start, batch.period_end)} - Batch {batch.code}{paid}"


def statement(batch: ProductionPaymentBatch, payrolls: list[Payroll]) -> dict:
    """The batch's Salary Statement, built by the Salary Statement's own row builder (payroll_statement_views), so it
    reads exactly like the period's statement - but holds only the rows this batch paid. A BiWeekly / Monthly window's
    batch (2026-12-04): one line per worker with their weeks added up (production_consolidation.statement)."""
    from django.utils import timezone

    from .production_cycles import CONSOLIDATED

    if batch.cycle in CONSOLIDATED and any(p.pay_cycle == "weekly" for p in payrolls):
        from .production_consolidation import statement as window_statement

        return window_statement(
            None, batch.cycle, (batch.period_start, batch.period_end), payrolls, title=title_of(batch), batch=batch
        )

    from .payroll_insights import KIND_PRODUCTION, ddmmyyyy, production_period
    from .payroll_statement_views import _groups, _sum_row, production_columns, statement_notes, statement_rows

    info = production_period(batch.period_start, batch.period_end, batch.cycle)
    columns = production_columns()
    rows, no_slip, mismatched = statement_rows(payrolls, KIND_PRODUCTION, info)
    groups = _groups(payrolls, rows, columns)
    every_row = [row for group in groups for row in group["rows"]]
    cleared = sum(1 for p in payrolls if p.status == Payroll.STATUS_PAID)
    return {
        "kind": KIND_PRODUCTION,
        "batch": batch_json(batch),
        "company": {"name": _company(), "branchLabel": None},
        "title": title_of(batch),
        "period": {**info, "fromLabel": ddmmyyyy(batch.period_start), "toLabel": ddmmyyyy(batch.period_end)},
        "generatedAt": timezone.now().isoformat(),
        "columns": columns,
        "groups": groups,
        "total": _sum_row(every_row, columns, "Grand total"),
        # paid / pending as the period statement counts them (Cleared); every row of a batch is paid
        "counts": {
            "employees": len(payrolls),
            "departments": len(groups),
            "paid": cleared,
            "pending": len(payrolls) - cleared,
        },
        "notes": statement_notes(KIND_PRODUCTION, no_slip, mismatched),
    }


def _fmt(value, fmt: str) -> str:
    from .payroll_insights import plain

    if value is None or value == "":
        return ""
    if fmt == "money":
        return f"{Decimal(str(value)):,.2f}"
    if fmt == "days":
        return plain(value)
    return str(value)


def build_statement_xlsx(data: dict) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    columns = data["columns"]
    wb = Workbook()
    ws = wb.active
    ws.title = "Salary Statement"
    ws.append([f"{data['company']['name']} - {data['title']}"])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([f"Printed {datetime.now():%d-%m-%Y %H:%M}. Amounts in Rs."])
    ws.append([])
    ws.append([c["label"] for c in columns])
    band = PatternFill("solid", fgColor="0E4B3A")
    for cell in ws[4]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = band
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

    def line(values: dict) -> list:
        return [
            float(values[c["key"]])
            if c["format"] == "money" and values.get(c["key"]) is not None
            else values.get(c["key"])
            for c in columns
        ]

    for group in data["groups"]:
        ws.append([group["label"]])
        ws.cell(row=ws.max_row, column=1).font = Font(bold=True)
        for row in group["rows"]:
            ws.append(line(row["values"]))
        ws.append(line({**group["subtotal"]["values"], "sno": "Sub total", "name": None}))
        ws.cell(row=ws.max_row, column=1).font = Font(bold=True)
    ws.append(line({**data["total"]["values"], "sno": "Total", "name": None}))
    for cell in ws[ws.max_row]:
        cell.font = Font(bold=True)
    for i, c in enumerate(columns, start=1):
        letter = ws.cell(row=4, column=i).column_letter
        ws.column_dimensions[letter].width = 28 if c["key"] in ("name", "remarks") else 14
        if c["format"] == "money":
            for (cell,) in ws.iter_rows(min_row=5, min_col=i, max_col=i):
                cell.number_format = "#,##0.00"
    _weekly_sheet(wb, data, line, band)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _weekly_sheet(wb, data: dict, line, band) -> None:
    """A BiWeekly / Monthly statement (2026-12-04): a second sheet with every worker's weeks, one line per week, under the
    combined line of the first sheet."""
    from openpyxl.styles import Alignment, Font

    weekly = [(row, week) for group in data["groups"] for row in group["rows"] for week in row.get("weeks") or []]
    if not weekly:
        return
    columns = [c for c in data["columns"] if c["key"] != "sno"]
    ws = wb.create_sheet("Weekly details")
    ws.append([f"{data['company']['name']} - {data['title']} - each worker's weeks"])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([])
    ws.append(["Week", *[c["label"] for c in columns]])
    for cell in ws[3]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = band
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    keys = [c["key"] for c in data["columns"]]
    for _row, week in weekly:
        values = line({**week["values"], "sno": None})
        ws.append([week["label"], *[v for k, v in zip(keys, values) if k != "sno"]])
    ws.column_dimensions["A"].width = 22
    for i, c in enumerate(columns, start=2):
        letter = ws.cell(row=3, column=i).column_letter
        ws.column_dimensions[letter].width = 28 if c["key"] in ("name", "remarks") else 14
        if c["format"] == "money":
            for (cell,) in ws.iter_rows(min_row=4, min_col=i, max_col=i):
                cell.number_format = "#,##0.00"


def build_statement_pdf(data: dict) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A3, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from .document_pdf import FONT_BODY, FONT_BODY_BOLD

    columns = data["columns"]
    buffer = io.BytesIO()
    page = landscape(A3)
    doc = SimpleDocTemplate(
        buffer,
        pagesize=page,
        leftMargin=1 * cm,
        rightMargin=1 * cm,
        topMargin=1 * cm,
        bottomMargin=1 * cm,
        title=data["title"],
    )
    title_style = ParagraphStyle("T", fontName=FONT_BODY_BOLD, fontSize=15, leading=19)
    sub_style = ParagraphStyle("S", fontName=FONT_BODY, fontSize=9, leading=12, textColor=colors.HexColor("#4b5563"))
    cell = ParagraphStyle("C", fontName=FONT_BODY, fontSize=7.5, leading=9)
    head = ParagraphStyle("H", fontName=FONT_BODY_BOLD, fontSize=7, leading=8.5, textColor=colors.white)
    story = [
        Paragraph(f"{data['company']['name']} - {data['title']}", title_style),
        Paragraph(
            "The workers this payment batch paid (one Mark as Paid of the period). Amounts in Rs. "
            f"Printed {datetime.now():%d-%m-%Y %H:%M}.",
            sub_style,
        ),
        Spacer(1, 0.35 * cm),
    ]
    usable = page[0] - 2 * cm
    weights = [float(c.get("weight") or 1.2) for c in columns]
    widths = [w * usable / sum(weights) for w in weights]
    table_rows = [[Paragraph(c["label"], head) for c in columns]]
    styles = [
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0E4B3A")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("FONTNAME", (0, 1), (-1, -1), FONT_BODY),
        ("FONTSIZE", (0, 1), (-1, -1), 7.5),
        ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#d1d5db")),
        ("TOPPADDING", (0, 0), (-1, -1), 2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
    ]
    for i, c in enumerate(columns):
        if c["format"] in ("money", "days", "int") and c["key"] != "sno":
            styles.append(("ALIGN", (i, 1), (i, -1), "RIGHT"))

    def cells(values: dict) -> list:
        return [
            Paragraph(_fmt(values.get(c["key"]), c["format"]), cell)
            if c["key"] in ("name", "designation", "remarks")
            else _fmt(values.get(c["key"]), c["format"])
            for c in columns
        ]

    for group in data["groups"]:
        r = len(table_rows)
        table_rows.append([group["label"]] + [""] * (len(columns) - 1))
        styles += [
            ("SPAN", (0, r), (-1, r)),
            ("FONTNAME", (0, r), (-1, r), FONT_BODY_BOLD),
            ("BACKGROUND", (0, r), (-1, r), colors.HexColor("#eef2f0")),
        ]
        for row in group["rows"]:
            table_rows.append(cells(row["values"]))
        r = len(table_rows)
        table_rows.append(["Sub total"] + cells(group["subtotal"]["values"])[1:])
        table_rows[r][2] = ""
        styles += [("FONTNAME", (0, r), (-1, r), FONT_BODY_BOLD)]
    r = len(table_rows)
    table_rows.append(["Total"] + cells(data["total"]["values"])[1:])
    table_rows[r][2] = ""
    styles += [
        ("FONTNAME", (0, r), (-1, r), FONT_BODY_BOLD),
        ("BACKGROUND", (0, r), (-1, r), colors.HexColor("#fdf6e3")),
    ]
    table = Table(table_rows, colWidths=widths, repeatRows=1)
    table.setStyle(TableStyle(styles))
    story.append(table)
    story.append(Spacer(1, 1.6 * cm))
    sig = Table([["Prepared By", "Checked By", "HRM", "Auditor", "MD"]], colWidths=[usable / 5] * 5)
    sig.setStyle(
        TableStyle(
            [
                ("FONTNAME", (0, 0), (-1, -1), FONT_BODY_BOLD),
                ("ALIGN", (0, 0), (-1, -1), "CENTER"),
                ("LINEABOVE", (0, 0), (-1, 0), 0.5, colors.HexColor("#6b7280")),
            ]
        )
    )
    story.append(sig)
    doc.build(story)
    return buffer.getvalue()


REPORT_HEADERS = [
    "Code",
    "Name",
    "Department",
    "Designation",
    "Unit",
    "Days paid",
    "Shifts",
    "Gross",
    # the salary structure (2026-12-05): what the Per-Day Shift Salary and the Others part of the rate paid (= Gross)
    "Shift Salary",
    "Others (wages)",
    "Excess / bonus",
    "Tiffin",
    "PF",
    "ESI",
    "TDS",
    "Advance",
    "Others",
    "Total deduction",
    "NET paid",
    "Bank",
    "Paid at",
]


def build_report_xlsx(batch: ProductionPaymentBatch, payrolls: list[Payroll]) -> bytes:
    """The batch's payroll statement (Excel): one line per payroll row it paid, with every figure. A BiWeekly / Monthly
    window's batch (2026-12-04) has one line per worker and WEEK, with the week in a last column."""
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    from . import production_pay_split as pay_split
    from .payroll_insights import slip_key, slips_for
    from .production_cycles import CONSOLIDATED

    weekly = batch.cycle in CONSOLIDATED
    headers = [*REPORT_HEADERS, "Week"] if weekly else REPORT_HEADERS
    slips = slips_for(payrolls)
    wb = Workbook()
    ws = wb.active
    ws.title = "Payroll Statement"
    ws.append([f"Production Payroll Statement - Batch {batch.code} - {_company()}"])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append(
        [
            f"{title_of(batch).replace('Production Salary Statement ', '')}. Printed {datetime.now():%d-%m-%Y %H:%M}. "
            "Amounts in Rs."
        ]
    )
    ws.append([])
    ws.append(headers)
    for c in ws[4]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="0E4B3A")
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for p in payrolls:
        emp = p.employee
        slip = slips.get(slip_key(p))
        pf = Decimal(str(slip.pf_deduction)) if slip is not None else Decimal("0")
        esi = Decimal(str(slip.esi_deduction)) if slip is not None else Decimal("0")
        advance = Decimal(str(slip.advance_deduction)) if slip is not None else Decimal("0")
        tds = Decimal(str(p.tds_deduction or 0))
        total = Decimal(str(p.deductions))
        link = getattr(p, "production_batch_row", None)
        split = pay_split.split_of(slip.breakdown_details if slip is not None else None, gross=p.gross_salary)
        ws.append(
            [
                emp.employee_code,
                _name(emp),
                emp.department.name if emp.department_id and emp.department else "",
                emp.designation.title if emp.designation_id and emp.designation else "",
                _unit(emp),
                p.total_working_days,
                float(p.present_days),
                float(p.gross_salary),
                split["shiftSalaryAmount"],
                split["othersAmount"],
                float(p.bonus),
                float(p.tiffin_allowance or 0),  # production_tiffin.py: inside the NET
                float(pf),
                float(esi),
                float(tds),
                float(advance),
                float(total - pf - esi - tds - advance),
                float(total),
                float(link.net if link is not None else p.final_salary),
                bank_issue(emp) or "Ready",
                f"{p.payment_paid_at:%d-%m-%Y %H:%M}" if p.payment_paid_at else "",
                *([fmt_range(p.period_start, p.period_end)] if weekly and p.period_start else []),
            ]
        )
    for i, h in enumerate(headers, start=1):
        ws.column_dimensions[ws.cell(row=4, column=i).column_letter].width = 26 if h == "Name" else 14
    for row in ws.iter_rows(min_row=5, min_col=8, max_col=19):
        for c in row:
            c.number_format = "#,##0.00"
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def file_stem(batch: ProductionPaymentBatch) -> str:
    from .production_cycles import CYCLE_LABELS

    return (
        f"Production-Payroll-{CYCLE_LABELS.get(batch.cycle, batch.cycle)}-{batch.period_start.isoformat()}-{batch.code}"
    )
