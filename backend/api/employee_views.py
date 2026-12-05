"""Employee list/detail/create/update/delete, photo, status and location tracking."""

from decimal import Decimal

from . import org_category, salary_split
from .audit_utils import log_action
from .auth import get_token_employee_id, is_hr, require_auth, require_hr
from .branch_scope import get_branch_scope, scope_to_branch
from .employee_photo import (
    LINK_CACHE_CONTROL,
    is_embedded,
    is_own_photo_link,
    photo_digest,
    photo_link,
    photo_stand_ins,
    signature_matches,
)
from .image_compress import PHOTO, compress_data_url
from .models import Department, Designation, Employee
from .serializers import employee_json, parse_decimal
from .view_common import _error
from django.db import transaction
from django.db.models import Q, TextField, Value
from django.db.models.functions import Concat
from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response


# --- Employees ---


def _employee_queryset():
    return Employee.objects.select_related(
        "department", "designation", "branch", "reporting_manager", "reporting_manager__designation"
    )


def _serialize_employee(emp: Employee) -> dict:
    dept_name = emp.department.name if emp.department_id and emp.department else None
    return employee_json(emp, dept_name)


def _serialize_employee_for_list(emp: Employee) -> dict:
    """Same as _serialize_employee, except a photo stored as an embedded
    base64 data: URI is replaced with its signed link (employee_photo.photo_link:
    an absolute /api/employees/<id>/photo?v=&s= an <img> loads with no token).

    This is the actual fix for "opening Employees fetches every photo at
    once": one employee's photo alone was ~43KB of base64 sitting inline in
    every single row of the list response, downloaded whether or not that
    row was ever scrolled into view. A normal external URL (the common case
    -most employees have none, and this field also accepts a plain link) is
    left untouched, since it's already a cheap string with nothing to fetch
    eagerly. `emp` from _without_embedded_photos carries the digest the
    database computed (photo_digest), so the photo itself is never read.

    Deliberately NOT applied to _serialize_employee / the single-employee
    detail endpoint: EditEmployee.tsx loads a record via that endpoint,
    keeps whatever `photoUrl` it received in form state, and resubmits it
    unchanged on save if the user doesn't touch the photo. Substituting the
    value there would mean an unrelated edit silently overwriting the stored
    photo with an API link instead of the original picture.
    """
    row = _serialize_employee(emp)
    row["photoUrl"] = photo_link(emp.id, row.get("photoUrl"), getattr(emp, "photo_digest", None))
    return row


def _without_embedded_photos(qs):
    """The employees of `qs` without the embedded photos loaded.

    A photo is stored as a base64 data: URI of tens to hundreds of KB per person. The directory used to be sent to
    pages that never show a picture (Bulk Upload: it only needs names, codes and pay) with every one of them inline:
    on a real company that is tens of MB read from the database, copied into Python strings, rendered to JSON and
    sent, per visit, by a worker that has nothing else to do it with. Here the column is not read at all: database
    expressions keep the short value of an external link, mark an embedded picture with "data:" and compute its digest
    (employee_photo.photo_stand_ins), which _serialize_employee_for_list turns into the signed photo link."""
    for emp in qs.annotate(**photo_stand_ins()).defer("photo_url"):
        emp.photo_url = emp.photo_ref  # assigned, so reading it later never fetches the deferred column
        yield emp


def _photo_response(photo_url: str, cache_control: str) -> Response:
    """The picture inside a stored data: URL, as image bytes."""
    import base64

    try:
        header, encoded = photo_url.split(",", 1)
        # "data:image/jpeg;base64" -> "image/jpeg"
        content_type = header.split(":", 1)[1].split(";", 1)[0] or "application/octet-stream"
        raw = base64.b64decode(encoded)
    except Exception:
        return _error("Stored photo is corrupted", 500)

    from django.http import HttpResponse

    response = HttpResponse(raw, content_type=content_type)
    response["Cache-Control"] = cache_control
    return response


@api_view(["GET"])
def employee_photo(request: Request, pk: int) -> Response:
    """GET /api/employees/<id>/photo -the picture behind the link that list
    responses send in place of an embedded data: URI. Two ways in:

    - ?v=<digest>&s=<signature> (employee_photo.photo_link): no token, since an
      <img> sends none and the HR portal / employee apps load it from another
      domain. The signature proves the server made the link; v must be the
      digest of the photo stored NOW, so a replaced photo's old link is a 404
      and a link's bytes never change (cached for a year, immutable). A bad
      signature or a stale digest is a plain 404.
    - neither: the token check below (_employee_photo_with_token), unchanged.
    """
    version = request.query_params.get("v")
    signature = request.query_params.get("s")
    if version is None or signature is None:
        return _employee_photo_with_token(request, pk)
    if not signature_matches(pk, version, signature):
        return _error("Not found", 404)
    photo = Employee.objects.filter(pk=pk).values_list("photo_url", flat=True).first()
    if not is_embedded(photo) or photo_digest(photo) != version:
        return _error("Not found", 404)
    return _photo_response(photo, LINK_CACHE_CONTROL)


@require_auth
def _employee_photo_with_token(request: Request, pk: int) -> Response:
    """The photo for a Bearer token (no signed link).

    @require_auth (not @require_hr) because an employee token must reach
    this too, to view their own photo -it only rejects requests with no
    valid token at all, and populates request.jwt_user so the manual checks
    below (which _employee_get uses the same way) have something to read.

    Same access rule as _employee_get: an employee token may fetch only its
    own photo; HR must be branch-scoped to the employee. Only ever has
    something to serve when photo_url is a data: URI -a plain external URL
    employee record has nothing here to stream, since the browser already
    loads it directly from wherever it actually lives.
    """
    token_emp_id = get_token_employee_id(request)
    if token_emp_id is not None and token_emp_id != pk:
        return _error("Not found", 404)
    if token_emp_id is None and not is_hr(request):
        return _error("Authentication required", 401)

    emp = scope_to_branch(Employee.objects, request).filter(pk=pk).first()
    if not emp or not is_embedded(emp.photo_url):
        return _error("Not found", 404)
    # Employee photos change rarely; this only shaves repeat page-loads for
    # the same browser session, it never affects what a fresh fetch sees.
    return _photo_response(emp.photo_url, "private, max-age=3600")


@api_view(["GET", "POST"])
def employees(request: Request) -> Response:
    if request.method == "GET":
        # HR only. This returns the full staff directory -43 fields per
        # person including salaryAmount, bankAccount, pfNumber and phone -so
        # require_auth was far too weak: ANY signed-in employee could pull
        # every colleague's pay and bank details from the mobile app. No
        # employee-facing client calls this endpoint; they use
        # /api/employees/<id> for their own record instead.
        return require_hr(_employees_list)(request)
    return require_hr(_employees_create)(request)


def _employees_list(request: Request) -> Response:
    qs = _employee_queryset()
    qs = scope_to_branch(qs, request)
    dept_id = request.query_params.get("departmentId")
    desig_id = request.query_params.get("designationId")
    branch_id = request.query_params.get("branchId")
    emp_status = request.query_params.get("status")
    salary_type = request.query_params.get("salaryType")
    employment_type = request.query_params.get("employmentType")
    search = request.query_params.get("search", "").strip()
    if dept_id:
        qs = qs.filter(department_id=int(dept_id))
    if desig_id:
        qs = qs.filter(designation_id=int(desig_id))
    if branch_id:
        qs = qs.filter(branch_id=int(branch_id))
    if emp_status:
        qs = qs.filter(status=emp_status)
    if salary_type:
        qs = qs.filter(salary_type=salary_type)
    if employment_type:
        qs = qs.filter(employment_type=employment_type)
    if search:
        # Name was missing here, so "search by name or employee code" -which is
        # what every caller's placeholder promises -returned nothing for a
        # name. full_name is annotated rather than OR-ing first/last, so
        # "john smith" matches across the space; searching either part alone
        # still works via the individual fields.
        qs = qs.annotate(
            # output_field is required: first_name is a CharField and
            # last_name a TextField, and Concat refuses to guess across
            # mixed types (FieldError at query time, not import time).
            full_name=Concat("first_name", Value(" "), "last_name", output_field=TextField())
        ).filter(
            Q(employee_code__icontains=search)
            | Q(phone__icontains=search)
            | Q(first_name__icontains=search)
            | Q(last_name__icontains=search)
            | Q(full_name__icontains=search)
        )

    # countOnly=1 -just a number (e.g. the "Inactive" badge), never the rows.
    # The old behavior fetched every inactive employee's full record,
    # photo included, purely to read `.length` off the result -this replaces
    # that with a single COUNT query.
    if request.query_params.get("countOnly") in ("1", "true"):
        return Response({"count": qs.count()})

    page = request.query_params.get("page")
    if page is None:
        # No `page` param: the bare array every caller that doesn't know
        # about pagination expects. An embedded photo is its signed link, not
        # its bytes (see _serialize_employee_for_list): the pages that load
        # this whole directory only ever draw the photo in an <img> (or check
        # that there is one), and none sends a row back on save (Edit Employee reloads the record from
        # /api/employees/<id>, which keeps the data URI). `lite=1` used to be
        # the only way to get the links; it is still accepted, and now the same.
        return Response([_serialize_employee_for_list(e) for e in _without_embedded_photos(qs)])

    try:
        page_num = max(1, int(page))
        page_size = max(1, min(200, int(request.query_params.get("pageSize", 20))))
    except (TypeError, ValueError):
        return _error("page and pageSize must be numbers")

    # Aggregate counts describe the FULL filtered set (before pagination
    # slices it), so the staff/production tally badges stay accurate however
    # many pages exist -matching what the client-side .filter() used to
    # compute over the whole fetched array.
    total = qs.count()
    staff_count = qs.filter(employment_type="staff").count()
    production_count = qs.filter(employment_type="production").count()

    start = (page_num - 1) * page_size
    page_qs = qs.order_by("id")[start:start + page_size]
    return Response({
        "results": [_serialize_employee_for_list(e) for e in _without_embedded_photos(page_qs)],
        "count": total,
        "staffCount": staff_count,
        "productionCount": production_count,
        "page": page_num,
        "pageSize": page_size,
    })


def _assign_unit_code(branch_id: int | None) -> str | None:
    """
    Next "<branch code>-<n>" identifier for a branch, e.g. HO-1, HO-2,
    Unit1-1 -atomically incremented (select_for_update, inside a
    transaction) so two concurrent requests can never be handed the same
    number, and a number is never reused even after the employee holding it
    is later deleted or moved to a different branch. None if the employee
    has no branch, or that branch has no code set yet.
    """
    if branch_id is None:
        return None

    from django.db import transaction
    from .models import Branch

    with transaction.atomic():
        branch = Branch.objects.select_for_update().filter(pk=branch_id).first()
        if branch is None or not branch.code:
            return None
        branch.next_employee_seq += 1
        branch.save(update_fields=["next_employee_seq"])
        return f"{branch.code}-{branch.next_employee_seq}"


def _as_id(raw) -> int:
    """An id sent by a client, or 0 (which matches nothing) when it is not a number, so a bad value is "not found" and
    never a 500."""
    try:
        return int(raw)
    except (TypeError, ValueError):
        return 0


def _resolve_employee_relations(data: dict, request: Request, ctx=None) -> tuple[dict, list[str], list[str]]:
    """
    Resolve department/designation/branch from either an <field>Id (int FK —
    what the Add Employee dropdowns send) or a plain <field> name string
    (what the bulk-upload Excel importer sends). Returns (kwargs, warnings,
    notes) where kwargs has department/designation/branch_id ready for
    Employee.objects.create(), warnings are non-fatal notes about names that
    couldn't be used (the row/request still succeeds), and notes say what was
    created on the way ("Created designation 'Tailor' in Stitching").

    A department or designation NAMED but not found is created (org_lookup.py):
    the employee ends up with it, rather than with a blank and a warning. `ctx`
    is the bulk upload's ImportContext, which keeps the lookups between rows.
    """
    from .models import Designation as _Desig
    from .org_lookup import ImportContext, clean_name, is_blank_name

    ctx = ctx or ImportContext()
    org = ctx.org
    warnings: list[str] = []
    notes: list[str] = []
    # Staff and production employees have departments / designations of their own (org_category.py): a name is looked
    # up (and created) among those of the employee's kind.
    category = org_category.category_of_type(data.get("employmentType") or Employee.EMPLOYMENT_TYPE_STAFF)

    # Branch is resolved FIRST because the department lookup depends on it:
    # department names are unique per branch, not globally, so "CUTTING"
    # means a different row in each unit.
    scoped_branch_id = get_branch_scope(request)
    if scoped_branch_id is not None:
        branch_id = scoped_branch_id
    elif data.get("branchId"):
        branch_id = int(data["branchId"])
    elif clean_name(data.get("branch")):
        branch_name = clean_name(data["branch"])
        b = org.branch(branch_name)
        branch_id = b.id if b else None
        if b is None:
            warnings.append(f"Branch '{branch_name}' not found -left unassigned")
    else:
        branch_id = None

    dept = None
    if data.get("departmentId"):
        dept = Department.objects.filter(pk=_as_id(data["departmentId"])).first()
    elif not is_blank_name(data.get("department")):
        found = org.department(data["department"], branch_id, ctx.row, category=category)
        dept = found.obj
        if found.problem:
            warnings.append(f"{found.problem} -left blank")
        elif found.created:
            notes.append(f"Created department '{dept.name}'")

    # A row that named no branch can still inherit one from the department
    # it landed in -that is a fact about the data, not a guess.
    if branch_id is None and dept is not None and dept.branch_id is not None:
        branch_id = dept.branch_id

    desig = None
    if data.get("designationId"):
        desig = _Desig.objects.filter(pk=_as_id(data["designationId"])).first()
    elif not is_blank_name(data.get("designation")):
        found = org.designation(data["designation"], dept, ctx.row, category=category)
        desig = found.obj
        if found.problem:
            warnings.append(f"{found.problem} -left blank")
        elif found.created:
            notes.append(
                f"Created designation '{desig.title}'" + (f" in {dept.name}" if dept is not None else "")
            )

    # branch_id was resolved above, before the department lookup.
    return {"department": dept, "designation": desig, "branch_id": branch_id}, warnings, notes


def _rate_or_none(value) -> Decimal | None:
    try:
        return parse_decimal(value) if value not in (None, "") else None
    except Exception:
        return None


def _create_employee_from_data(
    data: dict, request: Request, strict: bool = True, ctx=None,
) -> tuple[Employee | None, str | None, list[str]]:
    """
    Create one Employee from a plain camelCase dict -the shape shared by
    both the single Add Employee JSON body and one row of a bulk-upload
    Excel import. Returns (employee, error, warnings): error is a hard-fail
    reason (nothing created); warnings are non-fatal notes about fields that
    were skipped (e.g. an unmatched department/branch name).

    `strict` gates Last Name / Phone as required -on for the single Add
    Employee form, off for bulk upload (where only Employee Code and First
    Name are mandatory; Last Name and Phone may be filled in later).

    `ctx` is a bulk upload's ImportContext (org_lookup.py): with it the checks that would otherwise be a query per
    row (is the code taken, the branch's next Unit Code, the production shift) are answered from memory, and what
    was created on the row's behalf is added to ctx.notes. Without it the behaviour is the plain single-employee one.
    """
    employee_code = str(data.get("employeeCode") or "").strip()
    first_name = str(data.get("firstName") or "").strip()
    last_name = str(data.get("lastName") or "").strip()
    phone = str(data.get("phone") or "").strip()

    if not employee_code:
        return None, "Employee code is required", []
    if not first_name:
        return None, "First name is required", []
    if strict and not last_name:
        return None, "Last name is required", []
    if strict and not phone:
        return None, "Phone is required", []
    employment_type = str(data.get("employmentType") or Employee.EMPLOYMENT_TYPE_STAFF).strip().lower()
    if employment_type not in (Employee.EMPLOYMENT_TYPE_STAFF, Employee.EMPLOYMENT_TYPE_PRODUCTION):
        return None, "Employment type must be Staff or Production", []
    if ctx.code_taken(employee_code) if ctx else Employee.objects.filter(employee_code=employee_code).exists():
        return None, f"Employee code '{employee_code}' already exists", []
    # a contract worker's device user id is never an employee code: every device punch under it is that worker's
    from .contract_workforce.service import employee_code_conflict

    clash = employee_code_conflict(employee_code, ctx.__dict__.setdefault("contract_ids", {}) if ctx else None)
    if clash:
        return None, clash, []

    relations, warnings, notes = _resolve_employee_relations(data, request, ctx)
    if ctx is not None:
        ctx.notes.extend(notes)
    # A department / designation picked by id must be of the employee's kind (names were looked up in it already).
    mismatch = org_category.employee_mismatch(employment_type, relations["department"], relations["designation"])
    if mismatch:
        return None, mismatch, []

    # An employee with no branch is invisible to EVERY branch login, and so
    # is every biometric punch they generate -it looks exactly like the
    # device has stopped syncing. A branch-scoped user always gets their own
    # branch here, so this only ever fires for an unscoped admin who left
    # the dropdown empty. Refusing is far kinder than the silent
    # disappearance it prevents.
    if relations["branch_id"] is None:
        return None, "Select a branch -an employee with no branch is hidden from every branch login", []

    # The salary is always split 50% + 50% (salary_split.py): a submitted split is checked here, before anything is
    # created, and a salary with none submitted (a bulk row, an older client) gets the automatic split.
    salary_amount = parse_decimal(data.get("salaryAmount"))
    breakup, split_error = salary_split.resolve(salary_amount, data.get("salaryBreakup"), None, total_changed=True)
    if split_error:
        return None, split_error, []
    # A production worker's salary structure (owner 2026-12-05, salary_revision/production_split.py): the Overall Shift
    # Salary (salaryPerShift) = Per-Day Shift Salary + Others. productionSplit {shiftSalary, others} is optional (none =
    # the whole rate is the Per-Day Shift Salary); sent without salaryPerShift, the rate is the two parts added up.
    production_parts = None
    salary_per_shift = parse_decimal(data.get("salaryPerShift"))
    if data.get("productionSplit") not in (None, ""):
        from .salary_revision import production_split

        rate = _rate_or_none(data.get("salaryPerShift"))
        if rate is None:
            sent, ps_error = production_split.parse(data.get("productionSplit"))
            if ps_error:
                return None, ps_error, []
            rate = salary_per_shift = sent[production_split.SHIFT] + sent[production_split.OTHERS_KEY]
        production_parts, ps_error = production_split.resolve(rate, data.get("productionSplit"), None)
        if ps_error:
            return None, ps_error, []
        production_parts = production_split.to_json(production_parts)

    # One savepoint around the writes: a value the database refuses (a salary too big for the column, say) fails this
    # employee alone, and takes neither the Unit Code number nor anything else of theirs with it.
    from django.db import transaction
    from .shift_views import auto_assign_production_shift

    with transaction.atomic():
        unit_code = ctx.unit_code(relations["branch_id"]) if ctx else _assign_unit_code(relations["branch_id"])

        emp = Employee.objects.create(
            employee_code=employee_code,
            first_name=first_name,
            last_name=last_name,
            gender=data.get("gender") or None,
            date_of_birth=data.get("dateOfBirth") or None,
            email=data.get("email") or None,
            phone=phone,
            role=data.get("role") or None,
            employment_type=employment_type,
            department=relations["department"],
            designation=relations["designation"],
            branch_id=relations["branch_id"],
            unit_code=unit_code,
            salary_type=data.get("salaryType") or "monthly",
            salary_amount=salary_amount,
            **({salary_split.COLUMNS[c]: breakup[c] for c in salary_split.COMPONENTS} if breakup else {}),
            salary_per_shift=salary_per_shift,
            production_split=production_parts,
            bank_name=data.get("bankName") or None,
            bank_account=data.get("bankAccount") or None,
            bank_ifsc=data.get("bankIfsc") or None,
            pf_number=data.get("pfNumber") or None,
            esi_number=data.get("esiNumber") or None,
            id_proof=data.get("idProof") or None,
            address=data.get("address") or None,
            join_date=data.get("joinDate") or None,
            father_name=data.get("fatherName") or None,
            mother_name=data.get("motherName") or None,
            biometric_device_id=data.get("biometricDeviceId") or None,
            # an uploaded photo is compressed before it is stored (image_compress.py); a link is kept as sent
            photo_url=compress_data_url(data.get("photoUrl") or None, PHOTO),
            blood_group=data.get("bloodGroup") or None,
            emergency_contact=data.get("emergencyContact") or None,
        )
        auto_assign_production_shift(emp, is_new=True, shift_cache=ctx.shift_cache if ctx else None)
    if ctx is not None:
        ctx.remember_code(employee_code)
    return emp, None, warnings


def _employees_create(request: Request) -> Response:
    emp, error, _warnings = _create_employee_from_data(request.data, request)
    if error:
        return _error(error)

    emp = _employee_queryset().get(pk=emp.pk)
    log_action(request, "create", "employees", record_id=emp.id,
               description=f"Created employee {emp.employee_code} -{emp.first_name} {emp.last_name}")
    return Response(_serialize_employee(emp), status=201)


@api_view(["GET", "PATCH", "DELETE"])
def employee_detail(request: Request, pk: int) -> Response:
    if request.method == "GET":
        return require_auth(_employee_get)(request, pk)
    if request.method == "PATCH":
        return require_hr(_employee_update)(request, pk)
    return require_hr(_employee_delete)(request, pk)


def _employee_get(request: Request, pk: int) -> Response:
    # An employee token may read ONE record: its own. The mobile app fetches
    # /api/employees/<own id> for the profile screen, which is the only
    # employee-facing use of this endpoint. Without this check any employee
    # could walk the id range and collect every colleague's salary, phone and
    # bank details one row at a time -the list endpoint being locked down
    # would have achieved nothing on its own.
    token_emp_id = get_token_employee_id(request)
    if token_emp_id is not None and token_emp_id != pk:
        # Same 404 as a genuinely missing row, so this cannot be used to
        # probe which employee ids exist.
        return _error("Employee not found", 404)

    emp = scope_to_branch(_employee_queryset(), request).filter(pk=pk).first()
    if not emp:
        return _error("Employee not found", 404)
    return Response(_serialize_employee(emp))


def _employee_update(request: Request, pk: int) -> Response:
    # One transaction with the employee row locked: the TDS endpoints (tds_views.py) lock the same row, so the Co Emp /
    # TDS swap can never be half done or overwritten by a save that read the employee a moment earlier.
    with transaction.atomic():
        return _employee_update_locked(request, pk)


def _employee_update_locked(request: Request, pk: int) -> Response:
    emp = scope_to_branch(_employee_queryset().select_for_update(of=("self",)), request).filter(pk=pk).first()
    if not emp:
        return _error("Employee not found", 404)

    original_branch_id = emp.branch_id
    original_salary = emp.salary_amount
    original_org = (emp.employment_type, emp.department_id, emp.designation_id)

    # The salary is locked after creation (Promotion & Increment, owner 2026-12-04): a change of the salary, the rate per
    # shift or their splits is refused here (the Employee Profile saves through this view too). The same values sent
    # back, or a salary that is still empty being filled, pass.
    from .salary_revision import lock as salary_lock

    locked = salary_lock.refusal(emp, request.data)
    if locked:
        return Response(salary_lock.refusal_body(locked), status=409)

    # Handle department: prefer departmentId (int FK); a plain name is looked up
    # (and created) below, once the branch it belongs to is known.
    if "departmentId" in request.data:
        raw = request.data.get("departmentId")
        if raw and not Department.objects.filter(pk=_as_id(raw)).exists():
            return _error("Department not found", 404)
        emp.department_id = _as_id(raw) if raw else None

    # Handle designation
    if "designationId" in request.data:
        raw = request.data.get("designationId")
        if raw and not Designation.objects.filter(pk=_as_id(raw)).exists():
            return _error("Designation not found", 404)
        emp.designation_id = _as_id(raw) if raw else None

    # Handle branch: a branch-scoped HR user can't move an employee to
    # another branch (their own branch_id wins regardless of payload).
    scoped_branch_id = get_branch_scope(request)
    if scoped_branch_id is not None:
        emp.branch_id = scoped_branch_id
    elif "branchId" in request.data:
        raw = request.data.get("branchId")
        emp.branch_id = int(raw) if raw else None
    if emp.branch_id is None:
        # Same reasoning as create -clearing a branch would hide the
        # employee and their punches from the unit that works with them.
        return _error("Select a branch -an employee with no branch is hidden from every branch login")

    if emp.branch_id != original_branch_id:
        # Moved to a different branch (or removed from one) -the old Unit
        # Code no longer describes them, so retire it and mint a fresh one
        # for the new branch (never touches the old branch's counter).
        emp.unit_code = _assign_unit_code(emp.branch_id)

    if "employeeCode" in request.data:
        new_code = (request.data["employeeCode"] or "").strip()
        if not new_code:
            return _error("Employee code is required")
        if Employee.objects.filter(employee_code=new_code).exclude(pk=pk).exists():
            return _error("Employee code already exists")
        if new_code != emp.employee_code:
            from .contract_workforce.service import employee_code_conflict

            clash = employee_code_conflict(new_code)
            if clash:
                return _error(clash)
        emp.employee_code = new_code

    field_map = {
        "firstName": "first_name",
        "lastName": "last_name",
        "gender": "gender",
        "dateOfBirth": "date_of_birth",
        "email": "email",
        "phone": "phone",
        "role": "role",
        "employmentType": "employment_type",
        "salaryType": "salary_type",
        "salaryAmount": "salary_amount",
        "salaryPerShift": "salary_per_shift",
        "status": "status",
        "bankName": "bank_name",
        "bankAccount": "bank_account",
        "bankIfsc": "bank_ifsc",
        "idProof": "id_proof",
        "pfNumber": "pf_number",
        "esiNumber": "esi_number",
        "address": "address",
        "joinDate": "join_date",
        "fatherName": "father_name",
        "motherName": "mother_name",
        "biometricDeviceId": "biometric_device_id",
        "photoUrl": "photo_url",
        "bloodGroup": "blood_group",
        "emergencyContact": "emergency_contact",
        "locationTrackingEnabled": "location_tracking_enabled",
        "coEmpEnabled": "co_emp_enabled",
    }
    if "employmentType" in request.data:
        emp_type = request.data.get("employmentType")
        if emp_type not in (Employee.EMPLOYMENT_TYPE_STAFF, Employee.EMPLOYMENT_TYPE_PRODUCTION):
            return _error("employmentType must be 'staff' or 'production'")
    if "coEmpEnabled" in request.data and not isinstance(request.data["coEmpEnabled"], bool):
        return _error("coEmpEnabled must be true or false")

    was_tds = emp.tds_enabled
    for json_key, model_key in field_map.items():
        if json_key in request.data:
            value = request.data[json_key]
            if model_key in ("salary_amount", "salary_per_shift"):
                value = parse_decimal(value)
            elif model_key == "date_of_birth":
                value = value or None
            elif model_key == "photo_url":
                if is_own_photo_link(emp.pk, value):
                    # a list row sent back (lists carry a link to the photo, not the photo): storing the link would
                    # replace the picture with a pointer to itself, so the stored photo stays as it is
                    continue
                value = compress_data_url(value, PHOTO)  # see create: an uploaded photo is stored compressed
            setattr(emp, model_key, value)
    # Co Emp and TDS are mutually exclusive (pf_esi.py): switching Co Emp ON for a TDS employee takes them out of TDS in
    # the same save. (TDS itself is only ever changed through /tds/employees; tdsEnabled / tdsPercent in this body are
    # not read.)
    moved_from_tds = bool(request.data.get("coEmpEnabled") is True and was_tds)
    if moved_from_tds:
        emp.tds_enabled = False
        emp.tds_percent = None

    # Keep the 50% + 50% salary split (salary_split.py) true to the salary. A submitted split is validated; a new
    # salary with none submitted re-scales the stored split (or creates the default one); an unchanged salary leaves
    # the split alone, and an employee who never had a split stays without one until their salary is next saved.
    if "salaryAmount" in request.data or "salaryBreakup" in request.data:
        stored = salary_split.breakup_of(emp)
        submitted = request.data.get("salaryBreakup")
        total_changed = (emp.salary_amount is None) != (original_salary is None) or (
            emp.salary_amount is not None and Decimal(str(emp.salary_amount)) != Decimal(str(original_salary))
        )
        if not (stored is None and not total_changed and submitted is None):
            parts, split_error = salary_split.resolve(
                emp.salary_amount, submitted, stored, total_changed=total_changed
            )
            if split_error:
                return _error(split_error)
            salary_split.apply_to_employee(emp, parts)
    # The production salary structure, Per-Day Shift Salary + Others (salary_revision/production_split.py): the lock above
    # only lets through the split shown now or one for a rate set for the first time in this save; it is checked against
    # the Overall Shift Salary and kept.
    if request.data.get("productionSplit") not in (None, "") and emp.salary_per_shift:
        from .salary_revision import production_split

        ps_parts, ps_error = production_split.resolve(emp.salary_per_shift, request.data.get("productionSplit"), None)
        if ps_error:
            return _error(ps_error)
        emp.production_split = production_split.to_json(ps_parts)
    # A department / designation sent as a NAME (an integration, a script; the HR forms send ids) is matched by name
    # and created when it does not exist yet, so the employee always ends up with what was asked for. Last, after
    # every check above, so a refused request leaves nothing behind.
    names_dept = "departmentId" not in request.data and "department" in request.data
    names_desig = "designationId" not in request.data and "designation" in request.data
    if names_dept or names_desig:
        from .org_lookup import OrgLookup

        org = OrgLookup()
        kind = org_category.category_of_type(emp.employment_type)
        if names_dept:
            found = org.department(request.data.get("department"), emp.branch_id, category=kind)
            if found.problem:
                return _error(found.problem)
            if found.obj is not None:
                emp.department = found.obj
        if names_desig:
            found = org.designation(request.data.get("designation"), emp.department, category=kind)
            if found.problem:
                return _error(found.problem)
            if found.obj is not None:
                emp.designation = found.obj
    mismatch = _org_mismatch_on_update(emp, original_org)
    if mismatch:
        transaction.set_rollback(True)  # a department / designation created by name above goes too
        return _error(mismatch)
    emp.save()
    # If employee type was changed to production, try to auto-assign a production shift
    if request.data.get("employmentType") == "production":
        from .shift_views import auto_assign_production_shift
        emp_fresh = Employee.objects.get(pk=pk)
        auto_assign_production_shift(emp_fresh)

    emp = _employee_queryset().get(pk=pk)
    log_action(request, "update", "employees", record_id=pk,
               description=f"Updated employee {emp.employee_code} -{emp.first_name} {emp.last_name}")
    if moved_from_tds:
        log_action(request, "update", "employees", record_id=pk,
                   description=f"Moved {emp.employee_code} -{emp.first_name} {emp.last_name} from TDS to Co Emp "
                               "(PF/ESI category): Co Emp turned on, TDS removed")
    return Response(_serialize_employee(emp))


def _org_mismatch_on_update(emp: Employee, original: tuple) -> str | None:
    """Why the department / designation an edit leaves this employee with is not of their kind (org_category.py).

    Checked for what the edit changes: a new department, a new designation, or a new employment type (which then needs
    a department and designation of the new kind - or none - in the same save). An edit of anything else (a phone
    number) never trips over an assignment that was there before the two kinds were separated."""
    old_type, old_dept, old_desig = original
    type_changed = emp.employment_type != old_type
    department = emp.department if emp.department_id and (type_changed or emp.department_id != old_dept) else None
    designation = emp.designation if emp.designation_id and (type_changed or emp.designation_id != old_desig) else None
    problem = org_category.employee_mismatch(emp.employment_type, department, designation)
    if problem and type_changed:
        kind = org_category.label(org_category.category_of_type(emp.employment_type))
        return (
            f"{problem} Changing someone to {kind} needs a {kind} department and designation (or none) in the same "
            "save."
        )
    return problem


def _employee_delete(request: Request, pk: int) -> Response:
    emp = scope_to_branch(Employee.objects, request).filter(id=pk).first()
    if not emp:
        return _error("Employee not found", 404)
    name = f"{emp.employee_code} -{emp.first_name} {emp.last_name}"
    emp.delete()
    log_action(request, "delete", "employees", record_id=pk, description=f"Deleted employee {name}")
    return Response({"message": "Employee deleted"})


@api_view(["PATCH"])
@require_hr
def employee_status(request: Request, pk: int) -> Response:
    emp = scope_to_branch(_employee_queryset(), request).filter(pk=pk).first()
    if not emp:
        return _error("Employee not found", 404)
    emp.status = request.data.get("status")
    emp.save(update_fields=["status", "updated_at"])
    return Response(_serialize_employee(emp))


@api_view(["PATCH"])
@require_hr
def bulk_location_tracking(request: Request) -> Response:
    """
    PATCH /api/employees/location-tracking/bulk
    Body: { enabled: bool, employeeIds?: number[] }
    Turns live location tracking on/off for many employees at once -powers
    the "Enable All" / "Disable All" buttons on the Tracking Settings tab.
    Without employeeIds, applies to every active employee in the caller's
    branch scope; with it, applies only to the given ids (still branch-scoped).
    """
    if "enabled" not in request.data:
        return _error("enabled is required")
    enabled = bool(request.data.get("enabled"))

    qs = scope_to_branch(Employee.objects, request).filter(status="active")
    employee_ids = request.data.get("employeeIds")
    if employee_ids:
        qs = qs.filter(pk__in=employee_ids)

    updated = qs.update(location_tracking_enabled=enabled)
    log_action(
        request, "update", "employees",
        description=f"Bulk {'enabled' if enabled else 'disabled'} live location tracking for {updated} employee(s)",
    )
    return Response({"updated": updated, "enabled": enabled})
