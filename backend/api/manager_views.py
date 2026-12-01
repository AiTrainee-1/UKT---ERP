from django.db.models import Q

from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response

from django.db import transaction

from . import approval_workflow as approval, whatsapp_approvals
from .audit_utils import log_action
from .auth import require_hr, require_auth, get_token_employee_id
from .branch_scope import scope_to_branch
from .hod_scope import coverage, department_conflicts, department_roster, effective_owner_map, managed_employee_ids
from .models import (
    Employee, Department,
    DepartmentManager, ManagerDepartmentAssignment, ManagerEmployeeAssignment, ManagerEmployeeExclusion,
    ResignationRequest, AttendanceOverrideRequest, CasualLeaveRequest, OnDutySession,
)


# ─── Helpers ──────────────────────────────────────────────────────────────────

def _manager_json(m, include_assignments=False):
    emp = m.employee
    if include_assignments:
        dept_assignments = list(m.department_assignments.select_related("department").all())
        emp_assignments = list(
            m.employee_assignments.select_related("employee__department", "employee__designation").all()
        )
    else:
        # Only counted and their department ids read: no join, and the list view's prefetch answers it with no query
        # per manager.
        dept_assignments = list(m.department_assignments.all())
    # An HOD covers employees two ways -a whole assigned DEPARTMENT (every
    # employee in it, automatically) and/or individually assigned employees
    # (ManagerEmployeeAssignment, for cross-department reports). Both count
    # toward this manager's real headcount, but an employee reports to exactly
    # ONE HOD (hod_scope.py: an individual assignment beats department coverage,
    # earliest wins among equals), so anyone listed here who really belongs to a
    # different active HOD is NOT counted or approved for here -they are returned
    # separately as `overlaps` so HR can see why the numbers differ from the
    # department headcount and move them if that is what they want. This is the
    # same rule manager_pending_requests and every other approval screen apply.
    all_assigned_employee_ids, overridden = coverage(m)
    data = {
        "id": m.id,
        "employeeId": emp.id,
        "employeeCode": emp.employee_code,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "department": emp.department.name if emp.department_id and emp.department else None,
        "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        "canApproveLeaves": m.can_approve_leaves,
        "canApprovePermissions": m.can_approve_permissions,
        "canApproveResignations": m.can_approve_resignations,
        "canApproveAttendance": m.can_approve_attendance,
        "canApproveCasualLeave": m.can_approve_casual_leave,
        "canApproveOnDuty": m.can_approve_on_duty,
        "canApproveMissingPunch": m.can_approve_missing_punch,
        "canApproveCompensation": m.can_approve_compensation,
        "isActive": m.is_active,
        "notes": m.notes,
        "createdAt": m.created_at.isoformat() if m.created_at else None,
        "departmentCount": len(dept_assignments),
        "employeeCount": len(all_assigned_employee_ids),
        # The IDs, not just the count: the User Management page needs to work
        # out which employees are under NO manager, which it can only do by
        # subtracting the union of every manager's assignments. Includes both
        # department-covered and directly-assigned employees (see above).
        "assignedEmployeeIds": all_assigned_employee_ids,
        # Listed against this HOD but reporting to a different one -see the comment above.
        "overlapCount": len(overridden),
        # People HR took OUT of this HOD's departments (still in the department, no longer reporting here).
        "removedCount": (
            ManagerEmployeeExclusion.objects.filter(
                manager=m, employee__department_id__in=[da.department_id for da in dept_assignments]
            ).count()
            if dept_assignments
            else 0
        ),
    }
    if include_assignments:
        owners = {
            o.id: o
            for o in DepartmentManager.objects.select_related("employee").filter(pk__in=set(overridden.values()))
        }
        direct_pairs = set(
            ManagerEmployeeAssignment.objects.filter(
                employee_id__in=list(overridden), manager_id__in=list(owners)
            ).values_list("employee_id", "manager_id")
        )
        data["overlaps"] = [
            {
                "employeeId": e.id,
                "employeeCode": e.employee_code,
                "name": f"{e.first_name} {e.last_name}",
                "department": e.department.name if e.department_id and e.department else None,
                "currentManager": _conflict_manager_json(owners[overridden[e.id]]),
                "via": "direct" if (e.id, overridden[e.id]) in direct_pairs else "department",
            }
            for e in Employee.objects.select_related("department")
            .filter(id__in=list(overridden))
            .order_by("first_name", "last_name")
            if overridden[e.id] in owners
        ]
        data["assignedDepartments"] = [
            {
                "id": da.department.id,
                "name": da.department.name,
                "assignedAt": da.created_at.isoformat() if da.created_at else None,
            }
            for da in dept_assignments
        ]
        data["assignedEmployees"] = [
            {
                "id": ea.employee.id,
                "employeeCode": ea.employee.employee_code,
                "name": f"{ea.employee.first_name} {ea.employee.last_name}",
                "department": ea.employee.department.name if ea.employee.department_id and ea.employee.department else None,
                "designation": ea.employee.designation.title if ea.employee.designation_id and ea.employee.designation else None,
                "assignedAt": ea.created_at.isoformat() if ea.created_at else None,
            }
            for ea in emp_assignments
        ]
    return data


def _get_manager_employee_ids(m):
    """(dept_ids, direct_ids) for building an approval filter: the employees this manager REALLY
    oversees, under the one-HOD-per-employee rule (see hod_scope.py).

    Both coverage paths are resolved down to one explicit employee list, so `dept_ids` is always
    empty: matching `employee__department_id__in=dept_ids` would sweep in people an individual
    assignment has given to another HOD. Every caller already builds
    `Q(employee_id__in=direct_ids)` and only adds the department clause `if dept_ids`, so they all
    pick this up unchanged (and new department members appear automatically, because the list is
    computed fresh on every request)."""
    return [], managed_employee_ids(m)


# ─── HR-only: CRUD for department managers ────────────────────────────────────

@api_view(["GET", "POST"])
@require_hr
def department_managers(request: Request) -> Response:
    if request.method == "GET":
        # _manager_json reads the prefetched department assignments; never the HOD's photo (a base64 data URL).
        qs = DepartmentManager.objects.select_related(
            "employee__department", "employee__designation"
        ).defer("employee__photo_url").prefetch_related("department_assignments").order_by("-created_at")
        # An HOD is an employee, so they belong to that employee's branch.
        # Each branch runs its own heads and its own approval chain.
        qs = scope_to_branch(qs, request, field="employee__branch_id")
        return Response([_manager_json(m) for m in qs])

    data = request.data
    emp_id = None
    if code := data.get("employeeCode") or data.get("employee_code"):
        found = scope_to_branch(Employee.objects, request).filter(employee_code=code).first()
        if not found:
            return Response({"error": f"Employee with code '{code}' not found"}, status=404)
        emp_id = found.id
    if not emp_id:
        emp_id = data.get("employeeId") or data.get("employee_id")
    if not emp_id:
        return Response({"error": "employeeCode or employeeId is required"}, status=400)

    try:
        # Scoped: a branch admin cannot promote another branch's employee
        # into an HOD they would then be unable to see or manage.
        emp = scope_to_branch(
            Employee.objects.select_related("department", "designation"), request
        ).get(pk=emp_id)
    except Employee.DoesNotExist:
        return Response({"error": "Employee not found"}, status=404)

    if DepartmentManager.objects.filter(employee=emp).exists():
        return Response({"error": "This employee is already a department manager"}, status=400)

    m = DepartmentManager.objects.create(
        employee=emp,
        can_approve_leaves=bool(data.get("canApproveLeaves", True)),
        can_approve_permissions=bool(data.get("canApprovePermissions", True)),
        can_approve_resignations=bool(data.get("canApproveResignations", True)),
        can_approve_attendance=bool(data.get("canApproveAttendance", True)),
        can_approve_casual_leave=bool(data.get("canApproveCasualLeave", True)),
        can_approve_on_duty=bool(data.get("canApproveOnDuty", True)),
        can_approve_missing_punch=bool(data.get("canApproveMissingPunch", True)),
        can_approve_compensation=bool(data.get("canApproveCompensation", True)),
        notes=data.get("notes"),
    )
    return Response(_manager_json(m, include_assignments=True), status=201)


@api_view(["GET", "PUT", "DELETE"])
@require_hr
def department_manager_detail(request: Request, pk: int) -> Response:
    try:
        m = scope_to_branch(
            DepartmentManager.objects, request, field="employee__branch_id"
        ).select_related(
            "employee__department", "employee__designation"
        ).prefetch_related(
            "department_assignments__department",
            "employee_assignments__employee__department",
            "employee_assignments__employee__designation",
        ).get(pk=pk)
    except DepartmentManager.DoesNotExist:
        return Response({"error": "Manager not found"}, status=404)

    if request.method == "GET":
        return Response(_manager_json(m, include_assignments=True))

    if request.method == "DELETE":
        m.delete()
        return Response(status=204)

    data = request.data
    if "canApproveLeaves" in data:
        m.can_approve_leaves = bool(data["canApproveLeaves"])
    if "canApprovePermissions" in data:
        m.can_approve_permissions = bool(data["canApprovePermissions"])
    if "canApproveResignations" in data:
        m.can_approve_resignations = bool(data["canApproveResignations"])
    if "canApproveAttendance" in data:
        m.can_approve_attendance = bool(data["canApproveAttendance"])
    if "canApproveCasualLeave" in data:
        m.can_approve_casual_leave = bool(data["canApproveCasualLeave"])
    if "canApproveOnDuty" in data:
        m.can_approve_on_duty = bool(data["canApproveOnDuty"])
    if "canApproveMissingPunch" in data:
        m.can_approve_missing_punch = bool(data["canApproveMissingPunch"])
    if "canApproveCompensation" in data:
        m.can_approve_compensation = bool(data["canApproveCompensation"])
    if "isActive" in data:
        m.is_active = bool(data["isActive"])
    if "notes" in data:
        m.notes = data["notes"]
    m.save()
    # Re-fetch with fresh prefetch
    m.refresh_from_db()
    return Response(_manager_json(
        DepartmentManager.objects.select_related(
            "employee__department", "employee__designation"
        ).prefetch_related(
            "department_assignments__department",
            "employee_assignments__employee__department",
            "employee_assignments__employee__designation",
        ).get(pk=pk),
        include_assignments=True,
    ))


# ─── Department assignments ───────────────────────────────────────────────────

def _department_conflict_payload(m, dept, conflicts, holders) -> dict:
    """The 409 body the assignment screen turns into its "already assigned to another HOD" dialog."""
    m_name = f"{m.employee.first_name} {m.employee.last_name}"
    n = len(conflicts)
    parts = []
    if n:
        parts.append(
            f"{n} employee{'s' if n != 1 else ''} in {dept.name} already "
            f"{'report' if n != 1 else 'reports'} to another HOD."
        )
    if holders:
        names = ", ".join(f"{h.employee.first_name} {h.employee.last_name}" for h in holders)
        parts.append(f"The whole {dept.name} department is already assigned to {names}.")
    parts.append(f"Reassign them to {m_name}, or keep the existing assignments unchanged.")
    return {
        "conflict": True,
        "conflictType": "department",
        "department": {"id": dept.id, "name": dept.name},
        "error": " ".join(parts),
        "holders": [_conflict_manager_json(h) for h in holders],
        "conflicts": [
            {
                "employeeId": c.employee.id,
                "employeeCode": c.employee.employee_code,
                "name": f"{c.employee.first_name} {c.employee.last_name}",
                "via": c.via,
                "manager": _conflict_manager_json(c.manager),
            }
            for c in conflicts
        ],
        "conflictCount": n,
    }


def _apply_department_assignment(m, dept, conflicts, holders, move_whole_department: bool, reassign_ids: set) -> Response:
    """Give `dept` to `m`, honouring HR's choice for each employee who already has an HOD.

    reassign_ids:  the conflicting employees HR chose to move to `m`; every other conflicting
                   employee is KEPT with the HOD they have today.
    Other HODs' department rows are only moved when at least one employee is being reassigned (or
    HR said "all"); if HR keeps everyone, nothing changes. All-or-nothing in one transaction."""
    with transaction.atomic():
        if holders:
            if not reassign_ids and not move_whole_department:
                return Response({
                    "message": f"Kept the existing assignments; '{dept.name}' was not assigned to this HOD.",
                    "assigned": False, "reassigned": 0, "kept": len(conflicts),
                }, status=200)
            # The department is moving away from its current holder(s). Anyone HR chose to KEEP with
            # them only belongs to them through that department, so pin those people to their HOD
            # individually first -otherwise moving the department would move them too.
            for c in conflicts:
                if c.via == "department" and c.employee.id not in reassign_ids:
                    ManagerEmployeeAssignment.objects.get_or_create(manager=c.manager, employee=c.employee)
            ManagerDepartmentAssignment.objects.filter(
                department=dept, manager__in=[h.pk for h in holders]
            ).delete()

        # Employees moving here from an individual assignment elsewhere: drop the old rows (they then
        # fall under this department). Everyone kept keeps their individual row, which -under the
        # one-HOD rule- keeps them out of this HOD's coverage.
        moving = [c.employee.id for c in conflicts if c.employee.id in reassign_ids and c.via == "direct"]
        if moving:
            ManagerEmployeeAssignment.objects.filter(
                employee_id__in=moving, manager__is_active=True,
            ).exclude(manager=m).delete()

        ManagerDepartmentAssignment.objects.get_or_create(manager=m, department=dept)
        ManagerEmployeeExclusion.objects.filter(manager=m, employee__department=dept).delete()

    kept = len([c for c in conflicts if c.employee.id not in reassign_ids])
    message = f"Department '{dept.name}' assigned"
    if conflicts:
        message += f": {len(reassign_ids)} reassigned to this HOD, {kept} left with their current HOD"
    return Response({
        "message": message, "assigned": True, "reassigned": len(reassign_ids), "kept": kept,
    }, status=201)


@api_view(["POST", "DELETE"])
@require_hr
def manager_department_assignments(request: Request, pk: int) -> Response:
    try:
        m = scope_to_branch(
            DepartmentManager.objects, request, field="employee__branch_id"
        ).get(pk=pk)
    except DepartmentManager.DoesNotExist:
        return Response({"error": "Manager not found"}, status=404)

    if request.method == "POST":
        dept_id = request.data.get("departmentId")
        if not dept_id:
            return Response({"error": "departmentId is required"}, status=400)
        try:
            dept = scope_to_branch(Department.objects, request).get(pk=dept_id)
        except Department.DoesNotExist:
            return Response({"error": "Department not found"}, status=404)
        if ManagerDepartmentAssignment.objects.filter(manager=m, department=dept).exists():
            return Response({"error": "Department already assigned to this manager"}, status=400)

        # An employee reports to ONE HOD. Giving a whole department to this HOD would silently
        # take on (or double up with) everyone in it who already reports to another HOD, so ask
        # first: HR either reassigns those employees here or leaves them where they are.
        conflicts, holders = department_conflicts(m, dept)
        reassign = request.data.get("reassign")
        if (conflicts or holders) and reassign is None:
            return Response(_department_conflict_payload(m, dept, conflicts, holders), status=409)

        conflict_ids = {c.employee.id for c in conflicts}
        if reassign is None or reassign == "none":
            reassign_ids: set[int] = set()
        elif reassign == "all":
            reassign_ids = set(conflict_ids)
        elif isinstance(reassign, list):
            try:
                reassign_ids = {int(i) for i in reassign} & conflict_ids
            except (TypeError, ValueError):
                return Response({"error": "reassign must be 'all', 'none' or a list of employee ids"}, status=400)
        else:
            return Response({"error": "reassign must be 'all', 'none' or a list of employee ids"}, status=400)

        return _apply_department_assignment(m, dept, conflicts, holders, reassign == "all", reassign_ids)

    dept_id = request.data.get("departmentId")
    if not dept_id:
        return Response({"error": "departmentId is required"}, status=400)
    with transaction.atomic():
        deleted, _ = ManagerDepartmentAssignment.objects.filter(manager=m, department_id=dept_id).delete()
        if not deleted:
            return Response({"error": "Assignment not found"}, status=404)
        # The carve-outs only mean something while the department is assigned; a fresh assignment later
        # starts with everyone in it.
        ManagerEmployeeExclusion.objects.filter(manager=m, employee__department_id=dept_id).delete()
    return Response(status=204)


# ─── Individual employee assignments ─────────────────────────────────────────

def _conflict_manager_json(m: DepartmentManager) -> dict:
    emp = m.employee
    return {
        "id": m.id,
        "employeeId": emp.id,
        "employeeName": f"{emp.first_name} {emp.last_name}",
        "employeeCode": emp.employee_code,
    }


def _find_employee_assignment_conflict(emp: Employee, m: DepartmentManager):
    """An employee should never be actively assigned to two HODs at once
    (direct assignment OR department coverage) -see _get_manager_employee_ids/
    _manager_json, which already treat both as equally "assigned" for
    headcount/Unassigned-staff purposes. Returns (conflict_type, other_manager)
    or (None, None) when there's no conflict, where conflict_type is
    "direct" (another manager has a ManagerEmployeeAssignment row for this
    exact employee -cleanly resolvable by moving that one row) or
    "department" (this employee's own department is assigned to a different
    active manager -not a single row to move, since the whole department is
    covered, not just this employee; the caller can still choose to also add
    a direct assignment to the new manager, but that leaves them reporting to
    both until the department assignment itself is changed -see the frontend
    confirm dialog's wording for how this is explained to HR).
    Only ACTIVE managers count as a real conflict -an assignment under a
    deactivated HOD is not "actively assigned" per the same convention
    ManagerAssignmentLookup.tsx's `assignable` list already uses."""
    direct = (
        ManagerEmployeeAssignment.objects
        .filter(employee=emp, manager__is_active=True)
        .exclude(manager=m)
        .select_related("manager__employee")
        .first()
    )
    if direct:
        return "direct", direct.manager

    if emp.department_id:
        dept_assignment = (
            ManagerDepartmentAssignment.objects
            .filter(department_id=emp.department_id, manager__is_active=True)
            .exclude(manager=m)
            .select_related("manager__employee")
            .first()
        )
        if dept_assignment:
            return "department", dept_assignment.manager

    return None, None


@api_view(["POST", "DELETE"])
@require_hr
def manager_employee_assignments(request: Request, pk: int) -> Response:
    try:
        m = scope_to_branch(
            DepartmentManager.objects, request, field="employee__branch_id"
        ).get(pk=pk)
    except DepartmentManager.DoesNotExist:
        return Response({"error": "Manager not found"}, status=404)

    if request.method == "POST":
        emp_id = None
        if code := request.data.get("employeeCode") or request.data.get("employee_code"):
            found = scope_to_branch(Employee.objects, request).filter(employee_code=code).first()
            emp_id = found.id if found else None
        if not emp_id:
            emp_id = request.data.get("employeeId") or request.data.get("employee_id")
        if not emp_id:
            return Response({"error": "employeeCode or employeeId is required"}, status=400)
        try:
            emp = scope_to_branch(Employee.objects, request).select_related("department").get(pk=emp_id)
        except Employee.DoesNotExist:
            return Response({"error": "Employee not found"}, status=404)

        # Already directly assigned to THIS manager -idempotent no-op, same
        # response as before this feature existed. Checked before conflict
        # detection so a merely-coincidental department-level conflict from a
        # THIRD manager (e.g. their dept was separately claimed after this
        # direct assignment was made) doesn't turn a harmless re-add attempt
        # into a confusing 409.
        if ManagerEmployeeAssignment.objects.filter(manager=m, employee=emp).exists():
            return Response({"error": "Employee already assigned to this manager"}, status=400)

        force = bool(request.data.get("force"))
        conflict_type, other_manager = _find_employee_assignment_conflict(emp, m)
        if conflict_type and not force:
            emp_name = f"{emp.first_name} {emp.last_name}"
            other_name = f"{other_manager.employee.first_name} {other_manager.employee.last_name}"
            if conflict_type == "direct":
                message = f"{emp_name} is already assigned to {other_name}. Remove them from {other_name} and assign to this HOD instead?"
            else:
                message = (
                    f"{emp_name} already reports to {other_name} through the "
                    f"{emp.department.name if emp.department else '—'} department. Move them to this HOD? "
                    f"They will then report only to this HOD, and {other_name} keeps the rest of the department."
                )
            return Response({
                "conflict": True,
                "conflictType": conflict_type,
                "existingManager": _conflict_manager_json(other_manager),
                "error": message,
            }, status=409)

        if conflict_type == "direct" and force:
            # A clean swap -the employee only ever reports to one HOD via a
            # direct assignment, so moving them means removing the old row.
            # A "department" conflict has no row to remove: the new direct
            # assignment below is what moves them, because an individual
            # assignment beats department coverage (hod_scope.py) -the other
            # HOD keeps the rest of the department, this employee reports only here.
            ManagerEmployeeAssignment.objects.filter(employee=emp).exclude(manager=m).delete()

        # Always a genuine create at this point -the "already assigned to
        # this manager" case returned early above.
        with transaction.atomic():
            ManagerEmployeeAssignment.objects.create(manager=m, employee=emp)
            # Covering someone on purpose supersedes an earlier "removed from the department list".
            ManagerEmployeeExclusion.objects.filter(manager=m, employee=emp).delete()
        return Response({"message": f"{emp.first_name} {emp.last_name} assigned"}, status=201)

    emp_id = request.data.get("employeeId") or request.data.get("employee_id")
    if not emp_id:
        return Response({"error": "employeeId is required"}, status=400)
    deleted, _ = ManagerEmployeeAssignment.objects.filter(manager=m, employee_id=emp_id).delete()
    if not deleted:
        return Response({"error": "Assignment not found"}, status=404)
    return Response(status=204)


# ─── The employees of the HOD's departments: listed automatically, removable ──

def _roster_json(m, roster) -> dict:
    """Every employee of every department assigned to `m`, grouped by department, each with where they
    stand (see hod_scope.RosterEntry)."""
    departments = []
    for dept, entries in roster:
        counts = {"reporting": 0, "removed": 0, "elsewhere": 0, "self": 0}
        employees = []
        for en in entries:
            counts[en.state] += 1
            e = en.employee
            employees.append({
                "employeeId": e.id,
                "employeeCode": e.employee_code,
                "name": f"{e.first_name} {e.last_name}".strip(),
                "designation": e.designation.title if e.designation_id and e.designation else None,
                "status": e.status,
                "state": en.state,
                "individual": en.individual,
                "manager": _conflict_manager_json(en.manager) if en.manager else None,
                "via": en.via,
            })
        departments.append({"id": dept.id, "name": dept.name, "counts": counts, "employees": employees})
    return {"managerId": m.id, "departments": departments}


@api_view(["GET"])
@require_hr
def manager_department_employees(request: Request, pk: int) -> Response:
    try:
        m = scope_to_branch(
            DepartmentManager.objects, request, field="employee__branch_id"
        ).select_related("employee").get(pk=pk)
    except DepartmentManager.DoesNotExist:
        return Response({"error": "Manager not found"}, status=404)
    return Response(_roster_json(m, department_roster(m)))


def _employee_ids_from(data) -> list[int] | None:
    """`employeeIds` (a list) or `employeeId` (one) from the body, as ints; None if absent or malformed."""
    raw = data.get("employeeIds")
    if raw is None:
        one = data.get("employeeId") or data.get("employee_id")
        raw = [one] if one else None
    if not isinstance(raw, list) or not raw:
        return None
    try:
        return list(dict.fromkeys(int(i) for i in raw))
    except (TypeError, ValueError):
        return None


@api_view(["POST", "DELETE"])
@require_hr
def manager_excluded_employees(request: Request, pk: int) -> Response:
    """POST: take employees out of the departments this HOD covers (they stay in the department; they just
    stop reporting to this HOD, so their requests go to the next HOD who holds it, or to HR).
    DELETE: put them back. Both take `employeeId` or `employeeIds`; nothing changes if any id is invalid."""
    try:
        m = scope_to_branch(
            DepartmentManager.objects, request, field="employee__branch_id"
        ).get(pk=pk)
    except DepartmentManager.DoesNotExist:
        return Response({"error": "Manager not found"}, status=404)

    ids = _employee_ids_from(request.data)
    if ids is None:
        return Response({"error": "employeeId or employeeIds is required"}, status=400)
    employees = list(scope_to_branch(Employee.objects, request).filter(pk__in=ids))
    if len(employees) != len(ids):
        return Response({"error": "Employee not found"}, status=404)

    if request.method == "POST":
        dept_ids = set(m.department_assignments.values_list("department_id", flat=True))
        for emp in employees:
            name = f"{emp.first_name} {emp.last_name}".strip()
            if emp.id == m.employee_id:
                return Response({"error": f"{name} is this department head, so there is nothing to remove."}, status=400)
            if emp.department_id not in dept_ids:
                return Response({"error": f"{name} is not in a department assigned to this HOD."}, status=400)
        with transaction.atomic():
            # An individual assignment would keep them under this HOD regardless, so it goes too.
            unassigned = ManagerEmployeeAssignment.objects.filter(manager=m, employee__in=employees).delete()[0]
            made = 0
            for emp in employees:
                made += ManagerEmployeeExclusion.objects.get_or_create(manager=m, employee=emp)[1]
        n = len(employees)
        return Response({
            "message": f"{n} employee{'s' if n != 1 else ''} removed from this HOD",
            "removed": n,
            "alsoUnassigned": unassigned,
        }, status=201 if made else 200)

    deleted, _ = ManagerEmployeeExclusion.objects.filter(manager=m, employee__in=employees).delete()
    if not deleted:
        return Response({"error": "Those employees were not removed from this HOD"}, status=404)
    # Putting them back does not guarantee they report here: another HOD may hold them individually, or
    # hold the department ahead of this one. Say where each one ended up.
    owner = effective_owner_map([e.id for e in employees])
    return Response({
        "message": f"{deleted} employee{'s' if deleted != 1 else ''} restored to this HOD",
        "restored": deleted,
        "reportingElsewhere": [e.id for e in employees if owner.get(e.id, m.id) != m.id],
    })


# ─── Mobile App: Manager profile + approval endpoints ─────────────────────────


def manager_from_token(request: Request):
    """(the active DepartmentManager of the employee who is signed in, None) or (None, the refusal to send)."""
    token_emp_id = get_token_employee_id(request)
    if not token_emp_id:
        return None, Response({"error": "Employee authentication required"}, status=403)
    m = (
        DepartmentManager.objects.select_related("employee")
        .prefetch_related("department_assignments", "employee_assignments")
        .filter(employee_id=token_emp_id, is_active=True)
        .first()
    )
    if m is None:
        return None, Response({"error": "Not a department manager"}, status=403)
    return m, None


def hod_display_name(m: DepartmentManager) -> str:
    """The name a Department Head's decision is recorded under."""
    return f"{m.employee.first_name} {m.employee.last_name}"


def hod_emp_filter(m: DepartmentManager) -> Q:
    """The requests this Department Head decides: of the employees they really oversee (hod_scope.py), never their own
    (the decision endpoints refuse a head's own request, so it is not listed for them either)."""
    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    return emp_filter & ~Q(employee_id=m.employee_id)


def _hod_pending_counts(m, emp_filter) -> dict[str, int]:
    """How many requests this Department Head can decide RIGHT NOW, per workflow, under the approval pipelines HR has
    configured (approval_workflow.py): a request only counts while it is this role's turn (or every step before it can
    be skipped), so switching a pipeline from 'HOD then HR' to 'HR then HOD' moves the counts by itself. The per-person
    switches (can_approve_*) still apply on top, exactly as before."""
    from .models import (
        BirthdayCompensationUse, EmployeePermission, HolidayWorkClaim, LeaveRequest, MissingPunchRequest, OutpassRequest,
    )

    cfgs = approval.all_configs()

    def mine(key, qs):
        return len(approval.filter_actionable(key, qs, approval.HOD, cfgs[key]))

    return {
        "leave": mine("leave", LeaveRequest.objects.filter(emp_filter, status="pending")),
        "permission": mine("permission", EmployeePermission.objects.filter(emp_filter, status="pending")),
        "resignation": (
            mine("resignation", ResignationRequest.objects.filter(emp_filter, status__in=["pending", "dept_approved"]))
            if m.can_approve_resignations else 0
        ),
        "attendance_correction": (
            mine("attendance_correction", AttendanceOverrideRequest.objects.filter(emp_filter, status="pending"))
            if m.can_approve_attendance else 0
        ),
        "casual_leave": (
            mine("casual_leave", CasualLeaveRequest.objects.filter(emp_filter, status="pending"))
            if m.can_approve_casual_leave else 0
        ),
        "holiday_work": (
            mine("holiday_work", HolidayWorkClaim.objects.filter(emp_filter, status="pending"))
            if m.can_approve_compensation else 0
        ),
        # Birthday Compensation days (2026-11-25): the head's step comes first, then HR's
        "birthday_compensation": (
            mine("birthday_compensation", BirthdayCompensationUse.objects.filter(emp_filter, status="pending"))
            if m.can_approve_compensation else 0
        ),
        "on_duty": (
            mine(
                "on_duty",
                OnDutySession.objects.filter(
                    emp_filter, status__in=[OnDutySession.STATUS_PENDING_HOD, OnDutySession.STATUS_PENDING_HR]
                ),
            )
            if m.can_approve_on_duty else 0
        ),
        "missing_punch": (
            mine(
                "missing_punch",
                MissingPunchRequest.objects.filter(
                    emp_filter,
                    status__in=[MissingPunchRequest.STATUS_PENDING_HOD, MissingPunchRequest.STATUS_PENDING_HR],
                ),
            )
            if m.can_approve_missing_punch else 0
        ),
        "outpass": (
            mine(
                "outpass",
                OutpassRequest.objects.filter(emp_filter, source=OutpassRequest.SOURCE_MANUAL, status="pending"),
            )
            if m.can_approve_permissions else 0
        ),
    }

@api_view(["GET"])
@require_auth
def manager_me(request: Request) -> Response:
    """Returns the current employee's manager profile and access flags."""
    token_emp_id = get_token_employee_id(request)
    if not token_emp_id:
        return Response({"error": "Employee authentication required"}, status=403)

    try:
        m = scope_to_branch(
            DepartmentManager.objects, request, field="employee__branch_id"
        ).select_related(
            "employee__department", "employee__designation"
        ).prefetch_related(
            "department_assignments__department",
            "employee_assignments__employee__department",
            "employee_assignments__employee__designation",
        ).get(employee_id=token_emp_id, is_active=True)
    except DepartmentManager.DoesNotExist:
        return Response({"isManager": False, "canSubmitLeave": False, "pendingApprovalsCount": 0, "canMonitor": False})

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request (the decision endpoints refuse it), so it is not counted for them either.
    emp_filter &= ~Q(employee_id=token_emp_id)

    counts = _hod_pending_counts(m, emp_filter)
    pending_leaves = counts["leave"]
    pending_perms = counts["permission"]
    pending_resignations = counts["resignation"]
    pending_attendance = counts["attendance_correction"]
    pending_casual = counts["casual_leave"]
    pending_on_duty = counts["on_duty"]
    pending_missing_punch = counts["missing_punch"]
    pending_compensation = counts["holiday_work"]
    # The same sum /manager/pending-requests sends as `totalPending`: every kind `_hod_pending_counts` counts, the gate
    # outpass requests included (a head with only an outpass waiting used to read 0 here and 1 on the Approvals page).
    pending_count = sum(counts.values())

    return Response({
        "isManager": True,
        "canSubmitLeave": True,
        # The HOD Employee Monitor (hod_monitor_views.py, 2026-11-30): every active Department Head may open it, whatever
        # the can_approve_* switches below say (monitoring is not approving). The apps show its menu item from this.
        "canMonitor": True,
        "canApproveResignations": m.can_approve_resignations,
        "canApproveAttendance": m.can_approve_attendance,
        "canApproveCasualLeave": m.can_approve_casual_leave,
        "canApproveOnDuty": m.can_approve_on_duty,
        "canApproveMissingPunch": m.can_approve_missing_punch,
        "canApproveCompensation": m.can_approve_compensation,
        "pendingApprovalsCount": pending_count,
        "pendingLeavesCount": pending_leaves,
        "pendingPermissionsCount": pending_perms,
        "pendingResignationsCount": pending_resignations,
        "pendingAttendanceCount": pending_attendance,
        "pendingCasualLeaveCount": pending_casual,
        "pendingOnDutyCount": pending_on_duty,
        "pendingMissingPunchCount": pending_missing_punch,
        "pendingCompensationCount": pending_compensation,
        # Birthday Compensation days waiting for this head (2026-11-25; inside pendingApprovalsCount)
        "pendingBirthdayCompensationCount": counts.get("birthday_compensation", 0),
        # Gate outpass requests waiting for this head (inside pendingApprovalsCount; the apps list an Outpass tab).
        "pendingOutpassCount": counts.get("outpass", 0),
        # The approval pipelines HR has configured, so the app can explain each request's path and hide a category whose
        # workflow is off or has no Department Head step (approval_workflow.py).
        "approvalWorkflows": approval.summary(),
        **_manager_json(m, include_assignments=True),
    })


def hod_requests(m: DepartmentManager, status_filter: str = "pending") -> dict:
    """Every request submitted to this Department Head (leave, permission, resignation, attendance change, casual leave,
    holiday work, On-Duty, missing punch, outpass). ``status_filter`` "pending" is only what they can decide NOW under
    the approval pipeline; "approved" / "rejected" / "all" are the history. Also the MD portal's HOD approvals."""
    from .models import LeaveRequest, EmployeePermission
    from .serializers import leave_request_json
    from .leave_views import _permission_json

    emp_filter = hod_emp_filter(m)
    cfgs = approval.all_configs()

    def mine(key, qs):
        """The rows to send. Asked for the pending ones, that is only what this Department Head can decide NOW under the
        approval pipeline HR configured (approval_workflow.py); any other status filter is just a history view."""
        if status_filter != "pending":
            return list(qs)
        return approval.filter_actionable(key, qs, approval.HOD, cfgs[key])

    leave_qs = LeaveRequest.objects.select_related(
        "employee__department", "employee__designation"
    ).filter(emp_filter)
    perm_qs = EmployeePermission.objects.select_related(
        "employee__department", "employee__designation"
    ).filter(emp_filter)

    if status_filter != "all":
        leave_qs = leave_qs.filter(status=status_filter)
        perm_qs = perm_qs.filter(status=status_filter)

    leave_qs = leave_qs.order_by("-created_at")
    perm_qs = perm_qs.order_by("-created_at")

    def _leave_with_emp(r):
        data = leave_request_json(r, cfg=cfgs["leave"])
        emp = r.employee
        # Include nested employee object so mobile can read either flat or nested fields
        data["employee"] = {
            "id": emp.id,
            "employeeCode": emp.employee_code,
            "name": f"{emp.first_name} {emp.last_name}",
            "firstName": emp.first_name,
            "lastName": emp.last_name,
            "department": emp.department.name if emp.department_id and emp.department else None,
            "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        }
        return data

    # One settings row and one query per employee-month for the whole list, not a settings read plus
    # a COUNT for every single permission (this list is unpaginated with status=all).
    from .leave_views import _CapStatusCache
    from .models import PayrollSettings
    _ps = PayrollSettings.get()
    _cap_cache = _CapStatusCache(_ps.permission_monthly_cap)

    def _perm_with_emp(p):
        data = _permission_json(p, settings=_ps, cap_cache=_cap_cache, cfg=cfgs["permission"])
        emp = p.employee
        data["employee"] = {
            "id": emp.id,
            "employeeCode": emp.employee_code,
            "name": f"{emp.first_name} {emp.last_name}",
            "firstName": emp.first_name,
            "lastName": emp.last_name,
            "department": emp.department.name if emp.department_id and emp.department else None,
            "designation": emp.designation.title if emp.designation_id and emp.designation else None,
        }
        return data

    from .recruitment_views import _resignation_json
    resign_qs = ResignationRequest.objects.select_related(
        "employee", "employee__department", "employee__designation", "dept_head"
    ).filter(emp_filter)
    if status_filter == "pending" and m.can_approve_resignations:
        resign_qs = resign_qs.filter(status__in=["pending", "dept_approved"])  # whoever holds it; mine() narrows
    elif status_filter != "all" and m.can_approve_resignations:
        resign_qs = resign_qs.filter(status=status_filter)
    elif not m.can_approve_resignations:
        resign_qs = ResignationRequest.objects.none()
    resign_qs = resign_qs.order_by("-created_at")

    from .growth_views import _override_request_dict
    attendance_qs = AttendanceOverrideRequest.objects.select_related(
        "employee__department", "employee__designation"
    ).filter(emp_filter)
    if status_filter != "all" and m.can_approve_attendance:
        attendance_qs = attendance_qs.filter(status=status_filter)
    elif not m.can_approve_attendance:
        attendance_qs = AttendanceOverrideRequest.objects.none()
    attendance_qs = attendance_qs.order_by("-created_at")

    # every compensation claim kind (2026-11-19): holiday work, OT allowance / shift credit, birthday, use of the balance
    from .compensation_claims import claims_json as compensation_claims_json
    from .models import HolidayWorkClaim
    holiday_qs = HolidayWorkClaim.objects.select_related(
        "employee__department", "employee__designation", "employee__branch", "overtime_record"
    ).prefetch_related("ledger_entries").filter(emp_filter)
    if status_filter != "all" and m.can_approve_compensation:
        holiday_qs = holiday_qs.filter(status=status_filter)
    elif not m.can_approve_compensation:
        holiday_qs = HolidayWorkClaim.objects.none()
    holiday_qs = holiday_qs.order_by("-created_at")

    # Birthday Compensation days (2026-11-25): the Department Head's step comes first, then HR's. A withdrawn one is
    # never listed (it was never decided).
    from .birthday_compensation import uses_json as birthday_uses_json
    from .models import BirthdayCompensationUse
    birthday_qs = BirthdayCompensationUse.objects.select_related(
        "employee__department", "employee__designation", "employee__branch"
    ).filter(emp_filter).exclude(status=BirthdayCompensationUse.STATUS_WITHDRAWN)
    if status_filter != "all" and m.can_approve_compensation:
        birthday_qs = birthday_qs.filter(status=status_filter)
    elif not m.can_approve_compensation:
        birthday_qs = BirthdayCompensationUse.objects.none()
    birthday_qs = birthday_qs.order_by("-created_at")

    from .casual_leave_views import _cl_dict
    casual_qs = CasualLeaveRequest.objects.select_related(
        "employee__department", "employee__designation"
    ).filter(emp_filter)
    if status_filter != "all" and m.can_approve_casual_leave:
        casual_qs = casual_qs.filter(status=status_filter)
    elif not m.can_approve_casual_leave:
        casual_qs = CasualLeaveRequest.objects.none()
    casual_qs = casual_qs.order_by("-created_at")

    from .geo_attendance_views import _on_duty_session_dict, with_pending_punch_count
    on_duty_qs = with_pending_punch_count(OnDutySession.objects.select_related(
        "employee__department", "employee__designation", "branch"
    ).filter(emp_filter))
    if m.can_approve_on_duty:
        if status_filter == "pending":
            on_duty_qs = on_duty_qs.filter(
                status__in=[OnDutySession.STATUS_PENDING_HOD, OnDutySession.STATUS_PENDING_HR]  # mine() narrows
            )
        elif status_filter != "all":
            on_duty_qs = on_duty_qs.filter(status=status_filter)
    else:
        on_duty_qs = OnDutySession.objects.none()
    on_duty_qs = on_duty_qs.order_by("-created_at")

    from .models import MissingPunchRequest
    from .missing_punch_views import _missing_punch_dict
    missing_punch_qs = MissingPunchRequest.objects.select_related(
        "employee__department", "employee__designation"
    ).filter(emp_filter)
    if m.can_approve_missing_punch:
        if status_filter == "pending":
            missing_punch_qs = missing_punch_qs.filter(
                status__in=[MissingPunchRequest.STATUS_PENDING_HOD, MissingPunchRequest.STATUS_PENDING_HR]  # mine() narrows
            )
        elif status_filter != "all":
            missing_punch_qs = missing_punch_qs.filter(status=status_filter)
    else:
        missing_punch_qs = MissingPunchRequest.objects.none()
    missing_punch_qs = missing_punch_qs.order_by("-created_at")

    from .models import OutpassRequest
    from .outpass_request_views import _outpass_request_json
    outpass_qs = OutpassRequest.objects.select_related(
        "employee__department", "employee__designation"
    ).filter(emp_filter, source=OutpassRequest.SOURCE_MANUAL)
    if status_filter != "all" and m.can_approve_permissions:
        outpass_qs = outpass_qs.filter(status=status_filter)
    elif not m.can_approve_permissions:
        outpass_qs = OutpassRequest.objects.none()
    outpass_qs = outpass_qs.order_by("-created_at")

    # Each On-Duty row also says which recorded route (DutyTrack) belongs to it, so the apps can offer "View route"
    # (GET /tracking/journeys/<id> lets this head in for exactly these employees); null when nothing was recorded.
    from .geo_tracking.serializers import journey_ids
    on_duty_rows = mine("on_duty", on_duty_qs)
    on_duty_journeys = journey_ids([s.pk for s in on_duty_rows])

    perm_rows = mine("permission", perm_qs)
    _cap_cache.prime(perm_rows)  # the monthly-cap positions of every listed permission in one query

    counts = _hod_pending_counts(m, emp_filter)
    return {
        "leaveRequests": [_leave_with_emp(r) for r in mine("leave", leave_qs)],
        "permissions": [_perm_with_emp(p) for p in perm_rows],
        "resignations": [_resignation_json(r, cfgs["resignation"]) for r in mine("resignation", resign_qs)],
        "attendanceRequests": [
            _override_request_dict(r, cfgs["attendance_correction"]) for r in mine("attendance_correction", attendance_qs)
        ],
        "casualLeaves": [_cl_dict(r, cfgs["casual_leave"]) for r in mine("casual_leave", casual_qs)],
        "holidayWorkClaims": compensation_claims_json(mine("holiday_work", holiday_qs), for_role="hod"),
        # each use with its compensation details (compDetail, 2026-12-02), read once for the whole list
        "birthdayCompensationUses": birthday_uses_json(
            mine("birthday_compensation", birthday_qs), for_role="hod", cfg=cfgs["birthday_compensation"]
        ),
        "onDutySessions": [
            {**_on_duty_session_dict(s, cfg=cfgs["on_duty"]), "journeyId": on_duty_journeys.get(s.pk)}
            for s in on_duty_rows
        ],
        "missingPunchRequests": [
            _missing_punch_dict(r, cfgs["missing_punch"]) for r in mine("missing_punch", missing_punch_qs)
        ],
        "outpassRequests": [
            _outpass_request_json(r, with_employee=True, cfg=cfgs["outpass"]) for r in mine("outpass", outpass_qs)
        ],
        "totalPending": sum(counts.values()),
        "approvalWorkflows": approval.summary(),
    }


@api_view(["GET"])
@require_auth
def manager_pending_requests(request: Request) -> Response:
    """The Department Head's own list, from their employee login (?status=pending|approved|rejected|all): see
    hod_requests."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return Response(hod_requests(m, request.query_params.get("status", "pending")))


def hod_decide_leave(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """Manager approves/rejects a leave request from their team."""
    from .models import LeaveRequest
    from .serializers import leave_request_json

    if not m.can_approve_leaves:
        return Response({
            "error": "Approve-leave permission is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_LEAVES_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    try:
        leave = LeaveRequest.objects.select_related(
            "employee__department", "employee__designation"
        ).filter(emp_filter).get(pk=pk)
    except LeaveRequest.DoesNotExist:
        # Either not found or not in this manager's scope
        if LeaveRequest.objects.filter(pk=pk).exists():
            return Response({"error": "This leave request is not in your approval scope"}, status=403)
        return Response({"error": "Leave request not found"}, status=404)

    status = data.get("status")
    if status not in ["approved", "rejected"] and approval.is_pending("leave", leave):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    from .leave_request_views import resolve_leave

    try:
        resolve_leave(
            leave, approval.HOD, status, actor, data.get("comment")
        )
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return Response(leave_request_json(leave))


@api_view(["PATCH"])
@require_auth
def manager_update_leave_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_leave."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_leave(m, pk, request.data, hod_display_name(m), request)


def hod_decide_permission(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """Manager approves/rejects a permission request from their team."""
    from .models import EmployeePermission
    from .leave_views import _permission_json

    if not m.can_approve_permissions:
        return Response({
            "error": "Approve-permission access is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_PERMISSIONS_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    try:
        perm = EmployeePermission.objects.select_related(
            "employee__department", "employee__designation"
        ).filter(emp_filter).get(pk=pk)
    except EmployeePermission.DoesNotExist:
        if EmployeePermission.objects.filter(pk=pk).exists():
            return Response({"error": "This permission request is not in your approval scope"}, status=403)
        return Response({"error": "Permission request not found"}, status=404)

    status = data.get("status")
    if status not in ["approved", "rejected"] and approval.is_pending("permission", perm):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    from .leave_views import resolve_permission

    try:
        resolve_permission(
            perm, approval.HOD, status, actor, data.get("comment")
        )
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return Response(_permission_json(perm))


@api_view(["PATCH"])
@require_auth
def manager_update_permission_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_permission."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_permission(m, pk, request.data, hod_display_name(m), request)


def hod_decide_outpass(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """Manager approves/rejects a manually-requested Outpass from their team.
    Reuses the Permissions capability (can_approve_permissions) rather than a
    dedicated flag -this is deliberately "the same approval system" as
    EmployeePermission, per the feature request."""
    from .models import OutpassRequest
    from .outpass_request_views import _outpass_request_json, resolve_outpass_request

    if not m.can_approve_permissions:
        return Response({
            "error": "Approve-permission access is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_PERMISSIONS_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    try:
        req = OutpassRequest.objects.select_related(
            "employee__department", "employee__designation"
        ).filter(emp_filter, source=OutpassRequest.SOURCE_MANUAL).get(pk=pk)
    except OutpassRequest.DoesNotExist:
        if OutpassRequest.objects.filter(pk=pk).exists():
            return Response({"error": "This outpass request is not in your approval scope"}, status=403)
        return Response({"error": "Outpass request not found"}, status=404)

    status = data.get("status")
    if status not in ["approved", "rejected"] and approval.is_pending("outpass", req):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    reviewer_name = actor
    try:
        resolve_outpass_request(req, status, reviewer_name, "dept_head", data.get("comment"))
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return Response(_outpass_request_json(req))


@api_view(["PATCH"])
@require_auth
def manager_update_outpass_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_outpass."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_outpass(m, pk, request.data, hod_display_name(m), request)


def hod_decide_attendance(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """
    Department Head approves/rejects an HR-submitted attendance override request.
    Approval writes the requested values onto AttendanceDayRecord (used by payroll).
    Rejection leaves the original attendance data untouched.
    """
    from .growth_views import _override_request_dict

    if not m.can_approve_attendance:
        return Response({
            "error": "Approve-attendance access is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_ATTENDANCE_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    try:
        req = AttendanceOverrideRequest.objects.select_related(
            "employee__department", "employee__designation"
        ).filter(emp_filter).get(pk=pk)
    except AttendanceOverrideRequest.DoesNotExist:
        if AttendanceOverrideRequest.objects.filter(pk=pk).exists():
            return Response({"error": "This request is not in your approval scope"}, status=403)
        return Response({"error": "Attendance override request not found"}, status=404)

    status_val = data.get("status")
    if status_val not in ["approved", "rejected"] and approval.is_pending("attendance_correction", req):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    reviewer_name = actor
    if status_val == "approved" and approval.can_act("attendance_correction", req, approval.HOD, for_actor=False):
        from .attendance_edit import approval_refusal

        # a day whose payroll is finalized (Payroll Done) can no longer change (2026-11-24)
        if refusal := approval_refusal(req, approval.HOD):
            return Response({"error": refusal, "code": "edit_refused"}, status=409)
    try:
        outcome = approval.decide(
            "attendance_correction", req, approval.HOD, status_val, actor=reviewer_name, comment=data.get("comment")
        )
    except approval.ApprovalError as exc:
        return approval.refusal(exc)

    if outcome.final:
        from .attendance_edit import finalize

        finalize(req, reviewer_name, request)

    from django.utils import timezone

    req.status = outcome.status
    req.reviewed_by = reviewer_name
    req.reviewed_at = timezone.now()
    if comment := data.get("comment"):
        req.review_comment = comment
    req.save()
    approval.stage_notice(
        req.employee,
        "attendance",
        approval.notice_for(
            f"attendance change for {req.date}", outcome, final_tail=" and your attendance has been updated"
        ),
        outcome,
    )
    if outcome.final or outcome.rejected:
        whatsapp_approvals.notify_decision(
            "attendance_correction", req, status_val, approver=reviewer_name, role="dept_head", comment=req.review_comment
        )
    return Response(_override_request_dict(req))


@api_view(["PATCH"])
@require_auth
def manager_update_attendance_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_attendance."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_attendance(m, pk, request.data, hod_display_name(m), request)


def hod_decide_on_duty(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """
    Department Head decision on the employee's On-Duty destination request. Under the default pipeline
    (approval_workflow.py) this is stage 1: approval moves the session to pending_hr (HR still has to approve
    before the session goes active); rejection is terminal. It writes the same session row HR's endpoints
    (geo_attendance_views.py) read from, through the same resolver, so HR and the Department Head always
    follow one pipeline.
    """
    from .geo_attendance_views import _on_duty_session_dict, resolve_on_duty_session

    if not m.can_approve_on_duty:
        return Response({
            "error": "Approve-on-duty access is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_ON_DUTY_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    try:
        session = OnDutySession.objects.select_related(
            "employee__department", "employee__designation", "branch"
        ).filter(emp_filter).get(pk=pk)
    except OnDutySession.DoesNotExist:
        if OnDutySession.objects.filter(pk=pk).exists():
            return Response({"error": "This session is not in your approval scope"}, status=403)
        return Response({"error": "On-Duty session not found"}, status=404)

    status_val = data.get("status")
    if status_val not in ("approved", "rejected") and approval.is_pending("on_duty", session):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    reviewer_name = actor
    try:
        resolve_on_duty_session(session, approval.HOD, status_val, reviewer_name, data.get("comment"))
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return Response(_on_duty_session_dict(session))


@api_view(["PATCH"])
@require_auth
def manager_update_on_duty_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_on_duty."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_on_duty(m, pk, request.data, hod_display_name(m), request)


def hod_decide_missing_punch(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """
    Department Head decision on a Missing Punch request. Under the default pipeline (approval_workflow.py) this is
    stage 1: approval moves the request to pending_hr (HR still has to give the final approval before the punch is
    actually added to attendance); rejection is terminal -HR never sees it. If HR has changed the pipeline the
    Department Head decides only when it is their step (or every step before theirs can be skipped).
    """
    from .models import MissingPunchRequest
    from .missing_punch_views import _missing_punch_dict, resolve_missing_punch

    if not m.can_approve_missing_punch:
        return Response({
            "error": "Approve-missing-punch access is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_MISSING_PUNCH_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    try:
        req = MissingPunchRequest.objects.select_related(
            "employee__department", "employee__designation"
        ).filter(emp_filter).get(pk=pk)
    except MissingPunchRequest.DoesNotExist:
        if MissingPunchRequest.objects.filter(pk=pk).exists():
            return Response({"error": "This request is not in your approval scope"}, status=403)
        return Response({"error": "Missing Punch request not found"}, status=404)

    status_val = data.get("status")
    if status_val not in ("approved", "rejected") and approval.is_pending("missing_punch", req):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    reviewer_name = actor
    try:
        resolve_missing_punch(req, approval.HOD, status_val, reviewer_name, data.get("comment"))
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return Response(_missing_punch_dict(req))


@api_view(["PATCH"])
@require_auth
def manager_update_missing_punch_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_missing_punch."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_missing_punch(m, pk, request.data, hod_display_name(m), request)


def hod_decide_casual_leave(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """Department Head approves/rejects a Casual Leave request from their team."""
    from .casual_leave_views import _cl_dict, apply_cl_decision

    if not m.can_approve_casual_leave:
        return Response({
            "error": "Approve-casual-leave access is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_CASUAL_LEAVE_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    try:
        cl = CasualLeaveRequest.objects.select_related(
            "employee__department", "employee__designation"
        ).filter(emp_filter).get(pk=pk)
    except CasualLeaveRequest.DoesNotExist:
        if CasualLeaveRequest.objects.filter(pk=pk).exists():
            return Response({"error": "This request is not in your approval scope"}, status=403)
        return Response({"error": "Casual leave request not found"}, status=404)

    status_val = data.get("status")
    if status_val not in ["approved", "rejected"] and approval.is_pending("casual_leave", cl):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    reviewer_name = actor
    try:
        apply_cl_decision(cl, status_val, reviewer_name, "dept_head", data.get("comment"))
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    return Response(_cl_dict(cl))


@api_view(["PATCH"])
@require_auth
def manager_update_casual_leave_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_casual_leave."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_casual_leave(m, pk, request.data, hod_display_name(m), request)


def _claim_audit_tail(claim, entries) -> str:
    """The end of the audit line for a HOD decision on a compensation claim: what the decision did to the balance
    (credit kinds: "added to the compensation balance"; a use request: "taken from the compensation balance"; an
    allowance: the minutes) and the ledger entry it wrote."""
    from .models import HolidayWorkClaim

    approved = claim.status == HolidayWorkClaim.STATUS_APPROVED
    if claim.kind == HolidayWorkClaim.KIND_OT_ALLOWANCE:
        when = f" for {claim.use_date.isoformat()}" if claim.use_date else " for the next working day"
        tail = f": {claim.minutes or 0} min late-in allowance" + (when if approved else "")
    elif claim.kind == HolidayWorkClaim.KIND_USE_BALANCE:
        tail = f": {claim.shifts:.2f} shift" + (" taken from the compensation balance" if approved else "")
    else:
        tail = f": {claim.shifts:.2f} shift" + (" added to the compensation balance" if approved else "")
    if entries:
        tail += f", ledger entry {entries[0].id} ({entries[0].entry_type})"
    return tail


def hod_decide_holiday_work(m: DepartmentManager, pk: int, data, actor: str, request: Request) -> Response:
    """
    Department Head decision on a compensation claim of ANY kind (approval workflow `holiday_work`; since 2026-11-19 the
    one claim table holds Sunday / holiday work, OT late-in allowance, OT shift credit, birthday credit and requests to
    use the balance, raised by HR or by the employee). Approval writes the claim's ledger entry once (a credit, or the
    debit of a use request; an allowance has none) and compensation_effects re-derives what the claim changes;
    rejection keeps the HOD's comment and changes nothing else. Needs the `can_approve_compensation` switch on the HOD's
    own profile. A claim that is already decided is refused, and so is an approval the claim's effects refuse (409,
    code claim_refused). Body: {"status": "approved" | "rejected", "comment"?}. Reply: the claim (as listed) with
    `credited` (true when the approval added shifts to the balance) and `effect` (one sentence: what the decision did).
    """
    from .compensation_claims import claim_json, decide, effect_text, what_text
    from .models import HolidayWorkClaim

    if not m.can_approve_compensation:
        return Response({
            "error": "Approve-compensation access is disabled for your account. Ask HR to enable it.",
            "code": "APPROVE_COMPENSATION_DISABLED",
        }, status=403)

    dept_ids, direct_ids = _get_manager_employee_ids(m)
    emp_filter = Q(employee_id__in=direct_ids)
    if dept_ids:
        emp_filter |= Q(employee__department_id__in=dept_ids)
    # A head never decides their own request, even when their own department is
    # one of the ones assigned to them.
    emp_filter &= ~Q(employee_id=m.employee_id)

    claim = HolidayWorkClaim.objects.filter(emp_filter).filter(pk=pk).first()
    if claim is None:
        if HolidayWorkClaim.objects.filter(pk=pk).exists():
            return Response({"error": "This request is not in your approval scope"}, status=403)
        # a withdrawn claim is deleted, so "not found" is (nearly always) a claim withdrawn before this click: the same
        # answer as the in-flight race below, so the apps that key on code "withdrawn" say the same thing (verification
        # 2026-11-19)
        return Response({"error": "This claim was withdrawn (or no longer exists).", "code": "withdrawn"}, status=404)

    status_val = data.get("status")
    if status_val not in ["approved", "rejected"] and approval.is_pending("holiday_work", claim):
        return Response({"error": "status must be 'approved' or 'rejected'"}, status=400)

    reviewer_name = actor
    try:
        claim, _outcome = decide(claim.pk, status_val, reviewer_name, data.get("comment"), role=approval.HOD)
    except approval.ApprovalError as exc:
        return approval.refusal(exc)
    except HolidayWorkClaim.DoesNotExist:
        # the employee / HR withdrew it (deleted the pending claim) between the list and this decision
        return Response({"error": "This claim was withdrawn.", "code": "withdrawn"}, status=404)
    claim = HolidayWorkClaim.objects.select_related(
        "employee__department", "employee__designation", "employee__branch", "overtime_record"
    ).prefetch_related("ledger_entries").get(pk=claim.pk)
    # The audit trail: who decided, and the ledger entry an approval wrote (the money-like part).
    entries = list(claim.ledger_entries.all())
    credited = [e for e in entries if e.entry_type == "credit"]
    log_action(
        request,
        "approve" if claim.status == HolidayWorkClaim.STATUS_APPROVED else "reject",
        "compensation",
        record_id=claim.id,
        description=(
            f"{reviewer_name} (Department Head) {claim.status} the {what_text(claim)} of {claim.employee.employee_code}"
            + _claim_audit_tail(claim, entries)
        ),
        new_values={
            "claimId": claim.id,
            "kind": claim.kind,
            "employeeId": claim.employee_id,
            "workDate": str(claim.work_date),
            "shifts": float(claim.shifts),
            "minutes": claim.minutes,
            "status": claim.status,
            "ledgerEntryId": entries[0].id if entries else None,
        },
    )
    from .holiday_work_views import hod_names

    body = claim_json(claim, for_role="hod", hods=hod_names([claim.employee_id]))
    body["credited"] = bool(credited)
    body["effect"] = effect_text(claim)
    return Response(body)


@api_view(["PATCH"])
@require_auth
def manager_update_holiday_work_status(request: Request, pk: int) -> Response:
    """The Department Head's own decision, from their employee login: see hod_decide_holiday_work."""
    m, refused = manager_from_token(request)
    if refused is not None:
        return refused
    return hod_decide_holiday_work(m, pk, request.data, hod_display_name(m), request)
