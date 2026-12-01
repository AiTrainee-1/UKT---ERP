"""HR's side of what employees sent: the submissions of a form, one submission (existing vs new, field by field), the
decision on each field, a correction request, and "Apply to profile".

Rules (owner 2026-12-01)
- HR approves or rejects EACH field; a rejection needs a remark. A "same" answer (the employee confirmed the value on
  record) needs no decision.
- "Apply to profile" writes ONLY approved fields not written yet, in one transaction, after a dry run that lists the
  exact old -> new. Each write is audited (Activity Logs, sensitive values masked) and the replaced value is kept on the
  answer (applied_old_value). Rejected fields never touch the record; an empty value is never written.
- A correction request (remark, optional fields) sends the submission back: the employee's re-submission is version
  n + 1, carrying over the answers HR did not ask about (and every applied one).
- Deciding, asking for a correction and applying need the approval right forms_verify (hr_access.py; on top of Edit on
  reports.forms). A branch login sees and acts on its own unit's employees only.
"""

from __future__ import annotations

from django.db import transaction
from django.db.models import Count, Q

from .. import employee_fields as catalog
from ..audit_utils import log_action
from ..branch_scope import get_branch_scope
from . import files
from .common import DECIDABLE, FormsError, data_of, employee_ref, hr_name, iso, now
from .definitions import AUDIT_MODULE
from .public import _display

APPROVAL_KIND = "forms_verify"


# ─────────────────────────── status ───────────────────────────


def recompute_status(sub, values=None) -> str:
    """The submission's status from its answers (a correction request stands until the employee re-submits)."""
    if sub.status == "correction_requested":
        return sub.status
    rows = [v for v in (values if values is not None else sub.values.all()) if v.change_kind in DECIDABLE]
    if not rows:
        sub.status = "approved"
        return sub.status
    applied = [v for v in rows if v.applied_at]
    if any(v.decision == "pending" for v in rows):
        sub.status = "pending"  # something still waits for HR (a corrected answer next to applied ones too)
    elif applied:
        sub.status = "applied" if len(applied) == len(rows) else "partially_applied"
    elif all(v.decision == "rejected" for v in rows):
        sub.status = "rejected"
    elif all(v.decision == "approved" for v in rows):
        sub.status = "approved"
    else:
        sub.status = "partially_approved"
    return sub.status


def _history(sub, request, action: str, detail: str) -> None:
    sub.history = [*(sub.history or []), {"at": iso(now()), "by": hr_name(request), "action": action, "detail": detail}]


# ─────────────────────────── reading ───────────────────────────


def _scoped(qs, request):
    scope = get_branch_scope(request) if request is not None else None
    return qs.filter(employee__branch_id=scope) if scope is not None else qs


def submissions_queryset(form, request, *, status: str = "", q: str = "", include_superseded: bool = False):
    from ..models import FormSubmission

    qs = FormSubmission.objects.filter(form=form)
    if not include_superseded:
        qs = qs.filter(superseded_at__isnull=True)
    qs = _scoped(qs, request)
    if status:
        wanted = [s for s in str(status).split(",") if s in FormSubmission.STATUSES]
        if not wanted:
            raise FormsError("Unknown status.", "invalid", field="status")
        qs = qs.filter(status__in=wanted)
    q = (q or "").strip()
    if q:
        qs = qs.filter(
            Q(employee__employee_code__icontains=q)
            | Q(employee__first_name__icontains=q)
            | Q(employee__last_name__icontains=q)
        )
    return (
        qs.select_related("form", "employee", "employee__department", "employee__designation", "employee__branch")
        .defer("employee__photo_url")
        .annotate(
            n_values=Count("values", filter=Q(values__change_kind__in=DECIDABLE)),
            n_approved=Count("values", filter=Q(values__change_kind__in=DECIDABLE, values__decision="approved")),
            n_rejected=Count("values", filter=Q(values__change_kind__in=DECIDABLE, values__decision="rejected")),
            n_pending=Count("values", filter=Q(values__change_kind__in=DECIDABLE, values__decision="pending")),
            n_applied=Count("values", filter=Q(values__change_kind__in=DECIDABLE, values__applied_at__isnull=False)),
            n_all=Count("values"),
        )
        .order_by("-submitted_at", "-id")
    )


def row_json(sub) -> dict:
    emp = sub.employee
    ref = employee_ref(emp)
    return {
        "id": sub.id,
        "formId": sub.form_id,
        "formTitle": sub.form.title,
        "employee": ref,
        "status": sub.status,
        "version": sub.version,
        "submittedAt": iso(sub.submitted_at),
        "reviewedAt": iso(sub.reviewed_at),
        "reviewedBy": sub.reviewed_by or None,
        "appliedAt": iso(sub.applied_at),
        "appliedBy": sub.applied_by or None,
        "remark": sub.remark,
        "correctionRemark": sub.correction_remark,
        "superseded": sub.superseded_at is not None,
        "changedCount": getattr(sub, "n_values", None),
        "fieldCount": getattr(sub, "n_all", None),
        "approvedCount": getattr(sub, "n_approved", None),
        "rejectedCount": getattr(sub, "n_rejected", None),
        "pendingCount": getattr(sub, "n_pending", None),
        "appliedCount": getattr(sub, "n_applied", None),
    }


def get_submission(request, sid: int, *, lock: bool = False):
    from ..models import FormSubmission

    qs = FormSubmission.objects.select_related(
        "form", "employee", "employee__department", "employee__designation", "employee__branch"
    )
    if lock:
        qs = qs.select_for_update(of=("self",))
    sub = _scoped(qs, request).filter(pk=sid).first()
    if sub is None:
        raise FormsError("Submission not found.", "not_found", 404)
    return sub


def _may_verify(request) -> bool:
    from .. import hr_access

    return hr_access.approval_refusal(request, APPROVAL_KIND) is None if request is not None else True


def value_json(v, emp, *, reveal: bool) -> dict:
    spec = catalog.get(v.field_mapping) if v.field_mapping else None
    sensitive = bool(spec and spec.sensitive)
    current = catalog.read(emp, v.field_mapping) if spec is not None else None
    new_text = _display(v.new_value)
    out = {
        "id": v.id,
        "valueId": v.id,
        "fieldId": v.field_id,
        "label": v.field_label,
        "section": v.section_title,
        "type": v.field_type,
        "mapping": v.field_mapping,
        "sensitive": sensitive,
        "existing": _display(v.existing_value),
        "current": _display(current, spec) if spec is not None else None,
        "new": catalog.mask(new_text) if sensitive and new_text else new_text,
        "newValue": catalog.mask(new_text) if sensitive and new_text else new_text,
        "changeKind": v.change_kind,
        "decidable": v.change_kind in DECIDABLE,
        "decision": v.decision,
        "remark": v.remark,
        "decidedBy": v.decided_by or None,
        "decidedAt": iso(v.decided_at),
        "fileUrl": files.signed_url(v.id) if v.file else None,
        "fileName": v.file_name or None,
        "fileSize": v.file_size or None,
        "appliedAt": iso(v.applied_at),
        "appliedBy": v.applied_by or None,
    }
    if sensitive and reveal and v.change_kind in DECIDABLE and v.field_type != "file":
        # the full new value, only to the account that verifies it (it has to compare it with the proof)
        out["newFull"] = new_text
    return out


def detail_json(sub, request) -> dict:
    from ..models import FormSubmission

    reveal = _may_verify(request)
    values = list(sub.values.all().order_by("order", "id"))
    versions = list(
        FormSubmission.objects.filter(form_id=sub.form_id, employee_id=sub.employee_id)
        .order_by("version", "id")
        .values("id", "version", "status", "submitted_at", "superseded_at")
    )
    out = row_json(sub)
    out["employee"] = employee_ref(sub.employee, photo=True)
    out.update(
        {
            "formMode": sub.mode,
            "values": [value_json(v, sub.employee, reveal=reveal) for v in values],
            "history": list(sub.history or []),
            "correctionRemark": sub.correction_remark,
            "correctionFieldIds": list(sub.correction_field_ids or []),
            "correctionRequestedBy": sub.correction_requested_by or None,
            "correctionRequestedAt": iso(sub.correction_requested_at),
            "supersededAt": iso(sub.superseded_at),
            "previousId": sub.previous_id,
            "versions": [
                {
                    "id": r["id"],
                    "version": r["version"],
                    "status": r["status"],
                    "submittedAt": iso(r["submitted_at"]),
                    "superseded": r["superseded_at"] is not None,
                }
                for r in versions
            ],
            "changedCount": sum(1 for v in values if v.change_kind in DECIDABLE),
            "fieldCount": len(values),
            "approvedCount": sum(1 for v in values if v.change_kind in DECIDABLE and v.decision == "approved"),
            "rejectedCount": sum(1 for v in values if v.change_kind in DECIDABLE and v.decision == "rejected"),
            "pendingCount": sum(1 for v in values if v.change_kind in DECIDABLE and v.decision == "pending"),
            "appliedCount": sum(1 for v in values if v.change_kind in DECIDABLE and v.applied_at),
            "canDecide": reveal and sub.superseded_at is None and sub.status != "correction_requested",
            "canApply": reveal
            and sub.superseded_at is None
            and sub.status != "correction_requested"
            and any(v.change_kind in DECIDABLE and v.decision == "approved" and not v.applied_at for v in values),
        }
    )
    return out


# ─────────────────────────── decide ───────────────────────────


def _decision(raw) -> str:
    value = str(raw or "").strip().lower()
    value = {"approve": "approved", "reject": "rejected", "undo": "pending", "reset": "pending"}.get(value, value)
    if value not in ("approved", "rejected", "pending"):
        raise FormsError("A decision is approved or rejected.", "invalid")
    return value


def _open_for_review(sub) -> None:
    if sub.superseded_at is not None:
        raise FormsError("The employee has sent a newer version of this form: review that one.", "superseded", 409)
    if sub.status == "correction_requested":
        raise FormsError(
            "This submission is waiting for the employee's correction. Review the corrected version when it comes.",
            "correction_requested",
            409,
        )


@transaction.atomic
def decide(request, sid: int) -> object:
    sub = get_submission(request, sid, lock=True)
    _open_for_review(sub)
    data = data_of(request)
    remark = str(data.get("remark") or "").strip()[:1000]
    values = list(sub.values.all())
    by_field = {v.field_id: v for v in values if v.field_id}
    by_id = {v.id: v for v in values}
    changes: list[tuple] = []
    every = str(data.get("all") or "").strip()
    if every:
        decision = _decision(every)
        if decision == "pending":
            raise FormsError("all is approve or reject.", "invalid")
        for v in values:
            if v.change_kind in DECIDABLE and not v.applied_at:
                changes.append((v, decision, remark))
    for item in data.get("fields") or []:
        if not isinstance(item, dict):
            raise FormsError("fields is a list of {fieldId, decision, remark}.", "invalid")
        v = None
        if item.get("valueId") is not None:
            v = by_id.get(_int(item.get("valueId")))
        if v is None and item.get("fieldId") is not None:
            v = by_field.get(_int(item.get("fieldId")))
        if v is None:
            raise FormsError("One of the answers is not part of this submission.", "invalid")
        changes.append((v, _decision(item.get("decision")), str(item.get("remark") or "").strip()[:1000] or remark))
    if not changes:
        raise FormsError("Nothing to decide: send fields or all.", "invalid")
    errors: dict[str, str] = {}
    for v, decision, why in changes:
        key = str(v.field_id or v.id)
        if v.change_kind not in DECIDABLE:
            errors[key] = "The employee confirmed this value: there is nothing to decide."
        elif v.applied_at:
            errors[key] = "Already applied to the profile."
        elif decision == "rejected" and not why:
            errors[key] = "Give a reason for the rejection."
    if errors:
        raise FormsError("Some decisions could not be saved.", "invalid", 400, errors=errors)
    at, by = now(), hr_name(request)
    counts = {"approved": 0, "rejected": 0, "pending": 0}
    for v, decision, why in changes:
        v.decision = decision
        v.remark = why if decision != "pending" else ""
        v.decided_by = by if decision != "pending" else ""
        v.decided_at = at if decision != "pending" else None
        v.save(update_fields=["decision", "remark", "decided_by", "decided_at"])
        counts[decision] += 1
    sub.reviewed_by, sub.reviewed_at = by, at
    if remark:
        sub.remark = remark
    detail = ", ".join(f"{word} {counts[k]}" for k, word in (("approved", "approved"), ("rejected", "rejected"),
                                                               ("pending", "reset")) if counts[k])  # fmt: skip
    _history(sub, request, "decided", detail + (f" - {remark}" if remark else ""))
    recompute_status(sub, values)
    sub.save(update_fields=["status", "reviewed_by", "reviewed_at", "remark", "history"])
    log_action(
        request,
        "approve" if counts["approved"] and not counts["rejected"] else "update",
        AUDIT_MODULE,
        record_id=sub.id,
        description=f"Form '{sub.form.title}' of {sub.employee.employee_code}: {detail}",
        new_values={v.field_label: d for v, d, _ in changes},
    )
    return sub


def _int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


# ─────────────────────────── correction ───────────────────────────


@transaction.atomic
def request_correction(request, sid: int) -> object:
    sub = get_submission(request, sid, lock=True)
    if sub.superseded_at is not None:
        raise FormsError("The employee has sent a newer version of this form.", "superseded", 409)
    if sub.status == "applied":
        raise FormsError("Everything in this submission is already on the profile.", "already_applied", 409)
    data = data_of(request)
    remark = str(data.get("remark") or "").strip()[:1000]
    if not remark:
        raise FormsError("Tell the employee what to correct.", "invalid", field="remark")
    field_ids = [_int(x) for x in (data.get("fieldIds") or [])]
    field_ids = [x for x in field_ids if x]
    known = set(sub.form.fields.values_list("id", flat=True))
    unknown = [x for x in field_ids if x not in known]
    if unknown:
        raise FormsError("Some of the questions are not on this form.", "invalid", field="fieldIds")
    at, by = now(), hr_name(request)
    sub.status = "correction_requested"
    sub.correction_remark = remark
    sub.correction_field_ids = field_ids
    sub.correction_requested_by, sub.correction_requested_at = by, at
    sub.reviewed_by, sub.reviewed_at = by, at
    labels = list(sub.form.fields.filter(id__in=field_ids).values_list("label", flat=True)) if field_ids else []
    what = ", ".join(labels) if labels else "every question"
    _history(sub, request, "correction_requested", f"{what}: {remark}")
    sub.save(
        update_fields=[
            "status",
            "correction_remark",
            "correction_field_ids",
            "correction_requested_by",
            "correction_requested_at",
            "reviewed_by",
            "reviewed_at",
            "history",
        ]
    )
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=sub.id,
        description=f"Asked {sub.employee.employee_code} to correct form '{sub.form.title}' ({what}): {remark}",
    )
    return sub


# ─────────────────────────── apply ───────────────────────────


def _catalog_order(v) -> int:
    keys = list(catalog.CATALOG)
    return keys.index(v.field_mapping) if v.field_mapping in catalog.CATALOG else len(keys)


def _new_raw(v):
    """The value to write: the uploaded picture as a data: URL for the photo, else the answer."""
    if v.field_type == "file":
        return files.data_url(v) if v.file else None
    return v.new_value


def _plan(sub, emp) -> tuple[list, list, list]:
    """(writes, custom answers to accept, skipped) for the approved answers not applied yet."""
    writes, accept, skipped = [], [], []
    rows = [
        v for v in sub.values.all() if v.change_kind in DECIDABLE and v.decision == "approved" and v.applied_at is None
    ]
    for v in sorted(rows, key=_catalog_order):
        spec = catalog.get(v.field_mapping) if v.field_mapping else None
        if v.field_mapping is None:
            accept.append(v)
            continue
        if spec is None or not spec.writable or spec.write is None:
            skipped.append((v, "This profile field cannot be changed from a form."))
            continue
        if catalog.missing(v.new_value) and not (v.field_type == "file" and v.file):
            skipped.append((v, "The answer is empty: an empty value is never written."))
            continue
        writes.append((v, spec))
    return _requires_first(writes), accept, skipped


def _requires_first(writes: list) -> list:
    """The writes with every field after the one it requires (the college before the course, child 1 before child 2)."""
    keys = {spec.key for _v, spec in writes}
    out, placed, remaining = [], set(), list(writes)
    while remaining:
        ready = [w for w in remaining if not w[1].requires or w[1].requires not in keys or w[1].requires in placed]
        if not ready:
            return out + remaining
        for w in ready:
            out.append(w)
            placed.add(w[1].key)
            remaining.remove(w)
    return out


def _item(v, spec, old, new_value, *, reveal: bool) -> dict:
    new_text = _display(v.new_value) if v.field_type == "file" else _display(new_value)
    out = {
        "valueId": v.id,
        "fieldId": v.field_id,
        "label": v.field_label,
        "mapping": v.field_mapping,
        "sensitive": spec.sensitive,
        "old": _display(old, spec),
        "new": catalog.mask(new_text) if spec.sensitive and new_text else new_text,
    }
    if spec.sensitive and reveal and v.field_type != "file":
        out["newFull"] = new_text
    return out


def apply(request, sid: int, *, dry_run: bool) -> dict:
    if dry_run:
        sub = get_submission(request, sid)
        _open_for_review(sub)
        return _apply(request, sub, dry_run=True)
    with transaction.atomic():
        sub = get_submission(request, sid, lock=True)
        _open_for_review(sub)
        return _apply(request, sub, dry_run=False)


def _apply(request, sub, *, dry_run: bool) -> dict:
    from ..models import Employee

    if dry_run:
        emp = sub.employee
    else:
        emp = Employee.objects.select_for_update().get(pk=sub.employee_id)
    writes, accept, skipped = _plan(sub, emp)
    items, update_fields, done = [], set(), []
    written: set[str] = set()  # keys this run writes (a child's date of birth after the name written just before)
    at, by = now(), hr_name(request)
    history: dict[str, list[dict]] = {}  # the Employee Profile's change history, per profile section
    for v, spec in writes:
        old = catalog.read(emp, spec.key)
        if spec.requires and spec.requires not in written and catalog.missing(catalog.read(emp, spec.requires)):
            needed = catalog.get(spec.requires)
            skipped.append((v, f"Needs {needed.label if needed else spec.requires} on the profile first."))
            continue
        if dry_run:
            items.append(_item(v, spec, old, v.new_value, reveal=True))
            written.add(spec.key)
            continue
        try:
            new_value = _new_raw(v)
            before = catalog.profile_value(emp, spec.key)
            if v.field_type != "file" and catalog.same(spec.key, old, new_value):
                changed = False
            else:
                update_fields.update(catalog.write(emp, spec.key, new_value))
                changed = True
        except (catalog.FieldValueError, OSError, ValueError) as exc:
            skipped.append((v, str(exc) or "Could not be written."))
            continue
        items.append(_item(v, spec, old, v.new_value, reveal=True))
        v.applied_at, v.applied_by, v.applied_old_value = at, by, old
        done.append(v)
        written.add(spec.key)
        if changed:
            section, field = spec.profile
            after = catalog.profile_value(emp, spec.key)
            hide = catalog.mask if spec.sensitive else (lambda x: x)
            history.setdefault(section, []).append(
                {
                    "field": field,
                    "label": spec.label,
                    "old": hide(before) if before not in (None, "") else None,
                    "new": hide(after) if after not in (None, "") else None,
                    "source": f"Forms: {sub.form.title} (submission #{sub.id})",
                }
            )
    for v in accept:
        items.append(
            {
                "valueId": v.id,
                "fieldId": v.field_id,
                "label": v.field_label,
                "mapping": None,
                "sensitive": False,
                "old": None,
                "new": _display(v.new_value),
                "custom": True,
            }
        )
        if not dry_run:
            v.applied_at, v.applied_by = at, by
            done.append(v)
    skipped_json = [
        {"valueId": v.id, "fieldId": v.field_id, "label": v.field_label, "reason": reason} for v, reason in skipped
    ]
    if dry_run:
        return {
            "dryRun": True,
            "items": items,
            "skipped": skipped_json,
            "applied": 0,
            "status": sub.status,
            "message": (
                f"{len(items)} field{'s' if len(items) != 1 else ''} will be written to the profile."
                if items
                else "Nothing approved is waiting to be applied."
            ),
        }
    if not done:
        raise FormsError(
            "Nothing approved is waiting to be applied." if not skipped else skipped[0][1],
            "nothing_to_apply",
            409,
            skipped=skipped_json,
        )
    if update_fields:
        emp.save(update_fields=sorted(update_fields | {"updated_at"}))
    _record_history(request, emp, history, sub)
    for v in done:
        v.save(update_fields=["applied_at", "applied_by", "applied_old_value"])
    sub.applied_at, sub.applied_by = at, by
    recompute_status(sub)
    _history(sub, request, "applied", f"{len(done)} field{'s' if len(done) != 1 else ''} applied to the profile")
    sub.save(update_fields=["status", "applied_at", "applied_by", "history"])
    log_action(
        request,
        "update",
        AUDIT_MODULE,
        record_id=sub.id,
        description=f"Applied {len(done)} field(s) of form '{sub.form.title}' to {emp.employee_code}'s profile",
    )
    return {
        "dryRun": False,
        "items": items,
        "skipped": skipped_json,
        "applied": len(done),
        "status": sub.status,
        "message": f"{len(done)} field{'s' if len(done) != 1 else ''} applied to the profile.",
    }


def _record_history(request, emp, history: dict[str, list[dict]], sub) -> None:
    """Every written field in the Employee Profile's History (employee_profile.record_change: an EmployeeProfileChange
    row and its Activity Logs row, one per profile section), sensitive values masked. Without that module (or when it
    refuses), one Activity Logs row per section instead: a write is never left unaudited."""
    for section, changes in history.items():
        try:
            from ..employee_profile import record_change

            with transaction.atomic():  # a savepoint: a refusal there never spoils the apply's transaction
                record_change(request, emp, section, changes)
            continue
        except Exception:  # the audit falls back, the write stands
            pass
        log_action(
            request,
            "update",
            "employees",
            record_id=emp.id,
            description=(
                f"Profile - {section}: {', '.join(c['label'] for c in changes)} ({emp.employee_code}) "
                f"from Forms '{sub.form.title}' (submission #{sub.id})"
            ),
            old_values={c["label"]: c["old"] for c in changes},
            new_values={c["label"]: c["new"] for c in changes},
        )


# ─────────────────────────── files ───────────────────────────


def file_value(request, vid: int):
    """The answer whose file HR opens (held to the login's branch)."""
    from ..models import FormSubmissionValue

    qs = FormSubmissionValue.objects.select_related("submission")
    scope = get_branch_scope(request) if request is not None else None
    if scope is not None:
        qs = qs.filter(submission__employee__branch_id=scope)
    v = qs.filter(pk=vid).first()
    if v is None or not v.file:
        raise FormsError("File not found.", "not_found", 404)
    return v
