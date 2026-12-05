"""Missed Payroll: Move, Generate, Clear, Done, Paid (and their undo where it is safe).

Move       (staff, 2026-12-03) after the staff month is FINALIZED, HR moves the people the regular payroll did not pay
           from Staff Payroll -> Hold / New Joiners / Skipped / Not Included here: one entry per employee and month,
           status "moved", nothing worked out yet. The staff list of this page is exactly these entries (lists.py).
           Production (move_production, 2026-12-03): from a FINALIZED pay period's pages; the entry is the worker's
           entry of the period's month, and it pays every held / parked row of the month's finalized periods (each
           worked out for its own period and replaced on Done) plus the month's days no payroll pays.
Generate   works the figures out (engine.py, always rolled back) and saves them on the page's own entry; again
           replaces them while the entry is only Generated. Staff: only a moved / generated entry.
Clear      HR checked the figures: they are frozen (Undo clear puts it back to Generated). The staff page calls it
           Confirm.
Done       the figures go into the month's Payroll + SalarySlip (engine.write), one employee at a time, all or nothing
           per employee, under the payroll run slot so it never runs beside a Generate / Payroll Done. The staff page
           calls it Finalize; the row stays out of the month's regular lists (paid separately, "separate only").
Paid       the payroll is marked paid (payment status) on the day HR says, and the entries paid together form ONE
           payment batch (batches.py, owner 2026-12-03); staff get the usual "salary paid" phone notification once
           (payroll_month_workflow.notify_salary_paid; owner 2026-11-23), production none.
Discard    a Generated entry is dropped (nothing was written anywhere). Staff: "Remove from Missed Payroll" - a moved or
           generated entry is deleted, so the person is back on their Staff Payroll page; never once confirmed.

Duplicates: one entry per employee / kind / month (the unique constraint); a staff month that anyone else pays (the
regular payroll's This Month or Mark as Paid, Release & pay, or a Done of this page) is never generated or written here
(engine.staff_row_problem), Done never makes a second row of the month (engine.write), Paid moves Done -> Paid once.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from django.db import transaction
from django.utils import timezone

from .. import payroll_month_workflow as month_workflow
from .. import payroll_progress
from ..models import MissedPayroll, Payroll
from ..models.missed_payroll import MissedPayrollBatch
from . import batches, engine, lists

MAX_PER_CALL = 20


class Busy(Exception):
    """Another payroll run (or Done) holds the run slot."""


def _who(emp) -> dict:
    return {"employeeId": emp.id, "employeeCode": emp.employee_code, "name": lists._name(emp)}


def _claim():
    if not payroll_progress.try_begin_run():
        raise Busy("A payroll run is in progress. Wait for it to finish, then try again.")


def _staff(entry: MissedPayroll) -> bool:
    return entry.kind == engine.KIND_STAFF


def generate(kind: str, emps, month: int, year: int, actor: str) -> dict:
    """Work out the missed payroll of `emps` (the page's selection) and save it. Returns {generated, skipped}."""
    if kind == engine.KIND_STAFF:
        return _generate_staff(emps, month, year, actor)
    rows = lists.classify(kind, emps, month, year)
    generated, skipped = [], []
    from .. import production_coverage as coverage

    spans = coverage.spans_for_employees([e.id for e in emps])
    # (2026-12-03) every held / parked row of a FINALIZED period ending in the month, worked out again and replaced on Done
    replace = engine.rows_to_replace([e.id for e in emps], month, year)
    _claim()
    try:
        for emp in emps:
            row = rows.get(emp.id)
            if row is None:
                skipped.append({**_who(emp), "reason": "Not missed: the payroll already pays this employee."})
                continue
            if not row["canGenerate"]:
                skipped.append({**_who(emp), "reason": row["cannotGenerate"] or "Cannot be generated here."})
                continue
            held_problem = engine.hold_problem(
                replace.get(emp.id, []),
                MissedPayroll.objects.filter(employee=emp, kind=kind, month=month, year=year).first(),
            )
            if held_problem:
                skipped.append({**_who(emp), "reason": held_problem})
                continue
            try:
                figures = engine.compute_production(
                    emp, month, year, spans=spans.get(emp.id, []), replace=replace.get(emp.id, [])
                )
            except engine.Refused as exc:
                skipped.append({**_who(emp), "reason": str(exc)})
                continue
            gross, deductions, net = engine.amounts(figures)
            with transaction.atomic():
                entry = (
                    MissedPayroll.objects.select_for_update()
                    .filter(employee=emp, kind=kind, month=month, year=year)
                    .first()
                )
                # a production worker moved here from a finalized period (2026-12-03) waits as "moved" until now
                workable = (MissedPayroll.STATUS_GENERATED, MissedPayroll.STATUS_MOVED)
                if entry is not None and entry.status not in workable:
                    skipped.append({**_who(emp), "reason": f"Already {entry.get_status_display().lower()}."})
                    continue
                if entry is None:
                    entry = MissedPayroll(employee=emp, kind=kind, month=month, year=year, generated_by=actor)
                else:
                    if entry.status == MissedPayroll.STATUS_MOVED:
                        entry.generated_at = timezone.now()
                    else:
                        entry.regenerated_at = timezone.now()
                    entry.generated_by = actor
                entry.status = MissedPayroll.STATUS_GENERATED
                entry.category = row["category"]
                entry.replaces_id = figures.get("replaces")
                entry.figures = figures
                entry.gross, entry.deductions, entry.net = gross, deductions, net
                entry.save()
            generated.append({**_who(emp), "entryId": entry.id, "net": float(net), "gross": float(gross)})
    finally:
        payroll_progress.end_run()
    return {"generated": generated, "skipped": skipped}


def _generate_staff(emps, month: int, year: int, actor: str) -> dict:
    """Staff (2026-12-03): only the people moved here (an entry "moved", or "generated" to work out again) are worked out,
    with the regular engine's dry run; the entry becomes "generated". Nobody without an entry is ever generated here."""
    rows = lists.staff_entries(emps, month, year)
    label = engine.label(month, year)
    generated, skipped = [], []
    _claim()
    try:
        for emp in emps:
            row = rows.get(emp.id)
            if row is None:
                skipped.append(
                    {
                        **_who(emp),
                        "reason": f"Not on the Missed Payroll page for {label}: move them here from Staff Payroll first.",
                    }
                )
                continue
            if not row["canGenerate"]:
                skipped.append({**_who(emp), "reason": row["cannotGenerate"] or "Cannot be generated here."})
                continue
            try:
                figures = engine.compute_staff(emp, month, year)
            except engine.Refused as exc:
                skipped.append({**_who(emp), "reason": str(exc)})
                continue
            gross, deductions, net = engine.amounts(figures)
            with transaction.atomic():
                entry = (
                    MissedPayroll.objects.select_for_update()
                    .filter(employee=emp, kind=engine.KIND_STAFF, month=month, year=year)
                    .first()
                )
                if entry is None:
                    skipped.append({**_who(emp), "reason": "Removed from Missed Payroll just now: refresh."})
                    continue
                if entry.status not in (MissedPayroll.STATUS_MOVED, MissedPayroll.STATUS_GENERATED):
                    skipped.append({**_who(emp), "reason": f"Already {lists.status_word(entry).lower()}."})
                    continue
                now = timezone.now()
                if entry.status == MissedPayroll.STATUS_MOVED:
                    entry.generated_at = now  # the move made the entry: its first figures are made now
                else:
                    entry.regenerated_at = now
                entry.generated_by = actor
                entry.status = MissedPayroll.STATUS_GENERATED
                entry.replaces_id = figures.get("replaces")
                entry.figures = figures
                entry.gross, entry.deductions, entry.net = gross, deductions, net
                entry.save()
            generated.append({**_who(emp), "entryId": entry.id, "net": float(net), "gross": float(gross)})
    finally:
        payroll_progress.end_run()
    return {"generated": generated, "skipped": skipped}


def _entries(kind: str, month: int, year: int, emp_ids) -> list[MissedPayroll]:
    return list(
        MissedPayroll.objects.select_related("employee")
        .filter(kind=kind, month=month, year=year, employee_id__in=list(emp_ids))
        .order_by("employee__employee_code")
    )


def _step(entries, want: str, to: str, actor: str, field: str | None, refusal) -> tuple[list[int], list[dict]]:
    done, refused = [], []
    for entry in entries:
        if entry.status != want:
            refused.append({**_who(entry.employee), "reason": refusal(entry)})
            continue
        changes = {"status": to}
        if field:
            changes[f"{field}_at"] = timezone.now()
            changes[f"{field}_by"] = actor
        updated = MissedPayroll.objects.filter(pk=entry.pk, status=want).update(**changes)
        if updated:
            done.append(entry.id)
        else:
            refused.append({**_who(entry.employee), "reason": "Changed by someone else just now: refresh."})
    return done, refused


def _clear_refusal(entry: MissedPayroll) -> str:
    if _staff(entry):
        return f"Only a generated payroll can be confirmed (this one is {lists.status_word(entry).lower()})."
    return f"Only a generated payroll can be cleared (this one is {entry.get_status_display()})."


def clear(entries, actor: str):
    return _step(
        entries,
        MissedPayroll.STATUS_GENERATED,
        MissedPayroll.STATUS_CLEARED,
        actor,
        "cleared",
        _clear_refusal,
    )


def unclear(entries, actor: str):
    done, refused = [], []
    for entry in entries:
        if entry.status != MissedPayroll.STATUS_CLEARED:
            reason = (
                "Only a confirmed payroll can go back to generated."
                if _staff(entry)
                else "Only a cleared payroll can go back to generated."
            )
            refused.append({**_who(entry.employee), "reason": reason})
            continue
        if MissedPayroll.objects.filter(pk=entry.pk, status=MissedPayroll.STATUS_CLEARED).update(
            status=MissedPayroll.STATUS_GENERATED, cleared_at=None, cleared_by=""
        ):
            done.append(entry.id)
    return done, refused


# Remove: production drops a generated entry; staff (2026-12-03) removes a moved or generated person from the page, which
# puts them back on their Staff Payroll page (Hold / New Joiners / Skipped / Not Included)
REMOVABLE = {
    engine.KIND_STAFF: (MissedPayroll.STATUS_MOVED, MissedPayroll.STATUS_GENERATED),
    # production (2026-12-03): a worker moved here from a finalized period can be removed too (back to that page)
    engine.KIND_PRODUCTION: (MissedPayroll.STATUS_MOVED, MissedPayroll.STATUS_GENERATED),
}


def discard(entries):
    done, refused = [], []
    for entry in entries:
        allowed = REMOVABLE.get(entry.kind, (MissedPayroll.STATUS_GENERATED,))
        if entry.status not in allowed:
            reason = (
                f"{lists.status_word(entry)}: only someone waiting to generate or generated (not confirmed) can be "
                "removed from Missed Payroll."
                if _staff(entry)
                else "Only a generated (not cleared) payroll can be removed."
            )
            refused.append({**_who(entry.employee), "reason": reason})
            continue
        if MissedPayroll.objects.filter(pk=entry.pk, status=entry.status).delete()[0]:
            done.append(entry.id)
        else:
            refused.append({**_who(entry.employee), "reason": "Changed by someone else just now: refresh."})
    return done, refused


def mark_done(entries, actor: str) -> tuple[list[dict], list[dict]]:
    """Done: write each cleared entry into the month's payroll. Returns (done rows, refused rows)."""
    done, refused = [], []
    _claim()
    try:
        for entry in entries:
            if entry.status != MissedPayroll.STATUS_CLEARED:
                reason = (
                    "Confirm it first: only a confirmed payroll can be finalized."
                    if _staff(entry)
                    else "Clear it first: only a cleared payroll can be Done."
                )
                refused.append({**_who(entry.employee), "reason": reason})
                continue
            try:
                with transaction.atomic():
                    locked = MissedPayroll.objects.select_for_update().get(pk=entry.pk)
                    if locked.status != MissedPayroll.STATUS_CLEARED:
                        raise engine.Refused("Changed by someone else just now: refresh.")
                    payroll = engine.write(locked, actor)
                    locked.payroll = payroll
                    locked.status = MissedPayroll.STATUS_DONE
                    locked.done_at, locked.done_by = timezone.now(), actor
                    # figures: a production entry of several parts records every row it wrote (payrollIds)
                    locked.save(update_fields=["payroll", "status", "done_at", "done_by", "figures"])
            except engine.Refused as exc:
                refused.append({**_who(entry.employee), "reason": str(exc)})
                continue
            done.append({**_who(entry.employee), "entryId": entry.id, "payrollId": payroll.id})
    finally:
        payroll_progress.end_run()
    return done, refused


def mark_paid(
    kind: str, month: int, year: int, entries, paid_on: date, actor: str
) -> tuple[list[dict], list[dict], list[int], MissedPayrollBatch | None]:
    """Paid (owner 2026-12-03): the finalized (Done) entries are marked paid AND put in ONE new payment batch, in one
    transaction. The rows are locked and re-checked (status Done) first, so a double click or a second request can never
    pay or batch anyone twice: whoever another request paid meanwhile is refused, and no empty batch is ever made.
    Returns (paid rows, refused rows, staff payroll ids to notify, the batch or None)."""
    paid, refused, notify = [], [], []
    wanted = []
    for entry in entries:
        if entry.status != MissedPayroll.STATUS_DONE or entry.payroll_id is None:
            reason = (
                "Only a finalized payroll can be marked paid."
                if _staff(entry)
                else "Only a payroll marked Done can be marked paid."
            )
            refused.append({**_who(entry.employee), "reason": reason})
            continue
        wanted.append(entry)
    if not wanted:
        return paid, refused, notify, None
    now = timezone.now()
    with transaction.atomic():
        locked = {
            e.pk: e
            for e in MissedPayroll.objects.select_for_update().filter(
                pk__in=[e.pk for e in wanted], status=MissedPayroll.STATUS_DONE, payroll__isnull=False
            )
        }
        for entry in wanted:
            if entry.pk not in locked:
                refused.append({**_who(entry.employee), "reason": "Changed by someone else just now: refresh."})
        if not locked:
            return paid, refused, notify, None
        batch = batches.new_batch(kind, month, year, actor, paid_on, now)
        MissedPayroll.objects.filter(pk__in=list(locked), status=MissedPayroll.STATUS_DONE).update(
            status=MissedPayroll.STATUS_PAID, paid_at=now, paid_by=actor, paid_on=paid_on, batch=batch
        )
        written = [pk for e in locked.values() for pk in engine.written_payroll_ids(e)]
        Payroll.objects.filter(pk__in=written).exclude(payment_status=Payroll.PAYMENT_PAID).update(
            payment_status=Payroll.PAYMENT_PAID, payment_paid_at=now, payment_paid_by=actor
        )
        batch.employee_count = len(locked)
        batch.total_net = sum((e.net for e in locked.values()), Decimal("0"))
        batch.save(update_fields=["employee_count", "total_net"])
    for entry in wanted:
        if entry.pk not in locked:
            continue
        paid.append(
            {
                **_who(entry.employee),
                "entryId": entry.id,
                "payrollId": entry.payroll_id,
                "batchId": batch.id,
                "batchCode": batch.code,
            }
        )
        if entry.kind == engine.KIND_STAFF:
            notify.append(entry.payroll_id)
    return paid, refused, notify, batch


def notify_paid(payroll_ids: list[int]) -> None:
    month_workflow.notify_later(payroll_ids, f"missed-payroll-paid-{payroll_ids[0]}" if payroll_ids else "missed")


# ─────────────────────────────────────────────────────────────────────────────
#  Move to Missed Payroll (staff, owner 2026-12-03)
# ─────────────────────────────────────────────────────────────────────────────

# the Staff Payroll page a staff employee is moved from -> the entry's category
MOVE_ORIGINS = {"hold": "on_hold", "new_joiners": "new_joiner", "skipped": "not_generated", "not_included": "inactive"}


def move(emps, month: int, year: int, origin: str, actor: str) -> dict:
    """Move to Missed Payroll: after the staff month is FINALIZED, HR moves people the regular payroll did not pay (from
    Hold, New Joiners, Skipped or Not Included) to this page, where they are generated, cleared, done and paid on their
    own. One entry per employee and month (the unique constraint), so a salary can never be moved, generated or paid
    twice; someone the regular payroll pays (This Month), or already paid, is refused. Nothing is worked out yet: the
    entry is "moved" until Generate. Their payroll row of the month (held, parked, or an inactive employee's) is what
    Done will replace. Not Included is for inactive employees, the other pages for active ones (as the pages list them).
    Returns {moved, skipped}. Raises ValueError."""
    from django.db import IntegrityError

    if origin not in MOVE_ORIGINS:
        raise ValueError("from must be hold, new_joiners, skipped or not_included.")
    if not month_workflow.is_locked(month, year):
        raise ValueError(
            f"Finalize {month_workflow.month_label(month, year)} first: Move to Missed Payroll is for after the regular "
            "payroll of the month is finalized."
        )
    ids = [e.id for e in emps]
    existing = {
        e.employee_id
        for e in MissedPayroll.objects.filter(kind=engine.KIND_STAFF, month=month, year=year, employee_id__in=ids)
    }
    rows = {
        p.employee_id: p
        for p in Payroll.objects.filter(
            salary_mode=Payroll.SALARY_MODE_MONTHLY,
            month=month,
            year=year,
            week_number=None,
            period_start__isnull=True,
            employee_id__in=ids,
        )
    }
    now = timezone.now()
    moved, skipped = [], []
    for emp in emps:
        who = _who(emp)
        row = rows.get(emp.id)
        active = (emp.status or "active").lower() == "active"
        problem = None
        if emp.id in existing:
            problem = "Already on the Missed Payroll page."
        elif emp.employment_type != "staff":
            problem = "Not a staff employee."
        elif origin == "not_included" and active:
            problem = "Active employee: Not Included is for inactive employees."
        elif origin != "not_included" and not active:
            problem = "Inactive employee: move them from Not Included."
        elif row is not None and row.payment_status == Payroll.PAYMENT_PAID:
            problem = "Already paid for this month."
        elif row is not None and (row.released_from or row.source == Payroll.SOURCE_MISSED_PAYROLL):
            problem = "Already paid separately."
        elif engine.regular_pays(row, emp):
            problem = "In This Month: the regular payroll pays this employee."
        if problem:
            skipped.append({**who, "reason": problem})
            continue
        category = MOVE_ORIGINS[origin]
        if origin == "skipped" and (not emp.salary_amount or emp.salary_amount <= 0):
            category = "no_salary"
        try:
            with transaction.atomic():
                MissedPayroll.objects.create(
                    employee=emp,
                    kind=engine.KIND_STAFF,
                    month=month,
                    year=year,
                    category=category,
                    status=MissedPayroll.STATUS_MOVED,
                    figures={},
                    replaces=row,
                    moved_at=now,
                    moved_by=actor,
                    moved_from=origin,
                )
        except IntegrityError:
            skipped.append({**who, "reason": "Already on the Missed Payroll page."})
            continue
        moved.append(who)
    return {"moved": moved, "skipped": skipped}


# ─────────────────────────────────────────────────────────────────────────────
#  Move to Missed Payroll (production, owner 2026-12-03)
# ─────────────────────────────────────────────────────────────────────────────

# the Production Payroll page a worker is moved from -> the entry's category
PRODUCTION_MOVE_ORIGINS = {
    "hold": "on_hold",
    "new_joiners": "new_joiner",
    "skipped": "not_generated",
    "not_included": "inactive",
}


def move_production(emps, cycle: str, start: date, end: date, origin: str, actor: str) -> dict:
    """Move to Missed Payroll from a FINALIZED production period's Hold / New Joiners / Skipped / Not Included page. The
    entry is the worker's production entry of the period's month (one per worker and calendar month: the month of the
    period's last day), status "moved" until Generate; a ProductionMissedMove row records the period it came from. A
    worker already moved here from another period of the month keeps that entry (still moved or generated): this period's
    held / parked row joins it at the next Generate (one entry pays every held / parked row of the month's finalized
    periods, each worked out for its own period). Refused per worker with the reason (production_period_lists.
    move_problem): the period not finalized, already moved from it, paid, in This Period, the month's entry already cleared
    / done / paid, the wrong page for an active / inactive worker. Returns {moved, skipped}. Raises ValueError."""
    from django.db import IntegrityError

    from .. import production_period_lists as period_lists
    from .. import production_period_workflow as period_workflow
    from ..models import ProductionMissedMove

    if origin not in PRODUCTION_MOVE_ORIGINS:
        raise ValueError("from must be hold, new_joiners, skipped or not_included.")
    label = period_workflow.period_label(cycle, start, end)
    if period_workflow.is_consolidated_close(period_workflow.period_close(cycle, start, end)):
        # a BiWeekly / Monthly window (2026-12-04) holds weekly rows: move them from their finalized week's page instead
        raise ValueError(
            f"{label} is a consolidated window: move the worker to Missed Payroll from their finalized week's Hold / New "
            "Joiners / Skipped / Not Included page on the Weekly page."
        )
    if not period_workflow.is_locked(cycle, start, end):
        raise ValueError(f"Finalize {label} first: Move to Missed Payroll is for after the period is finalized.")
    ctx = period_lists._Ctx(cycle, start, end)
    ids = [e.id for e in emps]
    entries = ctx.entries(ids)
    moved_here = ctx.moved_here(ids)
    rows = ctx.rows(ids, active_only=False)
    now = timezone.now()
    moved, skipped = [], []
    for emp in emps:
        who = _who(emp)
        active = (emp.status or "active").lower() == "active"
        row = rows.get(emp.id)
        problem = None
        if emp.employment_type != "production":
            problem = "Not a production worker."
        elif origin == "not_included" and active:
            problem = "Active worker: Not Included is for inactive workers."
        elif origin != "not_included" and not active:
            problem = "Inactive worker: move them from Not Included."
        else:
            problem = period_lists.move_problem(ctx, emp, row, entries.get(emp.id), emp.id in moved_here)
        if problem:
            skipped.append({**who, "reason": problem})
            continue
        category = PRODUCTION_MOVE_ORIGINS[origin]
        if origin == "skipped" and (not emp.salary_per_shift or emp.salary_per_shift <= 0):
            category = "no_salary"
        replaces = row if row is not None and (row.on_hold or row.new_joiner_parked) else None
        try:
            with transaction.atomic():
                entry = (
                    MissedPayroll.objects.select_for_update()
                    .filter(employee=emp, kind=engine.KIND_PRODUCTION, month=ctx.month, year=ctx.year)
                    .first()
                )
                if entry is None:
                    entry = MissedPayroll.objects.create(
                        employee=emp,
                        kind=engine.KIND_PRODUCTION,
                        month=ctx.month,
                        year=ctx.year,
                        category=category,
                        status=MissedPayroll.STATUS_MOVED,
                        figures={},
                        replaces=replaces,
                        moved_at=now,
                        moved_by=actor,
                        moved_from=origin,
                    )
                elif entry.status in period_workflow.MISSED_BUSY:
                    skipped.append({**who, "reason": "Their entry on Missed Payroll changed just now: refresh."})
                    continue
                ProductionMissedMove.objects.create(
                    entry=entry,
                    cycle=cycle,
                    period_start=start,
                    period_end=end,
                    origin=origin,
                    moved_at=now,
                    moved_by=actor,
                )
        except IntegrityError:
            skipped.append({**who, "reason": "Already moved to Missed Payroll from this period."})
            continue
        moved.append({**who, "entryId": entry.id, "month": ctx.month, "year": ctx.year})
    return {"moved": moved, "skipped": skipped, "month": ctx.month, "year": ctx.year}
