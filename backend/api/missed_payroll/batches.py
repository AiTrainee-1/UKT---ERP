"""Missed Payroll payment batches (owner 2026-12-03): every Mark as Paid makes ONE batch of exactly the entries it paid,
in the same transaction (service.mark_paid), under a unique code numbered per kind and month ("MPB-S-2026-08-001").
A paid entry never leaves its batch and is never in another, so a bank file - made only per batch - can never pay anyone
twice; downloading a batch's bank file again only adds a row to its export history (MissedPayrollBankExport).
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.db import IntegrityError, transaction
from django.db.models import Count, Max

from ..models.missed_payroll import MissedPayroll, MissedPayrollBankExport, MissedPayrollBatch
from . import lists

KIND_LETTER = {MissedPayroll.KIND_STAFF: "S", MissedPayroll.KIND_PRODUCTION: "P"}
CODE_TRIES = 10


class BatchBusy(Exception):
    """Another batch of the same month was being numbered at the very same moment, every try."""


def batch_code(kind: str, month: int, year: int, seq: int) -> str:
    """ "MPB-S-2026-08-001": staff (S) or production (P), the month, the batch's number in it."""
    return f"MPB-{KIND_LETTER.get(kind, 'X')}-{year}-{month:02d}-{seq:03d}"


def new_batch(kind: str, month: int, year: int, actor: str, paid_on: date | None, now) -> MissedPayrollBatch:
    """A new, empty batch with the month's next number. Two Mark as Paid at the same moment may pick the same number: the
    unique constraint refuses the second, which takes the next one (inside a savepoint, so the caller's transaction goes
    on). Call inside the payment's transaction."""
    for _ in range(CODE_TRIES):
        seq = (
            MissedPayrollBatch.objects.filter(kind=kind, month=month, year=year).aggregate(m=Max("seq"))["m"] or 0
        ) + 1
        try:
            with transaction.atomic():
                return MissedPayrollBatch.objects.create(
                    kind=kind,
                    month=month,
                    year=year,
                    seq=seq,
                    code=batch_code(kind, month, year, seq),
                    created_at=now,
                    created_by=actor,
                    paid_on=paid_on,
                )
        except IntegrityError:
            continue
    raise BatchBusy("Another payment batch was being made at the same moment: try again.")


def _iso(value):
    return value.isoformat() if value else None


def batch_json(batch: MissedPayrollBatch, exports: dict | None = None) -> dict:
    """One batch for the page (`exports`: {"count", "last"} of its bank-file downloads, when known)."""
    out = {
        "id": batch.id,
        "code": batch.code,
        "kind": batch.kind,
        "month": batch.month,
        "year": batch.year,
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


def export_json(row: MissedPayrollBankExport) -> dict:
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
        for r in MissedPayrollBankExport.objects.filter(batch_id__in=list(batch_ids))
        .values("batch_id")
        .annotate(n=Count("id"), last=Max("exported_at"))
    }


def month_batches(kind: str, month: int, year: int, employees) -> list[dict]:
    """The month's batches that hold someone of `employees` (the caller's branch scope), newest first."""
    batches = list(
        MissedPayrollBatch.objects.filter(kind=kind, month=month, year=year, entries__employee__in=employees)
        .distinct()
        .order_by("-created_at", "-id")
    )
    counts = export_counts([b.id for b in batches])
    return [batch_json(b, counts.get(b.id, {})) for b in batches]


def batch_entries(batch: MissedPayrollBatch, employees) -> list[MissedPayroll]:
    """The batch's entries the caller may see, by employee code."""
    return list(
        batch.entries.select_related("employee__department", "employee__designation", "employee__branch", "batch")
        .filter(employee__in=employees)
        .order_by("employee__employee_code")
    )


def batch_detail(batch: MissedPayrollBatch, employees) -> dict:
    """The batch, its entries (who was paid, the net, what keeps them out of a bank file) and its bank-file history."""
    entries = batch_entries(batch, employees)
    history = list(batch.bank_exports.all())
    return {
        **batch_json(batch, {"count": len(history), "last": history[0].exported_at if history else None}),
        "entries": [
            {
                "entryId": e.id,
                "employeeId": e.employee_id,
                "code": e.employee.employee_code,
                "name": lists._name(e.employee),
                "net": float(e.net),
                "paidOn": _iso(e.paid_on),
                "bankIssue": lists._bank_issue(e.employee),
            }
            for e in entries
        ],
        "exports": [export_json(x) for x in history],
    }


def record_export(batch: MissedPayrollBatch, actor: str, file_name: str, rows: int, total: Decimal) -> None:
    """One more download of the batch's bank file in its history (nothing else changes)."""
    MissedPayrollBankExport.objects.create(
        batch=batch, exported_by=actor, file_name=file_name, rows=rows, total=Decimal(str(total))
    )
