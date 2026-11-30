"""Reading one resignation: the notice period and its last working day (calendar or working days, a designation's own
notice), clearance progress, the stage the facts say it is at, the separation checklist, stage durations. No step changes
the workflow here (services.py does), except set_stage / refresh_stage, which only record the stage."""

from __future__ import annotations

from datetime import date, datetime, timedelta

from django.core.exceptions import ObjectDoesNotExist
from django.utils import timezone

from .. import email_service
from ..clock import FACTORY_TZ, ist_today
from ..hr_automation import activity
from . import constants as C


def settings_row():
    from ..models import OffboardingSettings

    return OffboardingSettings.get()


def iso(value):
    return value.isoformat() if value else None


def now():
    return timezone.now()


def person_name(emp) -> str:
    return f"{emp.first_name or ''} {emp.last_name or ''}".strip() if emp is not None else ""


def valid_email(value) -> bool:
    return bool(email_service._ADDRESS.fullmatch(str(value or "").strip()))


def ist_date(moment) -> date | None:
    return moment.astimezone(FACTORY_TZ).date() if moment else None


def one(obj, attr):
    try:
        return getattr(obj, attr)
    except ObjectDoesNotExist:
        return None


def parse_date(value) -> date | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value).strip()[:10])
    except ValueError:
        raise ValueError(str(value))


# ─────────────────────────── working days ───────────────────────────


def holidays(start: date, end: date, branch_id=None) -> set[date]:
    """The declared holidays between the two dates (company-wide ones and the employee's unit's)."""
    from django.db.models import Q

    from ..models import Holiday

    qs = Holiday.objects.filter(date__gte=start, date__lte=end)
    if branch_id:
        qs = qs.filter(Q(branch__isnull=True) | Q(branch_id=branch_id))
    else:
        qs = qs.filter(branch__isnull=True)
    return set(qs.values_list("date", flat=True))


def add_working_days(start: date, n: int, branch_id=None) -> date:
    """The n-th working day after `start` (Sundays and declared holidays are not working days); n <= 0 -> start."""
    if n <= 0:
        return start
    off = holidays(start, start + timedelta(days=n * 2 + 60), branch_id)
    d, counted = start, 0
    while counted < n:
        d += timedelta(days=1)
        if d.weekday() != 6 and d not in off:
            counted += 1
    return d


def working_days_between(a: date, b: date, branch_id=None) -> int:
    """Working days in (a, b] (0 when b <= a)."""
    if b <= a:
        return 0
    off = holidays(a, b, branch_id)
    return sum(
        1
        for i in range(1, (b - a).days + 1)
        if (a + timedelta(days=i)).weekday() != 6 and (a + timedelta(days=i)) not in off
    )


# ─────────────────────────── the notice period ───────────────────────────


def notice_policy(emp, s=None) -> tuple[int, str]:
    """(days, basis) for an employee: Settings' designation override, else the default notice."""
    s = s or settings_row()
    days = int(s.default_notice_days or 0)
    for row in s.notice_by_designation or []:
        try:
            if emp.designation_id and int(row.get("designationId")) == emp.designation_id:
                days = int(row.get("days") or 0)
                break
        except (TypeError, ValueError):
            continue
    basis = s.notice_basis if s.notice_basis in C.NOTICE_BASES else "calendar"
    return max(0, days), basis


def compute_lwd(submitted: date, days: int, basis: str, branch_id=None) -> date:
    """Calendar: the resignation date + the notice days (28 Nov + 30 = 28 Dec, the owner's example). Working: the n-th
    working day after the resignation date."""
    if basis == "working":
        return add_working_days(submitted, days, branch_id)
    return submitted + timedelta(days=max(0, days))


def submitted_on(r) -> date:
    return r.submitted_on or ist_date(r.created_at) or ist_today()


def effective_lwd(r) -> date | None:
    """The last working day in force: the confirmed one (after acceptance / a change), else the one asked for, else the
    notice period's."""
    return r.confirmed_lwd or r.requested_lwd or r.computed_lwd or r.last_working_date


def lwd_reached(r, today=None) -> bool:
    end = effective_lwd(r)
    return bool(end and (today or ist_today()) >= end)


def short_by(r) -> int:
    """How many days (calendar, or working on that basis) the last working day falls before the full notice."""
    end, full = effective_lwd(r), r.computed_lwd
    if not end or not full or end >= full:
        return 0
    if r.notice_basis == "working":
        return working_days_between(end, full, r.employee.branch_id if r.employee_id else None)
    return (full - end).days


def notice_block(r, today=None) -> dict:
    today = today or ist_today()
    start, end = submitted_on(r), effective_lwd(r)
    total = (end - start).days if end else None
    served = max(0, min(total, (today - start).days)) if total is not None and total > 0 else 0
    if total is None:
        percent = 0
    elif total <= 0:
        percent = 100 if end and today >= end else 0
    else:
        percent = int(round(100 * served / total))
    shortness = short_by(r)
    return {
        "days": r.notice_days,
        "basis": r.notice_basis or "calendar",
        "submittedOn": iso(start),
        "requested": iso(r.requested_lwd),
        "computed": iso(r.computed_lwd),
        "confirmed": iso(r.confirmed_lwd),
        "effective": iso(end),
        "totalDays": total,
        "daysServed": served,
        "daysLeft": max(0, (end - today).days) if end else None,
        "percent": percent,
        "lwdReached": bool(end and today >= end),
        "short": shortness > 0,
        "shortByDays": shortness,
        "earlyRelease": r.early_release,
        "earlyReleaseReason": r.early_release_reason or None,
        "earlyReleaseApprovedBy": r.early_release_approved_by or None,
        "noticeWaiver": r.notice_waiver,
        "noticeWaiverReason": r.notice_waiver_reason or None,
        "noticeWaiverApprovedBy": r.notice_waiver_approved_by or None,
        "history": list(r.lwd_history or []),
    }


# ─────────────────────────── people and addresses ───────────────────────────


def employee_hod(emp):
    """The ONE Department Head this employee reports to (hod_scope.py), or None."""
    if emp is None:
        return None
    from ..hod_scope import effective_manager

    m = effective_manager(emp)
    return m if m is not None and m.is_active else None


def hod_email(emp) -> str:
    m = employee_hod(emp)
    if m is None or m.employee_id == getattr(emp, "pk", None):
        return ""
    address = (m.employee.email or "").strip() if m.employee_id else ""
    return address if valid_email(address) else ""


def employee_email(r) -> str:
    """Where the employee's emails go: the verified personal email (after separation the company address may be gone),
    else the address on the employee record."""
    if r.personal_email and r.personal_email_verified_at and valid_email(r.personal_email):
        return r.personal_email.strip()
    address = (r.employee.email or "").strip() if r.employee_id else ""
    if valid_email(address):
        return address
    return r.personal_email.strip() if valid_email(r.personal_email) else ""


def headed_departments(emp) -> list[dict]:
    """The departments (and individually assigned employees) this employee holds as an active Department Head."""
    from ..models import DepartmentManager, ManagerDepartmentAssignment, ManagerEmployeeAssignment

    out = []
    for dm in DepartmentManager.objects.filter(employee=emp, is_active=True):
        for row in ManagerDepartmentAssignment.objects.filter(manager=dm).select_related("department"):
            out.append({"kind": "department", "id": row.department_id, "name": row.department.name})
        n = ManagerEmployeeAssignment.objects.filter(manager=dm).count()
        if n:
            out.append({"kind": "employees", "id": None, "name": f"{n} employee(s) assigned individually"})
        if not out:
            out.append({"kind": "head", "id": None, "name": "Active Department Head (no department assigned)"})
    return out


# ─────────────────────────── clearance, letters, settlement ───────────────────────────


def clearance_tasks(r) -> list:
    return list(r.clearance_tasks.all().order_by("sort", "id"))


def clearance_summary(tasks) -> dict:
    tasks = list(tasks)
    counts = {s: 0 for s in C.CLEARANCE_STATUSES}
    for t in tasks:
        counts[t.status] = counts.get(t.status, 0) + 1
    decided = len(tasks) - counts["pending"]
    return {
        "total": len(tasks),
        "cleared": counts["cleared"],
        "notApplicable": counts["not_applicable"],
        "issues": counts["issue_found"],
        "pending": counts["pending"],
        "decided": decided,
        "percent": int(round(100 * decided / len(tasks))) if tasks else 0,
        "requested": any(t.requested_at for t in tasks),
        "items": [
            {
                "id": t.pk,
                "deptKey": t.dept_key,
                "label": t.label,
                "status": t.status,
                "statusLabel": C.CLEARANCE_LABEL.get(t.status, t.status),
            }
            for t in tasks
        ],
    }


def active_letters(r):
    from ..models import IssuedLetter

    return list(
        IssuedLetter.objects.select_related("template")
        .filter(module=C.MODULE, ref_type=C.REF_TYPE, ref_id=r.pk, revoked_at__isnull=True, superseded_by__isnull=True)
        .order_by("issued_at", "id")
    )


def letter_templates(keys) -> dict:
    from ..models import LetterTemplate

    keys = [str(k) for k in keys or []]
    return {t.key: t for t in LetterTemplate.objects.filter(module=C.MODULE, key__in=keys)}


def settlement_of(r):
    return one(r, "final_settlement")


def settlement_prepared(r) -> bool:
    s = settlement_of(r)
    return bool(s and (s.prepared_at or s.status != "draft"))


def settlement_paid(r) -> bool:
    s = settlement_of(r)
    return bool(s and s.status in ("paid", "closed"))


def final_payroll_row(r):
    """The regular staff payroll of the last working day's month, when one was made."""
    end = effective_lwd(r)
    if not end or not r.employee_id:
        return None
    from ..models import Payroll

    return (
        Payroll.objects.filter(
            employee_id=r.employee_id, month=end.month, year=end.year, week_number=None, period_start__isnull=True
        )
        .order_by("id")
        .first()
    )


# ─────────────────────────── the stage ───────────────────────────


def derive_stage(r, today=None) -> str:
    """The stage the facts say: closed ones stay; separated -> separated / completed; an open withdrawal request; before
    the acceptance under_review / md_review; after it ready_for_separation once the last working day is reached, else
    settlement (every clearance decided), clearance (the requests went out or a department decided), notice_period."""
    if r.withdrawn_at:
        return "withdrawn"
    if r.separated_at:
        return "completed" if r.completed_at else "separated"
    if r.status == "rejected" or r.md_status == "rejected":
        return "rejected"
    if r.withdrawal_requested_at:
        return "withdrawal_requested"
    if not r.accepted_at:
        if r.md_status == "pending":
            return "md_review"
        return "under_review"
    if lwd_reached(r, today):
        return "ready_for_separation"
    tasks = clearance_tasks(r)
    summary = clearance_summary(tasks)
    if tasks and summary["pending"] == 0:
        return "settlement"
    if summary["requested"] or summary["decided"]:
        return "clearance"
    return "notice_period"


def set_stage(r, stage: str, *, by: str = "System", actor_type: str | None = None) -> bool:
    """Record a new stage (stage history + a timeline line). False when it already is."""
    from ..models import ResignationRequest

    if r.offboarding_stage == stage and r.stage_history:
        return False
    t = now()
    old = r.offboarding_stage
    r.offboarding_stage = stage
    r.stage_changed_at = t
    r.stage_history = [*(r.stage_history or []), {"stage": stage, "at": t.isoformat(), "by": by or "System"}]
    ResignationRequest.objects.filter(pk=r.pk).update(
        offboarding_stage=stage, stage_changed_at=t, stage_history=r.stage_history, updated_at=t
    )
    if old != stage:
        activity.log(
            C.MODULE,
            C.REF_TYPE,
            r.pk,
            "stage_changed",
            f"Stage: {C.STAGE_LABEL.get(stage, stage)}",
            actor_type=actor_type or ("system" if (by or "System") == "System" else "hr"),
            actor_name="" if (by or "System") == "System" else by,
            data={"from": old, "to": stage},
        )
    return True


def refresh_stage(r, *, by: str = "System") -> str:
    """Move the stage to what the facts say (time passing, a clearance decided ...). Returns the stage."""
    target = derive_stage(r)
    if target != r.offboarding_stage or not r.stage_history:
        set_stage(r, target, by=by)
    return target


def days_in_stage(r, at=None) -> int:
    start = r.stage_changed_at or r.created_at
    if not start:
        return 0
    return max(0, int(((at or now()) - start).total_seconds() // 86400))


def stage_durations(r, at=None) -> list[dict]:
    at = at or now()
    rows, history = [], list(r.stage_history or [])
    for i, entry in enumerate(history):
        try:
            start = datetime.fromisoformat(entry.get("at"))
        except (TypeError, ValueError):
            continue
        end = None
        if i + 1 < len(history):
            try:
                end = datetime.fromisoformat(history[i + 1].get("at"))
            except (TypeError, ValueError):
                end = None
        current = i + 1 == len(history)
        until = end or at
        rows.append(
            {
                "stage": entry.get("stage"),
                "label": C.STAGE_LABEL.get(entry.get("stage"), entry.get("stage")),
                "from": entry.get("at"),
                "to": None if current else (end.isoformat() if end else None),
                "by": entry.get("by") or "",
                "days": round(max(0.0, (until - start).total_seconds() / 86400), 1),
                "current": current,
            }
        )
    return rows


# ─────────────────────────── Confirm Employee Separation: the checklist ───────────────────────────


def validation(
    r, *, clearance_note: str = "", reassign_later: bool = False, waivers=None, attendance_reviewed: bool = False
) -> list[dict]:
    """The owner's checklist: [{key, label, ok, detail, waivable, needsNote}]. Pending clearances are allowed with a
    recorded reason (disputes must not block a lawful exit); the personal email may be waived with a reason; a Department
    Head must hand over their responsibilities or be separated with "reassign later" (a task is created)."""
    checks_saved = r.separation_checks or {}
    waivers = {**(checks_saved.get("waivers") or {}), **(waivers or {})}
    note = (clearance_note or checks_saved.get("clearanceNote") or "").strip()
    end = effective_lwd(r)
    s = settings_row()
    out = []

    def add(key, label, ok, detail, *, waivable=False, needs_note=False):
        out.append(
            {
                "key": key,
                "label": label,
                "ok": bool(ok),
                "detail": detail,
                "waivable": waivable,
                "needsNote": needs_note,
            }
        )

    add(
        "resignation_recorded",
        "Resignation and effective exit date recorded",
        r.accepted_at and end,
        f"Accepted; last working day {end.isoformat()}"
        if r.accepted_at and end
        else "The resignation is not accepted yet.",
    )
    reached = lwd_reached(r)
    add(
        "lwd_reached",
        "Actual last working day confirmed",
        reached,
        ("Early release approved: " if r.early_release else "Last working day ")
        + (end.isoformat() if end else "not set")
        + ("" if reached else " (not reached yet)"),
    )
    handover = one(r, "handover")
    add(
        "handover_recorded",
        "Handover status recorded",
        handover is not None and handover.submitted_at,
        (
            f"Recorded by {handover.submitted_by or 'the employee'}"
            + (" and acknowledged by the HOD" if handover.hod_acknowledged_at else "")
        )
        if handover is not None and handover.submitted_at
        else "Record the handover (the employee's portal, or HR on their behalf).",
    )
    tasks = clearance_tasks(r)
    pending = [t.label for t in tasks if t.status == "pending"]
    if not tasks:
        add(
            "clearance_recorded",
            "Department clearance status recorded",
            False,
            "No clearance tasks yet: create them on the Clearance tab.",
        )
    elif not pending:
        issues = [t.label for t in tasks if t.status == "issue_found"]
        add(
            "clearance_recorded",
            "Department clearance status recorded",
            True,
            ("Every department answered" + (f"; issues noted: {', '.join(issues)}" if issues else "")),
        )
    else:
        add(
            "clearance_recorded",
            "Department clearance status recorded",
            bool(note),
            (
                f"Pending: {', '.join(pending)}. "
                + (
                    f"Reason recorded: {note}"
                    if note
                    else "Give a reason to separate with these pending (disputes do not block a lawful exit)."
                )
            ),
            needs_note=True,
        )
    reviewed = attendance_reviewed or bool(checks_saved.get("attendanceReviewed"))
    add(
        "attendance_reviewed",
        "Final attendance reviewed",
        reviewed,
        "Reviewed" if reviewed else "Check the final attendance up to the last working day, then tick it.",
    )
    payroll = final_payroll_row(r)
    prepared = settlement_prepared(r) or payroll is not None
    add(
        "payroll_prepared",
        "Final payroll prepared",
        prepared,
        "Settlement prepared"
        if settlement_prepared(r)
        else "Final month's payroll exists"
        if payroll is not None
        else "Prepare the full & final settlement.",
    )
    verified = bool(r.personal_email_verified_at)
    waived = str(waivers.get("personal_email_verified") or "").strip()
    add(
        "personal_email_verified",
        "Personal email verified",
        verified or bool(waived),
        f"Verified: {r.personal_email}"
        if verified
        else (
            f"Waived: {waived}"
            if waived
            else "The employee confirms it in the exit portal (or give a reason to continue without it)."
        ),
        waivable=True,
    )
    keys = [str(k) for k in s.letters_on_separation or []]
    templates = letter_templates(keys)
    missing = [k for k in keys if k not in templates or not templates[k].is_active]
    add(
        "documents_prepared",
        "Required release documents prepared",
        not missing,
        ("Issued at separation: " + ", ".join(templates[k].name for k in keys if k in templates))
        if not missing
        else "Switched off or missing letter templates: " + ", ".join(missing),
    )
    add(
        "statutory_tasks",
        "Pending statutory and settlement tasks scheduled",
        True,
        "Created at separation: " + ", ".join(label for _k, label in C.TASKS),
    )
    heads = headed_departments(r.employee) if r.employee_id else []
    add(
        "hod_responsibilities",
        "Department Head responsibilities handed over",
        not heads or reassign_later or bool(checks_saved.get("reassignLater")),
        (
            "Still the Department Head of: "
            + ", ".join(h["name"] for h in heads)
            + (
                " (to be reassigned later: a task is created)"
                if reassign_later or checks_saved.get("reassignLater")
                else ". Reassign them in User Management -> HOD Assignment, or separate with 'reassign later'."
            )
        )
        if heads
        else "Not a Department Head",
    )
    return out


def validation_ok(checks) -> bool:
    return all(c["ok"] for c in checks)
