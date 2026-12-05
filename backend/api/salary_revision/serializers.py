"""The JSON of a salary change request (api-database-reference.md "Promotion & Increment")."""

from __future__ import annotations

from decimal import Decimal

from ..models import SalaryApprovalLink as L
from ..models import SalaryRevision as R
from . import links, periods
from .service import ROLE_LABELS, TYPE_LABELS, change_percent, full_name


def _iso(value):
    return value.isoformat() if value else None


def _num(value):
    return float(value) if value is not None else None


def status_label(rev: R) -> str:
    if rev.status == R.STATUS_APPROVED:
        return f"Approved - takes effect {periods.fmt_day(rev.effective_date)}"
    return dict(R.STATUSES)[rev.status]


def type_label(rev: R) -> str:
    return TYPE_LABELS.get(rev.revision_type, rev.revision_type)


def employee_json(emp) -> dict:
    from ..employee_photo import photo_link

    try:
        photo = photo_link(emp.pk, emp.photo_url) if emp.photo_url else None
    except Exception:
        photo = None
    return {
        "id": emp.pk,
        "code": emp.employee_code,
        "name": full_name(emp),
        "department": emp.department.name if emp.department_id and emp.department else None,
        "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        "branchName": emp.branch.name if emp.branch_id and emp.branch else None,
        "employmentType": emp.employment_type,
        "photoUrl": photo,
    }


def promotion_json(rev: R) -> dict | None:
    if rev.revision_type != R.TYPE_PROMOTION:
        return None
    return {
        "previousDepartment": rev.previous_department.name if rev.previous_department_id else None,
        "previousDesignation": rev.previous_designation.title if rev.previous_designation_id else None,
        "newDepartment": rev.new_department.name if rev.new_department_id else None,
        "newDesignation": rev.new_designation.title if rev.new_designation_id else None,
        "newDepartmentId": rev.new_department_id,
        "newDesignationId": rev.new_designation_id,
    }


def amounts_json(rev: R) -> dict:
    previous = Decimal(str(rev.previous_amount)) if rev.previous_amount is not None else None
    change = Decimal(str(rev.new_amount)) - (previous or Decimal("0"))
    pct = change_percent(previous, rev.new_amount)
    return {
        "previousAmount": _num(previous),
        "newAmount": _num(rev.new_amount),
        "changeAmount": float(change),
        "changePercent": float(pct) if pct is not None else None,
        "amountUnit": "month" if rev.kind == R.KIND_STAFF else "shift",
        "previousSplit": _split_json(rev, rev.previous_split),
        "newSplit": _split_json(rev, rev.new_split),
    }


def _split_json(rev: R, value):
    """A production split in today's shape ({shiftSalary, others}; an older eight-part record converted); staff as stored."""
    if rev.kind != R.KIND_PRODUCTION or value is None:
        return value
    from . import production_split

    return production_split.to_json(production_split.from_json(value))


def latest_link(rev: R) -> L | None:
    cached = getattr(rev, "_prefetched_objects_cache", {}).get("links")
    if cached is not None:
        rows = sorted(cached, key=lambda link: (link.created_at, link.pk), reverse=True)
        return rows[0] if rows else None
    return rev.links.order_by("-created_at", "-id").first()


def revision_json(rev: R, *, detail: bool = False) -> dict:
    approver = None
    if rev.approver_name or rev.approver_id:
        approver = {
            "id": rev.approver_id,
            "code": rev.approver.employee_code if rev.approver_id and rev.approver else None,
            "name": rev.approver_name,
            "role": rev.approver_role,
            "roleLabel": ROLE_LABELS.get(rev.approver_role, ""),
        }
    out = {
        "id": rev.pk,
        "kind": rev.kind,
        "type": rev.revision_type,
        "typeLabel": type_label(rev),
        "status": rev.status,
        "statusLabel": status_label(rev),
        "employee": employee_json(rev.employee),
        **amounts_json(rev),
        "effectiveDate": rev.effective_date.isoformat(),
        "effectiveFromLabel": periods.effective_label(rev.kind, rev.effective_date),
        "reason": rev.reason,
        "promotion": promotion_json(rev),
        "approver": approver,
        "requestedBy": rev.requested_by,
        "createdAt": _iso(rev.created_at),
        "submittedAt": _iso(rev.submitted_at),
        "decidedAt": _iso(rev.decided_at),
        "decidedBy": rev.decided_by or None,
        "decisionNote": rev.decision_note or None,
        "appliedAt": _iso(rev.applied_at),
        "cancelledAt": _iso(rev.cancelled_at),
        "cancelledBy": rev.cancelled_by or None,
        "cancelReason": rev.cancel_reason or None,
        "link": links.link_json(latest_link(rev)) if rev.status != R.STATUS_DRAFT else None,
        "trail": list(rev.trail or []),
        "canEdit": rev.status == R.STATUS_DRAFT,
        "canSubmit": rev.status == R.STATUS_DRAFT,
        "canCancel": rev.status in (R.STATUS_DRAFT, R.STATUS_PENDING),
        "canResend": rev.status == R.STATUS_PENDING,
        "payrollNote": periods.payroll_note(rev) if detail else None,
    }
    return out


def public_json(link: L, rev: R) -> dict:
    """What the approver sees on the public page (no internal ids beyond the request number, no trail)."""
    from .. import email_service
    from ..models import PayrollSettings
    from . import service

    state = rev.status
    if link.used_at is None and rev.status != R.STATUS_PENDING:
        state = rev.status
    elif link.used_at is not None and rev.status == R.STATUS_PENDING:
        state = "used"
    can_decide = link.used_at is None and rev.status == R.STATUS_PENDING
    blocked = service.approval_block(rev) if can_decide else None
    history = (
        R.objects.filter(employee_id=rev.employee_id, kind=rev.kind, status__in=R.IN_FORCE_STATUSES)
        .exclude(pk=rev.pk)
        .order_by("-effective_date", "-id")[:10]
    )
    try:
        company = email_service.company_name(PayrollSettings.get())
    except Exception:
        company = "UK Textiles"
    emp = rev.employee
    return {
        "company": company,
        "state": state,
        "canDecide": can_decide,
        "canApprove": can_decide and blocked is None,
        "blockedReason": (
            f"This request can no longer be approved: {blocked} You can still reject it; HR has to raise a new one."
            if blocked
            else None
        ),
        "expiresAt": _iso(link.expires_at),
        "approver": {"name": rev.approver_name, "roleLabel": ROLE_LABELS.get(rev.approver_role, "Approver")},
        "request": {
            "id": rev.pk,
            "kind": rev.kind,
            "type": rev.revision_type,
            "typeLabel": type_label(rev),
            "employee": {
                "code": emp.employee_code,
                "name": full_name(emp),
                "department": emp.department.name if emp.department_id and emp.department else None,
                "designation": emp.designation.title if emp.designation_id and emp.designation else None,
                "branchName": emp.branch.name if emp.branch_id and emp.branch else None,
            },
            **amounts_json(rev),
            "effectiveDate": rev.effective_date.isoformat(),
            "effectiveFromLabel": periods.effective_label(rev.kind, rev.effective_date),
            "reason": rev.reason,
            "requestedBy": rev.requested_by,
            "createdAt": _iso(rev.created_at),
            "promotion": promotion_json(rev),
            "decidedAt": _iso(rev.decided_at),
            "decidedBy": rev.decided_by or None,
            "decisionNote": rev.decision_note or None,
        },
        "history": [
            {
                "effectiveDate": h.effective_date.isoformat(),
                "typeLabel": type_label(h),
                "previousAmount": _num(h.previous_amount),
                "newAmount": _num(h.new_amount),
                "changePercent": (
                    float(change_percent(h.previous_amount, h.new_amount))
                    if change_percent(h.previous_amount, h.new_amount) is not None
                    else None
                ),
                "approvedBy": h.decided_by or None,
                "status": h.status,
            }
            for h in history
        ],
    }
