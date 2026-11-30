"""Department-wise headcount planning (Required Roles): the sanctioned figures (HeadcountPosition), what fills them and the
gap.

Per department row and per designation row:
    sanctioned  the position's figure. A department's own figure is its department-level position (designation empty)
                when it has one, else the sum of its designation positions, else the old Required Roles figure
                (DepartmentHeadcount.required_count) when only that is set.
    active      employees with status "active" of the department (and designation) and the row's employment type
    joining     Staff Onboarding candidates not inserted / cancelled / did-not-join, by department / designation
    leaving     accepted resignations still serving notice (accepted, notice period, clearance, settlement, ready for
                separation), not separated, last working day today or later
    open        approved / open hiring requirements: what is still to be filled (count - filled)
    gap         sanctioned - active + leaving - joining - open; status short (> 0) | balanced (0) | over (< 0)
A row without any sanctioned figure is "not set" (planned false): it is listed with its figures, and left out of the
totals' sanctioned / gap (`departmentsNotSet` counts them).

Keeping the old readers right: whenever positions change, DepartmentHeadcount.required_count (Required Roles, the
recruitment dashboard, the MD portal and the Report Center read it) becomes the department's sanctioned figure; the old
Required Roles endpoint writing a figure for a department that has positions updates its department-level position.
"""

from __future__ import annotations

from collections import defaultdict

from django.db import transaction
from django.db.models import Count, F, Q, Sum

from ..clock import ist_today
from ..hr_automation.errors import HrAutomationError
from . import common
from . import constants as C

MAX_SANCTIONED = 100000


def _status(gap: int) -> str:
    return "short" if gap > 0 else "over" if gap < 0 else "balanced"


def _key(dept_id, desig_id) -> tuple:
    return (dept_id, desig_id)


def departments_in_scope(request=None, *, branch=None, employment_type=None, department=None):
    from ..models import Department

    qs = Department.objects.select_related("branch").order_by("name", "id")
    scope = common.scope(request)
    if scope is not None:
        qs = qs.filter(branch_id=scope)
    if branch:
        qs = qs.filter(branch_id=branch)
    if employment_type:
        qs = qs.filter(category=employment_type)
    if department:
        qs = qs.filter(pk=department)
    return list(qs)


def figures(dept_ids, today=None) -> dict:
    """{(dept, desig|None): {active, joining, leaving, open}} for the departments (designation None = the whole
    department)."""
    from ..models import Department, Employee, HiringRequisition, OnboardingCandidate, ResignationRequest
    from ..offboarding import constants as OC
    from ..offboarding import records as off_records
    from ..onboarding import constants as NC

    today = today or ist_today()
    out: dict = defaultdict(lambda: {"active": 0, "joining": 0, "leaving": 0, "open": 0})
    if not dept_ids:
        return out
    category = dict(Department.objects.filter(pk__in=dept_ids).values_list("id", "category"))

    def add(dept_id, desig_id, key, n):
        out[_key(dept_id, None)][key] += n
        if desig_id:
            out[_key(dept_id, desig_id)][key] += n

    for row in (
        Employee.objects.filter(status="active", department_id__in=dept_ids)
        .values("department_id", "designation_id", "employment_type")
        .annotate(n=Count("id"))
    ):
        # only the department's own kind of employee counts (a staff department holds staff)
        if row["employment_type"] == category.get(row["department_id"], "staff"):
            add(row["department_id"], row["designation_id"], "active", row["n"])
    for row in (
        OnboardingCandidate.objects.filter(department_id__in=dept_ids)
        .exclude(status__in=NC.CLOSED)
        .values("department_id", "designation_id")
        .annotate(n=Count("id"))
    ):
        add(row["department_id"], row["designation_id"], "joining", row["n"])
    leaving = ResignationRequest.objects.filter(
        employee__department_id__in=dept_ids,
        employee__status="active",
        offboarding_stage__in=OC.NOTICE,
        withdrawn_at__isnull=True,
        separated_at__isnull=True,
    ).select_related("employee")
    for r in leaving:
        lwd = off_records.effective_lwd(r)
        if lwd is None or lwd >= today:
            add(r.employee.department_id, r.employee.designation_id, "leaving", 1)
    for row in (
        HiringRequisition.objects.filter(department_id__in=dept_ids, status__in=C.REQ_OPEN)
        .values("department_id", "designation_id")
        .annotate(n=Sum(F("count") - F("filled_count")))
    ):
        add(row["department_id"], row["designation_id"], "open", max(0, int(row["n"] or 0)))
    return out


def _row(dept, desig, position, sanctioned, figs, planned) -> dict:
    active, joining, leaving, open_ = (figs.get(k, 0) for k in ("active", "joining", "leaving", "open"))
    gap = sanctioned - active + leaving - joining - open_
    return {
        "key": f"{dept.pk}:{desig.pk if desig else 0}",
        "positionId": position.pk if position else None,
        "departmentId": dept.pk,
        "departmentName": dept.name,
        "designationId": desig.pk if desig else None,
        "designationTitle": desig.title if desig else None,
        "branchId": dept.branch_id,
        "branchName": dept.branch.name if dept.branch_id and dept.branch else None,
        "employmentType": (position.employment_type if position else None) or dept.category or "staff",
        "sanctioned": sanctioned,
        "active": active,
        "joining": joining,
        "leaving": leaving,
        "open": open_,
        "gap": gap,
        "status": _status(gap),
        "planned": planned,
        "notes": (position.notes if position else "") or "",
        "effectiveFrom": common.iso(position.effective_from) if position else None,
        "updatedBy": (position.updated_by or None) if position else None,
        "updatedAt": common.iso(position.updated_at) if position else None,
    }


def table(request=None, *, branch=None, employment_type=None, department=None) -> dict:
    """{rows: designation rows, departments: department rows (each with `designations`), totals}."""
    from ..models import DepartmentHeadcount, Designation, HeadcountPosition

    depts = departments_in_scope(request, branch=branch, employment_type=employment_type, department=department)
    ids = [d.pk for d in depts]
    figs = figures(ids)
    positions = defaultdict(dict)
    for p in HeadcountPosition.objects.filter(department_id__in=ids).select_related("designation"):
        positions[p.department_id][p.designation_id] = p
    legacy = {h.department_id: h for h in DepartmentHeadcount.objects.filter(department_id__in=ids)}  # Required Roles
    desig_ids = {k[1] for k in figs if k[1]} | {d for per in positions.values() for d in per if d}
    designations = {d.pk: d for d in Designation.objects.filter(pk__in=desig_ids)}

    dept_rows, desig_rows = [], []
    totals = {k: 0 for k in ("sanctioned", "active", "joining", "leaving", "open", "gap")}
    counts = {"short": 0, "balanced": 0, "over": 0, "notSet": 0}
    active_all = 0
    for dept in depts:
        own = positions[dept.pk]
        children = []
        for desig_id in sorted(
            {d for d in own if d} | {k[1] for k in figs if k[0] == dept.pk and k[1]},
            key=lambda i: (designations[i].title.lower() if i in designations else "", i),
        ):
            desig = designations.get(desig_id)
            if desig is None:
                continue
            p = own.get(desig_id)
            children.append(_row(dept, desig, p, p.sanctioned if p else 0, figs.get(_key(dept.pk, desig_id), {}),
                                 p is not None))  # fmt: skip
        total_position = own.get(None)
        designation_sum = sum(p.sanctioned for d, p in own.items() if d)
        if total_position is not None:
            sanctioned, planned = total_position.sanctioned, True
        elif any(d for d in own):
            sanctioned, planned = designation_sum, True
        elif dept.pk in legacy and legacy[dept.pk].required_count:
            sanctioned, planned = legacy[dept.pk].required_count, True
        else:
            sanctioned, planned = 0, False
        row = _row(dept, None, total_position, sanctioned, figs.get(_key(dept.pk, None), {}), planned)
        row["allocated"] = designation_sum
        row["designations"] = children
        if total_position is None and dept.pk in legacy:
            row["notes"] = legacy[dept.pk].notes or ""
        dept_rows.append(row)
        desig_rows.extend(children)
        active_all += row["active"]
        if planned:
            for k in totals:
                totals[k] += row[k]
            counts[row["status"]] += 1
        else:
            counts["notSet"] += 1
    totals.update(
        departmentsShort=counts["short"],
        departmentsBalanced=counts["balanced"],
        departmentsOver=counts["over"],
        departmentsNotSet=counts["notSet"],
        activeAll=active_all,
        status=_status(totals["gap"]),
    )
    return {
        "rows": desig_rows,
        "departments": dept_rows,
        "totals": totals,
        "departmentOptions": [
            {"id": d.pk, "name": d.name, "branchId": d.branch_id, "category": d.category} for d in depts
        ],
    }


def department_figures(dept_id) -> dict | None:
    """{sanctioned, active, gap, ...} of one department (the MD portal's requisition cards)."""
    from ..models import Department

    dept = Department.objects.filter(pk=dept_id).first()
    if dept is None:
        return None
    for row in table(None, department=dept.pk)["departments"]:
        return {k: row[k] for k in ("sanctioned", "active", "joining", "leaving", "open", "gap", "status", "planned")}
    return None


# ─────────────────────────── saving ───────────────────────────


def _history(position, dept, desig, branch, employment_type, old, new, *, notes, by, removed=False, source="headcount"):
    from ..models import HeadcountChange

    HeadcountChange.objects.create(
        position=position if not removed else None,
        department=dept,
        department_name=dept.name if dept else "",
        designation=desig,
        designation_title=desig.title if desig else "",
        branch=branch,
        branch_name=branch.name if branch else "",
        employment_type=employment_type,
        old_value=old,
        new_value=new,
        removed=removed,
        notes=notes or "",
        source=source,
        changed_by=by or "",
    )


def sync_department(dept) -> None:
    """DepartmentHeadcount.required_count = the department's sanctioned figure (only when it has positions)."""
    from ..models import DepartmentHeadcount, HeadcountPosition

    own = {p.designation_id: p for p in HeadcountPosition.objects.filter(department=dept)}
    if not own:
        return
    figure = own[None].sanctioned if None in own else sum(p.sanctioned for p in own.values())
    hc, _ = DepartmentHeadcount.objects.get_or_create(department=dept)
    if hc.required_count != figure:
        hc.required_count = figure
        hc.save(update_fields=["required_count", "updated_at"])


def save_positions(data, request) -> int:
    """PUT {positions: [{departmentId, designationId?, branchId?, employmentType?, sanctioned, notes?, effectiveFrom?,
    remove?}], reason?}: upsert each (one HeadcountChange per changed figure), then sync DepartmentHeadcount. Returns how
    many rows changed. All or nothing."""
    from ..models import Branch, Department, Designation, HeadcountPosition

    items = data.get("positions")
    if not isinstance(items, list) or not items:
        raise HrAutomationError("Send the positions to save.", "positions", field="positions")
    if len(items) > 500:
        raise HrAutomationError("Save at most 500 positions at once.", "positions", field="positions")
    reason = common.text(data, "reason", limit=500)
    by = common.hr_name(request)
    scope = common.scope(request)
    changed = 0
    touched = set()
    with transaction.atomic():
        for i, item in enumerate(items):
            if not isinstance(item, dict):
                raise HrAutomationError(f"Position {i + 1} is not an object.", "positions", field="positions")
            dept = Department.objects.select_related("branch").filter(pk=common.to_id(item.get("departmentId"))).first()
            if dept is None or (scope is not None and dept.branch_id != scope):
                raise HrAutomationError(f"Position {i + 1}: choose a department.", "departmentId", field="departmentId",
                                        index=i)  # fmt: skip
            desig = None
            if item.get("designationId") not in (None, ""):
                desig = Designation.objects.filter(pk=common.to_id(item.get("designationId"))).first()
                if desig is None or desig.department_id not in (None, dept.pk):
                    raise HrAutomationError(
                        f"Position {i + 1}: the designation is not one of {dept.name}'s.", "designationId",
                        field="designationId", index=i,
                    )  # fmt: skip
            branch = dept.branch
            if item.get("branchId") not in (None, ""):
                branch = Branch.objects.filter(pk=common.to_id(item.get("branchId"))).first()
                if branch is None or (dept.branch_id and branch.pk != dept.branch_id):
                    raise HrAutomationError(f"Position {i + 1}: {dept.name} belongs to another unit.", "branchId",
                                            field="branchId", index=i)  # fmt: skip
            employment_type = str(item.get("employmentType") or dept.category or "staff")
            if employment_type not in C.EMPLOYMENT_TYPES or employment_type != (dept.category or "staff"):
                raise HrAutomationError(
                    f"Position {i + 1}: {dept.name} is a {dept.category or 'staff'} department.", "employmentType",
                    field="employmentType", index=i,
                )  # fmt: skip
            existing = (
                HeadcountPosition.objects.filter(department=dept, designation=desig, employment_type=employment_type)
                .filter(Q(branch=branch) if branch else Q(branch__isnull=True))
                .first()
            )
            if item.get("remove") in (True, "true", "1", 1):
                if existing is not None:
                    _history(existing, dept, desig, branch, employment_type, existing.sanctioned, 0, notes=reason,
                             by=by, removed=True)  # fmt: skip
                    existing.delete()
                    changed += 1
                    touched.add(dept.pk)
                continue
            sanctioned = common.integer(item, "sanctioned", 0, MAX_SANCTIONED, label=f"Position {i + 1}: sanctioned",
                                        required=True)  # fmt: skip
            notes = common.text(item, "notes", limit=1000) if "notes" in item else None
            effective = common.day(item, "effectiveFrom", label="Effective from") if "effectiveFrom" in item else None
            if existing is None:
                existing = HeadcountPosition.objects.create(
                    department=dept, designation=desig, branch=branch, employment_type=employment_type,
                    sanctioned=sanctioned, notes=notes or "", effective_from=effective, updated_by=by,
                )  # fmt: skip
                _history(existing, dept, desig, branch, employment_type, None, sanctioned, notes=notes or reason,
                         by=by)  # fmt: skip
                changed += 1
                touched.add(dept.pk)
                continue
            old = existing.sanctioned
            fields = []
            if sanctioned != old:
                existing.sanctioned = sanctioned
                fields.append("sanctioned")
            if notes is not None and notes != existing.notes:
                existing.notes = notes
                fields.append("notes")
            if "effectiveFrom" in item and effective != existing.effective_from:
                existing.effective_from = effective
                fields.append("effective_from")
            if fields:
                existing.updated_by = by
                existing.save(update_fields=[*fields, "updated_by", "updated_at"])
                if "sanctioned" in fields:
                    _history(existing, dept, desig, branch, employment_type, old, sanctioned,
                             notes=notes if notes is not None else reason, by=by)  # fmt: skip
                changed += 1
                touched.add(dept.pk)
        for dept in Department.objects.filter(pk__in=touched):
            sync_department(dept)
    if changed:
        from ..audit_utils import log_action

        log_action(request, "update", "recruitment", description=f"Headcount: {changed} position(s) changed",
                   new_values={"departments": sorted(touched)})  # fmt: skip
    return changed


def legacy_written(dept, required_count: int, notes, by: str) -> None:
    """The old Required Roles endpoint set a department's figure: a department that has positions gets it as its
    department-level position (with a history line), so both stay the same number."""
    from ..models import HeadcountPosition

    own = HeadcountPosition.objects.filter(department=dept)
    if not own.exists():
        return
    p = own.filter(designation__isnull=True).first()
    if p is None:
        p = HeadcountPosition.objects.create(
            department=dept, designation=None, branch=dept.branch, employment_type=dept.category or "staff",
            sanctioned=required_count, notes=notes or "", updated_by=by,
        )  # fmt: skip
        _history(p, dept, None, dept.branch, p.employment_type, None, required_count, notes=notes or "", by=by,
                 source="required_roles")  # fmt: skip
        return
    if p.sanctioned != required_count:
        old = p.sanctioned
        p.sanctioned = required_count
        p.updated_by = by
        p.save(update_fields=["sanctioned", "updated_by", "updated_at"])
        _history(p, dept, None, dept.branch, p.employment_type, old, required_count, notes=notes or "", by=by,
                 source="required_roles")  # fmt: skip


def history(request, *, department=None, designation=None, page=1, size=25) -> dict:
    from ..models import HeadcountChange

    qs = HeadcountChange.objects.all()
    scope = common.scope(request)
    if scope is not None:
        qs = qs.filter(department__branch_id=scope)
    if department:
        qs = qs.filter(department_id=department)
    if designation:
        qs = qs.filter(designation_id=designation)
    total = qs.count()
    rows = qs.order_by("-changed_at", "-id")[(page - 1) * size : page * size]
    return {
        "items": [
            {
                "id": h.pk,
                "positionId": h.position_id,
                "departmentId": h.department_id,
                "departmentName": h.department_name,
                "designationId": h.designation_id,
                "designationTitle": h.designation_title or None,
                "branchId": h.branch_id,
                "branchName": h.branch_name or None,
                "employmentType": h.employment_type,
                "before": h.old_value,
                "after": h.new_value,
                "removed": h.removed,
                "notes": h.notes,
                "source": h.source,
                "changedBy": h.changed_by or None,
                "changedAt": common.iso(h.changed_at),
            }
            for h in rows
        ],
        "total": total,
        "page": page,
        "pageSize": size,
    }
