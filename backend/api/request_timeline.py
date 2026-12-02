"""
Requests hub: who to call about a request and where it stands, step by step (owner brief 2026-12-02).

Every item of GET /api/hr-requests (the plain list, a page and `focusItem`) carries two additive blocks, built here and
nowhere else (hr_requests_views._with_timelines):

    contact:  {employeePhone, hod: {id, code, managerId, name, phone, designation} | null, hodNote}
    timeline: {status, statusLabel, submitted {at, by {name, role}}, steps [...], current {...} | null,
               totalSeconds, totalText, finishedAt, remarks}

The full contract is in api-database-reference.md ("Requests hub: contact + approval timeline").

Who the Department Head is: the approval engine's own answer (hod_scope.effective_owner_map: the one active HOD each
employee reports to, with HR's carve-outs). A head is never their own HOD here (a head never decides their own request),
so `hod` is null then and `hodNote` says why. Phones are the Employee records' own `phone`.

Where a request stands: the pipeline's steps as approval.progress reports them (the item's own `approval` block, never
worked out twice), with the approval trail for who / when / remark, and the request's own columns (*_reviewed_at,
reviewed_at, handled_at, decided_at, approved_at ...) filling what an older row's trail does not hold. A time that is
nowhere is null, never guessed. Every step of the kind's pipeline is listed in order; a role that is not part of the
kind's pipeline at all is listed as `not_required` (the Department Head before, HR after), so every kind reads
Submitted -> Department Head -> HR -> done. A decision made outside the pipeline (HR assigning a compensation claim, the
compensation expiry job) is a step of its own after the pipeline's. Resignations add Management's step when Settings ->
Offboarding sent one to the MD; an advance inside a Settlement Automation batch says which stage of that workflow holds it.

Cost: a fixed number of queries for a whole response (the HODs of every listed employee at once, and the settlement
batches of the waiting advances when there are any); nothing per row. Nothing here writes.
"""

from __future__ import annotations

import datetime as dt
import logging
from dataclasses import dataclass

from django.utils import timezone

from . import approval_workflow as approval
from .clock import FACTORY_TZ

logger = logging.getLogger(__name__)

HOD, HR = approval.HOD, approval.HR
MD = "md"
SYSTEM = "system"
EMPLOYEE = "employee"

ROLE_LONG = {HOD: "Department Head", HR: "HR", MD: "Management", SYSTEM: "System", EMPLOYEE: "Employee"}
# the role spellings the request tables keep (approver_role / reviewer_role / rejected_by)
LEGACY_ROLES = {"dept_head": HOD, "hod": HOD, "hr": HR, "system": SYSTEM, "md": MD}

DECIDED = ("approved", "rejected")
# the kinds whose rows from before the approval trail are rebuilt from per-role stamps (approval._legacy_hod_hr_stamps)
LEGACY_STAMP_KINDS = ("missing_punch", "on_duty")
# stored statuses that mean "approved" beyond "approved" itself
APPROVED_STATUSES = {
    "on_duty": ("approved", "active", "completed"),
    "advance": ("approved", "closed"),
}

NO_HOD_NOTE = "No Department Head is assigned to this employee."
SELF_HOD_NOTE = "The employee is their own Department Head (a head never decides their own request)."
NOT_RECORDED = "Not recorded: decided before each approval step was kept."
EXPIRED_LABEL = "Expired (its claim window ended)"
CANCELLED_LABEL = "Cancelled (the On-Duty request was rejected)"
REQUEST_STATUS_NOTE = {"in_review": "In review", "more_info": "More info needed"}


# ─────────────────────────── small helpers ───────────────────────────


def as_datetime(value) -> dt.datetime | None:
    """A datetime or the ISO text an approval trail keeps, timezone-aware; None when there is none or it can't be read."""
    if not value:
        return None
    if isinstance(value, str):
        try:
            value = dt.datetime.fromisoformat(value)
        except ValueError:
            return None
    if not isinstance(value, dt.datetime):
        return None
    if timezone.is_naive(value):
        value = timezone.make_aware(value, dt.UTC)
    return value


def ist_iso(value) -> str | None:
    """ISO with the India offset (+05:30), to the second."""
    value = as_datetime(value)
    return value.astimezone(FACTORY_TZ).replace(microsecond=0).isoformat() if value else None


def duration_text(seconds) -> str | None:
    """86400 + 3 h -> '1 day 3 h', 5 h -> '5 h', 2 h 40 min -> '2 h 40 min', 45 min -> '45 min'."""
    if seconds is None:
        return None
    seconds = max(0, int(seconds))
    days, rest = divmod(seconds, 86400)
    hours, rest = divmod(rest, 3600)
    minutes = rest // 60
    if days:
        text = f"{days} day{'' if days == 1 else 's'}"
        return f"{text} {hours} h" if hours else text
    if hours:
        return f"{hours} h {minutes} min" if minutes else f"{hours} h"
    return f"{minutes} min" if minutes else "under a minute"


def _seconds(start: dt.datetime | None, end: dt.datetime | None) -> int | None:
    if start is None or end is None:
        return None
    return max(0, int((end - start).total_seconds()))


def _phone(text) -> str | None:
    text = (text or "").strip()
    return text or None


def _name(emp) -> str:
    return f"{emp.first_name} {emp.last_name}".strip()


def _legacy_role(raw) -> str | None:
    return LEGACY_ROLES.get(str(raw or "").strip().lower()) if raw else None


def _clean(text) -> str | None:
    text = (text or "").strip() if isinstance(text, str) else text
    return text or None


# ─────────────────────────── the Department Head ───────────────────────────


@dataclass(frozen=True)
class Head:
    manager: object | None  # the DepartmentManager (with its employee and designation), or None
    note: str | None = None  # why there is none

    @property
    def name(self) -> str | None:
        return _name(self.manager.employee) if self.manager is not None else None

    @property
    def phone(self) -> str | None:
        return _phone(self.manager.employee.phone) if self.manager is not None else None


def heads_for(employee_ids) -> dict[int, Head]:
    """{employee_id: Head} for every listed employee in a fixed number of queries (the approval engine's one-HOD rule)."""
    from .hod_scope import effective_owner_map
    from .models import DepartmentManager

    ids = {int(i) for i in employee_ids}
    if not ids:
        return {}
    owner = effective_owner_map(ids)
    managers = {}
    if owner:
        managers = {
            m.id: m
            for m in DepartmentManager.objects.filter(pk__in=set(owner.values()))
            .select_related("employee", "employee__designation")
            .defer("employee__photo_url")
        }
    out = {}
    for emp_id in ids:
        m = managers.get(owner.get(emp_id))
        if m is None:
            out[emp_id] = Head(None, NO_HOD_NOTE)
        elif m.employee_id == emp_id:
            out[emp_id] = Head(None, SELF_HOD_NOTE)
        else:
            out[emp_id] = Head(m)
    return out


def contact_json(emp, head: Head) -> dict:
    hod = None
    m = head.manager
    if m is not None:
        he = m.employee
        hod = {
            "id": he.id,
            "code": he.employee_code,
            "managerId": m.id,
            "name": _name(he),
            "phone": _phone(he.phone),
            "designation": he.designation.title if he.designation_id and he.designation else None,
        }
    return {"employeePhone": _phone(emp.phone), "hod": hod, "hodNote": head.note}


# ─────────────────────────── what the request's own columns say ───────────────────────────


@dataclass(frozen=True)
class Stamp:
    """One decision as a request table's own columns keep it."""

    role: str | None  # hod | hr | md | system | None (the table does not say who)
    decision: str | None  # approved | rejected
    by: str | None
    at: dt.datetime | None
    comment: str | None


def _decision_of_status(key: str, status) -> str | None:
    if status == "rejected":
        return "rejected"
    if status in APPROVED_STATUSES.get(key, ("approved",)):
        return "approved"
    return None


def _stamps(key: str, obj) -> list[Stamp]:
    """The decisions a request's own columns record (the fallback for what the approval trail does not hold)."""
    status = getattr(obj, "status", None)
    final = _decision_of_status(key, status)
    out: list[Stamp] = []
    if key in ("leave", "permission"):
        if final:
            out.append(Stamp(_legacy_role(obj.approver_role), final, obj.approved_by, None, obj.hr_comment))
    elif key == "casual_leave":
        if final:
            out.append(
                Stamp(_legacy_role(obj.reviewer_role), final, obj.reviewed_by, obj.reviewed_at, obj.review_comment)
            )
    elif key == "outpass":
        if final:
            out.append(
                Stamp(_legacy_role(obj.approver_role), final, obj.approved_by, obj.approved_at, obj.review_comment)
            )
    elif key in ("attendance_correction", "holiday_work", "compensation_placement"):
        if final:
            out.append(Stamp(None, final, obj.reviewed_by, obj.reviewed_at, obj.review_comment))
    elif key in ("missing_punch", "on_duty", "birthday_compensation"):
        hr_done = bool(obj.hr_reviewed_by)
        if obj.hod_reviewed_by or obj.hod_reviewed_at:
            hod_decision = "rejected" if (status == "rejected" and not hr_done) else "approved"
            out.append(Stamp(HOD, hod_decision, obj.hod_reviewed_by, obj.hod_reviewed_at, obj.hod_review_comment))
        if hr_done:
            out.append(Stamp(HR, final or "approved", obj.hr_reviewed_by, obj.hr_reviewed_at, obj.hr_review_comment))
    elif key == "on_duty_punch":
        if final:
            out.append(Stamp(HR, final, obj.hr_reviewed_by, obj.hr_reviewed_at, obj.hr_review_comment))
    elif key == "request":
        if final:
            out.append(Stamp(HR, final, obj.handled_by, obj.handled_at, obj.hr_notes))
    elif key == "resignation":
        if obj.dept_head_status in DECIDED or obj.dept_head_approved_at:
            head = obj.dept_head if obj.dept_head_id else None
            out.append(
                Stamp(
                    HOD,
                    obj.dept_head_status if obj.dept_head_status in DECIDED else "approved",
                    _name(head) if head is not None else None,
                    obj.dept_head_approved_at,
                    obj.dept_head_comment,
                )
            )
        if status == "approved":
            out.append(Stamp(None, "approved", obj.approved_by, obj.approved_at, obj.hr_comment))
        elif status == "rejected" and _legacy_role(obj.rejected_by) == HR:
            out.append(Stamp(HR, "rejected", None, None, obj.hr_comment))
    elif key == "advance":
        if final:
            at = obj.approved_at if final == "approved" else None
            out.append(Stamp(HR, final, obj.approved_by, at or obj.decided_at, obj.decision_remark))
    return out


def _stamp_for(stamps: list[Stamp], roles, decision: str | None = None, *, final: bool = False) -> Stamp | None:
    """The stamp of one of `roles` (with `decision`, when given); else, for the request's final decision, the stamp that
    does not say whose it is."""
    for s in stamps:
        if s.role in roles and (decision is None or s.decision in (None, decision)):
            return s
    if final:
        for s in stamps:
            if s.role is None and (decision is None or s.decision in (None, decision)):
                return s
    return None


# ─────────────────────────── the timeline ───────────────────────────


def _final_status(key: str, obj, hub_status: str) -> str:
    """pending | approved | rejected | withdrawn | cancelled | expired."""
    status = getattr(obj, "status", None)
    if key == "birthday_compensation" and status == "withdrawn":
        return "withdrawn"
    if key == "resignation" and status == "rejected" and obj.rejected_by == "withdrawn":
        return "withdrawn"
    if hub_status == "pending":
        return "pending"
    if key == "resignation" and status == "approved" and obj.md_status == "pending":
        return "pending"  # approved by the pipeline, waiting for Management (Settings -> Offboarding)
    if status == "rejected":
        if key in ("holiday_work", "compensation_placement") and _expired(obj):
            return "expired"
        if key == "on_duty_punch" and str(obj.hr_review_comment or "").startswith("Voided automatically"):
            return "cancelled"
        return "rejected"
    return "rejected" if hub_status == "rejected" else "approved"


def _expired(claim) -> bool:
    """A compensation claim the expiry job cancelled when its claim window ended (comp_expiry.py)."""
    try:
        from .comp_expiry import SYSTEM_ACTOR
    except ImportError:  # pragma: no cover - the module is always there
        SYSTEM_ACTOR = "System (compensation expiry)"
    if claim.reviewed_by == SYSTEM_ACTOR:
        return True
    return any(e.get("role") == SYSTEM and e.get("decision") == "rejected" for e in (claim.approval_trail or []))


def _submitted_by(key: str, obj, entries: list[dict]) -> dict:
    emp = obj.employee
    if key == "attendance_correction":
        return {"name": _clean(obj.requested_by) or "HR", "role": HR}
    if key in ("holiday_work", "compensation_placement", "birthday_compensation"):
        if (obj.raised_by_role or HR) == EMPLOYEE:
            return {"name": _clean(obj.requested_by) or _name(emp), "role": EMPLOYEE}
        return {"name": _clean(obj.requested_by) or "HR", "role": HR}
    if key == "advance":
        if obj.applied_by == EMPLOYEE:
            return {"name": _name(emp), "role": EMPLOYEE}
        return {"name": "HR", "role": HR}
    if key == "resignation" and obj.source == "hr_offline":
        return {"name": _clean(obj.registered_by) or "HR", "role": HR}
    if any(e.get("via") == "attendance_correction" for e in entries):
        # made by an approved attendance correction HR raised (attendance_edit.py)
        return {"name": "HR", "role": HR, "via": "attendance_correction"}
    return {"name": _name(emp), "role": EMPLOYEE}


def _role_of_entry(e: dict) -> str | None:
    role = e.get("role")
    if e.get("auto") or role == SYSTEM:
        return SYSTEM
    return _legacy_role(role) or role


def _steps_key(roles) -> str:
    return "_or_".join(roles)


def _steps_label(roles) -> str:
    return " or ".join(ROLE_LONG.get(r, str(r).upper()) for r in roles)


def _waiting_label(roles) -> str:
    roles = tuple(roles)
    if HOD in roles and HR in roles:
        return "Waiting for the Department Head or HR"
    if roles == (HOD,):
        return "Waiting for the Department Head"
    if roles == (HR,):
        return "Waiting for HR"
    if roles == (MD,):
        return "Waiting for management"
    return f"Waiting for {_steps_label(roles)}"


def _new_step(key, label, roles, state, *, mandatory=False) -> dict:
    """One step; `mandatory` is true only for a mandatory step of the pipeline (or Management's, once required)."""
    return {
        "key": key,
        "label": label,
        "roles": list(roles),
        "mandatory": mandatory,
        "state": state,
        "actor": None,
        "expected": None,
        "at": None,  # a datetime until the block is finished
        "waitedSeconds": None,
        "waitedText": None,
        "comment": None,
    }


def _fill(step: dict, *, state: str, role: str | None, by, at, comment) -> None:
    step["state"] = state
    step["actor"] = {"name": _clean(by), "role": role} if (by or role) else None
    step["at"] = as_datetime(at)
    step["comment"] = _clean(comment)


def _fill_from_entry(step: dict, e: dict, stamps: list[Stamp], *, final: bool) -> None:
    role = _role_of_entry(e)
    stamp = _stamp_for(stamps, (role, e.get("role")), e.get("decision"), final=final)
    _fill(
        step,
        state=e["decision"],
        role=role,
        by=e.get("by") or (stamp.by if stamp else None),
        at=e.get("at") or (stamp.at if stamp else None),
        comment=e.get("comment") or (stamp.comment if stamp else None),
    )


def _fill_from_stamp(step: dict, stamp: Stamp, state: str, roles) -> None:
    role = stamp.role or (roles[0] if len(roles) == 1 else None)
    if role == HR and str(stamp.by or "").strip() == "Automatic rejection":
        role = SYSTEM
    _fill(step, state=state, role=role, by=stamp.by, at=stamp.at, comment=stamp.comment)


def _expected(roles, head: Head, flag: str | None) -> tuple[dict | None, str | None]:
    """(who must act on a step with these roles, a note about them)."""
    roles = tuple(roles)
    if roles == (MD,):
        return {"name": "Management", "phone": None, "role": MD}, None
    has_hod, has_hr = HOD in roles, HR in roles
    note = None
    if has_hod and head.manager is None:
        note = head.note
    elif has_hod and flag and not getattr(head.manager, flag, True):
        switch = flag.replace("_", " ")
        note = f"{head.name}'s HOD Assignment switch '{switch}' is off: they cannot decide this kind of request."
    if has_hod and has_hr:
        if head.manager is None:
            return {"name": "HR", "phone": None, "role": HR}, note
        return {"name": f"{head.name} or HR", "phone": head.phone, "role": _steps_key(roles)}, note
    if has_hod:
        if head.manager is None:
            return None, note
        return {"name": head.name, "phone": head.phone, "role": HOD}, note
    if has_hr:
        return {"name": "HR", "phone": None, "role": HR}, None
    return None, None


SETTLEMENT_OWNER = {
    "md_review": ("Managing Director", MD),
    "auditor_review": ("Auditor", "auditor"),
}


def build(key: str, obj, item: dict, head: Head, now: dt.datetime, batch_item=None) -> dict:
    """The `timeline` block of one hub item (`item` is the hub row: its `status` and `approval` are read, not rebuilt)."""
    prog = item.get("approval") or approval.progress(key, obj)
    workflow = prog.get("workflow") or key
    status = _final_status(key, obj, item.get("status") or "pending")
    pending = status == "pending"
    trail = approval.trail_of(workflow, obj) if approval.adapter(workflow) else []
    entries = [e for e in trail if isinstance(e, dict) and e.get("decision") in DECIDED]
    if (
        key in LEGACY_STAMP_KINDS
        and getattr(obj, "approval_trail", None) is None
        and getattr(obj, "status", None) == "rejected"
        and entries
        and not any(e["decision"] == "rejected" for e in entries)
    ):
        # a row decided before the trail existed: the engine rebuilds its stamps as approvals, but the last one rejected it
        entries[-1] = {**entries[-1], "decision": "rejected"}
    stamps = _stamps(key, obj)
    defn = approval.definition(workflow)
    submitted_at = as_datetime(getattr(obj, "created_at", None))

    # ── the pipeline's steps, from approval.progress ──
    used: set[int] = set()
    last_rejection = next((i for i in range(len(entries) - 1, -1, -1) if entries[i]["decision"] == "rejected"), None)
    final_entry = len(entries) - 1 if entries and not pending else None
    steps: list[dict] = []
    for st in prog.get("steps") or []:
        roles = tuple(st.get("roles") or ())
        step = _new_step(
            _steps_key(roles), _steps_label(roles), roles, st.get("state"), mandatory=st.get("mandatory", True)
        )
        state = st.get("state")
        index = None
        rejection_here = (
            last_rejection is not None and last_rejection not in used and entries[last_rejection].get("role") in roles
        )
        if state == "approved":
            index = next(
                (
                    i
                    for i, e in enumerate(entries)
                    if i not in used and e["decision"] == "approved" and e.get("role") in roles
                ),
                None,
            )
            if index is None and rejection_here:
                index = last_rejection  # see the legacy correction above
        elif state == "rejected" and last_rejection is not None and last_rejection not in used:
            index = last_rejection
        elif state in ("pending", "waiting") and not pending and rejection_here:
            index = last_rejection
        if index is not None:
            used.add(index)
            _fill_from_entry(step, entries[index], stamps, final=index == final_entry)
        elif state in DECIDED:
            # a fixed HR-only kind (no trail) or an older row: the table's own columns
            stamp = _stamp_for(stamps, roles, state, final=True)
            if stamp is not None:
                _fill_from_stamp(step, stamp, state, roles)
        steps.append(step)

    # ── decisions made outside the pipeline (HR assigning a claim, the expiry job, a changed pipeline) ──
    extra: list[dict] = []
    for i, e in enumerate(entries):
        if i in used:
            continue
        role = _role_of_entry(e)
        step = _new_step(role or "other", ROLE_LONG.get(role, "Other"), (role,) if role else (), e["decision"])
        _fill_from_entry(step, e, stamps, final=i == final_entry)
        step["outside"] = True
        extra.append(step)
    directly = next((s for s in extra if s["state"] == "approved"), None)

    # ── older rows without a trail: their decision is in the table's own columns ──
    has_trail_decision = bool(entries)
    if (
        not has_trail_decision
        and status in ("rejected", "cancelled")
        and not any(s["state"] == "rejected" for s in steps)
    ):
        stamp = next((s for s in stamps if s.decision == "rejected"), None)
        if stamp is not None:
            target = next((s for s in steps if stamp.role and stamp.role in s["roles"]), None)
            target = target or next((s for s in steps if s["state"] not in ("approved", "skipped")), None)
            if target is not None:
                _fill_from_stamp(target, stamp, "rejected", tuple(target["roles"]))

    # ── states and notes of the steps nobody decided ──
    rejecting = next((s for s in steps + extra if s["state"] == "rejected"), None)
    for idx, step in enumerate(steps):
        if step["state"] in DECIDED:
            continue
        roles = tuple(step["roles"])
        if pending:
            if step["state"] in ("pending", "waiting"):
                step["expected"], note = _expected(roles, head, defn.hod_flag)
                if not step["mandatory"] and idx + 1 < len(steps):
                    later = _steps_label(steps[idx + 1]["roles"])
                    note = " ".join(filter(None, [note, f"Optional step: {later} can decide without waiting for it."]))
                step["comment"] = step["comment"] or note
            elif step["state"] == "skipped":
                step["comment"] = _skip_reason(step, steps[idx + 1 :], entries, directly)
            continue
        if status == "approved":
            reason = _skip_reason(step, steps[idx + 1 :], entries, directly)
            if reason is None and not has_trail_decision:
                stamp = _stamp_for(stamps, roles, "approved", final=idx == len(steps) - 1)
                if stamp is not None:
                    _fill_from_stamp(step, stamp, "approved", roles)
                    continue
            step["state"] = "skipped"
            step["comment"] = reason or NOT_RECORDED
            continue
        # rejected / withdrawn / expired / cancelled before this step was reached
        step["state"] = "skipped"
        step["comment"] = f"Not reached: {_ended_text(status, rejecting)}."

    # ── the roles this kind's pipeline never has ──
    in_pipeline = {r for s in steps for r in s["roles"]}
    decided_outside = {r for s in extra for r in s["roles"]}
    if HOD not in in_pipeline and HOD not in decided_outside:
        step = _new_step(HOD, ROLE_LONG[HOD], (HOD,), "not_required")
        step["comment"] = f"Not a step of the {defn.label} approval."
        steps.insert(0, step)
    tail_hr = None
    if HR not in in_pipeline and HR not in decided_outside:
        tail_hr = _new_step(HR, ROLE_LONG[HR], (HR,), "not_required")
        tail_hr["comment"] = f"Not a step of the {defn.label} approval."
    steps.extend(s for s in extra if s["roles"] != [SYSTEM])
    if tail_hr is not None:
        steps.append(tail_hr)

    # ── Management (a resignation Settings -> Offboarding sent to the MD) ──
    if key == "resignation" and obj.md_status in ("pending", "approved", "rejected"):
        md = _new_step(MD, ROLE_LONG[MD], (MD,), obj.md_status, mandatory=True)
        if obj.md_status in DECIDED:
            _fill(md, state=obj.md_status, role=MD, by=obj.md_by, at=obj.md_at, comment=obj.md_comment)
        elif pending:
            md["expected"] = {"name": "Management", "phone": None, "role": MD}
        else:
            md["state"] = "skipped"
            md["comment"] = f"Not reached: {_ended_text(status, rejecting)}."
        steps.append(md)
    steps.extend(s for s in extra if s["roles"] == [SYSTEM])

    # ── an advance inside a Settlement Automation batch: the workflow's stage holds it ──
    settlement = None
    if key == "advance" and pending and batch_item is not None:
        settlement = _settlement_note(batch_item)
        hr_step = next((s for s in steps if s["state"] == "pending"), None)
        if hr_step is not None:
            hr_step["comment"] = settlement["comment"]
            hr_step["expected"] = settlement["expected"]

    # ── how long each step waited ──
    prev, current = submitted_at, None
    for step in steps:
        if step["state"] in DECIDED:
            step["waitedSeconds"] = _seconds(prev, step["at"])
            prev = step["at"]  # unknown when the step's own time is: the next wait is unknown too
        elif step["state"] == "pending" and current is None:
            step["waitedSeconds"] = _seconds(prev, now)
            current = (step, prev)
        step["waitedText"] = duration_text(step["waitedSeconds"])

    # ── the request as a whole ──
    finished_at = None
    if status == "withdrawn":
        finished_at = as_datetime(obj.withdrawn_at)
    elif not pending:
        ends = [s for s in steps if s["state"] in DECIDED]
        if status == "approved":
            finished_at = ends[-1]["at"] if ends else None
        else:
            finished_at = (rejecting or (ends[-1] if ends else {})).get("at")
    remarks = None
    for s in steps:
        if s["state"] in DECIDED and s["comment"]:
            remarks = s["comment"]
    if status == "withdrawn":
        remarks = _withdrawal_remark(key, obj) or remarks

    current_json = None
    if pending:
        open_seconds = _seconds(submitted_at, now)
        if current is not None:
            step, since = current
            pending_seconds = _seconds(since, now)
            label = settlement["label"] if settlement else _waiting_label(step["roles"])
            current_json = {
                "stepKey": step["key"],
                "label": label,
                "expected": step["expected"],
                "since": ist_iso(since),
            }
        else:
            pending_seconds = open_seconds
            current_json = {"stepKey": None, "label": "Waiting for a decision", "expected": None}
            current_json["since"] = ist_iso(submitted_at)
        current_json.update(
            {
                "pendingSeconds": pending_seconds,
                "pendingText": duration_text(pending_seconds),
                "pendingDays": pending_seconds // 86400 if pending_seconds is not None else None,
                # additive: since the request was submitted (the whole wait, every step so far)
                "openSeconds": open_seconds,
                "openText": duration_text(open_seconds),
                "openDays": open_seconds // 86400 if open_seconds is not None else None,
            }
        )
    total = None if pending else _seconds(submitted_at, finished_at)

    for s in steps:
        s["at"] = ist_iso(s["at"])
        s.pop("outside", None)
    return {
        "status": status,
        "statusLabel": _status_label(key, obj, status, current_json, rejecting),
        "submitted": {"at": ist_iso(submitted_at), "by": _submitted_by(key, obj, trail)},
        "steps": steps,
        "current": current_json,
        "totalSeconds": total,
        "totalText": duration_text(total),
        "finishedAt": ist_iso(finished_at),
        "remarks": remarks,
    }


def _skip_reason(step: dict, later: list[dict], entries: list[dict], directly: dict | None) -> str | None:
    """Why the pipeline skipped a step, when it really did (None when nothing says so)."""
    roles = set(step["roles"])
    for e in entries:
        if e.get("decision") == "approved" and roles & set(e.get("skipped") or ()):
            return f"Skipped: {ROLE_LONG.get(_role_of_entry(e), 'HR')} decided directly."
    if directly is not None:
        return f"Skipped: {ROLE_LONG.get(directly['actor']['role'] if directly['actor'] else None, 'HR')} decided directly."
    if not step["mandatory"]:
        after = next((s for s in later if s["state"] == "approved"), None)
        if after is not None:
            who = ROLE_LONG.get((after["actor"] or {}).get("role"), after["label"])
            return f"Skipped (optional step): {who} decided directly."
    return None


def _ended_text(status: str, rejecting: dict | None) -> str:
    if status == "withdrawn":
        return "the request was withdrawn first"
    if status == "expired":
        return "the request expired first"
    if status == "cancelled":
        return "the request was cancelled first"
    role = ((rejecting or {}).get("actor") or {}).get("role")
    if role == SYSTEM:
        return "the request was rejected automatically first"
    who = {HOD: "the Department Head", HR: "HR", MD: "management"}.get(role)
    return f"rejected by {who} first" if who else "the request was rejected first"


def _status_label(key: str, obj, status: str, current: dict | None, rejecting: dict | None) -> str:
    if status == "pending":
        label = current["label"] if current else "Waiting for a decision"
        note = REQUEST_STATUS_NOTE.get(getattr(obj, "status", None)) if key == "request" else None
        return f"{label} · {note}" if note else label
    if status == "approved":
        return "Approved"
    if status == "withdrawn":
        return "Withdrawn"
    if status == "expired":
        return EXPIRED_LABEL
    if status == "cancelled":
        return CANCELLED_LABEL
    role = ((rejecting or {}).get("actor") or {}).get("role")
    if role == SYSTEM:
        return "Rejected automatically"
    if role == HOD:
        return "Rejected by the Department Head"
    if role == HR:
        return "Rejected by HR"
    if role == MD:
        return "Rejected by management"
    return "Rejected"


def _withdrawal_remark(key: str, obj) -> str | None:
    if key == "resignation":
        return _clean(obj.withdrawal_comment) or _clean(obj.withdrawal_reason)
    return None


def _settlement_note(item) -> dict:
    """Where an advance stands inside its Settlement Automation batch (the HR step is decided by that workflow)."""
    batch = item.batch
    stage = dict(batch.STAGES).get(batch.stage, batch.stage)
    month = dt.date(batch.year, batch.month, 1).strftime("%b %Y") if batch.year and batch.month else ""
    who, role = SETTLEMENT_OWNER.get(batch.stage, ("HR", HR))
    return {
        "label": f"In the settlement workflow · {stage}",
        "comment": f"Decided in the {month} settlement workflow (batch {batch.number}): {stage}.".replace("  ", " "),
        "expected": {"name": who, "phone": None, "role": role},
    }


def _batch_items(rows) -> dict[int, object]:
    """{advance_id: SettlementBatchItem} for the waiting advances among the rows (one query, only when there are any)."""
    ids = [obj.id for key, obj, item in rows if key == "advance" and item.get("status") == "pending"]
    if not ids:
        return {}
    from .models import SettlementBatchItem

    return {i.advance_id: i for i in SettlementBatchItem.objects.filter(advance_id__in=ids).select_related("batch")}


def attach(rows, *, now: dt.datetime | None = None) -> None:
    """Adds `contact` and `timeline` to hub items in place. `rows`: [(kind key, request, item)]. A fixed number of
    queries for all of them; a block that cannot be built is null (logged), so the page keeps its other columns."""
    rows = list(rows)
    if not rows:
        return
    now = now or timezone.now()
    try:
        heads = heads_for(obj.employee_id for _key, obj, _item in rows)
        batches = _batch_items(rows)
    except Exception:  # pragma: no cover - never let the extra blocks break the list
        logger.exception("Requests hub: could not read the Department Heads")
        heads, batches = {}, {}
    for key, obj, item in rows:
        head = heads.get(obj.employee_id) or Head(None, NO_HOD_NOTE)
        try:
            item["contact"] = contact_json(obj.employee, head)
        except Exception:  # pragma: no cover
            logger.exception("Requests hub: contact of %s-%s", key, obj.pk)
            item["contact"] = None
        try:
            item["timeline"] = build(key, obj, item, head, now, batches.get(obj.id) if key == "advance" else None)
        except Exception:  # pragma: no cover
            logger.exception("Requests hub: timeline of %s-%s", key, obj.pk)
            item["timeline"] = None
