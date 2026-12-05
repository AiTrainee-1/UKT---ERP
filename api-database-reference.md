# UKTextiles HRMS — API & Database Reference

Auto-generated reference covering the complete Django REST backend (`backend/api/`): every registered API endpoint (252 routes) and every database table (71 models). This complements `backend.md` (architecture/setup) — that doc explicitly defers the full route list to this one.

**Auth shorthand used below:** `@require_auth` = any valid JWT (HR or employee). `@require_hr` = HR portal account only. `@require_super_admin` / `@require_master_admin` = progressively stricter HR-only tiers. "No auth decorator" is called out explicitly wherever it occurs — in this codebase it's usually deliberate (a public endpoint), but a few spots dispatch auth manually inside the function body instead of via a decorator, which is also noted.

---

# Part 1 — API Endpoints

## Health & Auth (views.py)

- **GET /api/healthz** — Trivial liveness check, returns `{"status": "ok"}`. No auth decorator (public, by design — used for uptime/health probes).
- **POST /api/auth/hr-login** — HR Portal login: validates username/password (bcrypt) against `HRUser`, enforces a per-username lockout (5 failed attempts/15 min via `HrLoginAttempt`) independent of the DRF IP throttle, logs the attempt, and on success issues a 12-hour JWT plus creates a `LoginSession` row (jti-linked, powers the Login Devices page/remote logout). No auth decorator (public login endpoint, as expected) — has `@throttle_classes([ScopedRateThrottle])`.
- **POST /api/auth/employee-login** — Mobile/employee login: looks up `Employee` by phone/email/employee_code, checks bcrypt password hash, stamps `last_mobile_login_at` (feeds the Mobile App Login report), and returns a JWT. No auth decorator (public login endpoint, as expected).
- **POST /api/auth/set-password** — Lets an employee (identified by phone/email/employee_code) set/reset their password hash directly, with only an 8-char minimum-length check — no verification of a prior password or OTP. No auth decorator (public, as expected for a "first-time password setup" flow — worth confirming this is intentionally unauthenticated).
- **GET /api/auth/me** — Returns the caller's identity from the JWT; for an HR role it re-resolves `HRUser`/`Role` fresh from the DB (not trusted from the token) to return live `isSuperAdmin`, `isMasterAdmin`, `permissions` (the role with the account's own changes on top, `effective_permissions`), and branch info. Since 2026-11-10 also the account category, read from the DB (the token's `category` claim is a hint only): `category` (`admin` | `hr_manager` | `hr_assistant`), `displayCategory` (also `super_admin` / `md`), `categoryLabel`, `approvalMode` (`explicit`: the approvals below decide; `legacy`: approve = edit on the module, as always), `approvals` `{kind: bool}` (after role, own changes and category locks) and `lockedApprovals` (`["attendance_correction", "missing_punch"]` for an HR Assistant). `@require_auth`.
- **POST /api/auth/logout** — Revokes the current session by stamping `revoked_at` on the `LoginSession` matching the JWT's `jti`. `@require_auth`.

## Departments (views.py)

- **GET, POST /api/departments** — GET lists departments (branch-scoped) annotated with active employee counts; POST creates a department, forcing the branch to the caller's scoped branch if they're branch-restricted, and refuses creation with no branch at all. `@require_hr` on the outer view (both methods).
- **GET, DELETE /api/departments/\<pk\>** — GET returns one department (with active employee count) branch-scoped; DELETE hard-deletes it. `@require_hr` on the outer view (both methods).

## Employees (views.py)

- **GET, POST /api/employees** — GET returns the full staff directory (branch-scoped, filterable by department/designation/branch/status/salaryType/employmentType/search-by-name-or-code, with `countOnly` and page/pageSize pagination modes including staff/production count aggregates); POST creates a new employee (auto-resolves department/designation/branch from either an ID or a name string, assigns the next branch unit code, auto-assigns a production shift if applicable). The outer `employees` function itself carries no decorator, but internally dispatches every request through `require_hr(...)` — so both GET and POST are effectively HR-only (the code comment notes this list previously leaked salary/bank/phone data to any logged-in employee).
- **GET, PATCH, DELETE /api/employees/\<pk\>** — GET returns one employee record (an employee token may only fetch their own, same 404 either way to avoid id-probing); PATCH updates any field (re-resolves department/designation/branch, re-mints unit code on branch change, re-runs production-shift auto-assignment; `departmentId` / `designationId` are the HR forms' way, and a plain `department` / `designation` NAME is also accepted and matched, or created when it does not exist, in the employee's branch / department — a null or blank name is ignored; POST /api/employees accepts the same names); DELETE removes the employee. No decorator on the outer `employee_detail` function; internally GET dispatches via `require_auth`, PATCH and DELETE via `require_hr`.
- **GET /api/employees/production**, **POST /api/employees/production/assign** — Employees → Production Employees. GET lists the production employees (`cycle` = all | unassigned | weekly | biweekly | monthly, `status` = active (default) | inactive | all, `search`, `departmentId`, `branchId`) with `payCycle` and the latest period-based payslip, plus `counts` for the tabs (they ignore `cycle`). POST `{employeeIds, cycle}` puts production employees on a cycle (`cycle: null` takes them off it) and answers `{updated, unchanged, skipped, pendingOnOtherCycle, counts}`; a staff employee or an id outside the caller's branch is skipped with a reason. Branch-scoped, `employees` permission module (edit to assign). Payroll already generated keeps the cycle it was generated on.
- **GET /api/employees/production/cycle-change-preview?ids=1,2&cycle=weekly|biweekly|monthly|unassigned** (2026-11-06) — Read-only; what moving these employees would mean for their pay, for the confirmation shown before the move. Per employee `{employeeId, employeeCode, name, fromCycle, toCycle, changes, warn, lastPayroll {payrollId, cycle, kind, label, periodStart, periodEnd, status} | null, nextPeriod {start, end} | null, payRanges, alreadyPaid, catchUp, legacyGap, refused, message}`; `warn` is true only when the employee really changes cycle AND has payroll history; `message` is the owner's sentence with the real cycles and dates (plus a catch-up sentence, and the Settings note when the target cycle has no first period start). Top level `{cycle, label, nextPeriod, configError, warnCount, employees, skipped}`. Same permission as the assign endpoint (`employees` at edit level, 403 otherwise), branch-scoped; 400 for no / bad ids or an unknown cycle; at most 2000 ids.
- **GET /api/employees/\<pk\>/photo** — Streams a data-URI-stored employee photo as a real image response — the counterpart of the photo links list responses send. With `?v=<digest>&s=<signature>` (a signed link, below): no token, `Cache-Control: private, max-age=31536000, immutable`; a bad signature, or a `v` that is not the digest of the photo stored now, is a 404. Without them (as before): the owning employee token, or branch-scoped HR, 1 hr cache; `@require_auth`.
- **Employee photo links (`api/employee_photo.py`, 2026-11-05)** — A photo is stored inline as a base64 `data:` URL (one list measured 86 MB because one 2 MB photo repeated in every row), so the list and summary responses named below send `photoUrl` as an absolute signed link, `<API origin>/api/employees/<id>/photo?v=<digest>&s=<signature>`, instead of the picture: `v` = first 16 hex of md5 of the stored text (equal to Postgres `md5(photo_url)`, so queries compute it without reading the photo), `s` = HMAC-SHA256(`SECRET_KEY`, `employee-photo:<id>:<v>`), first 32 hex. An `<img>` loads it with no token from any domain; a new photo gives a new link (cache-busting), and the old link becomes a 404. The origin is the request's scheme + host (behind the proxy via `X-Forwarded-Proto/Host`, set by `api.request_context.RequestContextMiddleware`), else `BACKEND_PUBLIC_URL`, else relative. An external photo link and `null` are sent unchanged. Carried by: `GET /api/employees` (every mode: bare, `lite=1`, paginated), `/api/hr-requests`, `/api/outpass-requests` (and the HoD / mobile approval lists that reuse its rows), `/api/tea-break/records` and `/my-status`, tea-break / gate scan results, `/api/gate-devices/scan-log`, `/api/visitor/records` (and Reception), the visitor form's employee lookup, Device Control people (and the photo save's answer), `/api/recruitment/dashboard` + `/new-joinees`, `/api/employee/hod`. Unchanged, still the data URL: `GET /api/employees/<id>` (Edit Employee sends it back on save; a PATCH whose `photoUrl` is the employee's own photo link is ignored, so a list row sent back cannot replace the photo), `/api/idcard` and the public verification page, the employee's own profile, the Co HRMS Portal sync.
- **PATCH /api/employees/\<pk\>/status** — Updates an employee's `status` field (branch-scoped). `@require_hr`.
- **Co Emp and TDS**: Employee JSON carries `coEmpEnabled`, `tdsEnabled` and `tdsPercent`; PF / ESI apply only while `coEmpEnabled` is true, TDS only while `tdsEnabled` is true, and the two exclude each other. See *PF & ESI, TDS and Co Emp* below for the switch, the `/api/tds/employees` endpoints and the coverage numbers.
- **Salary split (`salaryBreakup`)** — Employee JSON carries `salaryBreakup` (`{basic, da, retainingAllowance, otherAllowance, petrolAllowance, hra, specialAllowance, ca}` as numbers, or `null`). `POST /api/employees` and `PATCH /api/employees/<id>` accept `salaryBreakup` (all eight keys, exact decimal text or numbers, ≥ 0, at most 2 decimals) and validate it against `salaryAmount`: Basic + DA + Retaining Allowance must be 50% of the salary, the other five the other 50%, and together they must equal it to the paisa (an odd paisa may sit in either portion) → 400 with the reason, nothing saved. Omitted on create → the automatic split (equal shares, each half shared equally); omitted on PATCH with a *new* `salaryAmount` → the stored split re-scaled to it (or the automatic one if none is stored); unchanged salary → left alone; clearing the salary clears the split, and sending a split with no salary is a 400. `POST /api/increments` moves the split with the new salary too.
- **POST /api/employees/bulk-upload** — Multipart Excel upload; validates the header row exactly matches one of the layouts in `employee_bulk_views.py`: the **Staff** sheet (`category=staff`: Salary Type, Salary Amount and the eight salary-split columns Basic, DA, Retaining Allowance, Other Allowance, Petrol Allowance, HRA, Special Allowance, CA — all blank = automatic split; any filled = blanks count as 0 and it must be a valid 50/50 split, else that row fails), the **Production** sheet (`category=production`: Salary Per Shift, no salary columns), or the older combined sheet with an Employment Type column (27 columns, or plus the split columns). A sheet of the other kind is refused as `invalid_template` with a message naming it; neither new sheet has an Employment Type column, the section decides it. Skips "SAMPLE" rows, creates one new `Employee` per valid row (loosened required-field rules vs. the single Add form). `mode=preview` processes the whole file inside a transaction that is rolled back (nothing, not even audit rows, is written) and returns the same report as `mode=apply` (the default, 201). The response keeps `created`, `failed`, `errors`, `warnings`, `sampleRowsSkipped` and adds `counts` (`created`, `duplicate`, `invalid`, `failed`, `skipped`, ...) and `rows`: one `{row, code, name, status, messages, warnings, changes, notes}` per sheet row, where status is `created`, `duplicate` (code already in the system, or repeated in the file), `invalid` (a value the form would refuse), `failed` (unexpected error) or `skipped` (sample row). **A Department or Designation the row names that does not exist yet is created** (`org_lookup.py`: matched ignoring case and stray spaces, "-"/"N/A"/"nil" mean none, a title over 100 characters is refused for that cell only): the department in the employee's branch, the designation in the employee's department (a designation belongs to a department; the Add/Edit form and a branch login see it through that). What was created is in the row's `notes` ("Created designation 'Tailor' in Stitching") and in the response's `newDepartments` (`[{name, rows}]`) and `newDesignations` (`[{title, department, rows}]`; for a check, what *would* be created). **Limits** (a file must never take the worker down): the sheet is read as a stream (formatting on a million empty rows costs nothing), at most 10 MB and 5,000 employee rows, and the request gives up after `BULK_UPLOAD_TIME_BUDGET` seconds (default 20, below gunicorn's 30 s kill) — any of these returns 413 `{error: "too_large", message}` with **nothing changed**. The whole file is one transaction (a check rolls it back), each row has its own savepoint so one bad row fails alone, the lookups and the next Unit Code / production shift are done once per request, and the audit entries are written in one query (≈ 3–4 queries per row, it was ≈ 15). `@require_hr`, `@parser_classes([MultiPartParser, FormParser])`.
- **POST /api/employees/bulk-update** — Companion multipart Excel upload for *existing* employees, matched by Employee Code; only overwrites cells that are both non-blank and actually different (a new Salary Amount re-scales the stored split; split cells identical to what is stored count as "not edited", so an export re-uploaded with only the amount changed works; changes show as "Salary Split"), reports not-found codes, unchanged rows, and a per-employee changed-fields summary. It accepts the Staff / Production sheets and their `*_export` variants (the same columns plus a trailing **Status** of Active / Inactive, which makes an employee Inactive or active again). With `category` (staff | production) and `employeeStatus` (active | inactive) the file is the list of THAT kind: a row for an employee of another kind or state is `invalid` ("upload it from that section"), the kind cannot be changed from the sheet, and the employees of that list who are **not in the file** come back as `missing` (`{id, code, name, department, designation, branch, joinDate, dataCounts: {attendance, payroll, leaves}, action, result}`) with `scope: {total, inFile}`. They are left alone unless the caller says otherwise: `missingAction` (keep | inactive | delete; `inactive` only for the active list) and per-code overrides `missingDecisions` (a JSON object), and any delete needs `confirmDelete=true` (else 400 — nothing is deleted without confirmation). Decisions are validated before anything is written; a file with no employee rows never lists everyone as missing. `mode=preview` writes nothing at all. The response adds `counts` (`updated`, `unchanged`, `duplicate`, `invalid`, `failed`, `skipped`, `notFound`, `madeInactive`, `deleted`, `kept`, `missing`) and `rows` (as for bulk-upload plus `unchanged`, `updated` with `changes`, `not_found`). Without `category` the older behaviour is unchanged. A Department / Designation named in a row that does not exist yet is created, exactly as for bulk-upload (`notes`, `newDepartments`, `newDesignations`; the old "Designation not found - kept the current one" warning is gone), and the same limits and 413 apply (the message adds "leave *employees not in the file* on Keep for each part" so splitting a file never removes anyone). Employees are fetched in one query without their photo and password hash, and a changed row writes only the fields the sheet changed (`update_fields`), so a password set a moment earlier can never be overwritten. `@require_hr`, `@parser_classes([MultiPartParser, FormParser])`.
- **PATCH /api/employees/location-tracking/bulk** — Turns `location_tracking_enabled` on/off for many employees at once (all active employees in scope, or a given `employeeIds` list). `@require_hr`.

## PF & ESI, TDS and Co Emp (pf_esi.py, pf_esi_views.py, tds_views.py, pf_esi_coverage_export.py)

PF and ESI apply **only to employees whose Co Emp switch is on** (`Employee.co_emp_enabled`), by rule lists the **Super Admin** keeps on Settings → PF & ESI; employees on the **TDS list** (`tds_enabled`, `tds_percent`) have tax deducted at source instead and never PF / ESI; everybody else has neither. Co Emp and TDS are mutually exclusive (the server swaps one for the other in one transaction). Bodies are JSON in camelCase, money is a JSON number with two decimals, and errors are `{ "error": "<message>" }` plus the status (a 403 / 409 adds `message` and a machine code in `error`). The model, the rules and the arithmetic are explained in `backend.md` Section 4.17.

A **rule** is `{ id, label, basis, minAmount, maxAmount, ratePercent }` and matches when `minAmount <= amount <= maxAmount` (both ends included, `maxAmount` 0 = no upper limit), where `amount` is the employee's FULL MONTHLY amount of the rule's `basis`: `basic` (Basic of the salary split, the default), `first_portion` (Basic + DA + Retaining Allowance) or `total` (the whole monthly salary; production: the monthly equivalent of the period's pay). Four independent lists: `staff.pfRules`, `staff.esiRules`, `production.pfRules`, `production.esiRules`; the first matching rule wins, no match means no deduction of that kind.

- **GET `/api/pf-esi-settings?branchId=`**: **any HR login** reads (not gated by a module). A Super Admin: no `branchId` = the global rules, `branchId=N` = that branch (its own set when it has one, else the global rules it follows). Any other login always gets its own scope (its branch's own set if any, else global); naming another branch is `403 { error: "permission_denied" }`, an unknown branch 404. Answers `{ scope: { branchId, branchName, isOverride }, canEdit, version, staff: { pfRules, esiRules }, production: { pfRules, esiRules }, branches: [{ id, name, hasOverride }] (Super Admin only, else `[]`), basisOptions: [{ value, label, description }], limits: { maxRulesPerList: 50, maxAmount, maxRatePercent: 100 } }`. `version` is a content hash of the four lists of that scope.
- **PUT `/api/pf-esi-settings`**: **Super Admin only** (checked live in the database; anybody else `403 { error: "permission_denied", message: "Only the Super Admin can change PF / ESI rules." }`). Body `{ branchId (null = global), expectedVersion (required), staff?: { pfRules?, esiRules? }, production?: { pfRules?, esiRules? } }`; a list that is sent REPLACES that list entirely, a list that is left out is kept, deleting a rule means leaving it out. A rule in the body is `{ id?, label?, basis?, minAmount, maxAmount, ratePercent }` (blank id = the server assigns one, blank label = "Rule N", no basis = `basic`; numbers or numeric text with at most 2 decimals, `0 <= minAmount`, `maxAmount` 0 or at least `minAmount`, `0 <= ratePercent <= 100`, amounts up to 99,999,999.99, at most 50 rules a list, ids unique in a list). Saving a branch for the first time creates its own set (all four lists become the branch's own). `200` = the GET shape of the saved scope; `409 { error: "stale_version", message, currentVersion }` when the rules changed since `expectedVersion`; `400 { error, list, ruleIndex, field, otherRuleIndex? }` for a bad rule (`list` is one of `staff.pfRules` ... `production.esiRules`, `ruleIndex` 0-based, `field` one of `label | basis | minAmount | maxAmount | ratePercent | id | list`; overlapping ranges of one list name both rules), a missing `expectedVersion` or an empty body; 404 unknown `branchId`. Audit: module `settings`, action `update`, old and new lists.
- **DELETE `/api/pf-esi-settings?branchId=`**: Super Admin only; `branchId` is required (the global rules cannot be deleted). Makes the branch follow the global rules again and answers the GET shape for it (`isOverride: false`). 400 without `branchId`, 404 unknown branch, 403 as above. Audited.
- **GET `/api/pf-esi/coverage?type=staff|production|all&branchId=&detail=0|1`**: module `employees` (view); active employees only; a branch login only ever sees its own branch. `{ asOf, filters: { type, branchId }, staff: {...}, production: {...}, employees?: [...] }` (a class that was not asked for is omitted; `employees` only with `detail=1`). Each class has `total`, `coEmp`, `tds`, `notCoEmp`, `withPf`, `withEsi`, `withBoth`, `withAny` (PF and/or ESI), `withNeither` (Co Emp but no rule matched) and `notEvaluated` (production: Co Emp with no generated payroll yet), with `total = coEmp + tds + notCoEmp` and `coEmp = withAny + withNeither + notEvaluated`. A detail row is `{ id, employeeCode, name, employmentType, departmentName, branchId, branchName, category: co_emp | tds | none, pf, esi (true | false | null), pfRatePercent, esiRatePercent, status: pf_esi | pf_only | esi_only | neither | not_evaluated | tds | not_co_emp, tdsPercent }`. Staff are judged on their current salary split, production on the monthly equivalent of their latest generated period. 400 for a bad `type` or a non-numeric `branchId`.
- **GET `/api/pf-esi/coverage/export?format=xlsx|pdf&type=staff|production|all&branchId=`**: the same data as a file (same permission and scope as the counts). Excel: one worksheet per class (`Staff PF-ESI coverage`, `Production PF-ESI coverage`) holding a summary block (the counts above, numeric cells) and one row per employee (code, name, class, department, branch, category, PF and PF %, ESI and ESI %, status, TDS %); PDF: a printable A4 landscape document with the same two sections, repeated table header and "Page X of Y". Response `Content-Type` is `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` or `application/pdf`, `Content-Disposition: attachment; filename="pf_esi_coverage_<type>_<YYYY-MM-DD>.<xlsx|pdf>"`, `Cache-Control: no-store`. Errors are the JSON shape: 400 (`format must be xlsx or pdf`, bad `type` / `branchId`), 413 when a file would have more employees than Excel (30,000) or PDF (5,000) holds (choose a type or branch), 401 / 403 as everywhere. Each file is audit-logged (action `export`, module `employees`). The query parameter is `format` (the Report Center uses `fmt`): this view switches DRF's `?format=` renderer negotiation off, which would otherwise answer 404.
- **GET `/api/tds/employees?type=staff|production|all&search=&status=active|all&branchId=`**: module `employees` (view), branch-scoped. `{ employees: [{ id, employeeCode, name, departmentName, designationTitle, branchId, branchName, employmentType, status, tdsPercent }], counts: { all, staff, production } }` (`counts` ignore `type`, `search` and `status`, so tab badges stay stable). Anything else for `type` / `status` is a 400.
- **POST `/api/tds/employees`**: module `employees` (edit). `{ employeeCode, percent }` (`0 < percent <= 100`, at most 2 decimals, number or numeric text). `201 { employee: <row above>, movedFromPfEsi }` where `movedFromPfEsi` is true when the employee was Co Emp (taken out of Co Emp and put in TDS in one transaction). 404 `{ error, code: "employee_not_found" }` (also for a code of another branch), 400 `employee_inactive` (code) or a bad percentage or a missing code, 409 `{ error: "UK001 is already in TDS (10%). Edit the percentage instead.", code: "already_in_tds" }`. Audited (`create`, `employees`).
- **PATCH `/api/tds/employees/<id>`** `{ percent }` → `200 { employee }`; 404 `not_in_tds` / unknown or out of scope, 400 bad percentage. **DELETE `/api/tds/employees/<id>`** → `200 { employee, removed: true }`; the employee ends up in no category (Co Emp stays off). Both audited.
- **The Co Emp switch** is `PATCH /api/employees/<id> { coEmpEnabled: true | false }` (the existing endpoint, module `employees`): anything but a JSON boolean is `400 "coEmpEnabled must be true or false"`, and turning it **on** for a TDS employee clears `tdsEnabled` / `tdsPercent` in the same transaction. `tdsEnabled` / `tdsPercent` in a PATCH body are ignored: TDS membership only changes through `/api/tds/employees`. The employee JSON carries `coEmpEnabled`, `tdsEnabled` and `tdsPercent` (null unless `tdsEnabled`).
- **Retired settings.** `GET /api/payroll-settings` no longer returns and `PUT` ignores `pfRate`, `esiRate`, `esiApplicableBelow`, `prodPfRate`, `prodEsiRate`, `prodEsiApplicableBelow`, `prodPfEfEnabled`, `prodPfEfRules`, `staffPayrollRulesEnabled` and `prodPayrollRulesEnabled` (the database columns stay, unused; migration 0127 converted what was enabled into rules).
- **Where the rules show up.** Salary slips and payroll rows carry `tdsDeduction` / `tdsPercent`; the payroll insights `rules` lists the real rule lists of the scope (group "Statutory (PF / ESI)", items `pf_rules`, `esi_rules`, `pf_esi_scope`, `tds`, each linked to `/hr/settings?tab=pf_esi#<anchor>`), and their `details` deductions include `pf`, `esi` and `tds` lines (`TDS (10%)`, only for a TDS payroll) that add up to the total. The Report Center has **PF / ESI Coverage** (`pf-esi-coverage`) and **TDS Statement** (`tds-statement`) next to the PF and ESI statements.

## Org Structure (Branches & Designations)

- **GET, POST /api/branches** — `@require_hr`. GET lists active `Branch` rows. POST creates a branch (name, code, location, address, manager name, phone, head-office flag — setting `isHeadOffice=true` unsets it on every other branch, geofence lat/lng/radius).
- **GET, PUT, DELETE /api/branches/\<pk\>** — `@require_hr`. GET/PUT read or update any of the branch fields above; DELETE is a soft-delete (`is_active = False`), not a row removal.
- **GET, POST /api/designations** — `@require_hr`. GET lists designations (scoped to branch via their department, annotated with active employee counts), optionally filtered by `departmentId`. POST creates a designation (title, department, level); a branch-scoped caller must supply a `departmentId` that belongs to their own branch (400/404 otherwise) — an unscoped admin may create one with no department.
- **GET, PUT, DELETE /api/designations/\<pk\>** — `@require_hr`. Branch-scoped via department; GET returns detail plus active employee count, PUT updates title/department/level, DELETE removes the row. A designation outside the caller's branch scope 404s identically to a genuinely missing one, to avoid confirming its existence.

## Shift Management

- **GET, POST /api/shifts** — `@require_hr`. GET lists branch-scoped `ShiftTemplate` rows (filterable by `shiftType`/`departmentId`), each with `assignedCount` (active employees on it now) and `branchId`; POST creates a new shift template (name, type, start/end time, gender rule, grace period, first-half-end/lunch settings for staff, department, default flag), stamped with the creator's branch scope. POST and PUT run `validate_template` (shift_views.py) and answer `400 {error, fieldErrors}`: the name is required, at most 80 characters and unique per branch and type (case-insensitive); type is staff or production; start and end are valid times with **end after start by at least 60 minutes (overnight shifts are refused)**; gender is all/male/female and production is always all; grace 0–60; for staff the first-half end lies strictly inside the shift, lunch 15–120 and lunch grace 0–30 (a production shift stores no first-half end).
- **GET, PUT, DELETE /api/shifts/\<pk\>** — `@require_hr`. Reads, updates (validated as the whole shift it becomes, plus: the type cannot change once any assignment exists, a Male/Female-only rule cannot be set while assigned employees of the other gender are on it, and a shift with active employees cannot be deactivated) or deletes a branch-scoped shift template. DELETE is refused with `409 {code: "shift_in_use", activeAssignments, totalAssignments}` while ANY assignment (current or past) references the shift, because deleting it cascades away the assignments attendance and payroll resolve past days from; deactivate it instead.
- **GET, POST /api/shift-assignments** — `@require_auth`, with an inline extra check on POST (`is_hr(request)`, else 403 — so only HR can create assignments even though the route accepts any authenticated caller). GET lists branch-scoped active-employee shift assignments (an employee token forces the results to their own id; otherwise filterable by `employeeId`/`shiftId`/`activeOnly`/`employmentType`). POST creates a new `EmployeeShiftAssignment` (employee, shift, effective dates, optional per-employee custom start/end time override, Saturday-off flag).
- **POST /api/shift-assignments/plan** and **POST /api/shift-assignments/apply** — `@require_hr`. The Manage Shifts assignment flow (rules in `shift_planner.py`). Body: `shiftId`, `effectiveFrom`, `selection: {includeAll, employees|departments|designations: {include: [ids], exclude: [ids]}}`, optional `customStartTime`/`customEndTime`/`saturdayOff`/`notes`, `onConflict` (`keep` default | `reassign`) and per-employee `decisions: {"<employeeId>": "keep"|"reassign"}`. An active employee (in the caller's branch) is selected when they match ANY include rule (or `includeAll`: everyone of the shift's type); any exclude rule then removes them. Each selected employee is `new` (nothing covers them on the date), `unchanged` (same shift and schedule), `conflict` (another shift, the same shift with another schedule, or a shift scheduled to start later; resolved by `decisions`/`onConflict`), `skipped` (shift type differs from employment type, gender rule, shift of another branch), `blocked` (a shift of theirs already started AFTER the chosen date, so backdating would rewrite history) or `excluded`. `plan` returns `{ok, errors, warnings, shift, effectiveFrom, counts, rows}` and writes nothing; request-level problems (no shift/date/selection, inactive shift, overnight custom hours, Saturday off on a production shift, a date more than a year ahead) are in `errors`, a past date is a warning. `apply` plans again inside a transaction with row locks and writes only that fresh plan (400 with the plan and nothing written when it has errors; 201 when something was assigned, else 200) and adds `applied` counts and a per-row `outcome`. Writing: the assignment in effect is closed the **day before** the date and a new open one starts on it (no overlap, which the Report Center flags); one that already started on the date is changed in place; shifts scheduled for later are cancelled by closing them before they start; `assigned_by` is the signed-in HR user's name. Applying the same request twice changes nothing the second time.
- **POST /api/shift-assignments/end** — `@require_hr`. Takes employees off their shift: `assignmentIds` and `lastDay` (default today). Each assignment is closed with `effective_to = lastDay`, so earlier days keep the shift; one that has not started yet is deleted; a `lastDay` before the start of a shift that has already begun is a 400 and nothing is changed.
- **POST /api/shift-assignments/bulk** — `@require_hr`. Assigns one shift to many employees at once, selected by explicit `employeeIds`, or by `departmentId`/`designationId` + `employmentType`, further filtered by gender rule (caller override or falling back to the shift template's own `gender_rule`); ends each matched employee's currently-open assignment and creates a new one.
- **POST /api/shift-assignments/sync-production** — `@require_hr`. Auto-assigns the branch's default production shift template (effective today) to every active production employee who doesn't already have an open shift assignment; returns synced/skipped counts.
- **PUT, DELETE /api/shift-assignments/\<pk\>** — `@require_hr`. Updates a branch-scoped shift assignment's shift/effective dates/notes/custom times/Saturday-off flag (invalid times or dates are a 400 with `fieldErrors`, never a 500; a new shift must exist, be active and suit the employee's type, gender and branch; custom hours cannot be overnight; the last day cannot precede the start), or deletes it.

## Department Manager Actions — HR CRUD (User Management)

- **GET, POST /api/department-managers** — `@require_hr`. GET lists branch-scoped `DepartmentManager` (HOD) records with their department/employee assignment counts (`departmentCount`, `employeeCount` = employees who really report to the HOD, `overlapCount` = listed but reporting to another HOD, `removedCount` = people carved out of the HOD's departments, see `excluded-employees`). POST promotes an employee (by `employeeCode` or `employeeId`, branch-scoped, must not already be a manager) into a manager row with per-capability approval flags (leaves, permissions, resignations, attendance, casual leave, on-duty, missing-punch) defaulting to true.
- **GET, PUT, DELETE /api/department-managers/\<pk\>** — `@require_hr`. GET returns full detail including assigned departments/employees; PUT updates any of the `canApprove*`/`isActive`/`notes` flags; DELETE removes the manager row.
- **POST, DELETE /api/department-managers/\<pk\>/departments** — `@require_hr`. Assigns (`departmentId`, must not already be assigned) or unassigns a department from a manager's oversight. Assigning clears any carve-outs the manager had in that department; unassigning clears them too (both in one transaction).
- **GET /api/department-managers/\<pk\>/department-employees** — `@require_hr`. Every employee of every department assigned to the manager, grouped by department (`{managerId, departments: [{id, name, counts: {reporting, removed, elsewhere, self}, employees: [{employeeId, employeeCode, name, designation, status, state, individual, manager, via}]}]}`). `state` is `reporting` (really reports to this HOD), `removed` (carved out), `elsewhere` (in the department but reports to a different active HOD; `manager` and `via` say who and how) or `self` (the HOD). A removed person's `manager` is the HOD who picked them up, or null (HR decides). The HOD page lists this the moment a department is added, so new joiners appear on their own.
- **POST, DELETE /api/department-managers/\<pk\>/excluded-employees** — `@require_hr`. POST takes `employeeId` or `employeeIds` and **removes those employees from the HOD's department coverage** (a `ManagerEmployeeExclusion` row each; they stay in the department; their requests go to the next active holder of the department, or to HR). Every id must exist in the caller's branch scope and sit in a department assigned to the manager, and none may be the HOD themselves, otherwise nothing is changed (400/404). An individual assignment of the same person to this HOD is deleted in the same transaction (`alsoUnassigned`). Idempotent (200 when nothing new was made, 201 otherwise). DELETE restores them (404 when none was removed) and returns `reportingElsewhere`: the ids another HOD now holds. Assigning someone individually (`…/employees` POST) also deletes a carve-out for that pair.
- **POST, DELETE /api/department-managers/\<pk\>/employees** — `@require_hr`. Assigns (`employeeId`/`employeeCode`, must not already be assigned) or unassigns an individual employee directly under a manager's oversight (independent of department-level assignment).

## Department Manager Actions — Mobile Self-Service & Approvals

- **GET /api/manager/me** — `@require_auth`. Returns the calling employee's own manager profile if they are an active `DepartmentManager` (else `{isManager: false, ...}`); when a manager, includes their capability flags, the approval pipelines in force (`approvalWorkflows`, same shape as `GET /api/approval-summary`) plus pending counts broken out per request type (`pendingLeavesCount`, `pendingPermissionsCount`, `pendingResignationsCount`, `pendingAttendanceCount`, `pendingCasualLeaveCount`, `pendingOnDutyCount`, `pendingMissingPunchCount`, `pendingCompensationCount`) across their department + direct-assignment scope. The counts include only what this manager can decide **now** under each pipeline, and never the head's own requests. `pendingApprovalsCount` is the badge number: the sum of EVERY kind the manager can decide now, the gate outpass requests included (their own count is the additive key `pendingOutpassCount`), so it always equals `totalPending` of `GET /api/manager/pending-requests`.
- **GET /api/manager/pending-requests** — `@require_auth`. Requires the caller to be an active `DepartmentManager` (else 403). Returns every leave/permission/resignation/attendance-override/casual-leave/on-duty/missing-punch request in that manager's scope, filtered by `status` (default "pending", or "all"), each request type additionally gated by whether that specific `canApprove*` flag is enabled for the manager; also returns a combined `totalPending` count (every kind, `holidayWorkClaims` and `outpassRequests` included; it is the same number as `pendingApprovalsCount` of `/api/manager/me`) and `approvalWorkflows`. With `status=pending` a request appears only while the Department Head can decide it under its pipeline (one already waiting for HR, or not yet at the HOD's step, is left out). Since 2026-11-19 `holidayWorkClaims` holds EVERY compensation claim kind (holiday work, OT allowance, OT shift credit, birthday credit, use of the balance; rows of `compensation_claims.claim_json(for_role="hod")`, see *Compensation — Claims*), and `pendingCompensationCount` of `/api/manager/me` counts them all; `/api/manager/requests?category=holiday_work` (alias `compensation`) lists every kind too.
- **PATCH /api/manager/leave-requests/\<pk\>/status** — `@require_auth`. Requires active manager status and `can_approve_leaves`; the leave request must be within the manager's scope, and the pipeline must give the Department Head a turn right now (else 400/403 `{error, code: "not_your_turn" | "role_not_in_pipeline"}`). Records the decision in `approval_trail`; when it completes the pipeline it sets status to approved (deducting the leave balance, whichever role gave the final approval), stamps `approved_by`/`approver_role="dept_head"`, and notifies the employee. A rejection is always terminal.
- **PATCH /api/manager/permissions/\<pk\>/status** — `@require_auth`. Same pattern as above, gated by `can_approve_permissions`, for `EmployeePermission` requests.
- **PATCH /api/manager/attendance-requests/\<pk\>/status** — `@require_auth`. Gated by `can_approve_attendance`; the request must still be `pending`. On approval, writes the requested values onto the employee's `AttendanceDayRecord` for that date (creating it via `compute_day_record` first if it doesn't exist yet) — this record feeds payroll; rejection leaves attendance data untouched. Notifies the employee either way.
- **PATCH /api/manager/casual-leaves/\<pk\>/status** — `@require_auth`. Gated by `can_approve_casual_leave`; delegates to the shared `apply_cl_decision` (same function the HR CL endpoint uses), which also writes the resulting `AttendanceDayRecord` and notifies the employee.
- **PATCH /api/manager/on-duty-sessions/\<pk\>/status** — `@require_auth`. Gated by `can_approve_on_duty`; the session must be pending and the pipeline must give the Department Head a turn (built-in: an optional first step before HR). Approval either finishes the pipeline (the session goes active) or passes it on (status re-projected, e.g. `pending_hr`); rejection is terminal.
- **PATCH /api/manager/missing-punch-requests/\<pk\>/status** — `@require_auth`. Gated by `can_approve_missing_punch`; the request must be pending and the pipeline must give the Department Head a turn (built-in: HOD first, then HR). Approval either finishes the pipeline (the punch is written) or passes it on (`pending_hr`); rejection is terminal (HR never sees a dept-head-rejected request).

## Approval Workflow Control (approval_workflow.py, approval_workflow_views.py)

One engine decides who may approve every kind of request; HR configures it in **User Management → Approval Workflow Control**. Eleven workflows: `leave`, `permission`, `casual_leave`, `missing_punch`, `on_duty`, `on_duty_punch`, `attendance_correction`, `outpass`, `request`, `resignation`, `advance`. A pipeline is 1–2 ordered steps; each step's responsible role is `hod`, `hr` or both (`HOD or HR`, whoever acts first, only as the single step); a step is mandatory or optional (an optional step is skipped when the next step's role decides first; the last step is always mandatory); a role sits in at most one step. Built-in pipelines reproduce the behaviour from before the feature (leave/permission/casual leave/outpass: HOD or HR; missing punch and resignation: HOD then HR, HR may always reject a resignation; on-duty: optional HOD then HR; `on_duty_punch`, `request`, `advance` HR only; `attendance_correction` HOD only). Only the seven staged workflows are editable; every workflow except `on_duty_punch` can be switched OFF. The compensation workflow `holiday_work` (one fixed HOD step, HOD flag `can_approve_compensation`) is labelled **"Compensation claims"** since 2026-11-19, `requestedBy` "Employee or HR", and covers every claim kind (Sunday / holiday work, OT allowance, OT shift credit, birthday credit, use of the balance); OFF stops new claims from the apps and from HR.

- **GET /api/approval-workflows** — `@require_hr` (permission `user_management.approval_workflow`). Every workflow with its `purpose`, `requestedBy`, current `steps` and `defaultSteps`, `path` (`Employee → HOD → HR`), `enabled`, `customised`, `editable`, `canDisable`, `allowedRoles`, `fixedNote`, `note`, `onOffEffect`, `hodSwitch` (the per-person switch a Department Head also needs), `warnings` (what HR may want to change) and `hints` (worth knowing), `waiting` (`{total, hod, hr}` requests waiting now and how many each role could decide), and who last changed it.
- **PUT /api/approval-workflows/\<key\>** — `@require_hr` (same permission). Body `{enabled?: bool, steps?: [{roles, mandatory}]}`; validates the steps (400 with a message: at least one, at most two, allowed roles only, a role once, `HOD or HR` only alone, non-editable workflows keep their pipeline), stores the row (deleted again when it equals the built-in pipeline, so `customised` goes false), re-projects the legacy `status` label of requests already waiting (nothing is approved or rejected), and writes an audit log entry (`approval_workflow`). 404 for an unknown key.
- **DELETE /api/approval-workflows/\<key\>** — `@require_hr`. Back to the built-in pipeline and ON.
- **GET /api/approval-summary** — `@require_auth` (any signed-in user, employee tokens included; deliberately outside the permission tree). `{<key>: {label, enabled, requestedBy, steps, path}}`: what the apps use to explain a request's path in words.

**Contract for every client.** Each request of these kinds carries an `approval` block: `{workflow, label, enabled, steps: [{roles, mandatory, label, index, state: approved|skipped|pending|waiting|rejected, by, at, comment, decidedBy}], currentStep, waitingFor, canAct: {hod, hr}, canReject: {hod, hr}}` (`canReject` differs from `canAct` only where a rejection is allowed out of turn: a resignation's HR). Progress lives in the row's `approval_trail` (a list of `{role, decision, by, at, comment, skipped?}`); the request's position is recomputed from it against the pipeline in force, so a pending request follows a changed pipeline from where it is. The legacy `status` strings are unchanged (`pending`, `pending_hod`, `pending_hr`, `dept_approved`, `approved`, `rejected`) but only mean "waiting for X now". While a workflow is OFF, creating a request returns **403** `{error: "<Label> requests are switched off right now. Please contact HR.", code: "workflow_disabled"}`; requests already waiting can still be decided. A decision the pipeline does not allow returns 400/403 `{error, code: "not_your_turn" | "role_not_in_pipeline" | "approval_not_allowed"}`.

## Attendance — Legacy (views.py)

- **GET, POST /api/attendance** — GET lists raw legacy `Attendance` rows (filterable by employeeId/year); POST does an `update_or_create` of one day's attendance record (present flag, hours worked, notes) for an employee/date. No decorator on the outer `attendance` function; GET dispatches via `require_auth`, POST via `require_hr`.

## Attendance — Summaries & Dashboards

- **GET /api/attendance/summary** — `@require_hr`. Returns today's company attendance snapshot for a given `date` (default today), optionally filtered by `employmentType` and branch: total/production/staff headcounts, present counts split by biometric vs manual source, not-punched counts, plus a "yesterday" block (present/absent/late/on-leave) computed from the same raw-punch helpers.
- **GET /api/attendance/company-summary** — `@require_hr`. Company-wide "Today's Overview" for the Attendance Search page; unlike `attendance/summary` (which uses cheap raw-punch counting) this bulk-loads punches/assignments/night-shift/permission data for every active employee and runs each through the real `compute_day_record` engine so Present/Half-Shift/Absent/On-Leave/Late and total shifts-earned match exactly what the per-employee search shows.
- **GET /api/dashboard/mobile-home-summary** — `@require_auth`. Mobile Home screen's "today at a glance" card, scoped to the requesting employee's own branch (derived from their own row); returns presentToday/absentToday/lateToday/permissionToday using the same counting helpers as the HR `attendance/summary` endpoint.
- **GET /api/attendance/live-feed** — `@require_auth`. Returns today's punch ticker, self-scoped to the requesting employee only (via token employee id) — each item's IN/OUT label is derived from time-sorted position within that employee's punches for the day, not the raw stored punch type, since biometric devices often record every punch as IN. Capped at 1–50 items via `limit`.
- **GET /api/attendance/monthly-trend** — `@require_hr`. Returns one row per elapsed day of the given `year`/`month` (optionally filtered by `employmentType` and branch) with present/absent counts, taking `max(biometric daily count, manual daily count)` as that day's present figure.

## Attendance — Arrival timeline (arrival_rules.py, attendance_final.py)

- **Where the first punch falls** (staff): measured from each shift's own start + grace, `arrival_rules.limits_for` gives four limits: on time (start + grace), Late (`arrival_late_window_minutes`, 60), permission window (`arrival_permission_window_minutes`, 60), first half (`arrival_extra_minutes`, 20 more). `zone_of` puts the first punch in one of `on_time` | `late` | `excused` | `quarter` | `second_half`, judged in whole minutes with every limit inclusive. An approved, in-cap Morning Late-In permission turns `late` and the permission window into `excused`; the extra minutes are never covered.
- **What each zone does to the day** (`compute_day_record`, identical in Simple and Strict): `on_time` nothing; `late` a Full Day with `is_late`; `excused` a Full Day, not late; `quarter` a Full Day earns `1 - arrival_quarter_deduction` (0.75) and is NOT also late (a day already cut to a Half Day is not docked twice); `second_half` the first half is missed, so Absent until a punch at/after `half_day_second_half_start_time`, then Half Day. Compensation Days and approved half-day leave are never docked. An employee with no shift has no timeline and keeps the retired fixed `half_day_first_half_end_time`.
- **Stored and returned:** `AttendanceDayRecord.arrival_zone` (blank for manual / older rows), and `arrivalZone` next to `lateReason` in every day payload (calendar, employee history, daily report, payroll breakdown `days`). `half_period(rec, settings)` says which half a Half Shift was worked ("morning" | "evening"). `lateReason` carries the plain-language sentence.
- **Permission Deduction Slabs** (`GET/PUT /api/payroll-settings`, group `settings.late_detection`, staff only, company-wide: a branch login gets 403 `company_wide_rule`): keys `permissionPricingEnabled` (a real boolean; default `false`), `permissionFreeAllowance` (whole number 0-999; default 0) and `permissionDeductionSlabs` (`[{fromPermissions: whole 1-999, deductionShifts: 0-31, at most 2 decimals}]`, at most 50 rows; stored ascending, duplicates removed with the later row winning; default `[]`). Anything else is a 400, never a 500 (plain numbers only: no `1_0`, `1e1`, `nan`, Unicode digits or digit strings beyond Python's int limit); switching ON with an empty table is a 400 `Add at least one permission slab before turning this on.`; the three keys are returned to every login. The employee-shift-stats `summary` gains `permissionPricingEnabled`, `permissionFreeAllowance`, `permissionPricedCount`, `permissionBillableCount`, `lateShiftDeductions`, `permissionShiftDeductions`, `permissionDeductionAmount` and its `policy` gains `permissionPricingEnabled`, `permissionFreeAllowance`, `permissionDeductionSlabs` (all additive; `summary.shiftDeductions` / `salaryDeductionAmount` stay the TOTAL late + permission deduction the installed apps read).
- **Settings** (`GET/PUT /api/payroll-settings`, group `settings.attendance`, company-wide: a branch login gets 403 `company_wide_rule`): `arrivalLateWindowMinutes`, `arrivalPermissionWindowMinutes`, `arrivalExtraMinutes` (whole minutes 0-240) and `arrivalQuarterDeduction` (0-1, at most 2 decimals), else 400. `halfDayFirstHalfEndTime` is retired (still returned and still accepted; ordering against `halfDaySecondHalfStartTime` is only checked when a client sends it). The employee-shift-stats `policy` block gains `lateWindowMinutes`, `permissionWindowMinutes`, `arrivalExtraMinutes`, `arrivalQuarterDeduction`; each payroll breakdown records the `arrivalTimeline` it was generated with. All additive, so the installed apps keep working.
- **WhatsApp** `late_alert` is sent only for `zone == late`, the same verdict as the record.

## Attendance — Daily & Employee History

- **GET /api/attendance/daily** — `@require_hr`. Bulk-fetches the day's punch logs, manual attendance rows, and approved-leave employee ids in 3 queries, then returns one row per active employee (optionally filtered by `employmentType`, branch-scoped) with status (present/manual/on_leave/absent), first/last punch, punch source and source label.
- **Production rows of `GET /api/attendance/daily`** (additive, October 2026): once the production shift rules judge the date, a production employee's row also carries `shiftsEarned`, `isLate`, `isEarlyOut`, `ruleGroup`, `ruleNote` and `lastPunchNextDay`; see "Production shift rules" below.
- **Every row of `GET /api/attendance/daily`** (additive, 2026-11-06, the redesigned Staff / Production Attendance page). No existing key or the `status` logic changes; the extra cost is a fixed handful of queries for the whole roster (pinned by `tests_attendance_daily_punches.QueryCountTests`).
  - `punches: [{date, time "HH:MM:SS", type "IN"|"OUT", source, sourceLabel, nextDay?, counted?, verification?, note?}]` -every punch of the day, oldest first (`attendance_views._display_punches`). The counted punches are the AttendanceLog rows of the day (any source: `biometric*` device / ADMS / connector / `biometric:excel-import`, `geo:auto`, `on_duty:approved`, `missing_punch:approved`, `manual`, `manual:punch-view`, `auto:md`), IN / OUT by position as on every other page. `date` is the real calendar date: on a production day the shift rules judge, the night's closing punch made after midnight is listed on the shift day with the next date and `nextDay: true`. Punches the day is NOT counted on carry `counted: false`: an On-Duty punch held for HR (`OnDutyPunchVerification` status pending / rejected -not in AttendanceLog until HR approves it; `source` `on_duty:pending|on_duty:rejected`, `verification: "pending"|"rejected"`, `sourceLabel` "On-Duty (awaiting HR)" / "On-Duty (rejected)"), and on a judged production day the raw punches the resolver did not use: the morning punch that closed the previous night (`note: "previous_shift"`) and a double tap within `production_shift_rules.TAP_GAP_S` (`note: "double_tap"`). `totalPunches` still counts only the counted ones.
  - `leaveState: null | "leave_applied" | "on_leave" | "cl" | "on_duty"` with priority on_duty (an On-Duty request HR approved covers the day: state verified / punches_pending / no_punches) > cl (approved `CasualLeaveRequest`) > on_leave (approved `LeaveRequest`, a half day included) > leave_applied (a `LeaveRequest` or `CasualLeaveRequest` for the day still pending). Details: `leave` (`{status, type, isHalfDay, halfDaySlot, startDate, endDate, reason}`, approved preferred, full day before half day, or null), `casualLeave` (`{status, portion, reason}` or null), `onDuty` (`{state, label, destination}` from `payroll_calendar.on_duty_states_by_employee`, also for a pending / rejected request, or null). Descriptive only: an approved CL day without punches still has `status: "absent"`.
- **GET /api/attendance/employee-punches** — `@require_hr`, branch-scoped. `?code=` (case-insensitive) or `?employeeId=`, `&month=&year=` (default this month). Every punch of one employee's month (the Employee Attendance Search's "Every punch" column): `{employee {id, code, name, employmentType}, month, year, days: [{date, shiftDay, punches[]}] (only days with a punch), totalPunches, countedPunches, sources: [{label, count}]}`; `punches[]` as in the daily list above (production night shifts on their shift day; held On-Duty punches included). 400 without code / id or with a bad month, 404 unknown / other branch. Read only; a fixed number of queries whatever the number of days.
- **GET /api/attendance/monthly-summary** — `@require_hr`, branch-scoped. `?year=&month=[&employmentType=staff|production]` (400 for another type or a bad month). One row per active employee for the month up to today -the page's monthly report (Excel / PDF are built in the browser): `{year, month, employmentType, asOf, rows: [{employeeId, employeeCode, employeeName, department, designation, employmentType, workingDays, present, halfDay, absent, onLeave, cl, onDuty, late, earlyOut, holidays, effectiveDays, totalShifts}]}`. Day verdicts come from `compute_month_records` + `month_summary_from_records` with one shared compensation prefetch (exactly as the Report Log summary reads them; like every attendance page the engine keeps its stored `AttendanceDayRecord` rows current while it reads, nothing else is written). `cl` = approved Casual Leave days up to today (a half = 0.5), `onDuty` = days an approved On-Duty session covers up to today; both are also inside `present` when the day was paid as present. Cost: the engine per employee (like the Report Log summary), so it is read on demand by the export, not on page load.
- **`payroll_calendar.on_duty_states_by_employee(ids, start, end)`** (2026-11-06) -the On-Duty day states of the payroll calendar for a whole roster in three queries (the session query narrowed to sessions that can touch the range); `_on_duty_states(employee_id, ...)` now delegates to it, same result. `ON_DUTY_APPROVED_STATES = ("verified", "punches_pending", "no_punches")` = what the attendance pages count as On Duty.
- **GET /api/attendance/employee/{pk}** — `@require_auth`, with an inline self-scope check: an employee token may only view its own id (`token_emp_id != pk` → 403). Returns one employee's full month (day-by-day) via `compute_month_records`/`month_summary_from_records` — the same day engine used by payroll and the HR portal — including status, isLate, isHalfShift, punches, leave type, hours worked, and a month summary block. Since 2026-12-02 every `records[]` row also has `onDuty` and `requestCount` (see "Attendance calendar: On-Duty days + every request of a day (2026-12-02)").
- **GET /api/attendance/employee-shift-stats** — `@require_auth`; if the caller has no employee token it additionally requires `is_hr(request)` (403 otherwise) and reads `employee_id` from the query string, whereas an employee token always gets its own stats regardless of any passed id. Returns a detailed monthly shift/attendance stats payload (present/absent/leave/half-shift/full-shift day counts, late-morning vs late-return splits, per-day punch logs, and a live permission/late-deduction preview mirroring the payroll formula) for one employee, used by both the mobile "My Shift" page and HR's Manage Shift panel.

## Attendance — In-progress days (day_progress.py, owner 2026-11-26)

While TODAY's staff shift is still running the engine stores the day as provisional (`AttendanceDayRecord.provisional_until` = shift end + grace + 1 minute, `attendance_final._evening_open_until`; a birthday nobody has punched on yet is provisional until midnight): someone with only a morning punch is Present 1.00 *for now*, and `attendance_refresh.refresh_provisional` (every 5 min) judges the day again once that moment has passed (e.g. Half Day 0.50 with no afternoon punch). The engine logic is unchanged; what changed is that no screen, total or payroll treats that temporary verdict as final.

**Field contract (additive; every existing key keeps its value and meaning):**

| Field | Type | Meaning |
|---|---|---|
| `inProgress` | boolean | `provisional_until` is set AND still in the future (IST, aware compare: `day_progress.is_in_progress`). Show "In progress" (e.g. "In 09:06 · at work"), no Present / Half Day verdict and no shift count (`—`). |
| `provisionalUntil` | string \| null | ISO datetime with the IST offset of the moment the shift is OVER = shift end + grace, e.g. `"2026-11-26T18:10:00+05:30"` ("Counted after the shift ends at 18:10"). It is the stored `provisional_until` MINUS the one minute the engine adds (the DB value is unchanged). `null` when the day is not provisional. It can still be set for a few minutes while `inProgress` is already false (shift over, background refresh not yet run): only `inProgress` decides the UI. |

`shiftsEarned` / `shiftsCompleted` / `status` of an in-progress day still carry the engine's provisional values (old clients keep working); new clients must hide them while `inProgress` is true. Once the refresh has run the day comes back with `inProgress: false`, `provisionalUntil: null` and the final verdict, by itself.

**Endpoints and where the two fields are:**

| Endpoint | Used by | Where |
|---|---|---|
| `GET /api/attendance/employee/{pk}?month=&year=` | mobile app + Employee Web App calendar / day sheet, HR Employee Detail | every `records[]` item |
| `GET /api/attendance/employee-shift-stats?month=&year=[&employee_id=]` | mobile + Employee Web App My Shift, HR Manage Shift panel | every `dailyLogs[]` item |
| `GET /api/attendance/employee-monthly?employeeId=\|code=&month=&year=` | HR Attendance Search (also an employee token: own data) | every `weeks[].days[]` item |
| `GET /api/attendance/edit-context?employeeId=&date=` | HR Attendance Edit | `day` |
| `POST /api/attendance/override` (and its reset) | HR Attendance Edit | `record` |
| `GET /api/attendance/daily?date=[&employmentType=]` | HR Staff / Production Attendance day list (and MD copy) | every row (from the stored day; always present, `false` / `null` on any day but today) |
| `GET /api/attendance/report-log?month=&year=&employeeId=` (detail) | Report Log employee month | every `days[]` item |
| `GET /api/attendance/report-log?date=` (daily) and `/production-report-log?date=` | Report Log Daily Leave / Late | every `rows[]` item |
| `GET /api/attendance/report-log/sheet` and `/production-report-log/sheet` | Report Log register | `employees[].days[]` cells, ONLY on a provisional cell (a missing key = `false` / `null`, keeps the 230 x 31 grid light) |
| `GET /api/attendance/report-log/day-punches` and `/production-report-log/day-punches` | Report Log day card | top level |
| `GET /api/attendance/search/range?employeeId=&startDate=&endDate=` | HR Attendance Search ranges | every `days[]` item |
| `GET /api/payroll/{id}/details`, `GET /api/payroll/production/{id}/details` (incl. `?live=1` Sync) | Payroll Details calendar / day panel / table | every `days[]` item (from the attendance record as it stands now) and `offDays[].attendance`; with `?live=1` an in-progress day also gets `shifts: 0` |
| `GET /api/md/attendance/employee/{id}` (MD Attendance Insights drill) | MD portal | every `days[]` item |

**Totals leave an in-progress day out until it is final** (`month_summary_from_records` skips it and adds `inProgressDays`; `totalDays` / `workingDays` still count it): the `summary` of `/attendance/employee/{pk}` (and `totalPresent` / `totalAbsent`), of `/attendance/employee-monthly`, of the Report Log summary / sheet rows and of `/attendance/monthly-summary`; `/attendance/employee-shift-stats` (`presentDays`, `halfShiftDays`, `fullShiftDays`, `totalEffectiveShifts`, `totalLateCount`, `lateMorningDays`, `lateReturnDays`, and its late pool: the day is out of `counted_dates`); `MonthlyShiftSummary.total_shifts` (`shift_engine.compute_monthly_shift_summary`, via `day_progress.earned_shifts`); `GET /api/my/analytics` (My Insights: the day is not in `days`, `punctuality`, `earlyOut` or `overtimeMinutes`). MD analytics frames already stop at yesterday. The Report Log sheet's `strength` (headcount at work) still counts the person.

**Payroll never pays an in-progress day** (counted as not yet earned, like a day still to come; nothing already generated is regenerated):
- Staff payroll (`payroll_views._generate_staff_payroll`, also Missed Payroll staff): the day is `status: "absent"`, `shiftsCompleted: 0`, kept out of the late pool, and its breakdown day carries `inProgress: true` and `note: "In progress when payroll was generated - generate again after the shift ends"` (`firstIn` still shown). Every staff breakdown day now has `inProgress` (bool) and `note` (string | null); Payroll Details shows that `note`.
- Production payroll (`_generate_production_payroll`, also Missed Payroll production): `shiftsEarned: 0`, not in `daysWorked` / `daysAbsent`, same `inProgress` / `note` keys on every breakdown day.
- Salary Slip page (`salary_slip_center.engine`, staff and production): the calendar row is `status: "future"` ("Not counted yet"), `shifts: 0`, `inProgress: true`, `note` as above.

Tests: `api/tests_day_in_progress.py`.

## Attendance — Manual Entry, Biometric Device Webhook & Sync

- **POST /api/biometric/punch** — **No auth decorator** (`@api_view(["POST"])` only, no `@require_auth`/`@require_hr`). This is the AiFace-Mars device push webhook: authenticated instead by comparing the `X-Device-Key` header (or `apiKey` body field) against `settings.BIOMETRIC_API_KEY` inside the function body — not JWT/user auth at all. Resolves the employee strictly by `employee_code` (never falls back to internal db id, to avoid code/id collisions), creates an `AttendanceLog` row, and upserts the day's `Attendance` summary row to `present=True`.
- **POST /api/attendance/manual** — `@require_hr`. HR manually records attendance for one employee (e.g. after CCTV verification): branch-scoped employee lookup, optionally creates an `AttendanceLog` entry (source="manual") if a punch time is given, and upserts an `Attendance` row with present/hours-worked/notes.
- **GET /api/attendance/sync-status** — `@require_auth`. Employee-facing: tells the app whether today's attendance might still be incomplete because biometric hasn't synced — `pendingSync=true` only when the employee has a non-biometric punch today, no biometric punch yet, and no active device has synced since IST midnight.
- **POST /api/attendance/sync-biometric** — `@require_hr`. Kicks off a biometric device pull (`mode`: day/week/month/all; `deviceId`: specific/env/all) on a background daemon thread (so a slow multi-minute sync can't hold the request open past Gunicorn's timeout) and returns immediately with `started: true`, or `started: false` (202) if a sync is already running (guarded by `sync_progress.try_claim()`).
- **GET /api/attendance/sync-biometric-progress** — `@require_hr`. Polls the live Start → Device → Completed sync pipeline snapshot for the UI to display progress of the background sync started above.

## Attendance — Search, Reports & Shift Recomputation

- **GET /api/attendance/report-log** — `@require_hr`. Three modes off the same query: with `date=YYYY-MM-DD` given, returns one row per active staff employee for that day (the Report Log's **Daily Leave Report** and **Daily Late Report**; optional `department`/`search`): status, `isLate`/`isEarlyOut`, `isInformed`, plus `firstPunch` (the engine's first punch as local `HH:MM`, null with no punch), the late timing `shiftStart` / `graceMinutes` / `lateDeadline` (the effective start + grace the engine judged the punch against) and, on a day flagged late only, `minutesAfterStart` and `minutesLate` (after grace, at least 1; null for non-late rows, no punch or no shift), and the unit block fields `branchId`, `branchName`, `unitLabel` (`HO` for the head office, `U-1` for a branch coded `Unit1`, else the branch code; all null with no branch) — production workers are never listed, a branch-scoped login sees only its branch; with `employeeId` given, returns one employee's full day-by-day month (every punch slot, status, late/half-shift flags, Casual Leave/Permission/Leave for each day) built from `compute_month_records`/`DailyShiftLog`; without either, returns one aggregate summary row per active staff employee for the month (optionally filtered by `department`/`search`), each including CL and Permission counts. View-only except for `compute_month_records`'s own side-effect of persisting `AttendanceDayRecord` rows, same as elsewhere.
- **GET /api/attendance/search** — `@require_hr`. Looks up up to 25 branch-scoped active employees by Employee Code or name (`query`) and returns each one's shift plus all punch slots (padded to 4) for a given `date` (default today), each punch tagged with its source (Biometric/Geo Punch/On-Duty/HR Entry/Manual Entry); IN/OUT is derived by time-sorted position, not raw stored punch type.
- **GET /api/attendance/search/range** — `@require_hr`. Given one `employeeId` and a `startDate`/`endDate` range (capped at 100 days), returns that employee's full day-by-day attendance picture across the range — punches, computed status/late flag, and any approved Leave/Permission/Casual-Leave for each date — via `compute_range_records`.
- **POST /api/attendance/compute-shifts** — `@require_hr`. Recomputes `DailyShiftLog`/`MonthlyShiftSummary` rows: body `{date}` recomputes all staff for that single day (`recompute_date`); body `{month, year[, employeeId]}` recomputes the whole month (bulk-fetches a month's punches once, branch-scoped, optionally narrowed to one employee) and then recomputes each employee's monthly summary.
- **GET /api/attendance/late-summary** — `@require_hr`. Returns each branch-scoped staff employee's `MonthlyShiftSummary` for a given month/year (total shifts, half-shift day count derived from `DailyShiftLog`, total/billable late counts, permission overage, shift deductions, salary deduction amount).

## Punch/Attendance Marking (Skipped Punches, Punch View, Sync)

- **GET /api/attendance/skipped-punches** — Lists `UnmatchedPunch` rows (device user IDs that punched but match no `Employee`), with unresolved count and total discarded-punch count; `?includeResolved=1` also shows resolved ones. **Auth: `@require_hr`.**
- **POST /api/attendance/skipped-punches/\<pk\>/resolve** — Marks one unmatched device ID as resolved (kept, not deleted — it un-resolves itself if that ID punches again) and logs the action. **Auth: `@require_hr`.**
- **GET /api/attendance/punches** — Paged, branch-scoped list of raw `AttendanceLog` punches, filterable by date range/employee/employment type/punch type/source/search, sorted person-wise then chronologically. **Auth: `@require_hr`.**
- **GET /api/attendance/punches/export** — Exports the current filtered punch list as an `.xlsx` file (with a Punch ID column enabling later re-import matching, and a hidden **Export record** sheet listing the IDs of the punches the file holds so an upload can tell a removed row from a punch that was never in the file); logs the export. **Auth: `@require_hr`.**
- **POST /api/attendance/punches/import** — Makes the system match an edited punch export (multipart `file`): rows with a Punch ID update that punch, blank-ID rows create new punches, and punches that the download's Export record lists but the file no longer has are **deleted**. `preview=1` works everything out and changes nothing (returns `toDelete`, `deleteSample`, `deleteAll`, `canDelete`); deletions only happen with `deleteMissing=1` (without it they are only counted, `skippedDeletes`). A file without the Export record (an old download, or the sheet removed or hand-edited) can add and update but never delete; a punch that arrived after the download or lay outside its filter is never touched; a row rejected for a bad value counts as present, not deleted; deletes stay inside the caller's branch; the whole apply is one transaction and the deleted punches are listed in the audit log (`old_values.deletedPunches`). After applying, the attendance shown is brought in line with the punches that are left (`marksCleared`, `daysRefreshed`, `refreshSkipped` in the answer): for the employees and days the file touched, the legacy `Attendance` present mark every punch writes is removed where no punch is left on that day (a mark with hours or a note, entered by hand, is kept), and the stored attendance days are worked out again (a day HR set by hand stays as set); a very large file (over 300 employees or 400 days) skips the re-working and says so. Columns are read by name: Punch ID, Employee Code, Date, Punch Time and Punch Type are required, Employee Name / Department / Source may be left out, unknown or repeated columns are refused (400). **Auth: `@require_hr`; the Attendance module needs Edit.**
- **GET /api/attendance/punches** (list) — each row now also carries `dayStatus` (`status`, `source` auto/manual, `shifts`, `label`) for its day, from the stored attendance record (null when the day has not been worked out).
- **GET / POST /api/attendance/punches/day-status** — GET `?code=188&date=YYYY-MM-DD`: that employee's day (status, source, shifts, first/last punch, punch count, who set it and why). POST `{code | employeeId, date, status: present | half_shift | absent | on_leave | holiday | auto, note, isLate?, isEarlyOut?, firstPunch?, lastPunch?}` (the Attendance page's pencil and Punch View both use it): sets the day **at once** as HR's own decision (a manual `AttendanceDayRecord` via `growth_views.apply_override_values`: payroll reads it first, the engine never recomputes it); `auto` deletes the manual record and lets the punches decide again; every status but `auto` needs a reason (3+ characters); a day in the future is refused; a pending Attendance Search override request for that day is rejected as superseded. It does NOT go through the Department Head approval of `attendance/day-override`. Writes a `PunchViewHistory` row. **Auth: `@require_hr`; Attendance View to read, Edit to set.**
- **GET /api/attendance/punches/history** — the History page: `PunchViewHistory` rows newest first, filters `q` (code or name), `employeeId`, `action` (`punch_added`, `punch_edited`, `punch_deleted`, `status_set`, `status_reset`, `status_auto`), `by`, `from`/`to` (the day it was changed), `dayFrom`/`dayTo` (the attendance day), `page`, `pageSize` (max 200). Each item has `before`/`after` (a punch `{date,time,type}` or a day `{status,source,shifts}`), `note`, `via` (page | import), `batch` (one upload), `actorName`. Branch-limited logins see only their branch. Rows are written by the Excel import (every punch added, edited and deleted, and `status_auto` for a day whose status changed because its punches changed) and by `day-status`. Table `punch_view_history` (model `PunchViewHistory`), never read by any calculation. **Auth: `@require_hr`.**
- **GET /api/attendance/sync-status-live** — Returns live device-health info (from `device_health()`) plus today's punch count, latest punch timestamp, and unresolved-skipped count, for the Sync indicator/Errors view — reads only the database, never contacts a device. **Auth: `@require_hr`.**

## Device Control: Link / Unlink (which devices give an employee's punches)

- **GET /api/attendance/device-control/links** — `?search=` (Employee Code or name; an exact code wins): the matching employees, or with no search the employees who have a device unlinked (up to 200). Each item: `employeeId`, `code`, `name`, `status`, `department`, `branch`, `onDevices` (devices holding a user with that code, from the last device read) and `unlinked` (device ids). Branch-limited callers see their own branch only. **Auth: `@require_hr`; Attendance View.**
- **POST /api/attendance/device-control/employees/\<pk\>/links** — Body `{"unlinkedDeviceIds": [..]}`: sets the devices unlinked from the employee; an empty list links every device. 404 for an unknown employee or one outside the caller's branch, 400 for an unknown device id or a bad list; one audit row when the choice changes. Stored in `Employee.unlinked_devices` (many-to-many to `BiometricDevice`, table `employee_unlinked_devices`): empty for everybody by default, so every device, including one added later, is linked. **Auth: `@require_hr`; the Attendance module needs Edit.**
- Where it is enforced (`device_punch_rules.py`): the ADMS push (`adms_views`, device found by serial number), Sync Biometric / the sync command (`biometric_sync._ingest_punches(device_id=...)`), Data Fetch and the Site Connector ingest (`device_fetch._process_device`, counted as `restricted`), and `POST /api/biometric/punch` (answers 200 `{"ignored": "device_not_allowed_for_employee"}`). Only a device that is unlinked from the employee is refused; a device the HRMS cannot name is accepted. The punch is not written and is not recorded as an unknown ID. Excel imports, manual entry and geo punches are not limited. Nothing already recorded is changed.

## Manual Attendance Import (Excel)

- **GET /api/attendance/manual-import/export** — `@require_hr`. Read-only: pulls raw punches directly off one or more biometric devices (`deviceId` may repeat; omitted = all enabled devices) for a given `mode` (day/week/month/all) and returns them as rows for HR to review/export to Excel; never writes to the database. With `includeAllEmployees=1`, appends one "no punch" marker row per active branch-scoped employee who had zero matched punches, purely for visibility (not importable).
- **POST /api/attendance/manual-import/upload** — `@require_hr`. Accepts the Excel file downloaded from the export endpoint above (multipart, key `file`), validates its header row matches exactly, parses each punch row (Employee Code/Date/Punch Time/Punch Type), silently skips "no punch" marker rows, and ingests valid punches through the same `_ingest_punches()` used by live biometric sync (tagged `source="biometric:excel-import"`), returning created/skipped counts plus any per-row errors and unmatched employee codes.

## Biometric Device Push (ADMS)

These four routes are registered in `config/urls.py` at the bare root (`/iclock/...`, no `/api/` prefix and no DRF `@api_view`) because that is the fixed path ZKTeco ADMS-mode devices are hardcoded to call. Authentication is **not JWT-based at all**: devices identify themselves only by a `SN` (serial number) query parameter, which is not a secret — there is no shared-device-key check like `biometric_punch` has, so (per the module's own docstring) this endpoint is reachable by anyone who knows the URL, bounded only by the fact that the worst outcome is spurious `AttendanceLog` rows for real employee codes.

- **GET/POST /iclock/cdata and /iclock/cdata.aspx → `adms_cdata`** — No auth (device-identified by `SN` only). Single dispatch point for every ADMS request type: a GET is the device handshake/registration (responds with a config block enabling `TransFlag`/`Realtime=1` so the device starts pushing live attendance); a POST with `table=ATTLOG` is the actual attendance push (`_handle_attlog`) — parses tab-separated `UserID\tTimestamp\tStatus` lines, matches each to an `Employee` by `employee_code`, and creates `AttendanceLog`/`Attendance` rows (unmatched codes are recorded via `record_unmatched_punch` so they surface on the HR "Skipped" view instead of vanishing silently); a POST with `table=options` is parsed into the device's own reported settings (`BiometricDevice.reported_config`); any other POST table (OPERLOG, etc.) is logged and acknowledged with a bare "OK" without being parsed. Every request is also recorded as a device heartbeat via `record_device_push`.
- **GET /iclock/getrequest and /iclock/getrequest.aspx → `adms_getrequest`** — No auth. The device polling for server-issued commands; this app never issues any, so it always replies with a bare "OK" (required to exist at all — a 404 here makes the device treat the server as unreachable and stop pushing attendance). Each call is also recorded as the device's heartbeat (`last_heartbeat_at`, remote IP), which is what the Biometric Device Status page judges "connected" by; a serial no configured device has is kept in `biometric_unknown_pushers`.
- **POST /iclock/devicecmd and /iclock/devicecmd.aspx → `adms_devicecmd`** — No auth. The device reporting the result of a command; logged and acknowledged with "OK" (nothing in this app currently issues commands to acknowledge).

## Biometric Device Status (device_status_views.py)

Back the Biometric Connectors -> Biometric Device Status page. All three sit under `/api/attendance/`, so the Attendance module permission applies (GET needs View, POST needs Edit). Reading never contacts a device.

- **GET /api/attendance/biometric-status** — `@require_hr`. The whole picture in one payload: `server` (deployment `railway`/`local`, the address devices must be set to, the firewall/port checklist), `summary` (configured, enabled, connected, disconnected, error, unreachable, neverConnected, punchesToday), `thresholds` (heartbeat freshness, slow latency), `devices[]` (per device: name, IP, port, serial, `status` connected/disconnected/error/disabled, `reach` reachable/unreachable/refused/auth/error/unchecked, last heartbeat / data / successful sync, remote IP, errors, latest check with its steps, push delay, a nine-layer `diagnosis` with a headline, the device's reported settings and read-out) and `unknownPushers[]`.
- **POST /api/attendance/biometric-status/check** — `@require_hr`. Body `{"deviceIds": [..]}` (omit for every device). Runs the connection check (ping, TCP port, ZK handshake, a read of a few device settings, then disconnect; the terminal is never disabled and nothing is changed on it), saves one `BiometricProbe` per device, writes an audit-log entry and returns `{ranDeviceIds, status}` where `status` is the same payload as the GET. 400 for a malformed `deviceIds`, 404 for an unknown id, 409 while another check is running.
- **GET /api/attendance/biometric-status/\<pk\>/history** — `@require_hr`. The latest 30 connection checks of one device, newest first (404 for an unknown device).

## Device Control (device_control_views.py)

Back Biometric Connectors -> Device Control. All sit under `/api/attendance/device-control/`, so the Attendance module permission applies (GET needs View, POST needs Edit); making an employee Inactive also needs Edit on Employees. They open a direct session with each device, so they work only where this server can reach it. Reading the people list never contacts a device.

- **GET .../overview** — `@require_hr`. `summary` (configured, enabled, connected, disconnected, disabled, sendingToServer, peopleOnDevices, linked, deviceOnly, hrmsOnly, inactiveOnDevice), `server.deployment`, and `devices[]`: per device its `connection` (state connected/disconnected/disabled, code, the exact reason, latency), `push` (what the device sends the server by itself), `capacity` (users, faces, punches and their limits, serial, model, firmware, pin width), clock skew and when its users were last read. Opens a short session with every enabled device (parallel, 3 s limit; the answer is reused for 15 s; `?fresh=1` asks again).
- **POST .../users/refresh** — `{"deviceIds": [..]}` (omit for every enabled device). Reads each device's user table into the snapshot. One entry per device (`ok`, `count`, or `code` and `error`).
- **GET .../people** — the people on the devices plus every active employee, with `facets` (counts for the filter cards) and paging. Query: `search`, `devices` (ids), `deviceMode` any/all/none, `link` linked/device_only/hrms_only/inactive_on_device/restricted, `count` single/multiple, `role` admin/user, `employmentType`, `departmentId`, `branchId`, `differs`, `sort` name/code/devices/department, `dir`, `page`, `pageSize` (max 200). Each row: the user ID, the HRMS employee (or null), where the person is (`presence[]`: device, uid, name, role, card, has-password), what differs between devices.
- **POST .../users/push** — `{"deviceIds": [..], "users": [{userId, name?, privilege?, password?, card?, group?, employeeId?}]}`. Adds users the device does not have (users it has are left alone). Returns `rejected[]` (bad input, per user), `results[]` (per device: added, skipped, failed, or why the device could not be used) and `summary`. At most 200 users and 12 devices.
- **POST .../users/update** — same body; changes users the device has and leaves the rest. A field left out is left alone on every device.
- **POST .../users/delete** — `{"userIds": [..], "deviceIds": [..]?, "markInactive": bool}`. Deletes from the named devices (or every device the snapshot says they are on), reads each device back, and when `markInactive` makes the employee Inactive (never deletes them): only if a device really removed them, only with Edit on Employees, and only within the caller's branch. Returns `results[]`, `inactive[]` (what happened to each employee, with the reason when nothing did) and `summary`.
- **POST .../employees/\<id\>/photo** — `{"photo": "data:image/jpeg;base64,..."}`. Keeps a captured photo as the employee's `photo_url` (JPEG/PNG/WebP, 700 KB). Needs Edit on Employees.
- **POST .../fetch/start** — `{"deviceIds": [..], "range": {"preset": today|yesterday|last7|this_month|last_month|all|custom, "from"?, "to"?}, "apply": bool}`. Starts a run on a background thread and returns it (202). `apply` false is a preview (changes nothing). 409 while another run, or the Attendance page's sync, is running.
- **GET .../fetch/runs** and **GET .../fetch/runs/\<id\>** — the history (newest first) and one run: `status` running/done/failed, `results[]` per device (status, counts, unmatched IDs, samples, error) and a `summary`. The page polls the run while it is running.

Every change is audited (`create`, `update`, `delete` on `attendance`; `update` on `employees` for an Inactive or a photo).

## Site Connectors (connector_views.py, connector_admin_views.py)

A Site Connector is a program at a factory that reaches devices the server cannot (see biometric-integration.md -> Site Connectors; the wire contract is the connector project's `docs/PROTOCOL.md`).

**What the connector calls** (`/api/connector/...`, no trailing slash; `Authorization: Bearer <connector token>`, an opaque token checked against `biometric_site_connectors.token_hash` on every call, not an HR JWT; the HR permission middleware lets it through to the view's own auth):

- **POST /api/connector/pair** — no token. `{code, hostname, version, os}` -> `{connectorId, name, token, pollSeconds, protocol}`. The code is one-time, valid 24 hours, compared by SHA-256; every wrong, used or expired code gets the same `400 invalid_code`; 10 attempts per address (60 in all) per 10 minutes, then 429.
- **POST /api/connector/poll** — heartbeat and request for work: `{cfgHash, want, status}` -> `{serverTime, pollSeconds, protocol, config|null, jobs[]}`. Records `last_seen_at`, merges `status` (version, hostname, uptime, outbox, `devices{id: probe}`, `sync{id: last read}`, cut to known fields and the connector's own devices), expires overdue jobs, claims up to `want` (max 4) queued jobs (`select_for_update(skip_locked)`), and sends `config` (its devices with host, port, Comm Key, serial; punch reading interval and window) only when `cfgHash` differs. 401 `invalid_token`; 403 `revoked`.
- **POST /api/connector/jobs/\<id\>/result** — `{ok, code, message, data}` for one of its own running jobs. Closes the job, clears its payload and, if it belonged to an operation, finishes the operation once every job is closed. A result for a job already closed is acknowledged (`accepted: false`) and changes nothing.
- **POST /api/connector/jobs/\<id\>/punches** — a numbered chunk (<= 5000) `{seq, punches[{userId, at, status}]}` of a `read_punches` job's punches; a repeated `seq` is stored once; 409 unless the job is running and is a read.
- **POST /api/connector/punches** — `{deviceId, punches[], invalid, total}` read on the connector's own schedule; written like a manual update (`ingest_from_connector`). Only for a device assigned to the connector (404 otherwise).

**What HR uses** (under `/api/attendance/device-control/`, Attendance permission: GET View, others Edit; adding, changing, re-pairing or removing a connector also needs Edit on Settings):

- **GET .../connectors** — every connector: `state` (online/offline/unpaired/off), `lastSeenAt`, version, hostname, `punchSyncMinutes/Days`, `outbox`, `openJobs`, and its `devices[]` (connected, reason, last punch read). Never a token or a code.
- **POST .../connectors** — `{name, notes?}` -> 201 `{connector, pairingCode, pairingExpiresAt}` (the code is shown once).
- **PATCH .../connectors/\<id\>** — `name`, `notes`, `isActive` (switching off ends its open jobs), `punchSyncMinutes` 0-1440, `punchSyncDays` 1-31. **DELETE** removes it (its devices fall back to direct connection; open jobs are ended first).
- **POST .../connectors/\<id\>/pairing** — a new pairing code (the old token keeps working until the new pairing is done).
- **GET .../operations/\<id\>** — `{id, kind, status running|done|failed, pending[{deviceId, deviceName, connector, state waiting|working}], final, error}`. `final` is the same body the request would have returned. A branch-limited caller sees only their own.

**Changed:** POST .../users/refresh, push, update and delete answer **202 `{"operation": {...}}`** when the request includes a device behind a connector (and 200 with the finished body otherwise). The overview's devices gain `via` (`{id, name, online}` or null) and new connection codes `connector_offline`, `connector_off`, `pending`. **GET, POST /api/biometric-devices** and **PUT .../\<pk\>** carry `connectorId` (null = connected directly). The Attendance page's Sync Biometric and Auto Sync skip devices behind a connector.

## System Settings — Biometric Devices & ID Card Template (system_settings_views.py)

- **GET, POST /api/biometric-devices** — `@require_hr`. GET lists configured `BiometricDevice` rows plus a synthetic read-only entry for the legacy `.env`-configured device (if its host isn't already duplicated by a DB row); POST creates a new device, optionally flipping it to the sole default. Each row carries `serialNumber` (optional; rejected with 400 if another device already has it).
- **GET, PUT, DELETE /api/biometric-devices/\<pk\>** — `@require_hr`. GET/PUT/DELETE one device; PUT can partially merge `connectionConfig`, only overwrites `apiKey` if a non-empty value is sent, and can reassign the "default" device.
- **GET, PUT /api/idcard-settings** — `@require_auth`. GET returns the singleton ID card template config (colors, font, background, logo position, footer text) — open to any authenticated user since employees need it to render their own ID card; PUT edits it but is manually gated to HR only (403 for a plain employee token) despite the `@require_auth` decorator.

## Auto Biometric Sync

- **GET, POST /api/auto-sync-rules** — `@require_hr`. GET lists all `AutoSyncRule` background-sync-timing rules; POST creates a new rule (time, days of week, device selection, mode) and immediately wires it into the live APScheduler via `auto_sync.apply_rule_to_scheduler`.
- **GET, PUT, PATCH, DELETE /api/auto-sync-rules/\<pk\>** — `@require_hr`. Reads, updates (re-applying to the scheduler on save), or deletes one rule (removing it from the scheduler first).

## Night Shift Relaxation

- **GET /api/night-shift/dashboard** — `@require_hr`. Returns night-shift relaxation records: either for one `date` (default today, auto-running overnight detection for the previous night via `detect_night_for_date`) or for a whole `month`/`year`, optionally filtered by `employeeId`/`departmentId` (capped at 400 rows); refreshes each record's "reported" status against actual punches before returning, and includes a status-bucketed summary (reportedWithin/reportedLate/waiting/noReport).
- **POST /api/night-shift/recompute** — `@require_hr`. Body `{date}` re-runs night detection for one night; body `{month, year}` re-runs it for every past night in that month.
- **GET, POST /api/night-shift/rules** — `@require_hr`. GET lists all `NightShiftRule` rows (ensuring defaults exist first); POST creates a new rule (`name`, `workedUntil`, `crossesMidnight`, `allowedFirstPunch`, `order`, `isActive`).
- **PUT, DELETE /api/night-shift/rules/\<pk\>** — `@require_hr`. Updates the given fields on one rule, or deletes it.

## System Settings — Production Shift Workflow (system_settings_views.py)

- **GET, PUT /api/production-shift-config** — `@require_hr`. GET returns the singleton punch1-4 target times + grace-minutes config plus all shift segments; PUT updates the punch times/grace minutes.
- **GET, POST /api/production-shift-segments** — `@require_hr`. GET lists all shift segments (label/start/end/shiftValue/order/active); POST creates one (requires label, start/end time, and shiftValue).
- **PUT, DELETE /api/production-shift-segments/\<pk\>** — `@require_hr`. Updates or deletes one shift segment.

## Production shift rules (production_shift_rules_views.py, production_shift_rules.py)

Production employees only (staff are never touched). These endpoints edit the table that turns a production day's punches into `shifts_earned`: shift groups (Day / Night / Sunday or any HR adds), each group's ladder of "leave at this time, earn this many shifts", the unpaid breaks, the grace and a few advanced numbers. The calculation itself is the pure module `api/production_shift_rules.py` (see `backend.md`, "Production shift rules (October 2026)"). All three routes are `@require_hr` and use permission module `settings.attendance` (`permission_registry.py`: view for GET, edit for PUT; `production-shift-rules/preview` is in `READ_ONLY_POST_PATHS`, so a view-only role may POST it). The legacy `/api/production-shift-config` and `/api/production-shift-segments` endpoints above are unchanged and still describe the calculation of every day BEFORE `effectiveFrom`.

- **GET /api/production-shift-rules** — the whole document; never writes (a database with no settings row shows the defaults and no start date, i.e. "legacy"). Body:
  ```json
  { "enabled": true, "effectiveFrom": "2026-10-14", "graceMinutes": 5, "minCredit": 0, "roundingStep": 0.25,
    "roundingMode": "nearest", "fullDayValue": 1, "nightSessionHours": 24,
    "earlyArrivalEnabled": true, "earlyArrivalMinutes": 150, "clockInAgainEnabled": true, "clockInAgainMinutes": 15,
    "nightExitEnabled": true, "cutOffEnabled": true, "cutOffMinutes": 90, "doubleTapEnabled": true, "doubleTapMinutes": 5,
    "groups": [ { "id": 1, "label": "Day shift", "kind": "day", "appliesOn": "mon_sat", "startTime": "08:30",
                  "firstPunchFrom": "04:00", "firstPunchTo": "16:59", "mainOutTime": "20:00", "mainOutNextDay": false,
                  "enabled": true,
                  "rules": [ { "id": 1, "label": "Leaves at morning tea", "outTime": "10:30", "outNextDay": false,
                               "shiftValue": 0.25, "enabled": true } ] } ],
    "breaks": [ { "id": 1, "label": "Morning tea", "startTime": "10:30", "endTime": "10:45", "enabled": true } ],
    "updatedAt": "2026-10-14T10:00:00+05:30", "updatedBy": "Asha", "warnings": [],
    "legacy": { "punch1Time": "08:30", "punch2Time": "12:45", "punch3Time": "13:30", "punch4Time": "20:00", "graceMinutes": 10 },
    "version": "9f2c41d07a3b5e68" }
  ```
  Times are `"HH:MM"` (24 hour); a time after midnight is the clock time plus `outNextDay` / `mainOutNextDay` (`mainOutTime` may be null). `kind` is `day|night|sunday|custom`, `appliesOn` is `mon_sat|sunday|all`, `roundingStep` is always `0.25` (2026-11-18: production shifts are counted in quarters only; a row still storing 0.01 reads 0.25 and is stored as 0.25 at the next save), `roundingMode` is `nearest|down`. `updatedAt` / `updatedBy` come from the last `update` audit row of module `production_shift_rules` (null before the first save). `legacy` is a read-only echo of the old calculation's punch times and 10-minute grace. `version` is a 16-character fingerprint of everything the PUT can change.
- **PUT /api/production-shift-rules** — saves the document; the answer is the new body (ids of new rows included) with the save's `warnings`. Every top-level key is optional (an omitted one is left alone). `groups` and `breaks`, when sent, REPLACE the whole table: an item with an `id` updates that row, an item without one is created, a stored row whose id is missing from the array is deleted (a deleted group takes its rules with it), and the array order becomes `order`. Inside an item an omitted key keeps the stored value (a group sent without `rules` keeps its rules); a rule can never move to another group. `updatedAt`, `updatedBy`, `warnings`, `legacy` and `version` are ignored when sent back, so the GET body can be PUT as it is (a stale copy simply restores that table). All-or-nothing: any problem is HTTP 400 `{"error": "<one plain sentence>"}` and nothing is saved (415 `{"error"}` for a body that is not JSON). A branch login can GET but gets 403 `{"error": ..., "code": "company_wide_settings"}` on PUT (the rules are company-wide). `expectedVersion` (the `version` the page loaded) that is not what is saved now gives 400 `{"error": ..., "code": "stale_settings"}`; a body without it skips that check. The settings row is read `SELECT ... FOR UPDATE` for the whole save, so two simultaneous saves run one after the other. A save that changes nothing writes nothing and no audit row. A real change writes one `AuditLog` row (module `production_shift_rules`, action `update`, description "Changed production shift rules: ...", old/new values of the parts that changed); the module is in the Audit Logs module list and the MD activity feed rule `production-shift-rules` (area Settings, severity high).
- **Validation (each a plain-sentence 400).** `enabled` is true/false. `effectiveFrom` is a real date `YYYY-MM-DD` (2000..2100), or null while `enabled` is false; switching the rules on with no date named starts them TODAY (IST), so they never reach back over days already judged (an explicit null/empty date while on is refused). `graceMinutes` 0..30; `nightSessionHours` 1..24; `minCredit` 0..9.75 in quarters (0, 0.25, 0.50 ...) and not above the most any enabled group can pay; `roundingStep` 0.25 only; `roundingMode` nearest/down; `fullDayValue` 0.25..9.75 in quarters. Night and early morning (2026-11-18, migration 0161): the switches `earlyArrivalEnabled`, `clockInAgainEnabled`, `nightExitEnabled`, `cutOffEnabled`, `doubleTapEnabled` true/false and whole minutes `earlyArrivalMinutes` 0..360 (before the shift start), `clockInAgainMinutes` 0..180 (after the start), `cutOffMinutes` 0..360 (after the latest next-morning leaving time) and `doubleTapMinutes` 1..30; a switch that is off keeps its minutes; stored on `production_shift_config.rules_early_arrival_enabled` / `_minutes`, `rules_clock_in_again_enabled` / `_minutes`, `rules_night_exit_enabled`, `rules_close_by_enabled`, `rules_close_by_margin_minutes`, `rules_double_tap_enabled` / `_minutes` (defaults = what was built in) and read by `production_shift_rules.build_ruleset`; GET `warnings` add an early-arrival time before a day group's next-morning rule and a cut-off that is off. A group needs a name, a valid `kind` / `appliesOn`, HH:MM `startTime`, `firstPunchFrom`, `firstPunchTo` (window not ending before it starts), a `mainOutTime` (optional) after `startTime`; enabled groups that can apply on the same days must not have overlapping first-punch windows; an enabled group needs at least one enabled rule; the rules cannot be switched on with no enabled group. The enabled rules of an enabled group: out time after the group's start, strictly increasing in array order (a next-day time is after a same-day one), `shiftValue` a quarter of a shift from 0.25 to 9.75 (any rule, on or off) and never going down, and no two rules on the same PAID time (12:45 and 13:30 are either side of the same lunch, so only one can have a rule). A break: `startTime` before `endTime` on the same day, enabled breaks must not overlap. Ceilings: 12 groups, 60 rules per group, 30 breaks, 100-character labels; a NUL or lone surrogate in a name, a body nested too deeply and malformed JSON are 400s, never a 500.
- **Warnings (advice; the save has happened).** In the GET body too (mistakes in what is saved): a ladder point inside a break (it counts as the break's start), a weekday no enabled group covers (those days fall back to the old calculation), a full-day value no day of a group can reach. Only in the answer of a save that changes the rules: a start date in the past ("days from <date> are judged by the new table whenever they are recalculated"), production payroll already generated for days these rules judge ("regenerate payroll to apply"), moving the start date LATER over days production payroll already covers (those days are judged by the old calculation again), switching the rules OFF when payroll exists for days they judged, and a group the save touched that has no rule after its standard departure.
- **POST /api/production-shift-rules/preview** — what a made-up day earns with the SAVED rules (unsaved edits are never read); reads, never writes. Body `{"punches": ["08:30", "12:45", "13:30", "20:00"], "date": "2026-10-15"}`: up to 24 plain ASCII `HH:MM` (`H:MM`, `HH:MM:SS`) times in the order they happened (a time not later than the one before it is the next morning, so `["21:00", "05:30"]` is a night; at most two calendar days), `date` optional (default today IST). Answer `{"group": "Day shift", "shifts": 1.5, "status": "present", "isLate": false, "earlyLeave": false, "note": "<one sentence, e.g. Day shift: left 17:50, ...>", "calculation": "rules"}`. `calculation` is `rules`, `legacy` (the date is before `effectiveFrom`, the rules are off, or no group covers that weekday: `group` is "Old calculation" and the note says why) or `none` (no punches: shifts 0, status `absent`). A bad time or date is 400 `{"error"}`.
- **Additive keys on the attendance endpoints** (only for a production employee whose day the new rules judge; nothing changes for staff or for days before `effectiveFrom`). `GET /api/attendance/daily` rows gain `shiftsEarned` (number), `isLate`, `isEarlyOut`, `ruleGroup` (the group's label), `ruleNote` (one sentence) and `lastPunchNextDay` (true when the day's last punch is the next morning's); they are computed by the same pure function as payroll (one extra punch query for the whole roster, nothing stored), and `firstPunch` / `lastPunch` / `totalPunches` are the SHIFT day's, so a night worker's 05:30 punch is shown on the day the night began. The punch lists of `GET /api/attendance/employee/{pk}` (month history), `/api/attendance/search`, `/api/attendance/search/range` and `/api/attendance/employee-shift-stats` carry `nextDay: true` on a closing punch made on the following calendar date, and that punch is not listed again on the date it was made.
- **Reports.** HR Reports → Production Daily Punches (id `production-daily-punches`, module `attendance`) adds the columns Shift, Shifts Earned, Late, Early and Rule applied and lists punches by shift day; HR Reports → Production Shift Rules (id `production-shift-rules`) prints the saved table (see `api/reporting/definitions/hr_reports.py`, `production_judge.py`).

## Geo-Punch & On-Duty Attendance (geo_attendance_views.py)

- **GET /api/attendance/geo-punch/precheck** — `@require_auth`. Read-only check of whether the employee's current lat/lng is inside their branch's geofence radius, before they commit to punching; also reports the next punch number/type and whether an active/pending On-Duty session blocks Office Geo Punch.
- **POST /api/attendance/geo-punch** — `@require_auth`. Records an uncapped "Office Geo Punch" (no photo/approval) immediately via the shared `_ingest_punches()` path, tagged `geo:auto`, only if inside the branch geofence and not GPS-mocked; hard-rejects (403/409) if outside radius, mocked location, or an active/pending On-Duty session exists.
- **GET /api/attendance/geo-punch/status** — `@require_auth`. Returns today's (or a given date's) recorded punches for the employee plus their current On-Duty session snapshot, next punch number/type, and all 4 punch-slot states.
- **POST /api/on-duty-sessions/request** — `@require_auth`. **Starts the geo-tracking track in the same transaction** (see Geo-Tracking below). Employee starts an On-Duty session by naming a destination; blocked if one is already in progress; creates the session at the status of the pipeline's first step (`pending_hod` built-in; refused with 403 `workflow_disabled` while On-Duty is switched OFF), notifies the Department Heads when they are first, but responds as immediately "active" so the employee can start punching/tracking without waiting for approval.
- **POST /api/on-duty-sessions/complete** — `@require_auth`. Ends the session's geo-tracking track (`end_reason` `manual`). Employee manually ends their own active/pending On-Duty session ("Mark as Done"); a still-provisional (unapproved) session just gets `employee_ended_at` stamped so it stays in HR's queue rather than being marked completed.
- **GET /api/on-duty-sessions/status** — `@require_auth`. Returns the employee's current/most-recent On-Duty session, its punch verifications, and all 4 punch-slot states, for the On-Duty page Also `requiredPhotos` (1 or 2: how many selfies a punch takes, from the Geo-Tracking settings); each verification dict carries `hasPhoto` and `hasPhoto2`.
- **POST /api/on-duty-sessions/punch** — `@require_auth`, `@parser_classes([MultiPartParser, FormParser])`. Multipart: captures one of the day's (up to 4) attendance punches with a required selfie photo (JPG/PNG, ≤8MB) + GPS while an On-Duty session is in progress (including one still pending approval); auto-closes the session if this fills the last of 4 slots. Held pending until HR approves both the punch and the parent session. **`photo2`** (optional file, same rules as `photo`): while `GeoTrackingSettings.onduty_punch_photos` is 2 a punch without it is refused `400 {error: "Two photos are required: please update the app", code: "PHOTO2_REQUIRED"}`; under 1 an extra `photo2` is still stored.
- **POST /api/live-location/ping** — `@require_auth`. Records one GPS ping for the employee (self-pruning pings older than 72h on each write); accepted only if `location_tracking_enabled` is true or an active/pending On-Duty session exists, else 403 with `code: "TRACKING_DISABLED"`.
- **GET /api/on-duty-sessions** — `@require_hr`. HR's branch-scoped list of On-Duty session requests, filterable by status (default "pending" = both `pending_hod` and `pending_hr`).
- **PATCH /api/on-duty-sessions/\<pk\>/status** — `@require_hr`. HR's approve/reject decision on an On-Duty session, valid whenever the pipeline gives HR a turn (built-in: at either pending stage, the Department Head step being optional); approval that completes the pipeline starts the session (status=active) and auto-approves every punch already captured under it via the shared ingestion path; rejection voids all still-pending punches for that session.
- **GET /api/on-duty-punch-verifications** — `@require_hr`. HR's branch-scoped list of captured on-duty punch photos/GPS records, filterable by status. Never loads the employee's photo column (`defer("employee__photo_url")`, 2026-11-06): the sidebar badge reads the pending list on every HR page.
- **PATCH /api/on-duty-punch-verifications/\<pk\>/status** — `@require_hr`. HR approves/rejects one captured on-duty punch; approval writes it into `AttendanceLog` via the shared ingestion path (409 if the parent session is still unapproved — a punch can never become attendance before its session is approved); auto-completes the session if this was the day's 4th punch.
- **PATCH /api/on-duty-sessions/\<pk\>/punches** — `@require_hr`. One bulk decision applied to every still-pending punch under an On-Duty request (for punches captured after the request itself was already approved).
- **GET /api/on-duty-punch-verifications/\<pk\>/photo** — `@require_auth` (with additional manual permission checks in the body). Streams the selfie photo for one punch verification; access limited to the owning employee, branch-scoped HR, or a Department Head with that employee in their approval scope. `?n=2` streams the second photo (`n` absent or `1` = the first; any other value 400; 404 when there is none).

## Live Location Tracking (geo_attendance_views.py)

- **GET /api/live-location/team** — `@require_hr`. Latest GPS ping per tracking-enabled active employee (branch-scoped), each flagged with whether they're currently on an active/pending On-Duty session, for the Live Map. Since 2026-11-06 the newest pings of all employees come from ONE query (Postgres `DISTINCT ON (employee_id)`, was one query per employee) and the employees are read without their photo; the answer is unchanged (`tests_geo_live_payload.py`).
- **GET /api/live-location/team/\<employee_id\>/trail** — `@require_hr`. Today-so-far (within the 72h retention window) breadcrumb ping trail for one employee.
- **GET /api/live-location/team/\<employee_id\>/route** — `@require_hr`. Full-day breadcrumb trail for one employee on a specific date (defaults today), ordered for drawing a directional path.
- **GET /api/on-duty-map** — `@require_hr`. Branch-scoped roll-up, per employee with On-Duty activity that day (session opened that day or still active): current position, today's route points, session status, and per-punch status list, for the On-Duty Map tab.

## Geo-Tracking (api/geo_tracking/; migration 0132)

Our own on-duty tracking. Behaviour and rules: `backend.md` section 4.18. All JSON is camelCase out; request bodies accept camelCase AND snake_case at every level; times in a request are epoch milliseconds (or seconds) or ISO-8601; times in a response are ISO-8601 with an offset (UTC), except `path` whose third number is **epoch milliseconds**.

**Employee (employee token; an HR token is 403)**

- **GET /api/tracking/state** — `@require_auth`. `{enabled, active, consentRequired, noticeVersion, noticeText, serverTime, track: {id, sessionId, startedAt, endsAt, state} | null, config: {sampleMovingSeconds, sampleStillSeconds, distanceFilterM, uploadBatchPoints, uploadIntervalSeconds, maxAccuracyM}, punchPhotos: 1|2}`. `active` = a recording track exists; `endsAt` = the NEXT day-end close in Indian time (today's `dayEndTime` while it is still ahead). An employee working under an On-Duty request that has no track gets one here (requests made before tracking existed, or while it was off).
- **POST /api/tracking/consent** — `{deviceId, noticeVersion}` -> `{ok}`. The version must be the current one (else 400 `{code: "NOTICE_VERSION_MISMATCH", noticeVersion}`); accepting twice records once per device and version.
- **POST /api/tracking/batch** — `{deviceId, app: {version, os, osVersion, model}, health: {permission, locationEnabled, backgroundRestricted, batteryOptimised, powerSave, batteryPct, charging, network}, clientTime?, points: [{seq, recordedAt, latitude, longitude, accuracy, speed, bearing, altitude, activity, battery, charging, network, provider, isMocked}], events: [{seq, kind, startedAt, endedAt?, latitude?, longitude?, meta?}]}` -> `{ok, ackSeq, accepted, duplicates, rejected, acceptedPoints, acceptedEvents, rejectedReasons, trackActive, endReason, serverTime, config}`. Idempotent (a re-send only raises `duplicates`); `ackSeq` is the highest seq dealt with in this request (rows up to it may be deleted by the app); `activity` is `still|walking|running|vehicle|bicycle|unknown`, `network` `wifi|cell|none|unknown`, `provider` `gps|fused|network|passive|unknown`, `battery` a percentage (a 0..1 float is read as a fraction), `permission` `always|while_using|denied|unknown`. Event kinds a phone may send: `TRACKING_STARTED, TRACKING_STOPPED, GPS_OFF, GPS_ON, NETWORK_LOST, NETWORK_RESTORED, AIRPLANE_ON, AIRPLANE_OFF, POWER_SAVE_ON, POWER_SAVE_OFF, PERMISSION_CHANGED, LOW_BATTERY, MOCK_LOCATION, CLOCK_CHANGED, APP_RESTARTED, APP_KILLED, DEVICE_SHUTDOWN, DEVICE_BOOT, BACKGROUND_RESTRICTED` (the `*_ON/_RESTORED/_OFF` ENDs close the matching open interval and are never stored as rows). Refusals: 403 `CONSENT_REQUIRED` (with `noticeVersion`), 413 `BATCH_TOO_LARGE` (more than 500 points, 100 events or 1 MB), 400 (not a JSON object, no `deviceId`). Row-level problems never fail the batch (`rejected` + `rejectedReasons`).
- **GET /api/tracking/my-journeys** — `?from=&to=&status=&page=&pageSize=` (default 25, max 200). `{results: [journey list item], page, pageSize, total}` of the employee's OWN tracks. `from`/`to` are dates (an Indian calendar day, `to` inclusive) or ISO times.
- **GET /api/tracking/journeys/\<id\>** — see below; an employee reads their own (404 otherwise).

**HR (`@require_hr`; an employee token is 403; branch scoped; module `geo_attendance`)**

- **GET /api/tracking/journeys** — `?employeeId=&from=&to=&status=active|ended&endReason=manual|auto_4th_punch|auto_day_end|rejected|admin&page=&pageSize=`. (This list, one journey, the trail / export / rebuild, `/tracking/live` and the day map never load the employee's `photo_url`, a base64 data URL of up to ~2 MB: `defer("employee__photo_url")`, 2026-11-06.) The list item: `{id, sessionId, employeeId, employeeCode, employeeName, department, branchName, destination, startedAt, endedAt, endReason, status, state, durationS, distanceM, travelS, stopS, gapS, stopCount, longestStopS, pointsCount, eventsCount, hasMock, approvalStatus, lastPointAt}`. `state` is the live state with a quiet recording track already shown `offline`; `approvalStatus` is the On-Duty session's real status.
- **GET /api/tracking/journeys/\<id\>** — `@require_auth` (both roles). `{track: {...list item, stateSince, lastLatitude, lastLongitude, lastAccuracyM, lastBatteryPct, lastNetwork}, summary: {distanceM, travelS, stopS, gapS, stopCount, longestStopS, maxSpeedKmh, durationS, firstPointAt, summaryThrough, rebuiltAt, pointsCount, eventsCount, mockPoints, flags}, segments: [{id, seqNo, kind: travel|stop|gap, startedAt, endedAt, durationS, distanceM, startLat, startLng, endLat, endLng, centerLat, centerLng, radiusM, pointCount, avgSpeedKmh, maxSpeedKmh, polyline: [[lat, lng]], address, cause, estimated, eventId, meta}], events: [{id, kind, source, startedAt, endedAt, durationS, open, latitude, longitude, meta, deviceId}], path: [[lat, lng, epochMs]] (simplified, at most 1500), pathSource: "points"|"segments", device: {deviceId, platform, osVersion, model, appVersion, permissionLevel, locationEnabled, backgroundRestricted, batteryOptimised, powerSave, lastSeenAt, lastBatteryPct, lastNetwork, lastHeartbeatAt} | null, timeline: [merged, time-ordered segments and events: {type: segment|event, id, kind, title, startedAt, endedAt, durationS, latitude, longitude, address, cause, distanceM, estimated, seqNo}]}`. The stationary / waiting periods are the `kind: "stop"` segments (place `centerLat/centerLng`, `address` once looked up, start, end, `durationS`, `estimated` when part of it is inferred; `radiusM` is the SPREAD, the farthest fix from the centre, "the phone's positions stayed within X m", not the detection threshold, which is `meta.detectionRadiusM`; the stop starts at the first and ends at the last fix of its stable core, the arrival and departure rides are travel; every place where the person stopped for more than `stopSeconds` is a stop of its own however close it is to another one: sequential places are split by evidence, tight blocks of fixes whose centres are clearly apart, see `backend.md` section 4.18). A gap's `cause` is `gps_off|network_lost|app_killed|device_shutdown|permission|power_save|signal_lost|unknown`. HR views are audit-logged (module `geo_tracking`, action `view`); another branch's journey is 404. Once retention has purged the raw points the `path` comes from the segments' polylines (`pathSource: "segments"`).
- **GET /api/tracking/journeys/\<id\>/points** — `?after=<pointId>&limit=` (default 1000, max 5000). `{results: [{id, seq, recordedAt, receivedAt, latitude, longitude, accuracyM, speedMps, bearingDeg, altitudeM, activity, batteryPct, charging, network, provider, isMock, timeSuspect}], nextAfter, limit}` in id order; audit-logged.
- **GET /api/tracking/journeys/\<id\>/trail** — `@require_hr`; the WHOLE route for the map, every stored fix in time order (`recorded_at`, `seq`): `{trackId, source: "points"|"segments", total, count, truncated, points: [{t, lat, lng, acc, spd, act, bat, net, prov, mock, used, stop}]}`. `t` epoch milliseconds, `lat`/`lng` 6 decimals, `acc` metres or null, `spd` km/h (1 decimal) or null, `act`/`net`/`prov` the stored strings, `bat` percent or null, `mock` bool, `used` false for a fix the cleaning step dropped (accuracy over the maximum, teleport, duplicate), `stop` the `seqNo` of the stop segment whose [startedAt, endedAt] holds the fix, else null. At most 8000 points: more are thinned evenly (first, last, every segment boundary fix and every `used=false` fix are kept), `truncated` true and `count` < `total`. After a retention purge it is built from the segments (`source: "segments"`, only `t`/`lat`/`lng`/`stop` set, `used` true, the rest null). 404 for an unknown or out-of-scope journey; audit-logged (module `geo_tracking`, action `view`).
- **GET /api/tracking/journeys/\<id\>/export** — `?format=xlsx` (default), `csv` or `pdf`. **`pdf`** is the On-Duty journey report of one employee and one request (`geo_tracking/journey_pdf.py`): a map picture of the whole route with START / END and numbered stops, the journey details, the route breakdown, each stop with its own close-up map, the employee / request / approval / geo-punch / day-attendance details, the tracking notices and the location history (at most 3,000 fixes, spread evenly). The pictures are stitched with Pillow from OpenStreetMap tiles (`geo_tracking/static_map.py`; `GEO_REPORT_TILE_URL` overrides the tile address, tiles are cached in memory, 25 s budget per report); with no tile server reachable the route is drawn on a plain grid and the report says so. Same permission, branch scope and audit entry as the other formats. For `xlsx` / `csv`: sheets Summary, Segments and Events, times in Indian time, cell values starting with `= + - @` neutralised. Audit action `export`.
- **POST /api/tracking/journeys/\<id\>/rebuild** — recompute the segments and summary from the raw rows (needs edit on the module); answers the journey detail. 409 for a journey whose raw data the retention rule deleted. Audit action `update`.
- **GET /api/tracking/journeys/day-map?date=YYYY-MM-DD** — HR, branch scoped: every journey that started on that India day with its head fields and `segments`, for the On-Duty Map (one query set however many journeys; not audit-logged).
- **Geo-punches on a journey (additive):** `GET /api/tracking/journeys/<id>` returns `punches: [{id, punchNumber, punchType, punchDate, punchTime, latitude, longitude, accuracyM, isMocked, hasPhoto, hasPhoto2, status, hrReviewComment, hrReviewedAt, createdAt}]` and every journey list item (`my-journeys`, `journeys`) returns `punchCount` (non-rejected punches of the 4 slots).
- **GET /api/tracking/live** — the recording tracks in the caller's scope: `[{trackId, sessionId, employeeId, employeeCode, employeeName, department, branchName, destination, state, stateSince, latitude, longitude, accuracyM, lastPointAt, batteryPct, network, isMocked (any fake-GPS fix on this duty), startedAt, approvalStatus, stopCount, distanceM}]`.
- **GET /api/tracking/settings**, **PUT /api/tracking/settings** — permission `settings.attendance` (view reads, edit writes). The whole rule set: `{enabled, stopSeconds, stopRadiusM, stopAccuracyFactor, mergeStopGapSeconds, gapSeconds, signalLostSeconds, maxAccuracyM, maxSpeedKmh, sampleMovingSeconds, sampleStillSeconds, distanceFilterM, uploadBatchPoints, uploadIntervalSeconds, retentionDays, dayEndTime ("23:50"), ondutyPunchPhotos (1|2; also sent as punchPhotos), noticeVersion, noticeText, reverseGeocodeProvider (off|nominatim), updatedBy, updatedAt}`. PUT is a partial update (camelCase or snake_case; unknown keys ignored) answered with the full object; ranges: stopSeconds 60-3600, stopRadiusM 10-500, stopAccuracyFactor 0.5-5, mergeStopGapSeconds 0-1800, gapSeconds 60-3600, signalLostSeconds 120-7200, maxAccuracyM 10-1000, maxSpeedKmh 30-500, sampleMovingSeconds 2-120, sampleStillSeconds 30-1800, distanceFilterM 0-200, uploadBatchPoints 5-500, uploadIntervalSeconds 10-900, retentionDays 7-3650, dayEndTime 12:00-23:59, ondutyPunchPhotos 1|2, noticeText non-empty (<= 5000 characters). A bad value is `400 {"error": "<one sentence>"}` and nothing is saved. Changing the notice text without giving a `noticeVersion` raises it by one (everyone re-accepts); the version never goes down. A branch-limited login may read but not change (403). Changes are audit-logged with old and new values.

## Request date window (request_window.py)

Which dates an **employee** may put on a request. One rule, applied to the four dated request forms an employee submits: `POST /api/leave-requests` (`startDate` and `endDate`: a single day, a range or a half-day), `POST /api/permissions` (`date`, the Late-In / Early-Out / Middle one-hour form), `POST /api/casual-leaves` (`date`) and `POST /api/missing-punch-requests` (`date`). Not covered, and unchanged: the resignation last working day, outpass, on-duty and geo punch (no date is picked), generic requests/tickets, the Leave-list From/To filters and anything HR does.

- **The rule.** An employee token may request dates in the **current calendar month only** (the 1st to the last day; next month is refused too). On the first `GRACE_DAYS` (5, since 2026-11-02; was 2) days of a month, the 1st to the 5th, **last month is still open as well**, so the window starts on the 1st of last month; from the 6th it starts on the 1st of this month (January looks back to December of the year before). A **Missing Punch** additionally cannot be after today (`Date cannot be in the future.`; its window is "window start .. today"). Both ends of a leave range must be inside the window and the end may not be before the start. A half-day is one date. "Today" is India time (`api.clock.ist_today`), whatever the device clock says: the apps only use the device clock to guide the user, the server decides.
- **Who is exempt.** Only an **employee token** is limited (`enforce_employee_date` / `enforce_employee_range` return `None` for any other token). HR creating a request on an employee's behalf (a correction, a back-dated entry) is never limited. A Department Head is also an employee token, so they are limited like anyone for their own requests.
- **Where in the request.** Always last of the refusals: after every check below, and after `approval.require_enabled(...)` (a switched-off workflow answers 403 `workflow_disabled` before the window is looked at), immediately before the row is created. Nothing is created and nobody is notified on a refusal. What comes before it differs per endpoint:
  - **Leave** (`leave_request_views.py`): the ownership 403 (a non-numeric or too-big `employeeId` is a 400 `employeeId must be a number`), the required-field 400, the half-day rules (`halfDaySlot`, "must be for a single day") and `require_enabled`; then the window; only then are the days counted.
  - **Permission** (`leave_views.py`): the ownership 403, the required-field 400, the date-parse 400, employee-not-found 404, the `permissionTime` and `type` 400s, the duplicate-request **409** (the same kind of permission already pending/approved for that day) and `require_enabled`; then the window.
  - **Casual Leave** (`casual_leave_views.py`): the ownership 403, the required-field 400, employee-not-found 404, the date-parse 400, **`check_cl_eligibility`** (a 400 carrying the eligibility reason, e.g. under 6 months of service or the month's CL already used) and `require_enabled`; then the window. An employee who is not eligible therefore hears the eligibility reason, not the window sentence, even for a date outside the window.
  - **Missing Punch** (`missing_punch_views.py`): the ownership 403, the required-field 400, the `punchSlot` / `punchType` 400, employee-not-found 404, the date-parse and `punchTime` 400s and `require_enabled`; then the window, which for this form is also the "not in the future" check.
- **The 400 body.** `{error, code: "request_window_closed", earliestDate, latestDate, graceDays}`. `error` is the sentence for the user (old apps print it as it is), for example `You can only request dates in October 2026.`, or on the 1st-5th `You can only request dates from 1 September 2026 to 31 October 2026. September closes at the end of 5 October.`; the same code also carries `Choose a valid date.`, `Date cannot be in the future.` and `End date must be on or after start date.`. `earliestDate` / `latestDate` (`YYYY-MM-DD`) are the window as the server sees it and `graceDays` is 5, so a client can react without parsing the sentence.
- **One rule, four codebases.** The same logic lives in `backend/api/request_window.py`, the HR portal's `src/lib/request-window.ts`, the Employee Web App and the Mobile App, and all four assert the same 137 shared test vectors (generated from the Python rule) (`api/tests_request_window.py` here). Change them together.

## Casual Leave (CL)

- **GET, POST /api/casual-leaves** — `@require_auth`. GET lists CL requests, branch-scoped and self-restricted to the caller's own employee id when an employee token is present (an HR/non-employee caller may filter by `employeeId`/`employeeCode`/`status`/`month`/`year`, capped at 300 rows). POST submits a new CL request for a date — employees may only submit for themselves; enforces `check_cl_eligibility` (staff-only, active, ≥6 months service, one CL per calendar month) before creating the row. For an employee token the `date` must also be inside the [request date window](#request-date-window-request_windowpy) (this month; last month too on the 1st and 2nd), else 400 `request_window_closed`; HR is never limited. The one-per-month rule counts the month of the requested date, so on the 1st/2nd an employee who has used this month's CL may still be eligible for last month's.
- **PATCH, DELETE /api/casual-leaves/\<pk\>** — `@require_hr`. PATCH approves/rejects a pending CL request (`apply_cl_decision`), which also immediately writes the final `AttendanceDayRecord` for that date (approved → present/1.00 shift paid; rejected → on_leave) and notifies the employee; DELETE removes the request outright.
- **GET /api/casual-leaves/eligibility** — `@require_hr`. HR eligibility board: every branch-scoped active staff employee for a given month/year with their service-months, eligibility flag/reason, and whether/how CL was already used that month.
- **GET /api/casual-leaves/my-eligibility** — `@require_auth`. Self-service equivalent for the mobile/web employee apps: eligibility for today plus the employee's yearly CL usage against a 12/year entitlement (reuses the same `check_cl_eligibility` rule as the HR board so the two can't disagree). Every earlier key is unchanged; it also returns **`months`**: one entry per month of the request window (last month ONLY while its grace days are open, then this month), each `{month: "YYYY-MM", label: "September 2026", eligible, reason}` computed with `check_cl_eligibility` for the 1st of that month, so the clients can gate the date picker on it.

## Leave Types & Holidays

- **GET, POST /api/leave-types** — `@require_auth` decorator; POST is internally gated to HR via `is_hr(request)` (403 otherwise) — GET is open to any authenticated user. GET lists active `LeaveType`s; POST creates a new one (name, code, max days/year, carry-forward rules, paid flag, applicable gender), rejecting duplicate codes.
- **PUT, DELETE /api/leave-types/\<pk\>** — `@require_hr`. PUT edits a leave type's fields; DELETE soft-deletes it by setting `is_active=False`.
- **GET /api/leave-balances** — `@require_auth`. Lists `LeaveBalance` rows filtered by employee/year; an employee token is forced to only see their own balances regardless of query params.
- **POST /api/leave-balances/allocate** — `@require_hr`. Creates or updates a `LeaveBalance` allocation for an employee/leave-type/year, recomputing `remaining` from `allocated - used`.
- **GET, POST /api/holidays** — `@require_auth` decorator; POST is internally gated to HR via `is_hr(request)` — GET is open to any authenticated user. GET lists holidays (filterable by year/branch); POST creates a new `Holiday` (name, date, type, branch/department scope, recurring flag).
- **PUT, DELETE /api/holidays/\<pk\>** — `@require_hr`. Edits or deletes one `Holiday`.

## Leave Requests (views.py)

- **GET, POST /api/leave-requests** — GET lists leave requests (branch-scoped via the employee's branch), filterable by employeeId/employeeCode/status; POST creates a leave request for an employee (resolves by employeeCode or ID), computing `total_days` as working days (Mon–Sat) between start/end. No decorator on the outer `leave_requests` function; both GET and POST dispatch via `require_auth`. For an employee token, both `startDate` and `endDate` (which defaults to `startDate`; a half-day is one date) must be inside the [request date window](#request-date-window-request_windowpy) and the end may not be before the start, else 400 `request_window_closed`; HR filing for an employee is never limited. For an employee token the dates are stored (and the days counted, and a half-day's "single day" checked) as the canonical `YYYY-MM-DD` that the window check accepted, so a date-time or padded text (`2026-10-20T00:00:00`, ` 2026-10-20`, `2026-10-20junk`) is stored as `2026-10-20`; HR's text is stored exactly as sent. The days are counted after the workflow-off 403 and the window 400, so a refused range costs nothing. A non-numeric `employeeId` on an employee token, or one too big for an integer such as `1e999`, answers 400 `employeeId must be a number` (it used to be an HTTP 500).
- **PATCH /api/leave-requests/\<pk\>/status** — `@require_hr`. HR approve/reject of a leave request, valid whenever the pipeline gives HR a turn (else 400/403 `not_your_turn` / `role_not_in_pipeline`); the approval that completes the pipeline deducts the days from the matching `LeaveBalance` row(s) for the year (whichever role gave it) and sends the employee a notification; on rejection, just notifies. Re-deciding an already decided request is a revision, allowed only when HR takes part in the pipeline (a comment-only edit is always allowed).
- **DELETE /api/leave-requests/\<pk\>** — `@require_hr`. Hard-deletes a leave request.

## Employee Requests & Permissions

- **GET, POST /api/employee-requests** — The view function itself carries only `@api_view` with no auth decorator — POST enforces auth internally by wrapping the handler in `require_auth(...)`, and GET enforces HR internally via a nested `@require_hr`-decorated inner function (flagged since the outer function has no top-level guard). POST lets an authenticated user submit a generic `EmployeeRequest` (subject/type/description) and notifies HR; GET (HR-only) lists all requests filterable by type/status.
- **PUT /api/employee-requests/\<pk\>/action** — `@require_hr`. HR updates a request's status/notes/handler and notifies the employee if status changed.
- **GET, POST /api/permissions** — `@require_auth`. GET lists `EmployeePermission` (late/early-leave permission) requests, branch-scoped, filterable by employee/status/month/year (employee tokens see only their own); POST creates a new permission request, blocking an employee from submitting on someone else's behalf, and reports how many the employee has used this month against the informational 3-per-month allowance. For an employee token the `date` must be inside the [request date window](#request-date-window-request_windowpy) (this month; last month too on the 1st and 2nd), else 400 `request_window_closed`; HR is never limited.
- **PUT, DELETE /api/permissions/\<pk\>** — `@require_hr`. HR approves/rejects (setting `approved_by`/`approver_role` server-side, never client-trusted) or edits a permission request, notifying the employee on status change; DELETE removes it.

## Requests page list, paged (hr_requests_views.py, 2026-11-21) and the rejection reason rule

- **GET /api/hr-requests?page=1&pageSize=25** — the HR portal's Requests list one page at a time. Extra parameters (only with `page`): `q` (every word must appear in the employee's name / code / department / designation / branch or the request's own text; a word of the kind's label matches that kind), `status` = `any|waiting|waiting_hr|waiting_hod|decided|approved|rejected` (HR / HOD worked out from each waiting row's pipeline), `requestType` (Other requests), `sort` = `latest|oldest|waiting|employee|kind`, `focus=<kind>-<id>` (that request returned as `focusItem` whatever the filters, if the caller may see it), `export=1` (one page of up to 5000 rows). `pageSize` 1-100 (5000 with export); a page past the end returns the last page. Adds `page`, `pageSize`, `total`, `pages`, `focusItem`; kinds' `matched` are the filtered counts and `truncated` is false. 400 for a bad page / sort / focus, and for `waiting_hr|waiting_hod` without `page`. Without `page` the response is the old whole-period list (`limit` per kind).
- **Every item** (both forms) adds `requested` `{from: "YYYY-MM-DD", to: "YYYY-MM-DD"|null, note, label, precision: "day"|"month"}` (leave range + days, permission date + time, CL date + part of day, missing punch date + slot/time, On-Duty day, punch date, outpass day + back-by time, correction date + was → proposed, claim work date + shifts, resignation last working day, advance deduction month; `null` for a general request) and `reasonLabel` ("Reason", "Description" for a general request, "Purpose" for an advance). `submittedAt` is the exact submission moment.
- **Every item** (both forms, and `focusItem`) also carries `contact` and `timeline` since 2026-12-02: see "Requests hub: contact + approval timeline (2026-12-02)" below.
- **Rejection reason rule** — every approval pipeline (`approval_workflow.decide`) and HR's revisions of leave / permission, general request rejections (`hrNotes`) and On-Duty punch rejections (`comment`) answer **400 `{"error": "Write the reason for rejecting (at least 3 characters).", "code": "remark_required"}`** when the reason (spaces collapsed, trimmed) is shorter than 3 characters. Approving never needs a remark. The reason goes in each endpoint's existing comment field (`hrComment`, `comment`, `hrNotes`).

## HR Analytics (hr_analytics/, 2026-11-21)

All GET, `@require_hr`, permission node `analytics` (inherits `attendance`), branch-scoped. Common query: `type=staff|production` (required), `from`, `to` (default this month 1st..today; `to` clamped to today; at most 366 days), `departmentId`, `employeeId`, `q` (every word in name / code / designation / department), `t_<checkKey>=<per month>` threshold overrides. 400 `{error}` for bad values.
- **GET /api/hr-analytics/summary** — `{type, period{from,to,days,months,label,dataGaps[]}, categories[{key,label,description,unit,thresholdPerMonth,threshold,informational,flagged,high,affected,total}], employees[{id,code,name,department,departmentId,designation,branch,photoUrl,type,counts{key:n},flags[],level: high|attention|watch|ok,score,lastDate}] (only employees with hits, most urgent first), weekly[{weekStart,weekEnd,counts}], departments[{id,name,employees,flagged,counts}], hods[{managerId,employeeId,code,name,department,decided,rejected,rejectionRate,avgResponseHours,waitingNow,waitingLong,oldestWaitingHours}] (staff only), totals{employeesInScope,employeesWithIssues,needingAttention,high}, options{departments[{id,name,category}], employees[{id,code,name,departmentId}]}}`. Since 2026-12-04 only employees WITH RECORDS IN THE PERIOD (a real attendance day or a punch) are listed and counted; `employeesInScope` is that number; 403 when the role hides the type (`analytics.staff` / `analytics.production`).
- **GET /api/hr-analytics/category/<key>** — one check: `{category{...+flagged,high,affected,total}, period, employees[{...employee, count, flagged, level, lastDate, pattern, records[]}]}`; 400 for the other tab's key, 404 unknown.
- **GET /api/hr-analytics/employee/<id>** — `{employee, period, level, score, counts, flags, categories{key:{category,count,flagged,records[],pattern}}, timeline[record + category] newest first}`; 404 outside the type / branch (any status; no records in the period = every count 0).
- **GET /api/hr-analytics/months?type=staff|production&year=YYYY** — the month picker: `{type, year, months[{month: "YYYY-MM", employees}]}`, 12 entries, employees of the type (caller's branch) with records in each month; 400 for a year before 2015 or after this year.
- Record `{date, endDate, title, detail, reason, status, by, at}`; pattern `{byWeekday{Mon..Sun}, longestStreak, lastDate, note}` + per check `avgFirstPunch/latestFirstPunch/earliestFirstPunch` (late), `nightHours`, `approvedLeaveDays/absentDays` (leave), `longestRunDays`, `longestWaitHours`.
- Keys — staff: `leave, late, missing_punch, on_duty, on_duty_no_punch, absent_on_leave, attendance_edits, hod_rejected, hod_waiting, hod_corrections, permissions`; production: `leave, late, night_work, continuous_leave, late_details`.

## Requests page — HoD's & Notify (hod_pending.py, hod_reminders.py, hod_reminders_views.py, hod_reminder_scheduler.py)

All `@require_hr`, permission module `requests` (the Requests page's own; `URL_MODULE_MAP` `hr/hod-pending`, `hr/hod-reminders`): view = GET + the preview (a read-only POST, `READ_ONLY_POST_PATHS`), edit = PUT / send. A branch login sees its own branch's heads and requests; every login sees only the kinds whose own module it can open (as `/api/hr-requests`). "Pending with a head" is the mobile Approvals tab's rule (`mobile_approvals_views`: `CATEGORIES`, `allowed`, `_base_qs`, `_split_pending` → `approval.can_act(..., HOD)`; scope via `hod_scope.managed_employee_map`, never the head's own request), read in a fixed number of queries.
- **GET /api/hr/hod-pending?branchId=&departmentId=&search=&onlyPending=1** — `{generatedAt, categories[{key,label}], totals{hods, withPending, pending, byCategory}, hods[{managerId, employeeId, code, name, designation, departments[], branch, phone, email, devices, pending, byCategory{key: n|null}, oldestPendingAt, oldestDays, items[{category, categoryLabel, id, employeeId, employeeCode, employeeName, department, forText, summary, raisedAt, waitingDays, openPath}]}]}`. Every active `DepartmentManager`; `null` = the head may not decide that category; heads by pending desc then name, items oldest first; `openPath` = `/hr/requests?kind=<workflow>&focus=<id>`; `totals.hods` counts before `onlyPending`.
- **GET, PUT /api/hr/hod-reminders/settings** — `{enabled, times["HH:MM"], days[0=Mon..6], channels{whatsapp,email,push}, onlyWithPending:true, template, defaultTemplate, placeholders, nextRunAt, lastRun, channelStatus{ch:{available,note}}, canEdit, companyWide:true, updatedBy, updatedAt}`. PUT takes any of `enabled, times (1-6, unique), days (1-7, unique), channels (≥1 on), template` (10-2000 chars, must contain `{{pendingList}}`, only `{{name}} {{pendingList}} {{total}} {{date}}`; `null` = back to the default); 400 `{error}` sentence; a branch login 403 `{code:"company_wide_rule"}`; audited (module `hod_reminders`). Default OFF, 10:00 + 16:00, Mon-Sat, all three channels.
- **POST /api/hr/hod-reminders/preview** `{template?}` — `{messages[{managerId, name, pending, byCategory, text}]}` for every head with a pending request now (branch login: its branch). Sends nothing.
- **POST /api/hr/hod-reminders/send** `{managerIds?, channels?}` — 202 `{run}`: the round and its deliveries are made in the request, the sending happens on a background thread (never inside the request). 409 `run_in_progress` while a round is still sending; 400 `nothing_pending`; 403 `company_wide_rule`; audited.
- **GET /api/hr/hod-reminders/runs?page=&pageSize=** (≤100) — `{items: Run[], total, page, pageSize}`; **GET /api/hr/hod-reminders/runs/\<id\>** — Run + `deliveries[{managerId, employeeId, name, pending, byCategory, text, whatsapp|email|push:{status: pending|sent|failed|skipped|off, note}}]`. Run = `{id, trigger: schedule|manual, slot, runDate, startedAt, finishedAt, status: running|done|failed, sentBy, hods, channels, error, counts{ch:{sent,failed,skipped}}}`.
- **Delivery**: WhatsApp `whatsapp_service.send_notification(type "hod_pending_reminder", announce=False)`, email `email_service.send_email(type "hod_pending_reminder")`, push = a `Notification` with type/source `hod_pending_reminder`, title "Pending approvals" (one push per head per round; opens Approvals via `notification_targets`); each channel's own switches apply (WhatsApp Control, Gmail Control, Mobile Messages) and the dev-machine send guards; "skipped" carries the reason. Dedupe key `hodrem:<run>:<manager>`. Scheduler: 1-minute APScheduler job (`apps.py`), a slot fires within 10 minutes after it on a chosen weekday, once per (date, slot) (DB unique); a round whose processor stopped is taken over after 3 minutes, given up after 30.

## Missing Punch (missing_punch_views.py)

- **GET, POST /api/missing-punch-requests** — `@require_auth`. GET lists requests (branch-scoped; an employee token sees only their own; HR can filter by employeeId/employeeCode/status/month/year, up to 300 rows); POST submits a new "I forgot to punch" request (date + punch time + reason, resolved to a punch slot/type), self-bound for an employee token (403 if they name a different employee), and notifies eligible Department Head approvers. For an employee token the `date` must be inside the [request date window](#request-date-window-request_windowpy) **and not after today** (400 `request_window_closed`, `Date cannot be in the future.`); HR is never limited.
- **PATCH, DELETE /api/missing-punch-requests/\<pk\>/status** — `@require_hr`. HR's decision under the configured pipeline (built-in: only once the Department Head has approved, so HR cannot short-circuit past an unreviewed HOD stage; with an HR-first or HR-only pipeline HR decides straight away); the approval that completes the pipeline creates one ordinary `AttendanceLog` row tagged `missing_punch:approved` (idempotent via the log's unique constraint) so it flows through the normal payroll engine like a real punch; DELETE removes the request outright.

## Growth: Attendance Monthly View & Manual Overrides

- **GET /api/attendance/employee-monthly** — `@require_auth` (with an internal `is_hr` check when no employee token is present). Returns one employee's month broken into weeks (W1–W5) of computed final attendance-day records (`compute_month_records`), plus assigned shift info and a month summary; an employee token sees only their own data, otherwise the caller must be HR looking up by `employeeId`/`code`.
- **POST /api/attendance/override** — `@require_hr`. HR proposes a change to one day's attendance. Preferred body: `{employeeId, date, type, note, shifts?, firstPunch?, lastPunch?, isLate?, isEarlyOut?}` where `type` is one of `present`, `half_day`, `full_day`, `quarter_shift` (0.25), `three_quarter_shift` (0.75), `compensation`, `sunday_compensation`, `ot_compensation` (`shifts` 0.25/0.50/0.75/1.00), `absent`, `on_leave`, `holiday` (catalogue in `attendance_edit.py`, also returned by `GET /attendance/edit-context`); the older `status` / `isHalfShift` body still works and follows the same approval. A reason of 3+ characters is required, a future day is refused, and an employee with no Department Head (or who is the head) is refused (`code: no_hod`). It NEVER writes the day: it creates a pending `AttendanceOverrideRequest` (202) that the employee's Department Head approves first (`PATCH /api/manager/attendance-requests/<id>/status`), then HR (`PATCH /api/attendance/override-requests/<id>`); the pipeline (workflow `attendance_correction`) is fixed HOD -> HR, both mandatory, and cannot be edited or switched off. Only after the second approval does `attendance_edit.finalize` write the manual `AttendanceDayRecord` (compensation types add the `relaxation` day marker and a note) and a Punch View History row. `reset=true` still reverts a day to the automatic result at once (it restores what the punches say, it is not a new value). A newer proposal replaces one still waiting. Audited.
- **GET /api/attendance/edit-context** — `?employeeId=&date=`. Everything the Attendance Edit page needs: the employee, the day's current record, `future`, the employee's `hod` (`{name, code, canApprove}` or null), the day's `punches` (time, IN/OUT, source label, device), the `pipeline`, the `types` catalogue and the day's last requests with their `approval` progress, `punches` (every punch of that SHIFT day in time order since 2026-11-18: `id`, `date` (the calendar date it was made on), `time`, `type`, raw `source` tag, a plain `sourceLabel`, the biometric `device` name when the tag says, `recordedAt`, `counted`; a night's next-morning closing punch is listed last with `nextDay: true` so overtime stays on the day it began, and a punch of this date that closed the night before (or a production double tap) is listed with `counted: false` and `note` `previous_shift` / `double_tap`; production days come from the shift-table resolver, staff days from the cross-midnight reattribution; a day nothing moves on keeps the saved IN/OUT labels) and `canEdit` (whether the caller has Attendance Edit). The payroll details page's day panel uses it. Branch-scoped. **Auth: `@require_hr`.**
- **PATCH /api/attendance/override-requests/\<id\>** — `{status: approved | rejected, comment?}`: HR's second-level decision. Refused (`not_your_turn`) until the Department Head has approved; approving writes the day, rejecting changes nothing; a decided request cannot be decided again. Branch-scoped; the Attendance module needs Edit. **Auth: `@require_hr`.**
- **GET /api/attendance/override-requests** — `@require_hr`. Lists `AttendanceOverrideRequest` rows (branch-scoped; filters `employeeId`, `code`, `status`, and `waiting=hod|hr` for the requests that role can decide right now); each row carries `approval`, `type` and `typeLabel`.

## Staff Payroll Engine (Settings, Sessions, Attendance Logs, Work Sessions)

- **GET `/api/support-contact`** — **Public, no login**, read-only (a stale Bearer token is ignored, so an app is never signed out by it). The HR and software-support contacts HR entered under Settings → HR Contact, for the Employee Mobile App and Employee Web App: `{ hr, support, note, companyName, configured, updatedAt }`, where `hr` / `support` are `{ label, phone, phoneDial, whatsapp, whatsappNumber, email, hours, hasContact, usesHrFallback }` (`phoneDial` is what a `tel:` link dials, `whatsappNumber` the international digits for `wa.me`; `support` is filled from `hr`, with `usesHrFallback: true`, when nothing is set for it). `hr` is for sign-in and app problems, `support` for the server being down. `Cache-Control: no-store`; the apps keep the last answer for when the server is unreachable. Nothing else from settings is exposed.
- **GET/PUT `/api/payroll-settings`** — Reads/writes the singleton `PayrollSettings` (company profile, attendance mode, late-detection slabs, production period config, SMTP, backup directory, etc.); non-super-admins get a personal overlay instead of the shared row, and PUT is field-by-field permission-checked against `FIELD_GROUPS` (`settings.company`, `settings.payroll`, `settings.late_detection`, etc.) unless the caller is super admin. A key may list more than one group (edit access on any one is enough): `defaultSalaryPerShift` accepts `settings.production_payroll` or `settings.payroll`, and `prodLateDetectionEnabled`, `prodAttendanceMode`, `prodLateFreeAllowance` and `prodLateDeductionSlabs` accept `settings.late_detection` or `settings.production_payroll`. `prodCycles` is judged key by key: `lateFreeAllowance` / `lateSlabs` accept either of those two groups, `weekStart` / `anchorDate` (and any key not known) need `settings.production_payroll`, and a save carrying both kinds needs what each part needs; the 403 body (`permission_denied`, `fields`) is the same as ever. PF / ESI are **not** part of it any more: see *PF & ESI, TDS and Co Emp*. **Auth: `@require_hr`.**
- **GET/POST `/api/session-configs`** — GET lists all `SessionConfig` rows (production session time windows/pay amounts); POST creates one. **Auth: GET has no auth decorator at all (unauthenticated/open); POST is routed through `require_hr(_create_session_config)(request)` internally, so only POST actually enforces HR.** Flagging this because GET truly has no guard at all.
- **PATCH/DELETE `/api/session-configs/\<int:pk\>`** — Updates or deletes one `SessionConfig` row. **Auth: `@require_hr`.**
- **GET/POST `/api/attendance-logs`** — GET lists raw punch-in/out `AttendanceLog` rows filtered by employee/date/month/year (capped at 500); POST manually creates a punch log entry with `source="manual"`. **Auth: `@require_hr`.**
- **POST `/api/attendance-logs/process-sessions`** — Legacy no-op endpoint; does nothing but return a message pointing callers at `POST /api/payroll/generate` since the engine now handles session processing automatically. **Auth: `@require_hr`.**
- **POST `/api/attendance-logs/seed`** — Dev/staging helper that generates realistic fake `Attendance`+`AttendanceLog` records (configurable late/absent days) for all active employees for a given month, skipping days that already have records. **Auth: `@require_hr`.**
- **GET `/api/work-sessions`** — Lists `WorkSession` rows (production session pay records) filtered by employee/month/year, capped at 500. **Auth: `@require_hr`.**
- **PATCH/DELETE `/api/work-sessions/\<int:pk\>`** — Edits (check-in/out time, session amount/name, notes, recomputing hours worked) or deletes one `WorkSession`. **Auth: `@require_hr`.**
- **GET `/api/payroll`** — Lists `Payroll` records (branch-scoped) filtered by employee/month/year/status, each row enriched with bank details/employee code/department for Excel export use. **Auth: `@require_hr`.** Every row (and the staff details page's `summary`, `GET /api/payroll/<pk>/details`) also has `companyDays` (2026-11-04, display only): the company's count of the month, every day but Sundays with the declared holidays INCLUDED (`payroll_views.company_month_days`; October 2026 = 27 beside `totalWorkingDays` 25); null for production rows. Rows also carry `holidayDays` (the month's declared holidays on non-Sundays, `payroll_views.company_month_holidays`; null for production). The HR portal shows staff attendance out of `companyDays` ("24 / 27 days", with "25 Working Days + 2 Holidays" under it). **Pay policy from 2026-11-04 (owner):** `_generate_staff_payroll` divides the salary by `staff_pay_days` = the month minus Sundays (and Saturday-off Saturdays), holidays INCLUDED; daily rate = salary / that; gross = rate x (effective days + paid holidays, holidays on/after the joining date); late / permission / OT priced at that rate (`staff_daily_rate` also feeds the shift-stats preview, the MonthlyShiftSummary recompute and the Late-Penalty report). Stored: `Payroll.total_working_days` / `SalarySlip.working_days` / summary `totalWorkingDays` = that divisor; summary adds `workingDays` (attendance days, holidays out), `holidayDays` (paid), `companyDays`, `workedDays` (effective days without holidays); `effectivePaidDays` and earnings `effectiveDays` now include the paid holidays; earnings add `holidayDays`. A payroll without summary `workingDays` predates the policy (divided by the working days, no holiday pay). Rules panel: new item `pay_days`; mobile pay counts add `holidayDays`.
- **GET `/api/payroll/skip-check`** — Dry-run preview (via rolled-back savepoints) of which active STAFF employees `generate_payroll` would currently skip for a given month/year, and the exact reason (no salary set, no working days, etc.), without writing anything. The answer is kept in the server process and reused while nothing behind the skip reasons changed: the key is the month plus a hash of the checked employees (id, salary amount, name, code, joining date, branch — the list is already branch-scoped) and the month's holidays, kept at most 10 minutes (`_SKIP_CHECK_TTL_SECONDS`, 32 answers); `fresh=1` (the page's Re-check) always runs the engine again (2026-11-05: the Payroll page asks on arrival and the dry run is a whole month's payroll per staff member). **Auth: `@require_hr`.**
- **POST `/api/payroll/generate`** — Runs the staff monthly payroll engine (`_generate_staff_payroll`) for every active STAFF employee for the given month/year, upserting `Payroll`+`SalarySlip` records, tracking live progress via `payroll_progress`, and logging an audit entry. Since 2026-11-10 a finalized (Payroll Done) month answers 409 and a new joiner's row is parked (see *Staff month workflow* below). **Auth: `@require_hr`.**
- **GET `/api/payroll/generate-progress`** — Polls the live in-memory progress snapshot for an in-flight `generate_payroll` run. **Auth: `@require_hr`.**
- **Staff month workflow (2026-11-10, `api/payroll_month_workflow.py` + `payroll_month_workflow_views.py`; all under `/api/payroll`, so the permission middleware maps them to module `payroll`: a view-only role gets 403 on every POST). Nothing here changes a payroll figure.** Tests: `api/tests_payroll_month_workflow.py`.
  - **Staff Payroll pages (2026-12-03):** `month-status` also answers `state: confirmed`, `confirmed`, `frozen`, `confirmedAt`, `confirmedBy` and `can {confirm, unconfirm, unhold}` (`finalize` needs confirmed; `hold`, `unhold`, `addToPayroll` and `markCleared` need the month not frozen: a finalized month's people go to Missed Payroll). **POST `/api/payroll/month-confirm`** `{month, year}` (whole company + payroll edit + approval `payroll_mark_cleared`; 409 when finalized, already confirmed, no This Month row or a run in progress) marks every This Month row Cleared and creates `PayrollMonthConfirm`; **POST `/api/payroll/month-unconfirm`** `{month, year, reason}` (same rights; 409 once finalized). **POST `/api/payroll/month-finalize`** now answers 409 *Confirm ... first* when the month is not confirmed. **GET `/api/payroll/pages/counts|hold|new-joiners|skipped|not-included?month=&year=`** (branch-scoped; keys `payroll`, `payroll.hold`, `payroll.new_joiners`, `payroll.skipped`, `payroll.not_included`): rows `{employeeId, code, name, status, department, designation, unit, joinDate, salary, bankIssue, payroll {id, gross, deductions, net, presentDays, workingDays, cleared, onHold, newJoinerParked, paymentStatus, computedAt} | null, missed {id, status, net, movedAt, movedBy, movedFrom} | null, canMove, moveProblem}` plus each page's own keys (hold: holdSince / holdBy / holdReason / holdFrom / untilUnhold / notWorkedOut; new joiners: joinedThisMonth / portions / canAdd / addProblem; skipped: reasonCode / reason / fix, envelope `generated`; not included: daysWorked / relevant / reason, envelope `relevantCount`). **POST `/api/payroll/hold-employees`** `{month, year, employeeIds, hold, reason}` (approval `payroll_hold`; 409 in a confirmed or finalized month) and **POST `/api/payroll/add-employees`** `{month, year, employeeIds}` (approval `payroll_add`; 409 in a confirmed or finalized month) -> `{added, refused, generated, notGenerated, keptFrozen}`. **Missed Payroll payment batches (migration 0213):** `POST missed-payroll/paid` marks the Finalized entries Paid and creates ONE `MissedPayrollBatch` (table `missed_payroll_batches`: kind, month, year, seq, unique code `MPB-S|P-YYYY-MM-NNN`, created_at/by, paid_on, employee_count, total_net; `missed_payrolls.batch_id`); `GET missed-payroll/batches?kind&month&year`, `GET missed-payroll/batch?id=`; `GET bank-check|download/bank-file?batch=` only per batch (400 without), each download logged in `missed_payroll_bank_exports` (batch, exported_at/by, file_name, rows, total); `download/report|statement` take `batch=` or `ids` + `stage=`. **POST `/api/missed-payroll/move`** `{kind: staff, month, year, employeeIds, from: hold|new_joiners|skipped|not_included}` -> `{moved, skipped}` (409 before Finalize). Tables `staff_payroll_standings` (employee one-to-one, added_at/by, hold, hold_from, hold_since, hold_by, hold_reason), `payroll_month_confirms` (month, year unique, confirmed_at/by, snapshot), `payroll_auto_generation` (singleton) and `payroll_auto_generation_runs`; `missed_payrolls` gains status `moved` and moved_at / moved_by / moved_from (migration 0212).
  - **Production Payroll pages (2026-12-03, migration 0214; contract `frontend/src/lib/api-client/custom-hooks/production-payroll-pages.ts`; the Confirm step below is RETIRED since 2026-12-04, see Production Payroll -> Weekly source of truth):** every period is `{cycle, periodStart, periodEnd}`. `GET /api/payroll/production/period-workflow` also answers `state: confirmed`, `confirmed`, `frozen`, `confirmedAt/By`, `confirmSnapshot`, `confirmBlockers`, `batches[]`, `counts.onHold`, `counts.missedPayroll` and `can {confirm, unconfirm, hold, unhold, moveToMissed, batches}`. **POST `period-confirm`** (whole company, key `production_payroll.confirm` + the *Mark a salary as cleared* switch; 409 finalized / already confirmed / nothing in This Period) and **POST `period-unconfirm`** `{reason}`; `period-finalize` answers 409 *Confirm ... first*; `period-unlock` goes back to Confirmed; `period-paid` also answers `batch`. **GET `period-pages/counts|hold|new-joiners|skipped|not-included`** (branch-scoped) rows `{employeeId, code, name, status, payCycle, department, designation, unit, joinDate, salaryPerShift, bankIssue, payroll {...} | null, missed {id, status, month, year, net, fromThisPeriod} | null, canMove, moveProblem}` + each page's keys. **POST `hold-workers`** `{employeeIds, hold, reason}` (key `production_payroll.hold`) and **POST `add-workers`** `{employeeIds}` (409 when frozen). **GET `batches?cycle&periodStart&periodEnd` or `?cycle&month&year`**, `batch?id=`, `batch/statement?id=` (SalaryStatement shape), `batch/bank-check?id=`, `batch/download/statement?id=&fmt=pdf|xlsx`, `batch/download/report?id=`, `batch/download/bank-file?id=` (each logged; key `production_payroll.batches`). **POST `/api/missed-payroll/move`** `{kind: production, cycle, periodStart, periodEnd, employeeIds, from}` (only after Payroll Done). Tables `production_period_confirms` (cycle, period_start, period_end unique, confirmed_at/by, snapshot), `production_payment_batches` (cycle, period, month, year, seq, unique code `PPB-W|B|M-YYYY-MM-NNN`, created_at/by, paid_on, employee_count, total_net), `production_payment_batch_rows` (batch, payroll ONE-TO-ONE, employee, net), `production_payment_bank_exports` (batch, exported_at/by, file_name, rows, total), `production_missed_moves` (missed entry, cycle, period, origin, moved_at/by; unique entry+period).
  - **GET `/api/payroll/month-status?month=&year=`** — `{month, year, label, state: open|finalized|paid, locked, monthEnded, finalizedAt, finalizedBy, paidAt, paidBy, daysToPay (IST calendar days finalize -> paid), firstGeneratedAt, lastComputedAt (live; the snapshot once locked), counts {inPayroll, notCleared, onHold, newJoiners, paidSeparately, paid, notPaid} (caller's branch scope, active staff), snapshot, wholeCompany, can {finalize, markPaid, hold, addToPayroll, releaseAndPay}}`; `employeesPaid` is added on the Mark as Paid answer. **Auth: `@require_hr`.**
  - **Report Center `hr-salary-statement`, filter `section`** (select, label *Employees*, only option `skipped` = *Skipped Employees only*; unset = the month's statement, unchanged): `section=skipped` runs the same statement, files (PDF / Excel, unit blocks, totals, signatures, PF ESI TDS section) and rounding on `SKIPPED_Q` rows only; notes say so; an empty selection says "No employee of this month and selection is on hold, a new joiner or paid separately." The page's Skipped Employees *Export* downloads `/api/reports/export/hr-salary-statement?fmt=xlsx|pdf&period=YYYY-MM&section=skipped`; its *Export bank file* is built in the browser (`payrollExcelExport.bankFileRows(rows, "skipped")`: held / parked rows not paid and not released) from `month-skipped`.
  - **GET `/api/payroll/month-skipped?month=&year=`** — `{month, year, locked, onHold[], newJoiners[], paidSeparately[]}`, each row the `/api/payroll` list row (bank fields included) + `joinDate`, branch-scoped. **Auth: `@require_hr`.**
  - **POST `/api/payroll/<id>/hold`** `{hold: true|false}` — Hold / Unhold a staff monthly row (branch-scoped; 404 for a production row). 400 for a non-boolean or for holding a parked new joiner; **409** once the month is finalized. Answers the list row. Audit-logged.
  - **POST `/api/payroll/<id>/add-to-payroll`** — A parked new joiner joins the month's payroll (`added_to_payroll_at` set, kept on regeneration). **409** when locked. Audit-logged.
  - **POST `/api/payroll/month-finalize`** `{month, year}` — **Payroll Done**: creates the `PayrollMonthClose` row with its snapshot; **403** unless a whole-company login (`get_branch_scope` is None) with payroll edit rights (super admin, or a role with `payroll: edit`); **409** when already finalized, when the month has no staff payroll, or while a payroll run holds `payroll_progress`'s run slot (taken for the finalize too). Answers the month status (201). Audit-logged.
  - **POST `/api/payroll/month-paid`** `{month, year}` — **Mark as Paid**: same 403 rule; **409** before Payroll Done or when already paid. Sets `paid_at/by` and, on every main-payroll row (active, not held / parked / released) not paid yet, `payment_status='paid'` + `payment_paid_at/by`; then (after commit, on a background thread) one `Notification` per employee: `type='salary_slip'`, `source='salary_paid'`, title *Salary Paid*, message *Your salary for <Month Year> has been paid.* (never the amount), `dedupe_key='salary_paid:<employee>:<YYYY-MM>'` so a retry never notifies twice; the push follows the Mobile Messages switch `salary_paid` (`mobile_messages.EXTRA_TYPES`), and its View opens that month's slip (`notification_targets`). Audit-logged.
  - **POST `/api/payroll/<id>/release-and-pay`** — The ONE write allowed after the lock: a held or parked row leaves that list (`released_from` = `hold` | `new_joiner`) and gets `payment_status='paid'` with its own date and its own notification. Same 403 rule; **409** before Payroll Done, for a row neither held nor parked, or a second time. Answers the list row (the page builds a one-person bank file from it). Audit-logged.
  - **The lock** (a `PayrollMonthClose` row exists): `POST /api/payroll/generate` answers 409 (checked while holding the run slot); `_generate_staff_payroll` raises `MonthLocked` (the skip check's rolled-back dry run passes `allow_locked=True`); `PATCH /api/payroll/<id>` on a staff monthly row answers 409 (bonus, deductions, notes, Mark as Cleared); hold / unhold / add-to-payroll answer 409; `manage.py fix_payroll_dropped_ot` skips locked staff months. For a locked month `GET /api/payroll/skip-check` lists the active staff with NO payroll row in it (the engine's reason, else "No payroll was generated ... before it was finalized") and answers `locked: true`. Production payroll is never locked by it.
  - **Employee side**: `mobile_pay._payroll_block` (`/api/my/salary-insights`, `/api/my/salary-slips/<id>/breakdown`; mobile app and Employee Web App, keys unchanged) answers `status: paid` / `statusLabel: Paid` for a staff row only when `payment_status='paid'` (Cleared alone = `pending` / *Not paid yet*); production rows keep the old rule (`status`). Same rule for `GET /api/salary-records` with an employee token and `/api/dashboard/employee-summary` `recentSalaries[].status`. HR callers still see the stored `status` (Cleared).
  - Every `_payroll_json` row (the `/api/payroll` list, generate, PATCH) carries `onHold, holdChangedAt, holdChangedBy, newJoinerParked, addedToPayrollAt, addedToPayrollBy, paymentStatus, paymentPaidAt, paymentPaidBy, releasedFrom`. `GET /api/payroll` without `employeeId` lists the MAIN payroll only (held / parked / released rows are under month-skipped); with `employeeId` every row.
- **PATCH `/api/payroll/\<int:pk\>`** — Updates a `Payroll` row's status/bonus/deductions/notes and recomputes `final_salary = gross_salary + bonus - deductions`. **Auth: `@require_hr`.**
- **Staff payslip breakdown, Permission Deduction Slabs (additive, October 2026):** `breakdown_details.deductions` gains `permissionPenalty` (rupees; 0 while the switch is off) and `permissionSummary {enabled, approved, cap, excess, absorbedByLate, priced, freeAllowance, freeUsed, billable, shifts, penalty}`; `excess` is always `max(0, approved - cap)`, with the switch ON `excess == absorbedByLate + priced`. `lateSummary` keeps its keys (with the switch ON its pool counts exclude the excess permissions that are priced on their own: `excessPermissionCount` stays the plain excess count). `permissionPenalty` is part of `deductions.total`, `SalarySlip.other_deductions` and `total_deductions`, like `lateShiftPenalty`. Slips stored earlier have neither key and are never rewritten. The payroll details endpoint answers it as a `permission_penalty` deduction line (`ruleKey` `permission_slabs`), the issues endpoint as the `excess_permission` issue (with the amount and the Settings link `/hr/settings?tab=late_detection#permission-deduction-slabs`), and the rules as the items `permission_pricing`, `permission_free_allowance` and `permission_slabs`.
- **GET `/api/payroll/\<int:pk\>/breakdown`** — Returns the full day-by-day traceability JSON (`breakdown_details`) stored on the matching `SalarySlip` for one payroll record, plus employee/summary info. **Auth: `@require_hr`.**

## Production Payroll

**Weekly source of truth (2026-12-04, migration 0215, `api/production_consolidation.py`; contract
`frontend/src/lib/api-client/custom-hooks/production-consolidation.ts`; backend.md §4.38).** Payroll is generated ONLY with
`cycle=weekly`, every week, for EVERY active production worker (any category, or none); each row keeps `pay_cycle: "weekly"`
and is stamped `payCategory` (`Payroll.pay_category`: weekly / biweekly / monthly / unassigned; re-stamped when a draft is
generated again; fixed once the week is finalized). `generate`, `skip-check` and `period-status` with `cycle=biweekly|monthly`
answer **409 `{error, code: "consolidated", cycle}`** (period-status still answers an OLD per-cycle period of history). The
Confirm step is retired: **POST `period-confirm` / `period-unconfirm` answer 410 `{code: "confirm_retired"}`**, and the
period status / lists no longer send `confirmed`, `confirmedAt/By`, `confirmSnapshot`, `confirmBlockers`, `can.confirm`,
`can.unconfirm` (state is `not_generated | generated | finalized | paid`). The Weekly page: `period-finalize` locks the week
for every category and is refused (409) while This Period holds an unassigned worker; `period-paid` pays only the rows
stamped Weekly; `period-unlock` goes back to Generated and is refused while a finalized BiWeekly / Monthly window holds the
week; `period-workflow?cycle=weekly` adds `categories {weekly|biweekly|monthly|unassigned: {label, generated, inPayroll,
net, paid, paidOn}}`, `stampChanges [{employeeId, employeeCode, name, payrollId, stamped, current, ...}]`,
`unassignedBlocked`, plus `history` and `consolidatedClose` (every cycle). `GET /api/payroll/production` takes
`category=weekly|biweekly|monthly|unassigned` (with `cycle=weekly`) and every row carries `payCategory`; the period-status
employees add `category`, `categoryLabel`, `stampedCategory` and `counts.categories`. `GET /api/payroll/production/
salary-statement?cycle=weekly` lists the Weekly-stamped workers unless `category=all|biweekly|monthly|unassigned`; for a
BiWeekly / Monthly window it answers the consolidated statement. Batches: the bank check / bank file pay ONE line per worker
(the sum of their nets in the batch; `included[]` / `leftOut[]` add `payrollIds`, `weeks`); `batch?id=` adds `workers[]` and
each row its `periodStart`, `periodEnd`, `payCategory`. `PUT /api/payroll-settings` `prodCycles.biweekly|monthly.firstWeek`
(YYYY-MM-DD; null = derived): must be the first day of a weekly period and after the category's last finalized window (400),
a branch login gets 403 `company_wide_rule`, one audit line; GET answers `firstWeek`, `firstWeekSaved`, `firstWeekProblem`,
`windowWeeks` for biweekly / monthly. `GET /api/payroll/production/cycles` adds `generates`, `consolidated`, `roster`
(weekly) and the first-week keys; `pending` = the category's weekly rows in the payroll not paid yet. `POST
.../schedule/reset` with biweekly / monthly answers 409 `code: consolidated`. The automatic run works out weeks only.
`GET /api/salary-slips?payCycle=` lists the slips stamped with that category (breakdown `payCategory`).

**BiWeekly / Monthly consolidated windows** (2 / 4 consecutive weekly periods from the category's first week; every route
takes `cycle=biweekly|monthly` and the window as `periodStart` + `periodEnd` (`windowStart` / `windowEnd` accepted); a GET
without dates answers the window due next):

- **GET `/api/payroll/production/consolidated/windows?cycle[&back=6][&from=&to=][&around=]`** — `{cycle, label,
  windowWeeks, next, windows: [{periodStart, periodEnd, label, days, weeks: [{periodStart, periodEnd, label, state, stateLabel,
  finalized, weeklyPaid, rows, ended}], weeksFinalized, state: open|ready|finalized|paid, stateLabel, ended, isNext, rows,
  paid}]}` newest first. **Auth: `@require_hr`**, `production_payroll`.
- **GET `.../consolidated/window?cycle&periodStart&periodEnd`** — the window's status: weeks, `missingWeeks`, state, `locked`,
  `isWindow`, finalized / paid stamps, `snapshot`, `counts {workers, inPayroll, held, newJoiners, missedPayroll, paid, notPaid,
  withMissingWeeks, rows}`, `totals {weeks, days, shifts, gross, bonus, pf, esi, tds, advance, late, lateDays, others,
  deductions, net, payableNet, paidNet, heldNet}`, `finalizeBlockers`, `unlockBlocked`, `batches`, `can {finalize, unlock,
  markPaid, hold, unhold, batches, exports, generate: false}` (caller's branch scope for the figures).
- **GET `.../consolidated/rows?cycle&periodStart&periodEnd`** — `{weeks, counts, totals, workers: [{employeeId, code, name,
  department, designation, unit, status, category, salaryPerShift, bankIssue, weeks: [{periodStart, periodEnd, label,
  weekState, weekFinalized, status (in_payroll|paid|held|new_joiner|missed_payroll|released|inactive|other_category|missing|
  not_in_week|covered|before_join), statusLabel, payrollId?, days?, shifts?, gross?, bonus?, eSalary?, pf?, esi?, tds?,
  advance?, late?, lateDays?, others?, deductions?, net?, rate?, paymentStatus?, onHold?, newJoinerParked?, partial?,
  otherCategory?}], totals, payableNet, paidNet, heldNet, waitingNet, held, heldByStanding, missingWeeks, paymentStatus
  (paid|partly_paid|not_paid), inPayroll, statuses}]}`.
- **GET `.../consolidated/schedule?cycle[&firstWeek=]`** — `{cycle, label, windowWeeks, firstWeek, firstWeekSaved, frontier
  (last finalized window's end), weekStart, problem, windows (around today, the window-list shape), proposed: {firstWeek,
  problem, windows} | null}`; nothing saved. 400 for `cycle=weekly`.
- **POST `.../consolidated/finalize`** `{cycle, periodStart, periodEnd}` — 201 with the status; 409 `{error, missingWeeks}`
  until every week is finalized on the Weekly page, or with nobody in the payroll; held workers' rows flagged on hold.
  Whole-company login (403), `production_payroll.finalize`, takes the payroll run slot, audited.
- **POST `.../consolidated/unlock`** `{cycle, periodStart, periodEnd, reason (3+)}` — a finalized, unpaid window back to open;
  409 once paid. Same rights.
- **POST `.../consolidated/paid`** `{cycle, periodStart, periodEnd, paidOn}` — 400 for a paid date in the future / before the
  window's end; 409 not finalized / already paid; else the status + `rowsPaid` + `batch`: ONE `ProductionPaymentBatch` (cycle
  = category, the window's dates) of every weekly row paid (OneToOne: never two batches). Whole-company,
  `production_payroll.mark_paid`, audited.
- **POST `.../consolidated/hold`** `{cycle, periodStart, periodEnd, employeeIds, hold, reason?}` — Hold (until Unhold) /
  Unhold from the window on while it is not finalized (409 once finalized): `{employees, rowsChanged, keptFrozen, refused}`.
  `production_payroll.hold`.
- **GET `.../consolidated/statement?cycle&periodStart&periodEnd`** — the SalaryStatement shape with one row per worker (the
  weeks added up; `rows[].weeks[]` each week's own values), `counts.weeklyRows`, `consolidated {cycle, weeks}`. **GET
  `.../consolidated/download/statement?...&fmt=pdf|xlsx`** — the file (Excel adds a "Weekly details" sheet); logged.
  `production_payroll.salary` (as the period statement).
- A window's batches: `GET /api/payroll/production/batches?cycle=biweekly&periodStart&periodEnd` and the `batch*` routes by id.

**Before 2026-12-04 (history):** one page per **pay cycle** — Weekly (7 days), BiWeekly (14 days) and Monthly (**four weeks**, 28 days). Every production employee is assigned to one cycle (`Employee.production_pay_cycle`, see *Production Employees* under Employees); every endpoint below works on one cycle and only ever touches the active production employees assigned to it. Periods come from `PayrollSettings.prod_cycles` (one rule per cycle: a start weekday and a first-period-start date); a caller never sends a month, year or week number. Constants and settings rules: `api/production_cycles.py`; period maths: `api/production_period.py` (`resolve_cycle_period`, `next_cycle_period`, `recent_cycle_periods`). Every endpoint is under the `production_payroll` permission module and branch-scoped (a branch login sees, pays and counts only its own branch, including the "next period" pointer).

- **GET `/api/payroll/production/cycles`** — One card per cycle: active employees assigned, whether its period is set up (`configured` / `configError`), its week start and first period start, the next period to generate (`next`) and what is still unpaid (`pending: {records, employees, amount}`); plus `totalProduction` and how many active production employees are `unassigned`. **Auth: `@require_hr`.**
- **GET `/api/payroll/production/next-period?cycle=`** — The period that would be generated next on a cycle (the one right after the latest period generated *for that cycle*, or on a first run the most recent period that has already ended) and whether it has ended. 400 when `cycle` is missing, or when BiWeekly / Monthly have no first period start yet. **Auth: `@require_hr`.**
- **GET `/api/payroll/production/periods?cycle=&back=8&around=YYYY-MM-DD`** — The periods worth choosing from, newest first (the next due one, the ones up to today, `back` earlier ones), each with how many payslips of the cycle exist (`generated`, `paid`) and `isNext`; `around` adds the period holding any date (how an older period is opened). **Auth: `@require_hr`.**
- **GET `/api/payroll/production/period-status?cycle=&periodStart=&periodEnd=`** — The cycle's roster for one period (default: next due): every assigned employee with the payslip they already have, or `blockedReason` (no Salary Per Shift, or "Already paid: every day of <period> is already in <the payroll that paid it>"), and `coverage` (2026-11-06: `{periodStart, periodEnd, periodDays, payDays, catchUpDays, paidDays, payRanges, alreadyPaid [{from, to, payrollId, cycle, kind, label, status, periodStart, periodEnd}], catchUp [{from, to, days, fromCycle, fromKind, fromLabel, afterPayrollId}], legacyGap, partial, refused, note}`, which days the payslip pays or would pay; `partial: false` = the whole period), plus `counts` (`generated`, `paid`, `ready`, `blocked`). An explicit period must be exactly one of the cycle's periods (400 otherwise, naming the period that holds the start date). **Auth: `@require_hr`.**
- **GET `/api/payroll/production/skip-check?cycle=&periodStart=&periodEnd=&employeeIds=&regenerate=`** — Dry-run (savepoint-and-rollback) of what Generate would skip and why; employees who already have payroll are counted as `alreadyGenerated`, not as problems; `partial` lists who would be paid for part of the period only or get catch-up days, each with `coverage`. **Auth: `@require_hr`.**
- **POST `/api/payroll/production/generate`** — Body `{cycle, periodStart?, periodEnd?, employeeIds?, regenerate?}`. Runs `_generate_production_payroll(..., pay_cycle=cycle)` for the cycle's roster, or only `employeeIds` of it (an id outside the roster is refused with the reason, e.g. "Not assigned to the Weekly cycle (assigned to BiWeekly)"). Rejects a period that has not ended; **never overwrites**: an employee who already has payroll for the period is left alone (`alreadyGenerated`, pending or Cleared), and only `regenerate: true` recomputes it; since 2026-11-06 a Cleared (`paid`) row is recomputed too and keeps `status='paid'` (like Staff Payroll). **No day is paid twice** (`api/production_coverage.py`, 2026-11-06): covered days = the union of the days every other payroll row of the employee pays (`paid_ranges` or the whole period; a staff monthly row = its calendar month); the row pays only the period's uncovered days, plus catch-up days `L+1 .. periodStart-1` when the latest covered day before the period (`L`) belongs to a row stamped with another cycle (or a staff month); a period with nothing left is skipped with the reason "Already paid: ...". The engine takes the plan as `pay_ranges`; records, late detection and totals cover exactly those days, the breakdown adds `periodDays`, `payRanges`, `alreadyPaid`, `catchUp` and `summary.periodDays` (`summary.totalDays`, `Payroll.total_working_days` and `SalarySlip.working_days` = days paid; `dateFrom` / `dateTo` = first / last day paid), PF / ESI use the monthly-equivalent factor 28 / days paid when that differs from the cycle's days (`monthlyEquivalentFactor` then stored as e.g. 1.3333), and `paid_ranges` is stored when it is not the plain period. An ordinary full-period run is unchanged. `partialDetails` in the answer lists who was paid for part of the period or got catch-up days. Stamps the cycle on the `Payroll` row and the `SalarySlip`; tracks progress and logs an audit entry. **Auth: `@require_hr`.**
- **GET `/api/payroll/production?cycle=&employeeId=&status=&periodStart=&periodEnd=&limit=`** — Lists period-based (`salary_mode="shift"`, `period_start` not null) `Payroll` rows, branch-scoped, enriched with bank/department info for export. With `cycle`: the rows generated on that cycle plus older rows (no cycle stamped) whose employee is assigned to it now; without it, every period-based row as before. **Auth: `@require_hr`.**

**Pay-cycle schedule (2026-12-03, `production_schedule.py`; no migration).** Each cycle's period rule has a dated history
(`PayrollSettings.prod_cycles[cycle].history`, see PayrollSettings below): a week start / first period start saved after a
period was finalized or paid applies from the day after the last final day (the cycle's *frontier*), with one longer
changeover period first; finalized and paid periods never move. `next-period`, `periods`, `generate` and the automatic run
all use it. Endpoints (all under `/api/payroll/production`, so `production_payroll` view for GET / edit for POST):

- **GET `/api/payroll/production/schedule?cycle=`** — `{cycle, label, frontier, history: [{effectiveFrom, weekStart,
  firstStart, days, text}], historyText, configError, aligned, current, next, then: [3], generatedPeriods: [{periodStart,
  periodEnd, label, days, people, inactive, net, onSchedule}], reset: {frontier, effectiveFrom, after, drafts, people, net,
  problem}, wholeCompany, can: {reset, remove}, why: {reset, remove}}`. `aligned` false: the next period starts before the
  day after the frontier (a rule changed before 2026-12-03) — Reset fixes it.
- **GET `/api/payroll/production/schedule/preview?cycle=&weekStart=&anchorDate=`** — the server's answer for values not
  saved yet (nothing written): `{frontier, problem, current, proposed: {current, next, then, history, historyText, aligned,
  weekStart, anchorDate, firstPeriod, effectiveFrom}, change: {old, new, effectiveFrom, firstPeriod, gridChanged, realigned,
  anchorMoved}, draftsReplaced: [...], gapDays: [{from, to}]}`. `problem` = why the save would be refused (e.g. a first period
  start inside a finalized period).
- **POST `/api/payroll/production/schedule/reset`** `{cycle, confirm: true, reason?}` — realign after the last finalized
  period: the cycle's current rule from frontier + 1 (history), its DRAFT payroll after the frontier deleted (inactive
  workers' too; never final / Missed Payroll rows; advance repayments released; Excess entries moved). Needs edit on
  `settings.production_payroll.<cycle>` and `production_payroll.generate`, and a whole-company login (403 otherwise); 409
  while a payroll run works. Answers `{frontier, effectiveFrom, after, removed, removedRows, people, net, excessMoved}`.
- **GET `/api/payroll/production/schedule/remove-preview?cycle=&periodStart=&periodEnd=`** — what "Remove generated payroll"
  of one period deletes: `{rows: [{payrollId, employeeCode, name, employeeStatus, net, cleared, parked}], people, inactive,
  net, kept: [... + why], excess: [...], refusal, can, why}`.
- **POST `/api/payroll/production/schedule/remove`** `{cycle, periodStart, periodEnd, reason (3+ chars), confirm: true}` —
  deletes the period's DRAFT payrolls; 409 for a finalized / paid / confirmed period or nothing to remove; paid and Missed
  Payroll rows are kept. Needs `production_payroll.generate` edit and a whole-company login.
- Changes to existing endpoints: `generate` takes `allowGap` (a pick after the next due period that leaves days after the
  frontier unpaid is a 409 `{code: "gap", gapDays, generateFirst}` without it), replaces this cycle's own drafts of an earlier
  period rule after the frontier without `replaceDrafts`, and answers `gapDays` and per-worker `replacedDetails[].excessMoved`; `periods` walks the
  real periods (each with its own `days`) and lists periods generated / finalized under an earlier rule with
  `offSchedule: true`; `period-status` and `skip-check` accept such a known period; `next-period` / `cycles` follow the
  frontier and never move for a Missed Payroll row. `PUT /api/payroll-settings` with `prodCycles`: a branch login sending
  `weekStart` / `anchorDate` gets 403 `company_wide_rule`; a typed first period start inside a finalized period is a 400;
  the answer's `prodCycles[cycle]` adds `history` and `historyText`.
- **Automatic generation** (`/api/payroll/auto-generation`): GET adds `productionEnabled` and `production: [{cycle, label,
  configured, reason, more, periods: [{periodStart, periodEnd, label, willGenerate, reason}]}]` (what the next run does per
  cycle); PUT accepts `productionEnabled` (bool); a run's JSON adds `production: [{cycle, cycleLabel, periodStart,
  periodEnd, label, action, generated, skipped, replaced, reason, skippedDetails}]` (`months` stays staff only).

**Production PF/ESI and pay cycles.** The production PF / ESI rules are written for monthly pay, so one period's gross is first scaled to a production month (four weeks): Weekly ×4, BiWeekly ×2, Monthly ×1 (`MONTHLY_EQUIVALENT_FACTOR`; BiWeekly keeps the ×2 the engine always used) before the worker's amount on the rule's basis is tested against its range. PF and ESI are then the matched rule's percentage of the first 50% of the period's earned pay, and only for Co Emp workers; TDS (a TDS worker's percentage of the period's gross) replaces them for a worker on the TDS list. The free late days and the late deduction slabs of a payslip are those of its cycle when the cycle has its own (`prod_cycles[cycle].lateFreeAllowance / lateSlabs`), otherwise the shared production values.

## Payroll Insights (read-only)

The redesigned Staff Payroll and Production Payroll pages explain what payroll **already stored**: the `Payroll` row, its `SalarySlip.breakdown_details` (the engine's own day-by-day record), the employee profile and the live settings. Nothing here recomputes a payroll, calls an engine function that persists, or writes anything: every endpoint is a `GET`, and a missing `PayrollSettings` row is read as the model defaults and never created. Staff endpoints live under `/api/payroll` (permission module `payroll`), production endpoints under `/api/payroll/production` (`production_payroll`); the module comes from the URL (longest prefix wins), so a role that only has one of them reaches only that kind, and a staff payroll id sent to a production endpoint (or the reverse) is a **404**. A branch-scoped login only ever gets its own branch. Code: `api/payroll_insights.py` (formatting, issue detection, money lines, Settings deep links, bulk loaders), `api/payroll_insights_rules.py` (the rules), `api/payroll_insights_views.py` (details, issues, rules) and `api/payroll_statement_views.py` (Salary Statement). The JSON shapes are the TypeScript types in `frontend/src/lib/api-client/custom-hooks/payroll-insights.ts` (camelCase); `api/tests_payroll_insights.py` checks every response against that file, every Settings link against the Settings page's own setting ids, that nothing is written and that the number of queries does not grow with the number of employees.

Scope of the list endpoints: staff `month`, `year`; production `cycle` (`weekly` | `biweekly` | `monthly`), `periodStart`, `periodEnd` (read by their exact dates: a period generated under earlier Settings is still a period that exists); optional `departmentId`, `employeeId`, `branchId` and `status` (`paid` | `pending`). A missing or malformed parameter is a 400; a month or period with no payroll is an empty answer.

- **GET `/api/payroll/<int:pk>/details`** (staff) and **GET `/api/payroll/production/<int:pk>/details`** (production; older session-based rows answer as `kind: "legacy_session"` with no day detail) — Everything on one payroll in the shape a details page draws: `employee` (bank account reduced to its last four digits; never the photo, password hash, ID proof or address), `period`, `money` (`gross`, `deductions`, `bonus`, `otAmount`, `net`, `monthlySalary`, `dailyRate`), `summary` (the breakdown's own counts), ordered `earnings` / `deductions` lines (`{key, label, note, amount, kind: earning | deduction | info | subtotal, ruleKey}`, the `note` saying how each was worked out), `rules` (the rules the payroll was generated under: each item has the value in force now, `applied` -what the payroll was generated with, read from the breakdown- and `changed` when they differ, e.g. a late slab table or a PF rule edited since, or the employee moved between Co Emp and TDS; a payroll stored before the PF & ESI redesign records no PF / ESI rule and is never reported as changed), `issues` + `issueCounts`, the normalised `days` (with the issue codes each day raised as `flags`, and `marks`: the attendance categories of the day, any of `late`, `permission`, `excess_permission`, `on_duty`, `on_duty_punch`, `missed_punch` in that order, read live from the day records, the approved permission / Missing Punch / On-Duty requests and the `on_duty:approved` / `missing_punch:approved` punches; `[]` when none applies; added 2026-10-29, additive), `advances`, `notes` (what HR typed when adjusting), `history` (the employee's last six other payrolls of the same kind, newest first), `neighbours` (Previous / Next in the same month or period, by employee name) and `context`. `slipId` / `slipNumber` identify the payroll's salary slip for the existing PDF / email / WhatsApp actions (null when none is stored). A payroll with no slip answers with empty days, the profile issues it can still raise and a note saying so. **Auth: `@require_hr`.** `neighbours` (`previousId`, `nextId`, `position`, `total`) follow the Payroll page's order: department by department (by name, "No department" last, same-named departments kept apart), employees of a department by name; `employee.phone` is the profile's phone number or null. **Calendar extras (`payroll_calendar.py`)**: each listed day also carries `isLate`, `isEarlyOut`, `isSunday`, `holidayName`, `casualLeave` (an approved Casual Leave day, which payroll stores as Present), `compensationType` (`compensation` / `sunday_compensation` / `ot_compensation`) and `onDuty` (`{state, label, destination}`: `verified` only when HR approved the request AND an On-Duty punch was approved; otherwise `punches_pending`, `no_punches`, `pending` or `rejected`, which never count as worked); `offDays` lists the days the payroll does not list (Sundays, named holidays, a Saturday off) with the real `attendance` when somebody worked one; `salary` is the whole monthly salary split into the eight components (full and earned columns that each add up to their totals; staff only). **`?live=1`** (the Sync button of the attendance card) re-reads every listed day from the attendance engine as it stands now and answers `calendarSync {live, syncedAt, changedDays}`; no payroll or slip is written and the money figures stay as generated. **`coverage`** (production, 2026-11-06; null for staff): `{periodDays, paidDays, paidRanges, payRanges, alreadyPaid, catchUp, partial}` read from the row's `paid_ranges` and breakdown — after a pay-cycle change the days of the period another payroll already paid (their `offDays` are named "Already paid on <cycle>") and any catch-up days (the calendar then starts at the first of them); `partial: false` for every ordinary row. The production list (`GET /api/payroll/production`) and every `_payroll_json` row carry `paidRanges` (null = the whole period).
- **GET `/api/payroll/issues`** and **GET `/api/payroll/production/issues`** — Every issue payroll detected in the scope, built from the stored breakdowns. Staff: absent, unpaid leave, late arrival, early leaving, half day, quarter-day cut and missing punch (each on its day), no shift, late deduction, excess permission, advance recovery, overtime pay, manual adjustment (HR changed bonus / deductions after generation) and profile issues (bank details, PF / ESI number: only when PF / ESI was deducted). Production: absent, late, missing punch, half day, no attendance, late deduction, advance, adjustment and profile issues. Each issue has a stable `id`, `severity` (critical | warning | info), `category`, a specific `detail` with the real numbers, the `date` it was detected on (null for a whole-period issue), `detectedAt` (when payroll last computed it), the `impact` (days / shifts / rupees), the `rule` that fired it with its Settings deep link (`/hr/settings?tab=<tab>#<setting-id>`) and raw `facts`; sorted by date, then severity, then employee name (period issues last). `summary` counts by severity, by code and by department. **Auth: `@require_hr`.**
- **GET `/api/payroll/rules`** and **GET `/api/payroll/production/rules`** — `settings`: the Settings page rules this kind of payroll runs on, grouped (staff: Attendance & late detection, Half day & permissions, Statutory (PF / ESI), Pay basis, Overtime / Compensation switch; production: Pay cycle, Attendance mode & late detection, Statutory (PF / ESI), Pay basis), each item with its Settings link (PF / ESI items link to Settings → PF & ESI; the Statutory group lists which rule set applies, the PF and ESI rule lists in words and a TDS note); `employees`: one row per payroll in the scope with short coloured `chips`, the rules in force for that employee now (`groups`: assigned shift and Saturday off, salary basis, the Co Emp / TDS category with the PF and ESI rule that fits the employee (or why none does) and the TDS percentage, production cycle, rate and production shift) and `flags` (`no_shift`, `no_rate`, `no_cycle`, `no_bank`). The chips are `pf`, `esi` (`PF 12%`, `No PF`) and, for a TDS employee, `tds` (`TDS (10%)`); production has a single `statutory` chip. PF / ESI follow the employee's own branch rules, as payroll does. **Auth: `@require_hr`.**
- **GET `/api/payroll/salary-statement`** and **GET `/api/payroll/production/salary-statement`** — The data of the printed Salary Statement: `company`, `title`, `period` (with dd-mm-yyyy `fromLabel` / `toLabel`), `columns` (key, label, alignment, format, relative `weight`, whether it adds up, group), department `groups` (rows in employee-code order, a `subtotal` each), the grand `total`, `counts` and `notes` explaining how each column is worked out. Staff columns: SNO, ID NO, Name, Designation, Basic salary (the first salary-split portion), Total (the monthly salary), Present, CL (approved Casual Leave), LOP, HD (half-shift days), Total Days, PTRL (the Petrol allowance), Others Allow, E salary (earned pay + overtime + HR bonus), T.Advance (the advance balance before this month's recovery), Advance, ESI, PF, TDS (the TDS deducted from an employee on the TDS list, 0 for everybody else), Others (late deduction + HR deductions, never the TDS), Lop& PSAmt (the pay lost to LOP, for information), Total Deduction, NET (the saved payroll figure) and Remarks (`LEFT`, `JOINED dd-mm`); Basic + PTRL + Others Allow = Total. Production columns: SNO, ID NO, Name, Designation, Rate / shift, Days paid (`days`, 2026-11-06: the slip breakdown's `summary.totalDays` = the days this payslip pays, else `Payroll.total_working_days`; when `summary.periodDays` differs, Remarks adds `PART PERIOD d OF p DAYS` (fewer) or `d DAYS INCL. CATCH-UP` (more)), Days worked, Absent, Late, Shifts, E salary, Advance, ESI / EF, PF, TDS, Others, Total Deduction, NET, Remarks. A statement of hundreds of employees is a fixed number of queries. **Auth: `@require_hr`.**

## Salary Slips (salary_slip_views.py)

- **GET /api/salary-slips** — `@require_hr`. Lists `SalarySlip` rows (branch-scoped) filterable by employeeId/month/year/weekNumber/employmentType/payCycle (`payCycle` = one production pay cycle: the slips generated on it plus older slips whose employee is assigned to it now; correctly distinguishes period-based production slips from staff slips via `employment_type`, not just `week_number`), each enriched with company-branding settings for slip rendering. Every slip row (and `GET /api/salary-slips/<pk>`, `GET /api/my/salary-slips`) carries `pfDeduction`, `esiDeduction`, `tdsDeduction` and `tdsPercent` (null unless the employee was on the TDS list when it was generated); `totalDeductions` includes the TDS. The slip PDF (single and bulk) prints a `TDS (10%)` line only for such a slip, never an empty one.
- **GET /api/salary-slips/bulk-pdf** — `@require_hr`. Combines every salary slip matching the current filters into one PDF (2 slips/page) for printing, tracked via a progress counter.
- **POST /api/salary-slips/bulk-email** — `@require_hr`. Emails every matching slip (as a PDF attachment) to its employee's address using stored SMTP settings; requires SMTP to be configured; tracks per-employee success/failure.
- **GET /api/salary-slips/bulk-progress** — `@require_hr`. Polls the snapshot of an in-progress bulk PDF/email job.
- **POST /api/salary-slips/bulk-whatsapp** — `@require_hr`. Body: the list filters (`month`, `year`, `employmentType?`, `weekNumber?`, `payCycle?`). Since 2026-11-06 it **queues** one WhatsApp document per matching slip (one batch id in each row's `payload.batch`, priority 6, the PDF built by the dispatcher when the row's turn comes) and answers at once: `{ok, batchId, total, queued, sent, failed, failures[{employeeName, employeeCode, error}], message}` (`sent` / `failed` = already through at answer time: 0 / the rows refused up front on a server; `message` = how the batch goes out and how many can go today; whatever is not sent by the end of the day expires). 404 no slips, 400 not configured or the WhatsApp master switch off.
- **GET /api/salary-slips/bulk-whatsapp-progress[?batchId=]** — `@require_hr`. The progress of a batch (default: the newest salary-slip batch), read from its rows: `{stage: idle|running|completed, documentType, total, completed, succeeded, failed, queued, expired, skipped, currentEmployee, failures[], startedAt, finishedAt, batchId}` (`failed` counts failed + expired + skipped; `stage` is `running` while any row is queued or sending).
- **GET /api/salary-slips/\<pk\>** — `@require_auth`. Returns one slip's full detail plus company settings; an employee token may only view their own slip (403 otherwise), and HR is branch-scoped to the slip's employee.
- **POST /api/salary-slips/\<pk\>/email** — `@require_hr`. Emails one slip's PDF to the employee (or an explicit `toEmail` override); 400 if SMTP isn't configured.
- **POST /api/salary-slips/\<pk\>/whatsapp** — `@require_hr`. Sends one slip's PDF via WhatsApp to the employee.
- **GET /api/my/salary-slips** — `@require_auth`. The logged-in employee's own salary slip history.

## Compensation — CTC Breakdown (compensation_views.py, ctc.py)

- **GET /api/compensation** — `@require_hr`, branch-scoped. One row per active employee (filters `status`, `departmentId`, `branchId`, `employmentType`, `search`), returned as `{results, count}`. Each row carries the employee's **salary split** — `basic`, `da`, `retainingAllowance` (first portion) and `otherAllowance`, `petrolAllowance`, `hra`, `specialAllowance`, `ca` (second portion), plus `firstPortion`, `secondPortion` and `splitRecorded` — followed by `employerPf`, `employerEsi`, `grossMonthly`, `annualCtc`. `splitRecorded` is `false` when no valid split is saved for the employee (created before the split existed, or the salary has since moved away from the stored split), in which case the automatic 50% + 50% split of the salary is shown; nothing is written. The eight components and both portions are `null` for an employee with no monthly salary. Employer PF = PF rate × the first portion; employer ESI = ESI rate × salary while the salary is within the ESI ceiling; annual CTC = (salary + PF + ESI) × 12. The calculation lives in `ctc.py` (`ctc_figures`) and is shared with the Report Center's `employer-cost-ctc` statement. Display only: payroll generation never reads it. (The former `hra` / `allowances` fields and the Basic % / HRA % settings no longer drive it; `basicPercent` / `hraPercent` are still stored but unused.) Reads always work; the OT / Compensation-Day / credit writes below are refused with 403 while `compensation_feature_enabled` is off.

## Compensation — OT Detection, Compensation Leave, History & Reports, Settings (compensation_*.py, overtime.py, holiday_work_views.py, employee_compensation_views.py)

Staff only (production is never affected). Everything is gated, in this order, by the **master switch** (`PayrollSettings.compensation_feature_enabled`), the feature's **own switch** (`CompensationConfig`) and the feature's **effective-from date** (so a month already paid is never judged again), then `employment_type == "staff"`. Master OFF: every GET still works, every change is refused with 403 `{"error": "The OT / Compensation features are switched off ..."}`. The master switch and the old OT fields it mirrors (`compensationFeatureEnabled`, `otDetectionEnabled`, `otThresholdMinutes`, `otCompensationType`) are ONE company-wide value: a branch login's private overlay never overrides them, and `PUT /api/payroll-settings` from a branch login answers 403 `company_wide_rule`. Errors are `{"error": "<one plain sentence>"}` (+ `code` where named). Dates `YYYY-MM-DD`, times `HH:MM`, shifts `0.25 | 0.5 | 0.75 | 1`. HR endpoints are branch-scoped and use permission module `compensation` (the Settings tab uses `settings.compensation`).

**Settings (`compensation_settings_views.py`)**
- **GET `/api/compensation/settings`** (module `settings.compensation`) and **GET `/api/compensation/config`** (module `compensation`, same body, read-only) — `{masterEnabled, allowance{enabled, effectiveFrom, help}, shift{enabled, minExtraMinutes (default 150), relaxationEnabled, payEnabled, quarterRule, quarterRuleHelp}, windows{enabled}, holidayWork{enabled}, birthday{enabled, effectiveFrom, help}, claims{from, fromText, help}, allowanceRules[{id, label, enabled, minExtraMinutes, allowanceMinutes, sortOrder}], shiftRules[{id, label, enabled, untilMinutes, shifts, sortOrder}], updatedBy, updatedAt}`. `untilMinutes` = minutes after the OT day's midnight (1260 = 21:00, 1560 = 02:00 next day), `null` = no limit. Added 2026-11-19: `claims.from` (`YYYY-MM-DD`, `CompensationConfig.claims_from`, READ-ONLY: a PUT ignores `claims`; `fromText` "19 Nov 2026"), `shift.quarterRule` (bool, default true: the Type 2 credit in quarters of the employee's working shift from `claims.from` on; false = the ladder) and the `help` / `quarterRuleHelp` sentences the screens print. An older client that never sends `quarterRule` leaves it alone.
- **PUT `/api/compensation/settings`** — same body without `masterEnabled / updatedBy / updatedAt`; every group optional; the two rule arrays REPLACE the table (an id updates, no id creates, a missing id deletes; array order = table order). All-or-nothing: any problem is a 400 with one sentence and nothing is saved. Rules: allowance minutes 0..240, `minExtraMinutes >= 1` and unique among enabled rows, `shifts` one of the four, `untilMinutes` strictly increasing among enabled rows and the last enabled row has none, an enabled feature needs at least one enabled rule (Type 2 also needs relaxation and/or payment on). Switching Allowance or Birthday off → on without a date stamps **today** (IST). The tab stays editable while the master switch is off. A branch login can read but gets 403 `company_wide_settings` on PUT. The save is atomic and reads the settings row `FOR UPDATE` (two saves cannot interleave); it is audited (module `compensation_settings`, action `update`, old and new rule tables); the response carries `warnings` (a dated feature or windows switched off, or switched on again with a later start date than before; one sentence when an allowance row asks for more extra work than where Type 2 starts; one sentence when a Type 2 ladder row can only be earned by a punch the system does not attach to the working day (advice read from the active staff shift templates, never blocking the save; since 2026-11-19 only while the ladder decides today, i.e. the quarters rule is off or today is before `claims.from`, and the staff next-morning cut-off does not decide today); one sentence when `shift.quarterRule` changed (new detections and undecided records follow it at the next pass; a record with a claim or a decision keeps what it has)). Saving also mirrors detection on/off and the earliest start into the legacy `PayrollSettings.ot_detection_enabled / ot_threshold_minutes` so the Report Center and MD readers of those columns stay true. Defaults (migration 0119): allowance 1 h / 1 h 30 → 30 min, 2 h / 2 h 30 → 60 min; Type 2 ladder until 9:00 PM 0.25, 12:00 AM 0.50, 2:00 AM next day 0.75, no limit 1.00.

**OT Detection (`compensation_views.py`, `overtime.py`)**
- **GET `/api/compensation/ot?month=&year=&status=&type=&departmentId=&employeeId=`** — the month's OT rows (`results`, `count`, `settings`, `config`). Each row: employee, `date`, `shiftEndTime`, `lastPunchOut`, `lastPunchNextDay`, `otMinutes`, `otType` (`allowance` = Type 1, `shift` = Type 2, `legacy` = before the overhaul), `allowanceMinutes`, `suggestedShifts`, `shifts`, `claimDate`, `status` (`auto | detected | announced ("Assigned") | rejected`), `compensationType` (`relaxation | pay`), `allowanceUsed / usedOn / usedMinutes` (Type 1), `allowanceStatus` (Type 1: `used | not_used | pending`, `pending` while the employee's next working day is today or later; null for other rows), `canAssign` (a detected Type 2 row without a pending / approved claim). Nothing is listed for Sundays, holidays or production. Year outside 2000..2100 is a 400. **Claim keys (2026-11-19, additive):** `claimRules` (the OT date is on/after `claims_from` and the row is not legacy: it follows the claim workflow; before it Type 1 rows are automatic and Type 2 rows HR-assigned, as before), `claimable` (the employee or HR may claim it now: claim rules, master switch and the `holiday_work` workflow on, the type's switch on, an undecided staff record (Type 1 `auto`, Type 2 `detected`) with something to claim, no pending / approved claim, within 45 days, and a Department Head who may approve), `claimProblem` (why an otherwise claimable record cannot be claimed, e.g. no Department Head; else null), `claim` (`{id, kind, status, shifts, minutes, raisedByRole, hodName, open}` of its pending / approved claim, else its latest, else null), `creditShifts` (the quarters-rule credit, null below a quarter or when the rule does not apply), `creditRule` (`quarters` | `ladder`: which rule the Type 2 credit follows; `ladder` = `suggestedShifts` is the credit), `appliesOn` (Type 1: the next working day the allowance applies to), `shiftMinutes` (the working shift length the quarters rule divides by). A Type 1 row under the claim rules has `statusLabel` "Detected", and its `allowanceStatus` is `pending` while its claim waits, `not_used` when unclaimed or rejected, and what attendance shows once approved. `config` adds `claimsFrom` and `quarterRule`. `lastPunchNextDay` is true for a punch on the next morning (for staff from `staff_next_morning_from` on: one before the cut-off that ended an open day). **Detection is not tied to this page:** `overtime_scheduler.py` runs `overtime.run_detection_job` every 15 minutes (re-derives the stored day of staff whose punches arrived after it was last computed, then syncs the month; nothing while the master switch or both OT features are off; not started under the test runner) and `GET /api/employee/compensation` refreshes that employee's own undecided rows. This list only runs detection for a login that may edit Compensation; a view-only login never writes. Detection is an idempotent compare-and-set upsert: a second pass writes nothing, and a row HR decided meanwhile is never overwritten or deleted.
- **POST `/api/compensation/ot/assign`** — `{records:[{employeeId, date, shifts?, claimDate?}], mode:"relaxation"|"pay", shifts?, claimDate?}`. `claimDate` is any date of the same month as the OT date (required for relaxation). Relaxation tops that day's attendance up (never above 1.00, not on a Sunday / holiday / off Saturday) and marks it `relaxation`; payment is picked up by that month's payroll. At most 200 records per call. Answers `{assigned, results, skipped:[{employeeId, date, reason, code?}]}`; 400 when nothing could be assigned; 403 when Type 2 or the chosen mode is switched off. Audited (`assign`). **Pay vs credit (2026-11-19):** a record with a pending / approved claim is skipped with `code: "claim_conflict"` ("One overtime day is either paid or credited, never both"), and when EVERY record was skipped that way the answer is **409** `{error, code: "claim_conflict", assigned: 0, skipped}`; `mode: "relaxation"` is refused for a record on/after `claims_from` (its credit is the employee's claim: HR can only pay it). **Since 2026-12-02 a relaxation is never applied here: it is SENT as a pending claim on `claimDate` (the Department Head, then HR; the day is given only at HR's final approval), answered in the additive `sent` / `sentClaims` / `message`; `assigned` / `results` count what was decided at once (pay). See "Type 2: the Department Head, then HR (2026-12-02)".**
- **POST `/api/compensation/ot/reject`** `{records:[{employeeId, date}]}` → `{rejected}` (compare-and-set on status `detected`). **POST `/api/compensation/ot/announce`** is the legacy route for old records. Both legacy routes, and the old **POST `/api/compensation/credits/<id>/redeem`**, now work only on staff of the caller's branch, handle each record in a transaction under row locks (employee first, then record) and audit one entry per record; a Type 2 row in `announce` needs Type 2 switched on; the credit redeem refuses (400) a credit already spent through the balance and production employees. Since 2026-11-19 `reject` and `announce` silently skip a record that has a pending / approved claim (the Department Head's decision on the claim decides it), and `announce` with relaxation skips a record on/after `claims_from`. Since 2026-12-02 `announce` with relaxation skips EVERY Type 2 record (it was a direct balance credit with no approval) and lists it in the additive `skipped [{employeeId, date, code: "approval_required", reason}]`.
- **GET `/api/compensation/balance[?employeeId=]`** and **POST `/api/compensation/balance/redeem`** `{employeeId, date, shifts}` — the compensation balance (ledger credits + still-available legacy credits − redemptions) and taking part of it as a paid day off (refused above the balance, on a Sunday / holiday / full day). Since 2026-11-19 the GET is served by `compensation_claims_views.compensation_balance_overview` with filters, paging and the earned / used / pending / available split (see *Compensation — Claims*); the old keys (`results`, `count`, `balance`, `entries`) are still sent. `balance/redeem` (HR direct, audited, no Department Head) is unchanged.
- Pay: an assigned Type 2 `pay` record adds **shifts × the employee's daily rate** to that month's payslip (`earnings.otShifts`; `otDays` stays the number of pay records). Type 1 is never paid.

**Compensation Leave**
- **A. Windows** — **GET/POST `/api/compensation/windows`**, **DELETE `/api/compensation/windows/<id>`** (`compensation_windows_views.py`). POST `{date, kind:"late_in"|"early_out", time, reason, branchId?, departmentId?, employeeIds?}`: today or later (max 180 days), one window of a kind per person per date. **DELETE (since 2026-11-19) for ANY date:** 204; 403 when a branch login does not own it; **409** "Payroll for November 2026 is done, so this announcement can no longer be removed." when that month is Payroll Done; for today or a past day the covered staff's stored non-manual days are re-derived at once (`refresh_attendance`); every covered staff member gets a "Announcement cancelled" notification (Phone Notify source `compensation_announcement`, dedupe `compday-cancel:<id>`); audited with the covered count and the days re-derived. **GET filters (2026-11-19, additive):** `departmentId` (the department's own announcements, company-wide ones, branch-wide ones of its branch and those listing one of its employees; 400 for an unknown id), `branchId` (its own incl. its departments', company-wide ones and those listing one of its employees), `q` (reason or announcer, case-insensitive), `status=upcoming|past|all` (default all; `upcoming=1` still works), `page` / `pageSize` (only when either is sent: 1..200, default 25, and the answer adds `total`, `page`, `pageSize`; otherwise the old `limit`, default 200, max 500). The answer adds `summary {total, lateIn, earlyOut, upcoming, past}` of the late-in / early-out windows matching every filter except kind and status, and each row's `canDelete` = a window kind, the caller may edit Compensation, its month is not finalized, and (branch login) it owns it. For that date the announced time replaces the shift's start/end **and grace**, but only for an employee whose own shift it RELAXES (a late-in later than the shift's start + grace, an early-out earlier than the shift's end - grace); for anyone else it is ignored (no verdict change, no marker). No late-in / early-out is detected for the announced period. GET `?kind=windows|late_in|early_out|day|all&month=&year=&date=&upcoming=1`. The older `/api/compensation/leave-days` routes still handle whole-day exemptions.
- **B. Sunday / holiday work** (`holiday_work_views.py`): **POST `/api/compensation/holiday-work`** `{employeeId | employeeIds | items:[{employeeId, shifts}], workDate, shifts, reason}` (a Sunday or declared holiday, not in the future, active staff who worked, one pending-or-approved claim per person per date; 201 `{created, warnings, claims}`); **GET `/api/compensation/holiday-work?status=&month=&year=&employeeId=&departmentId=&branchId=&limit=&anyMonth=`** (+ `summary`, `enabled`; `anyMonth=1` without an explicit month / year lists every month, e.g. everything still pending, and answers `month` / `year` null); **GET `.../<id>`**; **GET `.../eligible?date=`** (who worked that day, with punch summary and why somebody is not eligible); **DELETE `.../<id>`** withdraws a still-pending claim. Needs the Settings switch **and** the `holiday_work` approval workflow ON. Since 2026-11-19 these routes keep their shapes and work on `kind="holiday_work"` only (the list, the open-claim check, `eligible`, which adds `claim.kind`); a claim row carries the extra keys of *Compensation — Claims* (`kind`, `kindLabel`, `raisedByRole`, `ledger`, `statusLabel` ...). The POST still raises when nobody can decide the claim (with a `warnings` sentence), unlike `POST /api/compensation/claims`. The claim goes to the employee's Department Head (who gets a notification of type `holiday_work`; a head is never notified about their own claim, because nobody can decide it, and HR gets a `warnings` sentence instead): **PATCH `/api/manager/holiday-work/<id>/status`** `{status:"approved"|"rejected", comment?}` (employee token; needs `can_approve_compensation`). Approval adds the shifts **once** to the balance (`CompensationLedger` credit, source `holiday_work`; guarded by a unique index) and notifies the employee; the decision is audited (module `compensation`, action `approve` / `reject`, with the ledger entry id). **Since 2026-11-19 it decides a claim of ANY kind** (body unchanged): the reply is the claim row (`claim_json(for_role="hod")`) plus `credited` (true when the approval added shifts to the balance: holiday work, OT shift credit, birthday) and `effect` (one sentence: "0.75 shift added to Ravi's balance.", "Late-in allowance of 30 min applies on 21 Nov.", "0.50 shift taken from Ravi's balance for 24 Nov.", "Not approved: nothing was added to Ravi's balance."). An approval the claim's effects refuse is **409** `{error, code: "claim_refused"}` (payroll month locked / Payroll Done, a manual day, no working day after the OT, not a working day / already a full day for a use request, a balance that no longer covers it, an OT record HR already paid or that is gone); the audit line names the kind, the minutes or shifts and the ledger entry (credit or debit). `GET /api/manager/me` gains `canApproveCompensation` and `pendingCompensationCount`; `GET /api/manager/pending-requests` gains `holidayWorkClaims`; `/api/department-managers` carries `canApproveCompensation`; `/api/hr-requests` has the kind `holiday_work` (since 2026-11-19 labelled "Compensation claims", every claim kind, each with its own `label`, `summary` and `details` rows (OT date / allowance minutes / day off / shifts, "Raised by"), `extra {claimKind, raisedByRole, openPath}` where `openPath` = `/hr/compensation/compensation-leave/holiday-work/claims?hmonth=all&hemp=<employee>&hclaim=<id>`).
- **C. Birthdays** — **GET `/api/compensation/birthdays?period=today|week|month&date=&departmentId=&branchId=`** (`compensation_birthday_views.py`): active staff with a birthday in the period, whether they benefit (master + Birthday switch + effective date + a working day, not before joining) and what the day record says. 29 Feb is the 28th in other years; no birth year is returned. **Before `claims_from`** the leave is automatic in the attendance engine: Present, 1.00 shift, every flag off, whatever the punches or leave. **From `claims_from` (2026-11-19)** the birthday is judged from the punches: no punch at all (absent, or approved leave incl. Casual Leave) = paid birthday leave (Present, 1.00, marker `birthday`, no leave or CL balance used); worked (present / half day) = a normal day plus ONE 1.00 credit to claim (claim kind `birthday`). Added filters: `q` (name / code, every word), `outcome` (comma-separated; unknown value = 400). Each row adds `outcome` (`paid_leave | credit_claimable | credit_pending | credit_approved | credit_rejected | upcoming | off_day | not_eligible | old_rule`; today's birthday with no punch yet is `upcoming` until the day is over), `outcomeLabel`, `message`, `outcomeShifts`, `claim` (`{id, kind, status, statusLabel, shifts}` of the latest birthday claim | null) and `claimable` (worked, no pending / approved claim; a rejected one may be claimed again). The answer adds `outcomeCounts` and `summary.byOutcome` (counted before the outcome filter), `outcomeLabels`, and `enabled.claimsFrom`. Not a pure read any more: a birthday that has come and was never computed (or whose stored absent / on-leave verdict predates its punches) is computed through the normal attendance path first.

**History & Reports (`compensation_reports_views.py`)** — **GET `/api/compensation/reports?period=today|week|month&date=&type=&departmentId=&branchId=`**: sections in this order, each with `summary` and `rows` (every row has the same `rowKeys`, unused ones `null`, so one export serves all; `extraMinutes` = minutes worked past the shift end on the Type 1 / Type 2 rows, `allowanceMinutes` = the allowance earned on the Type 1 rows): `ot_allowance` (used / not used / pending), `ot_shift_relaxation` (applied / scheduled / not applied), `ot_shift_pay` (in payroll / pending payroll, amount = shifts × daily rate), `window_late_in`, `window_early_out` (who used them), `holiday_work` (claims of kind `holiday_work` by status + `redemptions`), `birthday` (since 2026-11-19 also the credit claim: status `approved` / `pending` / `rejected` / `not_applied` with `assignedBy` "Claim"; summary adds `credited`, `rejected`). Pre-overhaul records are not included. A constant number of queries whatever the number of employees.

**Employee apps (employee token; production gets `isStaff:false`)**
- **GET `/api/employee/compensation`** — `{isStaff, enabled{master, allowance, shift, relaxation, pay, windows, holidayWork, birthday, any}, balanceShifts, items[], todayAllowance, tomorrowAllowance, askHr{title, text, points, contact}, message}` (`message` is null for staff; a production employee gets the same shape with everything off, `askHr: null` and a sentence in `message`). Employee token only. Item kinds: `ot_allowance`, `ot_shift`, `ot_shift_relaxation`, `ot_shift_pay`, `holiday_work`, `redemption`, `window_late_in`, `window_early_out`, `birthday`; groups `detected | assigned | company | birthday | balance`. **Item** `{key, kind, group, date, title, detail, status, statusLabel, shifts, minutes, minutesUsed, used}` plus, only where they apply: `workDate` (`YYYY-MM-DD`, only on `ot_shift_relaxation`, `ot_shift_pay` and `holiday_work`: the day the work was done, which can differ from `date` when HR granted the relaxation / pay for a later day), `time` (`HH:MM`, only on the two window kinds: the announced time) and `legacy` (only on `ot_shift_relaxation` / `ot_shift_pay`; true for a record from before the OT overhaul, which counts one shift). `shifts` is null where no shift amount applies, including a paid birthday (it never touches the balance). `status` is one of `detected | assigned | applied | scheduled | not_applied | used | not_used | available | pending | pending_hod | approved | rejected | taken | upcoming | today | not_applicable` and `statusLabel` is the sentence to print. `ot_allowance`: `used` (a day carries its marker), `not_used` (a worked day in its window did not need it, or its window has passed), `available` (nothing used it yet and the window is still open). `holiday_work`: `pending_hod`, `approved`, `rejected`; when NOBODY can decide a waiting claim (no active Department Head, the employee is their own head, or their head's `can_approve_compensation` is off) the status stays `pending_hod` but `statusLabel` is "No Department Head can decide this yet: contact HR" and `detail` says which case it is (the Settings switches are not such a case: a waiting claim can still be decided while they are off). `redemption` detail is always built from the formatted date ("HR used 0.25 shift of your compensation balance for Monday 12 Oct 2026."), never from HR's ledger note. **todayAllowance / tomorrowAllowance** are null or `{date, minutes, workDate, onTimeUntil, note}`: `date` is the day the allowance applies on (`tomorrowAllowance` is the next WORKING day of the employee's shift, not always tomorrow), `workDate` the OT day that earned it, `onTimeUntil` the latest on-time arrival `HH:MM` (null without a shift), `note` the sentence to print. **askHr.contact** is Settings → HR Contact: `{label, phone, phoneDial, whatsapp, whatsappNumber, email, hours, hasContact, usesHrFallback}` (`usesHrFallback` is always false here). `dayKind` differs by source, so never share one mapping: a holiday-work claim (`/api/manager/pending-requests` `holidayWorkClaims[].dayKind`) is `sunday | holiday` (another claim kind says `working` or the day's own kind), an attendance day record (`/api/attendance/employee/<id>`, employee-shift-stats `dailyLogs`) is `holiday | weekly_off | null`.
  **Claims (2026-11-19, additive; old builds ignore the keys).** Every item also carries `claimable` (the employee can claim it now: show Claim), `claimKind` (`holiday_work | ot_allowance | ot_shift | birthday | use_balance`, null when nothing can be claimed for it), `claim` (`{id, kind, kindLabel, status, statusLabel, shifts, minutes, raisedByRole, requestedBy, reviewedBy, reviewComment, createdAt, workDate, useDate, overtime, canWithdraw}` | null), `claimMessage` (why it cannot be claimed when the employee can act on it, e.g. no Department Head; else null) and `suggestedShifts` (ot_shift: the quarters credit; holiday work / birthday credit: 1.00); OT items also `overtimeRecordId` (the number in the `ot-<id>` key). New statuses `claimable`, `claim_pending`, `claim_approved`, `claim_rejected` (Type 1 / Type 2 / birthday on/after `claims_from`; earlier days keep the old automatic / ask-HR statuses). New item kinds: `holiday_work` with status `claimable` (key `hwd-<date>`: a Sunday / holiday of the last 45 days the employee worked and has not claimed; a raised claim stays the `hw-<id>` item), `birthday_credit` (key `bd-<date>`: a birthday worked, 1.00 to claim; an absent / on-leave birthday is the `birthday` item with status `applied`), `use_balance` (key `hw-<id>`: a request to use the balance that waits or was not approved; an approved one is the `redemption` item of its debit, with `claim` set). `todayAllowance` / `tomorrowAllowance`: from `claims_from` on only an allowance whose claim the Department Head APPROVED. Top level adds `canClaim` (master + the `holiday_work` workflow on + a claim feature on + a Department Head who may approve), `claimMessage`, `claimWindowDays` (45) and `useBalance {allowed, balanceShifts, pendingShifts, availableShifts, message}`; `askHr` describes self-claims (the Claim button, "Use my balance"). A production employee or a switched-off payload gets `canClaim: false` and `useBalance.allowed: false`. A notification about a claim opens `hw-<claim id>`: match it against `claim.id` of an item. **GET `/api/my/compensation-history`** (mobile year view) carries the same items; a worked holiday still to claim or the employee's own claim gets `sourceLabel` "Detected: you worked this day" / "Claimed by you: ...", a new-rule birthday "Automatic: not at work on your birthday" / "Decided by your attendance on the day" / the claim's state, while `source` keeps one of `automatic | hr | company`; a credit an approved claim wrote is listed once, as its claim.
- **GET `/api/employee/hod`** — the employee's one Department Head (name, phone, `photoUrl` (an external link as stored, or the signed photo link of an embedded image: see *Employee photo links*), designation, department, branch, email), the `approvals` that head can give (`leave, permission, casual_leave, missing_punch, on_duty, attendance_correction, resignation, outpass, holiday_work`, each with `canApprove` and a `reason`), `hrContact`, `contactNote`, `message`; `employeeId` and `employeeCode` (the head's own, only when `assigned`); `assigned:false` with a message and an empty `approvals` when there is none, `isSelf:true` (present only then) for a Department Head who is their own head: their message says that a head never approves their own requests, that who decides them depends on the approval path HR set for each kind, and that a request only a Department Head can decide (holiday-work compensation) needs another head. Each approval is `{key, label, canApprove, reason, requestedBy, path}`; `holiday_work` with the Settings → Compensation switch (or the master switch) OFF is `canApprove: true` with a `reason` that says no new claims can be raised but waiting ones can still be decided, because the manager endpoints never look at that switch for a claim that already exists (the apps print `reason` only for `canApprove: false`).

**The day marker.** Every attendance JSON that shows a day (employee history, monthly, shift stats, search range, report log + sheet (a sheet cell carries the keys only when it has a marker), daily list for birthday / relaxation days, payroll breakdown days) carries `compensationKind` (`null | ot_allowance | window_late_in | window_early_out | birthday | relaxation`; when several apply: birthday > relaxation > window_late_in > window_early_out > ot_allowance), `compensationMinutes` (allowance minutes the arrival used) and `compensationNote` (one sentence). Stored on `AttendanceDayRecord.compensation_kind / compensation_minutes / compensation_note` (+ `ot_extra_minutes`, the plain fact of minutes past the shift end).

**Type 1 rule.** The previous working day's extra minutes → the allowance row with the most extra work reached (only up to `shift.minExtraMinutes`; more is Type 2's) → the first punch is judged from shift start + allowance, the shift's grace on top; the marker is written only when the allowance was actually used. Never paid. Before `claims_from` automatic; from it the allowance applies ONLY through an approved `ot_allowance` claim for that OT date (the claim's minutes), and with the quarters rule on Type 1 covers everything below a quarter of the working shift (no Type 2 threshold).

**Type 2 rule.** Before `claims_from` (or with `shift.quarterRule` off): more than `shift.minExtraMinutes` (150) past the shift end → shifts suggested from the last punch-out via the ladder; HR assigns them, as relaxation or payment, for a date of the same month (a record dated on/after `claims_from` with the rule off is claimed with the ladder value as its credit). From `claims_from` with the quarters rule on: credit = OT minutes / the employee's working shift (end − start − lunch on that date) in quarters, rounded down, max 1.00 (`compensation_rules.quarter_credit`); below 0.25 = no Type 2 credit; claimed (ledger source `ot_shift` on approval) or paid by HR, never both.

## Compensation — Claims (compensation_claims.py, compensation_claims_views.py, compensation_effects.py; migration 0166)

One claim workflow for every kind (2026-11-19): the employee (mobile app / Employee Web App) or HR on their behalf raises a claim, the employee's Department Head decides it through `PATCH /api/manager/holiday-work/<id>/status` (above), and an approval writes the ledger once. Every claim is a `HolidayWorkClaim` row. Staff only. JSON is camelCase; employee views also read snake_case bodies (`overtime_record_id`). Dates `YYYY-MM-DD`; shifts `0.25 | 0.5 | 0.75 | 1`.

**Kinds** (`kind`, label in `kindLabel`): `holiday_work` "Sunday / holiday work", `ot_allowance` "OT late-in allowance", `ot_shift` "OT shift credit", `birthday` "Birthday credit", `use_balance` "Use balance". `date` / `workDate` is the claim's date for every kind (the work day, the OT date, the birthday, the day off).

**Errors** are `{error: "<plain sentence>", code}`: `invalid` 400 (bad kind / date / shifts / id, a reason over 500 characters, no reason for `holiday_work` and `use_balance`; `use_balance` sent to the claims endpoint is pointed to `/use`), `not_eligible` 400 (nothing to claim for that day: not a Sunday / holiday, no punches that day, no detected OT of that type, a Type 2 record HR already decided or below a quarter, more shifts than the credit, not the birthday or not worked, before `claims_from` for ot_* / birthday ("Before 19 Nov 2026 the late-in allowance was applied automatically ..."), in the future (holiday work, ot_*, birthday), for `use_balance` an off day, more than the available balance, more than 90 days ahead, or what `check_claim_effects` refuses), `too_old` 400 (more than 45 days back), `not_staff` 403, `switched_off` 403 (master switch, the kind's own Settings switch, or the `holiday_work` approval workflow off; `use_balance` needs only the master and the workflow), `already_claimed` 409 (an open claim for that employee + kind + date, or for that OT record), `no_hod` 409 (no active Department Head, the employee is their own head, or the head's `can_approve_compensation` is off; worded for the employee or for HR), `not_found` 404, `not_pending` 400 (withdrawing a decided claim), `not_yours` 403 (an employee withdrawing a claim HR raised).

**The claim row** (`claim_json`, the same for HR, the employee and the HOD; `for_role` only changes `canWithdraw`): the keys the holiday-work claim always had (`id`, the employee columns, `workDate`, `dayKind`, `holidayName`, `shifts`, `reason`, `status`, `requestedBy`, `reviewedBy`, `reviewComment`, `reviewedAt`, `createdAt`, `hodName`, `credited`, `approval`) plus `date`, `kind`, `kindLabel`, `statusLabel` ("Waiting for the Department Head", "Approved: added to the balance", "Approved: taken from the balance", "Approved: applies on Saturday 21 Nov 2026", "Not approved"), `raisedByRole` (`hr | employee`), `minutes` (ot_allowance), `overtimeRecordId`, `overtime` (`{id, date, shiftEnd, lastPunch, lastPunchNextDay, extraMinutes, allowanceMinutes, status}` | null), `useDate` (use_balance), `appliesOn` (ot_allowance: the next working day), `ledger` (`{id, type, shifts, date, source}` of the entry it made | null), `canWithdraw` (pending, and HR: any; employee: only one they raised; HOD: never).

**Employee (employee token; HR tokens 403; production 403 `not_staff` on writes)**
- **GET `/api/employee/compensation/claims?status=all|pending|waiting|approved|rejected&kind=<kind,...>`** — `{items, total, isStaff, message}`: own claims, newest first (at most 500). A production employee gets `isStaff: false`, empty items and a message.
- **POST `/api/employee/compensation/claims`** `{kind: holiday_work|ot_allowance|ot_shift|birthday, date, overtimeRecordId?, shifts?, reason}` → **201** the claim. `overtimeRecordId` names the OT record (ot_*; its date is used when `date` is missing; another employee's record is 404); `shifts`: holiday_work default 1.00, ot_shift default the quarters credit (never above it), birthday always 1.00, ot_allowance none (it carries the record's minutes). `raisedByRole` employee; the HOD is notified.
- **DELETE `/api/employee/compensation/claims/<id>`** → 204: withdraws an own claim the employee raised that is still pending (audited).
- **POST `/api/employee/compensation/use`** `{date, shifts, reason}` → **201** a `use_balance` claim. The date must be in the request window (`request_window.enforce_employee_date`: 400 `request_window_closed`), a working day not already paid in full; `shifts` must be covered by the balance minus what waiting use requests already ask for.

**HR (`@require_hr`, branch-scoped; changes refused with 403 while the master switch is off)**
- **GET `/api/compensation/claims?kind=&status=&month=&year=&anyMonth=&employeeId=&departmentId=&branchId=&q=&raisedBy=hr|employee&page=&pageSize=`** — `{items, total, page, pageSize (default 50, max 200), month, year, summary {byStatus {pending, approved, rejected}, byKind {<kind>: n}, pendingShifts, approvedShifts, creditedShifts}, enabled}`. Every kind; `kind` may be comma-separated; month / year default to the current month unless `anyMonth=1`; `q` searches name, code and reason; newest work date first. The summary ignores the status and kind filters (the tiles are those filters); `creditedShifts` = approved shifts of the credit kinds only (an approved use request takes shifts out). `enabled` = the holiday-work block plus `allowance`, `shift`, `birthday`, `canClaim`. Key `compensation.leave.holiday_work.claims`.
- **POST `/api/compensation/claims`** `{kind, date, reason, items: [{employeeId, shifts?, overtimeRecordId?}]}` (or a single `employeeId` / `shifts` / `overtimeRecordId`) — HR raises on the employees' behalf, at most 200, **all or nothing**: **201** `{created, claims, warnings}`; any refusal rolls everything back and answers the refusal (one employee: its status and code; several: "2 of 5 employees cannot be claimed for. Nothing was raised: ...", with `problems: [{employeeId, error, code}]`). `raisedByRole` hr, `requestedBy` the HR user; the employee is notified ("Compensation claim raised"). Raising from Raise / Birthdays / OT Detection needs Edit on the Claims key (the middleware maps by path). `POST /api/compensation/holiday-work` keeps working for `holiday_work`.
- **GET `/api/compensation/claims/<id>`** — one claim (the drawer: approval trail, ledger link). **DELETE** → 204, withdraws a pending claim (audited); 404 outside the branch.
- **POST `/api/compensation/use`** `{employeeId, date, shifts, reason}` → **201** a `use_balance` claim raised by HR: it goes to the Department Head like the employee's own request (up to 45 days back, 90 ahead; no request-window limit). Key `.balance`. HR's direct `POST /api/compensation/balance/redeem` stays.
- **GET `/api/compensation/balance?departmentId=&branchId=&q=&page=&pageSize=`** — staff with any ledger entry, legacy credit or pending use request: `{items (also as results), total (also count), page, pageSize, summary {employees, withBalance, earned, used, pending, available}}`; each row = the employee columns + `earned`, `used`, `pending` (use requests waiting), `available` (earned − used − pending), `balance` (earned − used, = `compensation_apply.balance_of`), `lastActivity`. **`?employeeId=`** → `{employeeId, employeeCode, employeeName, employee, balance, earned, used, pending, available, entries[], pendingUses[]}`; each entry `{id, type, entryType, shifts, date, source, sourceLabel, note, createdBy, createdAt, counted, claim {id, kind, kindLabel, status} | null, overtimeRecordId, overtime}`, plus each still-available legacy credit as `{id: null, source: "legacy_credit", legacyCreditId, shifts: 1, ...}`; `pendingUses` = waiting use requests (claim rows). Key `.balance`.
- **GET `/api/compensation/ledger?entryType=credit|debit&source=<source,...>&month=&year=&employeeId=&departmentId=&branchId=&q=&page=&pageSize=`** — the Credits tab: `{items, total, page, pageSize, month, year, summary {credits, debits, creditShifts, debitShifts, countedDebitShifts}}`, rows = employee columns + the entry keys above; newest date first; month / year optional (no default); `q` searches name, code and note. `countedDebitShifts` leaves out debits that only mirror a legacy credit being used. Key `.credits`. The old `GET /api/compensation/credits` is unchanged.
- **GET `/api/compensation/holiday-work/month?month=&year=&departmentId=&branchId=`** — the Raise strip: `{month, year, days: [{date, kind: sunday|holiday, holidayName, weekLabel ("Week 2"), label, worked, eligible, claimable, message, claimed {pending, approved}}], defaultDate (the latest Sunday strictly before today), maxAgeDays (45), earliestDate, today, enabled}`; `worked` counts active staff in scope with punches / a present day (future days 0), `eligible` those not yet claimed (0 when the day is too old or in the future, `message` says why). Key `.raise`.

**What a decision does** (`compensation_claims.decide`, `compensation_effects`): final approval → `credit_or_debit` (credit for holiday_work / ot_shift / birthday with sources `holiday_work` / `ot_shift` / `birthday`, a `redemption` debit with `claim` set for use_balance, nothing for ot_allowance), an approved ot_shift marks its OT record `announced` (relaxation, no claim date) so HR can no longer pay it; after commit an approved ot_allowance re-derives the next working day (when it has come and its month is not locked; a manual day is never recomputed) and an approved use_balance relaxes that day. Notices: the employee's in-app notice and the WhatsApp / push decision (type `compensation`, focus `hw-<id>`) per kind; HR raising a claim sends the employee one push (Phone Notify "Compensation & overtime", dedupe `claim:<id>:raised`).

**Settings → Attendance → Staff: next-morning cut-off** (`GET|PUT /api/payroll-settings`, group `settings.attendance.staff`, company-wide: a branch login gets 403 `company_wide_rule`): `staffNextMorningEnabled` (bool, default true), `staffNextMorningCutoff` (`"HH:MM"`, 00:01..12:00, default `"06:00"`), `staffNextMorningFrom` (date; only moves forward: an earlier date or clearing a set one is a 400 with a sentence; switching the rule on again without a date stamps today). A staff punch on day D+1 before the cut-off (moved earlier by D+1's shift start minus `firstPunchPreShiftBufferHours` on a working day) belongs to day D when D's own punches are odd; days before the from-date keep `lastPunchPostShiftGraceHours`. A change is audited as its own line.

**Settings → Attendance → Staff: Half Day when leaving before** (2026-11-30, migration `0203_early_out_half_day`; `GET|PUT /api/payroll-settings`, group `settings.attendance.staff`, company-wide: a branch login gets 403 `company_wide_rule`): `earlyOutHalfDayBefore` (`"HH:MM"`, default `"16:30"`; `""` or `null` = off; anything else is a 400 with a sentence). A staff day that is otherwise a Full Day, whose last punch (its own minute) is before this time AND before the day's effective end (an approved in-cap Evening Early-Out permission or a company-announced early-out moves the end first), is stored as `half_shift`, `shifts_earned` 0.50, `is_half_shift` true, `penalty_early_out` false, `early_out_minutes` = minutes before that end, with the reason `Half Day for leaving early: ...` (`attendance_final.early_out_half_day_check`). It replaces the Penalty Early Out (a later early exit keeps the 0.25 penalty) and any quarter-shift arrival cut on the same day; `early_leave` (a late-pool Early-Out mark) only when `earlyOutPenaltyInLatePool` is on. Works whatever the Penalty Early Out switch says. An approved UNPAID afternoon half-day leave (a Leave Request, no paid half that day) is judged too (2026-11-30): leaving before the time is a Half Day with `is_half_day_leave` and the reason ends `the afternoon is the approved half-day leave (unpaid)`; at / after it stays a Full Day with no penalty. Not applied to a day with a paid half (half-day CL, birthday-compensation half), a morning half-day leave, a compensation day, a shift past midnight, or today's day before its shift end + grace. The staff payroll breakdown's `penaltyEarlyOut` block gains `halfDayBefore` (information only). Stored days change only when they are worked out again; payrolls are never rewritten.

## Compensation — Compensation days on a chosen date (compensation_placement.py, compensation_placement_views.py; migration 0196)

Backend: `backend/api/compensation_placement.py` (rules), `compensation_placement_views.py` (endpoints),
`compensation_claims.py` (a placement is a HolidayWorkClaim with `hr_step`), migration 0196.

Owner decisions: Shift compensation (Type 2 OT), Overtime compensation (= the OT shift credit), Sunday compensation and
Holiday work compensation can be placed by HR on a CHOSEN date via a calendar (like Birthday Compensation's
"Choose date for employee"). Every date HR chooses goes to the Department Head FIRST, then HR (approval workflow
`compensation_placement`). Dates: any working day up to 45 days back (only if it still can take part of a shift:
Absent / Half Day) or 90 days ahead; nothing lapses (what is not placed stays in the balance). HRMS only.

## Sources (what is placed)

| source | means | the claim it creates |
|---|---|---|
| `{type:"overtime", id:<OvertimeRecord id>}` | a Type 2 OT record still **waiting** (from claims_from on, quarters credit > 0, no open claim) — "Shift compensation" | ONE `ot_shift` claim that credits the quarters credit AND places `shifts` of it on `useDate` |
| `{type:"holiday_work", date:"YYYY-MM-DD"}` | a Sunday / holiday / off Saturday the employee worked, not claimed yet — "Sunday compensation" / "Holiday work compensation" | ONE `holiday_work` claim crediting `creditShifts` (default 1.00) AND placing `shifts` of it |
| `{type:"claim", id:<approved credit claim id>}` | an APPROVED credit (Sunday/holiday work, OT shift credit, old birthday credit) — "Sunday/Holiday work/Overtime compensation" | a `use_balance` claim (source_claim = that claim) |
| `{type:"balance"}` | the balance as a whole (Balance tab → Use balance) — "Compensation balance" | a `use_balance` claim, no source |

Also accepted as a string: `"overtime:12"`, `"holiday_work:2026-11-22"`, `"claim:40"`, `"balance"`.

## GET /api/compensation/placements/calendar?employeeId=&month=YYYY-MM&source=<string form>

month defaults to the current month; allowed months are those overlapping [today-45, today+90] (400 otherwise).
Staff only (403 code not_staff). Branch-scoped (404 for another branch's employee).

```json
{
  "employee": {"employeeId": 5, "employeeCode": "1001", "employeeName": "Asha K", "department": "Cutting", "departmentId": 2, "designation": "...", "branch": "...", "branchId": 1},
  "source": {
    "type": "claim", "id": 40,                 // or {"type":"overtime","id":12} / {"type":"holiday_work","date":"2026-11-22"} / {"type":"balance"}
    "compType": "sunday",                      // shift | overtime | sunday | holiday | birthday | balance
    "compTypeLabel": "Sunday compensation",    // Shift compensation | Overtime compensation | Sunday compensation | Holiday work compensation | Birthday credit | Compensation balance
    "title": "Sunday worked on Sun 22 Nov 2026",
    "workDate": "2026-11-22",                  // null for balance
    "claimId": 40, "overtimeRecordId": null,
    "total": 1.0,        // what the source gives (balance: what is available)
    "placed": 0.0,       // already placed from it (waiting or approved)
    "left": 1.0,         // what can be placed now (capped by the available balance for claim/balance)
    "creditFixed": true, // false only for holiday_work: HR may choose the credit (creditShifts, 0.25..1.00, default 1.00)
    "placesAtOnce": false, // true for overtime / holiday_work (the credit and the day in one request)
    "canPlace": true,
    "refusal": null,     // a sentence when nothing can be placed (show it; calendar stays readable)
    "refusalCode": null  // not_approved | nothing_left | already_claimed | not_eligible | switched_off | too_old ...
  },
  "balance": {"earned": 2.0, "used": 0.5, "pending": 0.25, "available": 1.25, "balance": 1.5},
  "window": {"from": "2026-10-11", "to": "2027-02-23", "backDays": 45, "aheadDays": 90},
  "today": "2026-11-25",
  "month": {"key": "2026-12", "label": "December 2026", "first": "2026-12-01", "last": "2026-12-31", "prev": "2026-11", "next": "2027-01"},  // prev/next null outside the window
  "amounts": [0.25, 0.5, 0.75, 1.0],
  "days": [
    {
      "date": "2026-12-02", "weekday": "Wed",
      "status": "future",   // future | today | absent | half_shift | present | on_leave | holiday | off_day | locked | out_of_window | not_joined | placed | casual_leave | birthday_comp | none
      "label": "Still to come",  // "Sunday", the holiday's name, "Off Saturday", "Payroll Done", "Too far back", "Present", "Absent", "Half Day", "Compensation placed", "Casual Leave", ...
      "selectable": true,
      "room": 1.0,          // what the day can still take (before 'left')
      "amounts": [0.25, 0.5, 0.75, 1.0],   // what can be placed on it now (<= room and <= left); [] when not selectable
      "suggested": 1.0,     // the default amount (as much as fits)
      "reason": null,       // why not selectable, or a note ("This day already earns 0.50 shift: at most 0.50 can be added.")
      "earns": 0.0,         // shifts the day earns now / will earn (null when unknown)
      "firstPunch": null, "lastPunch": null, "manual": false,
      "placed": [ {"id": 77, "shifts": 0.5, "status": "pending", "stage": "hr", "hrStep": true, "compType": "sunday", "compTypeLabel": "Sunday compensation"} ]
    }
  ],
  "placements": [   // the employee's OPEN placements in the window (any source, whoever placed them), soonest first
    {"id": 77, "date": "2026-12-02", "shifts": 0.5, "status": "pending", "statusLabel": "Approved by the Department Head, waiting for HR",
     "stage": "hr", "hrStep": true, "kind": "use_balance", "compType": "sunday", "compTypeLabel": "Sunday compensation",
     "sourceClaimId": 40, "workDate": null, "raisedByRole": "hr", "requestedBy": "Admin", "reason": "...", "canWithdraw": true}
  ],
  "approvalPath": "HR → HOD → HR",
  "workflowOn": true,
  "hodProblem": null,     // a sentence when the employee has no Department Head who may approve compensation (then POST answers 409 no_hod)
  "reasonMax": 500
}
```

## POST /api/compensation/placements

```json
{"employeeId": 5, "source": {"type": "claim", "id": 40}, "useDate": "2026-12-02", "shifts": 0.5,
 "creditShifts": 1.0,   // holiday_work source only (optional, default 1.00); shifts must be <= creditShifts
 "reason": "optional, <= 500 chars (a default sentence is written when empty)"}
```
201 → `{"claim": <claim JSON, see below>, "message": "Sent to the Department Head: sunday compensation of 0.50 shift on 02 Dec 2026 for Asha K. HR approves it after the Department Head."}`

Errors `{error, code}`: 400 invalid / date_not_allowed (the day cannot take it; sentence says why) / not_approved /
not_eligible / already_claimed(409 sometimes) ; 409 nothing_left / no_hod ; 403 not_staff / switched_off ; 404 not_found.

## PATCH /api/compensation/placements/<id>/decision   (HR's step, after the head)

`{"status": "approved" | "rejected", "comment": "..."}` (a rejection needs >= 3 chars: 400 remark_required).
200 → `{"claim": <claim JSON>}`. 400 not_your_turn while it waits for the Department Head; 409 claim_refused (the day can
no longer take it — sentence); 403 approval_not_permitted (HR account lacks the "compensation_placement" approval right).

Withdraw a pending placement: the existing `DELETE /api/compensation/claims/<id>` (useWithdrawCompensationClaim).
The Department Head approves in the apps / MD portal through the existing `PATCH /api/manager/holiday-work/<id>/status`.

## Claim JSON (GET /api/compensation/claims etc.) — new keys, all additive

- `hrStep` (bool): placed by HR on a chosen date → Department Head then HR.
- `stage`: "hod" | "hr" | null (decided / not hr_step).
- `useDate` / `useShifts`: the day a placement gives off and how much (use_balance: work_date/shifts; a credit placed at
  once: use_date/use_shifts); null otherwise. (useDate existed before for use_balance only.)
- `sourceClaimId`: the credit a use_balance placement comes from.
- `compType` / `compTypeLabel`: shift | overtime | sunday | holiday | birthday | balance (null for ot_allowance).
- `placed` / `leftToPlace` (approved credit claims only, else null): already placed from it / still to place.
- `statusLabel` now: "Waiting for the Department Head" / "Approved by the Department Head, waiting for HR" for a pending
  hrStep claim; "Approved: given on Wed 2 Dec 2026" for an approved credit placed at once.
- `approval` (existing block) is the two-step pipeline for hrStep rows: `approval.canAct.hr` true when HR may decide now.

## Requests hub (GET /api/hr-requests)

New kind `compensation_placement` (label "Compensation days (chosen dates)", mode "quick", group "Compensation"):
HR's Approve / Reject call `PATCH /api/compensation/placements/<id>/decision` with `{status, comment}`.
Item `extra`: `{claimKind, compType, useDate, openPath}`; `label` = the comp type label ("Sunday compensation"),
`summary` "2026-12-02 · 0.5 shift". The `holiday_work` kind no longer lists hrStep rows.
Permission key for the kind: requests.list.compensation_placement (permission-tree.json regenerated).

### Requests hub: contact + approval timeline (2026-12-02)

Owner brief 2026-12-02 (the list shows every request's current approval status; the detail view shows phones, the HOD,
each stage's delay and an approval timeline). Every item of `GET /api/hr-requests` (plain list, paged list and
`focusItem`), of EVERY kind, gains two **additive** blocks, built only by `backend/api/request_timeline.py`
(`hr_requests_views._with_timelines`). Nothing removed or renamed; no migration; read-only; no workflow change. A block
that cannot be built is `null` (logged).

```
contact: {
  employeePhone: string | null,                 // Employee.phone, trimmed
  hod: { id, code, managerId, name, phone: string | null, designation: string | null } | null,
                                                // the employee's Department Head as the approval engine resolves it
                                                // (hod_scope.effective_owner_map); id/code = the head's employee record
  hodNote: string | null                        // why hod is null: "No Department Head is assigned to this employee." |
                                                // "The employee is their own Department Head (...)"
}
timeline: {
  status: "pending" | "approved" | "rejected" | "withdrawn" | "cancelled" | "expired",
  statusLabel: string,   // "Waiting for the Department Head" | "Waiting for HR" | "Waiting for the Department Head or HR" |
                         // "Waiting for management" | "In the settlement workflow · MD Review & Approval" |
                         // "Waiting for HR · In review" | "Approved" | "Rejected by the Department Head" | "Rejected by
                         // HR" | "Rejected by management" | "Rejected automatically" | "Withdrawn" |
                         // "Expired (its claim window ended)" | "Cancelled (the On-Duty request was rejected)"
  submitted: { at: ISO+05:30, by: { name, role: "employee" | "hr", via?: "attendance_correction" } },
  steps: [ {
    key: "hod" | "hr" | "hod_or_hr" | "md" | "system" | ...,   // a shared step ("Department Head or HR") is ONE step
    label: "Department Head" | "HR" | "Department Head or HR" | "Management" | "System",
    roles: ["hod"] | ["hr"] | ["hod","hr"] | ..., mandatory: bool,          // additive
    state: "approved" | "rejected" | "pending" | "waiting" | "skipped" | "not_required",
    actor: { name: string | null, role: "hod" | "hr" | "md" | "system" | null } | null,   // who decided
    expected: { name, phone: string | null, role } | null,  // pending / waiting steps only: the HOD (name + phone),
                                                            // "HR", "<HOD> or HR", "Management", "Managing Director"
    at: ISO+05:30 | null, waitedSeconds: int | null, waitedText: "1 day 3 h" | null,
    comment: string | null } ],     // the remark; or why skipped / not required / not reached; or a note on who acts
  current: { stepKey, label, expected, since: ISO | null, pendingSeconds, pendingText, pendingDays,
             openSeconds, openText, openDays } | null,          // null when finished; open* = since submission
  totalSeconds: int | null, totalText: string | null,          // submission -> final decision (null while pending)
  finishedAt: ISO | null,                                      // additive: when it reached its final state
  remarks: string | null                                       // the latest approval / rejection remark
}
```

Rules:
- Steps = the kind's pipeline as `approval.progress` reports it (the item's own `approval` block), in order; the trail
  (`approval_trail`, or the engine's legacy per-role stamps) gives who / when / remark; the row's own columns fill what an
  older row's trail lacks (leave / permission: approved_by + approver_role, no time; CL: reviewed_*; missing punch /
  On-Duty / birthday: hod_reviewed_* + hr_reviewed_*; outpass: approved_by/at + review_comment; correction / claims:
  reviewed_*; punch: hr_reviewed_*; other requests: handled_by/at + hr_notes; resignation: dept_head_* + approved_* +
  hr_comment; advance: approved_by + approved_at / decided_at + decision_remark). A time found nowhere is null; a wait that
  needs it is null too (never invented).
- A role the kind's pipeline never has is a `not_required` step (Department Head first, HR last), so every kind reads
  Submitted -> Department Head -> HR -> done. A decision outside the pipeline is its own step after the pipeline's (HR
  assigning a Type 1 allowance: `hr` approved, the HOD step `skipped` "Skipped: HR decided directly."; the compensation
  expiry job: `system` rejected, status `expired`). An optional step HR passed over: `skipped` "Skipped (optional step): HR
  decided directly." A finished request's step nobody reached: `skipped` "Not reached: rejected by HR first." (withdrawn /
  expired / cancelled / rejected automatically). An old approved row with no record of a step: `skipped` "Not recorded:
  decided before each approval step was kept."
- `waitedSeconds` = from the previous event (submission or the previous decided step) to the step's time, or to now for the
  pending step. `current.since` = when the request reached the current step.
- Pending notes: a head whose HOD Assignment switch for the kind is off ("... switch 'can approve leaves' is off ..."), no
  head / their own head (`hodNote`), an optional step ("Optional step: HR can decide without waiting for it.").
- Resignation: a `md` step when Settings -> Offboarding sent it to Management (`md_status`); approved by the pipeline but
  `md_status` pending = timeline `pending`, "Waiting for management". Withdrawn (`rejected_by` "withdrawn") = `withdrawn`,
  at `withdrawn_at`, remark = the withdrawal comment. Advance in a Settlement Automation batch (pending): the HR step's
  comment / expected and `current.label` name the batch's stage. On-Duty punch voided by its On-Duty rejection =
  `cancelled`. Auto-rejected (request_auto_reject, trail `auto`) = actor role `system`, "Rejected automatically".
- Cost: 6 queries for a whole response whatever its size (the HOD map: 4, the heads: 1, the settlement batch items of the
  waiting advances: 1). Tests: `tests_request_timeline.py`.

## Compensation — OT claims on a chosen date (2026-11-30)

Backend: `backend/api/ot_claims.py` (rules, items, calendars, create / assign), `ot_claims_views.py` (endpoints),
`compensation_engine.py` (`CompContext.allowance_placed`, `allowance_for_arrival`), `attendance_final.py` (the day's
note), `compensation_effects.py` / `compensation_claims.py` (approval re-checks and effects), migration
`0204_ot_claims_v2`. Tests: `tests_ot_claims_v2.py`, `tests_type2_approval.py` (2026-12-02).

Owner decisions (2026-11-30):
1. **Type 1** (the OT late-in allowance, 30 / 60 min): the automatic rule STOPS for every arrival on/after
   `CompensationConfig.ot_claims_from` (default 1 Nov 2026). An allowance is a balance item placed on a CHOSEN date; on
   that day it moves the on-time limit by its minutes exactly like the old grant (an arrival beyond start + grace +
   allowance stays Late). A placed allowance the day does not need (on time anyway / too late) is still used.
2. Automatic applications on arrivals from the cut are undone when the day is worked out again, and the allowance is given
   back as available. Legacy Type 1 claims the HOD already approved (no `use_date`) keep their next working day.
3. Type 1 employee claim: the Department Head alone (workflow `holiday_work`).
4. Type 2 employee claim (the record's detected shift value on a chosen date): the Department Head, then HR (`hr_step`,
   workflow `compensation_placement`).
5. HR's assignment (Type 1 and Type 2) applies AT ONCE (HR is the approver), shown in the employee's claim history.
   **Changed 2026-12-02 for Type 2 (owner): Department Head AND HR approval are mandatory, whoever submits it.** HR's Type 2
   assignment (and every other HR path that used to give a Type 2 day off at once) is now a SUBMISSION: a pending
   `ot_shift` claim with `hr_step` (workflow `compensation_placement`: the Department Head, then HR); HR raising it is
   never the HR approval (the trail starts empty) and only the final HR approval credits, debits and relaxes the day,
   exactly like an approved employee claim. An employee without a Department Head who may approve it is refused (409
   `no_hod`; nothing is invented). Type 1 is unchanged (HR's assignment applies at once). Type 2 Pay is unchanged.
   Already-applied assignments stay applied (no retro change). See "Type 2: the Department Head, then HR (2026-12-02)".
6. The Type 2 value = `compensation_claims.ot_credit(record)` (quarters credit; before claims_from the ladder's suggestion),
   placed WHOLE on one date.
7. One open claim per OT record (index `uniq_open_comp_claim_per_ot`), at most one open Type 1 allowance per day (index
   `uniq_open_ot_allowance_per_day`), a Type 2 day must take the whole value. Nothing else changes; payroll is never
   regenerated.

### Data (migration 0204, additive)
- `compensation_config.ot_claims_from` DateField, default / db_default 2026-11-01 (read-only in the API:
  `claims.otClaimsFrom` / `claims.otClaimsFromText` of GET compensation/settings and GET compensation/config).
- No new table. Type 1 claim = `HolidayWorkClaim(kind=ot_allowance, overtime_record, work_date=OT date, minutes,
  shifts=0, use_date=chosen day, hr_step=False)`. Type 2 claim = `HolidayWorkClaim(kind=ot_shift, overtime_record,
  work_date=OT date, shifts=use_shifts=value, use_date, hr_step=True)` (the 28 Nov placed credit).
- Constraint `uniq_open_ot_allowance_per_day` (employee, use_date) where kind ot_allowance, pending/approved, use_date set.

### Engine
`allowance_for_arrival(emp, d)`: (1) an APPROVED ot_allowance claim with `use_date = d` (`CompContext.allowance_placed`,
one query per context) → the grant, note "OT allowance: first punch 09:00 is after the on-time limit 08:40; covered by the
30 min OT allowance earned on 16 Nov, placed on this day"; (2) else a legacy approved claim WITHOUT use_date for the
previous working day; (3) the automatic rule only for an arrival before `ot_claims_from`. The marker stays
`compensation_kind = ot_allowance`.

### Items (what is available)
- **Type 1** = `OvertimeRecord(ot_type=allowance, allowance_minutes>0)` dated on/after the cut, plus records of the 10 days
  before it whose NEXT working day is on/after it ("given back", `givenBack: true`). Records before the cut = `auto`
  (history only). Statuses: `available` | `pending` (waits for the HOD) | `used` (approved; `useDate`; a legacy claim's
  next working day) | `auto` | `not_compensated` (HR rejected the OT). A rejected claim → `available` again with
  `claim.status: "rejected"` and `claim.reviewComment`.
- **Type 2** = `OvertimeRecord(ot_type=shift)` dated on/after the cut, value > 0. Statuses: `available` | `pending_hod` |
  `pending_hr` | `placed` (approved on `useDate`) | `credited` (an older plain credit claim, no date) | `paid` / `assigned`
  (HR decided the old way) | `not_compensated`; rejected → `available` again.
- Listed: the last 90 days plus every item still available, newest first. Items do not lapse (only the chosen day must lie
  in the window).

### Days (calendar)
Window = the placement window (45 days back, 90 ahead) and never before `ot_claims_from`; never a Payroll Done month
(`status: "locked"`), before joining, a Sunday / declared holiday / off Saturday (`off_day`).
- **Type 1**: a day that has come (today once punched) is selectable only when stored Late (past days: Present; today:
  Present or the running Half Day) and `lateMinutes` (first punch minute − the on-time limit the engine judged it against:
  start + grace, or a company late-in window) ≤ the allowance's minutes. Late days carry `isLate: true, lateMinutes`
  (also the ones that do not fit, with the reason). Today with no punch (`status: "today"`) and days still to come
  (`status: "future"`) are selectable, unless Casual Leave / approved leave / Birthday Compensation / a full compensation
  day is on them. Refused: on time, absent, half day, set by hand, already covered by an allowance, a day holding another
  open Type 1 placement (`status: "placed"`).
- **Type 2**: `compensation_placement.day_options` with only the days taking the WHOLE value selectable (`amounts:
  [value]`); a day that takes less says "placed whole".

### Employee endpoints (employee token; HR token 403; JSON camelCase; bodies camelCase or snake_case)

`GET /api/employee/compensation/ot` (a production employee gets 200 with `isStaff: false` and empty blocks, never 404)
```json
{
 "isStaff": true,
 "enabled": true,
 "today": "2026-11-25",
 "otClaimsFrom": "2026-11-01",
 "hod": {
  "name": "Boss OTVB",
  "canApprove": true,
  "problem": null
 },
 "allowance": {
  "enabled": true,
  "available": 1,
  "availableMinutes": 30,
  "pending": 1,
  "used": 0,
  "items": [
   {
    "type": "allowance",
    "source": "allowance:41",
    "minutes": 30,
    "recordId": 41,
    "workDate": "2026-11-16",
    "extraMinutes": 75,
    "shiftEnd": "17:30",
    "lastPunch": "18:45",
    "lastPunchNextDay": false,
    "status": "available",
    "statusLabel": "Available",
    "useDate": null,
    "claim": null,
    "givenBack": false,
    "canClaim": true,
    "canUseToday": true,
    "title": "OT allowance 30 min · earned Mon 16 Nov"
   },
   {
    "type": "allowance",
    "source": "allowance:40",
    "minutes": 30,
    "recordId": 40,
    "workDate": "2026-10-31",
    "extraMinutes": 75,
    "shiftEnd": "17:30",
    "lastPunch": "18:45",
    "lastPunchNextDay": false,
    "status": "pending",
    "statusLabel": "Waiting for your Department Head",
    "useDate": "2026-11-24",
    "claim": {
     "id": 22,
     "kind": "ot_allowance",
     "status": "pending",
     "statusLabel": "Waiting for the Department Head",
     "stage": "hod",
     "useDate": "2026-11-24",
     "raisedByRole": "employee",
     "requestedBy": "Asha OTV1",
     "reviewedBy": null,
     "reviewComment": null,
     "reviewedAt": null,
     "createdAt": "2026-11-30T08:10:54.375038+00:00",
     "minutes": 30,
     "shifts": 0.0,
     "canWithdraw": true
    },
    "givenBack": true,
    "canClaim": false,
    "canUseToday": false,
    "title": "OT allowance 30 min · earned Sat 31 Oct"
   }
  ]
 },
 "shift": {
  "enabled": true,
  "available": 1,
  "availableShifts": 0.75,
  "pending": 0,
  "placed": 0,
  "items": [
   {
    "type": "shift",
    "source": "overtime:42",
    "shifts": 0.75,
    "recordId": 42,
    "workDate": "2026-11-23",
    "extraMinutes": 360,
    "shiftEnd": "17:30",
    "lastPunch": "23:30",
    "lastPunchNextDay": false,
    "status": "available",
    "statusLabel": "Available",
    "useDate": null,
    "claim": null,
    "canClaim": true,
    "canUseToday": false,
    "title": "OT shift 0.75 · overtime of Mon 23 Nov"
   }
  ]
 },
 "message": null
}
```

`GET /api/employee/compensation/ot/calendar?source=allowance:<id>|overtime:<id>&month=YYYY-MM` (month optional: the
current month, IST; 400 outside the window; production 403 not_staff)
```json
{
  "source": {"type": "allowance", "recordId": 12, "workDate": "2026-11-16", "minutes": 30,
             "title": "OT allowance of 30 min earned on Mon 16 Nov", "canClaim": true, "refusal": null, "refusalCode": null},
  "month": {"key": "2026-11", "label": "November 2026", "first": "2026-11-01", "last": "2026-11-30", "prev": null, "next": "2026-12"},
  "window": {"from": "2026-11-01", "to": "2027-02-23"},
  "today": "2026-11-25",
  "approvalPath": "Your Department Head",           // Type 2: "Your Department Head, then HR"
  "hod": {"name": "Boss OTVB", "canApprove": true, "problem": null},
  "days": [
    {"date": "2026-11-24", "weekday": "Tue", "status": "present", "label": "Late 15 min", "selectable": true,
     "reason": "Late by 15 min: the 30 min allowance covers it.", "isLate": true, "lateMinutes": 15,
     "firstPunch": "08:55", "lastPunch": "17:30", "earns": 1.0, "manual": false},
    {"date": "2026-11-25", "weekday": "Wed", "status": "today", "label": "Today", "selectable": true, "reason": null,
     "isLate": false, "lateMinutes": null, "firstPunch": null, "lastPunch": null, "earns": null, "manual": false},
    {"date": "2026-11-22", "weekday": "Sun", "status": "off_day", "label": "Sunday", "selectable": false,
     "reason": "A Sunday is a day off: there is no arrival to cover.", "isLate": false, "lateMinutes": null, "...": "..."}
  ]
}
```
Day `status`: `future` | `today` | `present` | `absent` | `half_shift` | `on_leave` | `holiday` | `off_day` | `locked` |
`out_of_window` | `before_start` | `not_joined` | `placed` | `casual_leave` | `birthday_comp` | `comp_day` | `none`.
Type 2 days are the placement calendar's day objects (`room`, `amounts` = `[value]` or `[]`, `suggested`, `placed`) plus
`isLate: null, lateMinutes: null`.

`POST /api/employee/compensation/ot/claims` `{"source": "allowance:12", "useDate": "2026-11-24", "reason": "optional"}`
(snake_case `use_date` accepted) → 201
```json
{"claim": {<claim JSON>, "kind": "ot_allowance", "hrStep": false, "stage": "hod", "useDate": "2026-11-24",
           "minutes": 30, "otDate": "2026-11-16", "what": "OT allowance 30 min on Tue 24 Nov"},
 "message": "Sent to Boss OTVB for approval."}            // Type 2: "Sent to Boss OTVB for approval, then HR."
```
Errors `{error, code}`: 400 invalid / not_eligible / day_not_eligible / locked; 404 not_found; 409 already_claimed /
no_hod; 403 switched_off (master, the type's own switch, or the workflow) / not_staff.

Withdraw: `DELETE /api/employee/compensation/claims/<id>` (pending, raised by the employee). History: `GET
/api/employee/compensation/claims` (every claim carries `useDate`, `stage` "hod"|"hr"|null, `otDate`, `what`).

Old app builds: an `ot_allowance` claim posted to `POST /api/employee/compensation/claims` (or HR's `POST
/api/compensation/claims`) for a record under these rules is placed on the NEXT working day after the OT date (validated
by the same day rule; refused with day_not_eligible otherwise). An `ot_shift` claim without a date stayed a plain credit until 2026-12-02; since then it is REFUSED for a record under these rules (400 `use_ot_shift_claims`, see "Type 2: the Department Head, then HR (2026-12-02)").

### HR endpoints (require_hr, branch scope; writes refused with 403 while the master switch is off)

`GET /api/compensation/ot/balance?employeeId=` (key `compensation.ot`, View) → `{employee, isStaff, enabled, today,
otClaimsFrom, allowance, shift, message}`: the same blocks as the employee endpoint (statusLabel worded for HR; canClaim =
HR can assign it now: master + the type's switch, no Department Head needed; since 2026-12-02 a Type 2 item also needs the
`compensation_placement` workflow on). Additive 2026-12-02: `hod {name, canApprove, problem}` (problem worded for HR: a
Type 2 assignment goes to that head first and is refused with no_hod while there is none), `allowance.assignMode: "apply"`,
`shift.assignMode: "send"`.

`POST /api/compensation/ot/assign` `{"employeeId": 5, "source": "allowance:12" | "overtime:13", "useDate": "2026-12-02",
"reason": "optional"}` → 201 `{claim, message, applied, sent, stage, hodName, approvalPath}` (the last five additive,
2026-12-02). Same path as the older Type 2 Assign: a body with `source` (and no `records`) is this call.
- **Type 1** (`allowance:<id>`): applied at once, unchanged — `claim` status "approved", raisedByRole "hr", reviewComment
  "Assigned by HR <name>", approval.steps HOD skipped / HR approved; `message` "Applied: the 30 min OT allowance of Asha
  OTV1 is placed on Wednesday 2 Dec 2026."; `applied: true, sent: false, stage: null, hodName: null, approvalPath: "HR
  (applies at once)"`. The day is worked out again when it has come. The employee gets an in-app notice + a phone push
  (`compensation_notices.claim_assigned`), never WhatsApp / email.
- **Type 2** (`overtime:<id>`, since 2026-12-02; before: applied at once): SENT, never applied — `claim` status "pending",
  `hrStep: true`, `stage: "hod"`, raisedByRole "hr", an empty approval trail; `applied: false, sent: true, stage: "hod",
  hodName: "<the Department Head>", approvalPath: "Department Head, then HR"`; `message` "Sent to <head> for approval, then
  HR: 0.75 shift of OT compensation on Wednesday 2 Dec 2026 for Asha OTV1. It is applied to the attendance only after both
  approve." The record stays `detected` and nothing is written to the ledger or the day until the Department Head approves
  (PATCH /api/manager/holiday-work/<id>/status, the apps, the MD portal) and THEN HR approves (PATCH
  /api/compensation/placements/<id>/decision or the Requests hub kind `compensation_placement`; HR before the head = 400
  `not_your_turn`). The final approval writes the credit + a debit of the value on `useDate`, marks the record announced
  (relaxation through the balance) and relaxes the day. Notices: the head's usual "waiting for your approval" (phone +
  WhatsApp Control's own message), the employee's "Compensation claim raised" phone notice ("... It is waiting for your
  Department Head, then HR ..."), the usual decision notices; no new WhatsApp template. Refusals: 409 `no_hod` (no
  Department Head who may approve compensation; nothing saved), 403 `switched_off` ("Compensation days decided by the
  Department Head and HR are switched off in Approval Workflow Control ..." while `compensation_placement` is off), plus
  the employee POST's codes. A worked Sunday / holiday source behaves the same (it always did).
Needs Edit on `compensation.ot.type2` (the path's key) and the approval right `compensation_ot`; a Type 1 source also needs
Edit on `compensation.ot.type1` (403 permission_denied).

Calendar for HR: `GET /api/compensation/placements/calendar?employeeId=&month=&source=allowance:<id>|overtime:<id>`.
Additive: `source.minutes`, `source.assignAtOnce` (true for an allowance and a Type 2 record under these rules: assign with
POST compensation/ot/assign), `source.appliesAtOnce` (2026-12-02: true for an allowance only), `approvalPath: "HR (applies
at once)"` for an allowance only (a Type 2 record shows the placement pipeline "HR → HOD → HR"); an allowance's days carry
`isLate` / `lateMinutes` (amounts []); an overtime source's selectable days take the whole value only. POST
compensation/placements refuses an allowance source (400 use_assign) and a partial Type 2 value (400 whole_value).

HR's step on an employee's Type 2 claim: `PATCH /api/compensation/placements/<id>/decision` and the Requests hub kind
`compensation_placement` (an employee-raised claim shows "Raised by <name> (employee)", `extra.useDate`,
`extra.raisedByRole`).

Type 1 / Type 2 list (GET /api/compensation/ot), additive row keys: `claimStatus` (the item statuses above, null for a
row that is not such an item), `claimStatusLabel`, `useDate`, `claimId` (the open claim), `stage` ("hod"|"hr"|null),
`canAssignDate` (HR can assign it on a date now), `otClaimsFrom`, `assignMode` (2026-12-02: "apply" for a Type 1 row,
"send" for a Type 2 row: sent to the Department Head, then HR); `canAssign` is now also true for a Type 1 row that is
`available` (Type 2 rows keep its meaning). From the cut, a Type 1 row is "Detected" (claim rules) instead of "Automatic".

### Type 2: the Department Head, then HR (2026-12-02)

Owner: "Type 2 – Shift Compensation: Department Head AND HR approval are mandatory ... Claim submission -> HOD approval ->
HR approval -> compensation applied. Even when HR submits on behalf of an employee it goes to the employee's HOD first,
then HR. No possibility of bypassing. Keep Type 1 unchanged." No migration. Every HR path that gave a Type 2 day off at
once now raises a pending `ot_shift` claim with `hr_step` (workflow `compensation_placement`, fixed [HOD, HR], both
mandatory; HR raising it is not the HR approval); the final HR approval (`compensation_claims.decide`) applies it exactly
as an approved employee claim:

| Path | Before | Now |
|---|---|---|
| POST compensation/ot/assign `{source: "overtime:<id>"}` | approved + applied at once | pending, Department Head then HR (`ot_claims.create_claim`: `assign` only applies a Type 1 allowance) |
| POST compensation/ot/assign `{records, mode: "relaxation"}`, record under the chosen-date rules (from `ot_claims_from`, before `claims_from`) | record announced + day relaxed at once | pending via `ot_claims.create_claim` (whole value: a different `shifts` → skipped, code `whole_value`) |
| the same body, record before `ot_claims_from` | announced + relaxed at once | pending via `ot_claims.create_relaxation_claim` (after Assign's own month / window / day rules; `shifts` at most the record's credit, else `not_eligible`; one compensation per day: a day with a waiting / approved placement → `day_not_eligible`) |
| POST compensation/ot/announce `{compensationType: "relaxation"}` on a Type 2 record (a dateless balance credit) | credited at once | skipped: additive `skipped [{employeeId, date, code: "approval_required", reason}]` |
| POST compensation/placements, overtime source | Department Head, then HR | unchanged |
| Employee claim (POST employee/compensation/ot/claims) | Department Head, then HR | unchanged |
| A dateless `ot_shift` credit: the employee's POST employee/compensation/claims `{kind: "ot_shift"}` (also older app builds, snake_case, with or without `overtimeRecordId`) and HR's POST compensation/claims `{kind: "ot_shift", items}` ("Claim for employee"), for a record on/after `ot_claims_from` | pending for the Department Head ALONE, then a credit in the balance | refused, nothing saved: 400 `{code: "use_ot_shift_claims", error}` (see below) |
| Type 1 HR assign; Type 2 **Pay** (assign `mode: "pay"`, announce pay, attendance edit `ot_pay`) | at once | unchanged |

`POST /api/compensation/ot/assign` `{records, mode}` answer, additive: `{assigned (records decided at once: pay), results
(those records), skipped [{employeeId, date, reason, code?}], sent (relaxations sent), sentClaims [{employeeId, date,
claimId, useDate, shifts, message, applied: false, sent: true, stage: "hod", hodName, approvalPath: "Department Head, then
HR", claim}], message}` (`message`: the one sent claim's sentence, or "N relaxations sent to the Department Head for
approval, then HR: nothing is given until both approve."). Success (200) when anything was paid OR sent; when nothing was,
the first reason with 400, or 409 / 403 with a top-level `code` when every record was refused for the same
`claim_conflict` / `already_claimed` / `no_hod` / `switched_off` reason. A relaxation whose record already has a waiting or
approved claim is `claim_conflict` (409 when it is the only record).

**Dateless Type 2 credits closed (2026-12-02, lead's decision on the owner's "no possibility of bypassing").**
`compensation_claims.create_claim` refuses a NEW `ot_shift` claim without a chosen date for a record under the chosen-date
rules (`ot_claims.is_v2_shift`: on/after `ot_claims_from`); a placement on a chosen date (`create_claim(placement=...)`, POST
compensation/placements) is not affected. The check runs after every other answer (expired, already claimed, decided,
below a quarter keep their own codes). 400, code `use_ot_shift_claims` (the code a worked Sunday / holiday already uses):
- employee / older app builds: "OT shift compensation is placed on a chosen day: find Monday 23 Nov 2026 under Claims > OT
  shift (Type 2), choose the day and send it — your Department Head, then HR, approve it."
- HR ("Claim for employee", POST compensation/claims; all-or-nothing, so the whole request is refused, `problems[]` per
  employee): "OT shift compensation is placed on a chosen day: use Choose date for the overtime of Monday 23 Nov 2026
  (Compensation > OT Detection > Type 2) and send it — the employee's Department Head, then HR, approve it."
`compensation_claims.OT_SHIFT_MOVED_CODE` / `ot_shift_moved_text(day, for_employee)`.

GET /api/employee/compensation (the old dialog's list): an `ot-<id>` item of such a record with no claim is never claimable,
like a worked Sunday / holiday: `status: "available"`, `statusLabel: "Claim it under OT shift (Type 2)"`, `claimable: false`,
`claimKind: "ot_shift"`, additive `claimIn: "ot_shift"`, `claimMessage` "Claim it under Claims > OT shift (Type 2): choose
the day to use it on there. Your Department Head, then HR, approve it.", `suggestedShifts` the value; `expired` after its
claim deadline, `not_applicable` ("Less than a quarter shift") below a quarter. An item whose claim was rejected carries
the same `claimMessage` / `claimIn` (claimable false). GET /api/compensation/ot rows (HR): such a Type 2 row has
`claimable: false` (no "Claim for employee"), additive `claimIn: "choose_date"` (null for every other row) and
`claimProblem` = the HR sentence above; `canAssignDate` / `assignMode: "send"` as before.

Unchanged: a dateless credit raised before (pending ones are still decided by the Department Head; approved ones stay in the
balance), use_balance (employee / HR POST compensation/use: the Department Head), HR "Redeem now" (POST
compensation/balance/redeem) and the legacy credit redeem (POST compensation/credits/<id>/redeem), which use the BALANCE
directly, and Type 2 Pay (salary, not attendance). Attendance Edit's compensation types already need the Department Head
and HR.

HOD rows (GET /api/manager/pending-requests `holidayWorkClaims`, /api/manager/requests?category=holiday_work, MD HOD
approvals): the claim JSON carries `useDate` (also for ot_allowance), `minutes`, `shifts`, `useShifts` (Type 2), `hrStep`,
`otDate` and `what` ("OT allowance 30 min on Wed 3 Dec" / "OT shift 0.75 on Wed 3 Dec"); the reason older HOD builds
show starts "OT late-in allowance of 30 min placed on Wednesday 3 Dec 2026 (nothing is added to the balance)". The
decision's `effect`: "Late-in allowance of 30 min applies on 3 Dec."

### Effects / safety
- Approval (HOD for Type 1; every approval of a Type 2 claim) re-checks the day with the claim left out: Payroll Done,
  a day off, another allowance placed, (Type 1) a PAST day no longer Late within the minutes or set by hand, (Type 2) the
  day no longer takes the value → 409 claim_refused with the sentence. Rejection frees the record.
- A Type 1 approval / assignment works the chosen day out again when it has come (compute_range_records: never a manual
  day, never a Payroll Done month); a Type 2 one writes credit + debit and relaxes the day.
- Dev data (2026-11-30): the 59 November staff days stored with `compensation_kind = ot_allowance` all lost the automatic
  allowance (58 already re-derived by the dev server's own refresh paths after the engine change, 1 by the re-work script);
  571 Type 1 allowances (13 of them given back from before 1 Nov) and 72 Type 2 values are available.

## Compensation — expiry / claim window (2026-12-01)

Backend: `backend/api/comp_window.py` (the claim deadline and the usable days from the stored rules), `comp_expiry.py` (the
balance by credit, FIFO, the nightly expiry), `comp_expiry_scheduler.py` (00:10 IST + a catch-up a minute after start),
`comp_month_view.py` (the month filter of the employee lists, 2026-12-02), the `expiry` block of
`compensation_settings_views.py`, migrations `0205_comp_expiry` and `0209_comp_claim_deadline`. Tests: `tests_comp_expiry.py`.

**Owner rule (2026-12-02, replaces the 2026-12-01 window), configurable company-wide in Settings -> Compensation ->
`expiry`:** compensation EARNED on day E (month M) may be REQUESTED (by the employee or HR) until its **claim deadline**:
day `claimUntilDay` (default **8**) of M+1 (0 = the last day of M). It may only be **USED** on a day of M (the day an OT
allowance covers, the day an OT shift / Sunday / holiday credit is placed on, the day off taken from the balance), before
or after E. The **carry forward is OFF** (owner decision: default false and the stored value set to false by migration
0209; the setting stays: switched on, an earning on/after carryFromDay is also usable until carryUntilDay of M+1, and the
deadline is never before that day). The other limits still apply (working day, not Payroll Done, 45 days back). What is
not requested by the deadline expires automatically (the nightly job, now after the deadline); a request sent in time
stays valid until decided (a rejection after the deadline returns nothing). Covers OT Type 1, OT Type 2, Sunday / holiday
work and every credit of the balance (each with its own earned day); Birthday Compensation keeps its own rule. Example:
earned 12 Nov (or 30 Nov) -> claim by 8 Dec, for a November day; on 5 Dec a November day can still be asked for, a
December day never. HR paths (assign, placements, Redeem now, Assign -> Relaxation, the legacy Alternative Day redeem)
obey the same rule. A use of the balance by the employee (POST employee/compensation/use) for a day of LAST month is not
held to the request window's 1st-5th grace while last month's balance deadline is open (the credits decide); with the rule
off for the balance the request window decides as before. (2026-12-01 history: the first rule was "request and use within
the earned month, 29th-31st until the 2nd"; that is claimUntilDay 0 + the carry on.)

### Data
Migration 0205 (additive, db_default = the rule): `compensation_config`: `expiry_enabled` (true), `expiry_validity`
('month' | 'days', 'month'), `expiry_validity_days` (30), `expiry_carry_enabled`, `expiry_carry_from_day` (29),
`expiry_carry_until_day` (2), `expiry_use_day_in_window` (true), `expiry_pending_survives` (true), `expiry_types` (JSON
{otAllowance, otShift, holidayWork, balance}: true each), `expiry_applies_from` (date, null = everything already earned).
`compensation_ledger`: `expires_entry_id` (FK -> compensation_ledger, SET_NULL) and `expires_leave_credit_id` (FK ->
compensation_leave_credits, SET_NULL): the credit an `expired` debit (source `expired`) removes the remainder of.
Migration 0209 (additive): `compensation_config.expiry_claim_until_day` (integer, db_default 8); `expiry_carry_enabled`
default / db_default false; data step: the stored row's `expiry_carry_enabled` = false (idempotent; reverse = no-op).

### The deadline and the usable days (comp_window.ExpiryRules)
- usable days (`use_range`): [1st of M, last day of M]; month mode with the carry on and E.day >= carryFromDay: [1st of M,
  carryUntilDay of M+1] (a day the next month does not have = its last day). Days mode: the earned month.
- claim deadline (`claim_by` = `expiresOn` = `claimBy`): month mode: claimUntilDay of M+1 (0 = last day of M), never before
  the last usable day; days mode: E + validityDays.
- request open while today <= the deadline; the used day must be a usable day when useDayInWindow (else any day).
- no rule at all (never expires, no checks; every key null) when: enabled is off, the kind is off in `types`, or E <
  appliesFrom.
- kinds: otAllowance (Type 1 OT items/claims), otShift (Type 2 OT items/claims, HR Assign -> Relaxation), holidayWork
  (Sunday / holiday work claims, credit or placed at once), balance (every credit of the balance and every use of it).
- `month_claim_by(first of a month)`: the latest deadline of anything earned that month (the month filter's
  `previous.claimBy`).
- words: expiryLabel "Claim by 8 Dec (for a November day)" (carry: "(for a day from 1 Nov to 2 Dec)", useDayInWindow
  off: "Claim by 8 Dec"); status label "Expired on Tue 8 Dec"; refusals "The claim deadline of this OT allowance (earned on
  Monday 16 Nov 2026) was Tuesday 8 Dec 2026, so it has expired: <ruleText>" and "Thursday 3 Dec 2026 is outside the
  window of compensation earned on Friday 20 Nov 2026: it can only be used on a November day."

### The balance (comp_expiry)
Each credit (a ledger credit: its `date` = the earned day; a legacy Alternative Day credit: its OT record's date, else the
day it was made) loses: (1) `expired` debits naming it, (2) every other counted debit oldest first: the credit of its own
claim, then the credit it was placed from, then the credits whose rule allows both the day it was requested (<= the
deadline) and the day used (a usable day), soonest deadline first (FIFO, then the earliest earned), then any left (older
entries); (3) pending use requests RESERVE the same way. `available_for(today, day)` = the unreserved remainder of the
credits that allow both days.
The nightly job (`comp_expiry.expire_due`, idempotent): for every credit whose DEADLINE was before today with an
unreserved remainder, ONE ledger debit {entry_type debit, source "expired", shifts = the remainder, date = the deadline,
note "Expired: Holiday worked on Fri 20 Nov, 0.75 shift not claimed by 8 Dec", created_by "System (compensation
expiry)", expires_entry / expires_leave_credit}. Pending requests are never touched, unless `pendingStaysValid` is off:
then a request still pending after its deadline is cancelled (status rejected, reviewed_by "System (compensation
expiry)", review_comment "Cancelled automatically: still waiting when its claim window ended on ..."). Switched off: the
job writes nothing. What already expired is never restored. OT v2 items (records with no claim) expire by computation.

### Settings: GET/PUT /api/compensation/settings -> `expiry` (also in GET compensation/config, read-only)
```json
"expiry": {
  "enabled": true,
  "validity": "month",                 // "month" | "days"
  "validityDays": 30,                  // 1..366, used when validity is "days": the deadline is E + N days
  "claimUntilDay": 8,                  // 0..28, month only: claim until this day of the next month (0 = end of the month)
  "carryForwardEnabled": false,        // month only; OFF since 2026-12-02 (owner)
  "carryFromDay": 29,                  // 1..31: earned on/after this day of the month ...
  "carryUntilDay": 2,                  // 1..28: ... also usable until this day of the next month
  "useDayInWindow": true,              // the used day must be a usable day (the earned month)
  "pendingStaysValid": true,           // false = a request still pending after the deadline is cancelled by the job
  "types": {"otAllowance": true, "otShift": true, "holidayWork": true, "balance": true},
  "appliesFrom": null,                 // "YYYY-MM-DD": compensation earned before it never expires
  // read-only
  "typeLabels": {"otAllowance": "OT late-in allowance (Type 1)", "otShift": "OT shift compensation (Type 2)",
                 "holidayWork": "Sunday / holiday work", "balance": "Compensation balance credits"},
  "ruleText": "Compensation earned in a month can be requested until the 8th of the next month, and used only on a day of the month it was earned in.",
  "examples": [{"earned": "2026-12-12", "claimBy": "2027-01-08", "useBy": "2027-01-08", "usableFrom": "2026-12-01",
                "usableUntil": "2026-12-31", "label": "Earned 12 Dec -> claim by 8 Jan, for a day in December"},
               {"earned": "2026-12-31", "claimBy": "2027-01-08", ...}],
               // built from the STORED values, this month's days (+ the carry days when it is on); claimBy null = never
               // expires; useBy = claimBy (kept for older screens); usableFrom / usableUntil null = any day
  "note": "Changes apply from the moment they are saved. Compensation that already expired is never restored: ...",
  "help": "..."
}
```
PUT `{"expiry": {...any of the editable keys...}}` (read-only keys sent back unchanged are ignored; `types` merges the keys
sent). 400 `{error}` with a sentence: validity not month/days, validityDays not 1..366, claimUntilDay not 0..28 ("Expiry:
the claim deadline (the day of the next month; 0 = the end of the month) must be between 0 and 28.", or "must be a whole
number" / "is required"), carryFromDay not 1..31 (or 1 with the carry on), carryUntilDay not 1..28, a non-boolean switch,
an unknown kind in types / a non-boolean type, appliesFrom not a date, an unknown key. A branch login: 403
`company_wide_settings`. Audited with every changed field (old / new), and `warnings` say what switching does (off:
nothing expires from now, nothing restored; pendingStaysValid off: waiting requests are cancelled after their deadline).

### Keys and statuses for the apps / HRMS
The expiry keys, everywhere an item / source / row has `expiresOn` (2026-12-02, additive; all null = no rule):
```json
{"expiresOn": "2026-12-08",          // = claimBy (the claim deadline; older clients read this)
 "claimBy": "2026-12-08",
 "usableFrom": "2026-11-01",         // the days it may be used on (null = any day)
 "usableUntil": "2026-11-30",
 "expiryLabel": "Claim by 8 Dec (for a November day)"}
```
- OT items (GET /api/employee/compensation/ot, GET /api/compensation/ot/balance): every item the keys above +
  `earnedMonth` ("2026-11"); status `expired` after the deadline (statusLabel "Expired on Tue 8 Dec"; `canClaim` false);
  blocks add `expired` (count).
- OT calendar (GET /api/employee/compensation/ot/calendar, the HR placement calendar): `source` carries the keys;
  `window.from/to` = the usable days (cut by the 45-back / 90-ahead placement window), `month.prev/next` never leave them,
  no month = the earned month when the current one is not usable (on 1 Dec a November item opens November; ?month=2026-12
  is a 400); days outside: status `outside_window`, label "Outside its window", `selectable` false, reason. An expired
  source: `source.canClaim` false, `refusalCode` "expired".
- Type 1 / Type 2 HR list rows (GET /api/compensation/ot): the keys, `claimStatus` "expired".
- Placement calendar source (every source with an earned day): the keys; balance source: each day capped by what the
  balance's credits allow on it (status `outside_window` when none).
- Holiday work: GET compensation/holiday-work/eligible and GET compensation/holiday-work/month day rows: the keys; an
  expired day is `claimable: false` with the sentence in `message`.
- GET /api/employee/compensation: `balanceExpiring` / `useBalance.expiring` [{shifts, expiresOn, claimBy, usableFrom,
  usableUntil, label: "Claim by 8 Dec (for a November day)", credits: [labels]}] (grouped by deadline; usableFrom /
  usableUntil null and label "Claim by 8 Dec" when the group's credits have different usable days);
  `useBalance.availableShifts` counts only what can still be asked for today; every OT / Sunday / holiday item the keys;
  every item `earnedMonth`. An OT item / worked Sunday or holiday whose deadline passed unclaimed: status `expired`
  (statusLabel "Expired on 8 Dec", claimable false); an `expired` ledger debit: a `redemption` item with status
  `expired`, title "Compensation expired: 1.00 shift", detail = its note (no longer "Compensation day taken").
- compDetail (every compensation request, compensation_detail.py): + `claimBy`, `usableFrom`, `usableUntil`,
  `expiryLabel` next to `expiresOn` (a use of the balance: its source credit with the latest deadline; Birthday
  Compensation: the birthday month, "Claim by 31 Oct (for an October day)").
- HR balance (GET /api/compensation/balance?employeeId=): `credits` [{key, ledgerEntryId, legacyCreditId, claimId, source,
  label, earnedOn, expiresOn, claimBy, usableFrom, usableUntil, expiryLabel, shifts, used, expired, reserved, left,
  free}], `expiring` [as above], `usableNow`; ledger entries: source `expired` (sourceLabel "Expired"), `expired` (bool),
  `expiresEntryId`, `expiresLegacyCreditId`.
- Error codes (400): `expired` (the deadline passed before the request), `day_outside_window` (the used day is not a
  usable day), plus the existing ones. Paths: POST employee/compensation/ot/claims, POST compensation/ot/assign, POST
  employee/compensation/claims (holiday work / OT old flow), POST employee/compensation/use, POST compensation/use, POST
  compensation/placements, POST compensation/balance/redeem, POST compensation/credits/<id>/redeem, POST
  compensation/ot/assign (records body: Assign -> Relaxation, reason in `skipped`, code `expired`).

### The month filter of the employee lists (2026-12-02, comp_month_view.py)
`GET /api/employee/compensation/ot?month=YYYY-MM`, `GET /api/employee/compensation?month=YYYY-MM`,
`GET /api/employee/compensation/claims?month=YYYY-MM` (with the existing status / kind filters). HR endpoints are unchanged.
- `?month=`: the items EARNED in that month, every status (history). Earned day: an OT item its OT date; the compensation
  page its `workDate`, else `date` (a redemption / expiry: its ledger date, a window: its day, a birthday: the birthday);
  a claim its `work_date` (a use of the balance: the day off).
- no month = the DEFAULT view: this month's items (and anything dated later: upcoming company windows, the next
  birthday) PLUS the previous month's still-OPEN items (claimable / available / detected, or a request still waiting)
  while today <= the previous month's claim deadline (the 8th). An item of an older month that never expires (no rule
  for it) and is still open stays too. After the 8th the previous month is history: pick it.
- every reply adds `view`; every item `earnedMonth` ("2026-11"); the item lists keep their shape and the blocks' counts
  (available, pending ...) are counted over the items listed.
```json
"view": {
  "month": "2026-12", "label": "December 2026", "isDefault": true,
  "previous": {"month": "2026-11", "label": "November 2026", "claimBy": "2026-12-08", "count": 3},
  "months": [{"key": "2026-12", "label": "December 2026", "count": 4},
             {"key": "2026-11", "label": "November 2026", "count": 12}]
}
// ?month=2026-11 (on 9 Dec): {"month": "2026-11", "label": "November 2026", "isDefault": false, "previous": null,
//                              "months": [same list]}
```
  `previous`: only in the default view, while the previous month's deadline has not passed AND something of it is
  listed (count > 0), else null; claimBy null = no rule (never expires). `months`: the months of the last 12 (this one and
  the 11 before) with any item, newest first, counted the way ?month= lists them (every status); the current month is
  always there (count 0 when empty). A production employee's reply: `view` with only the current month (count 0).
- 400 `{error: "month must be YYYY-MM (for example 2026-11).", code: "invalid"}` for anything else ("2026-13", "Nov",
  "2026-1", "2026-11-05").

### Dev data
First run (1 Dec 2026, the 2026-12-01 rule): one credit expired (a legacy Alternative Day credit earned 9 Oct, 1.00 shift,
1 employee); a second run wrote nothing. After 0209 (applied to UKTex_DB, 1 Dec 2026; stored row claimUntilDay 8, carry
off), read on 1 Dec by computation: Type 1 November 564 available + 1 waiting (claim by 8 Dec), October 13 given-back
expired and 199 automatic (history); Type 2 November 73 available; the 9 Oct expiry stays right (October's deadline was
8 Nov); nothing else due.


## Compensation — Birthday Compensation on a chosen date (birthday_compensation.py, birthday_compensation_service.py, birthday_compensation_views.py; migration 0186)

Owner brief 2026-11-25. A birthday that is NOT worked (no punch / approved leave) is still paid birthday leave on the day, automatically (unchanged). A birthday that IS worked (present, or a half day: a half day on the birthday counts as worked and nothing is automatic) no longer gives a 1.00 credit to claim: it gives **1.00 day of Birthday Compensation** the employee (mobile app / Employee Web App) or HR places on days of the **birthday month**, as a full day or a first / second half (two halves may go on two different dates). Each placement is a **use** (`BirthdayCompensationUse`), decided by the **Department Head, then HR** (approval workflow `birthday_compensation`, fixed, both steps mandatory). The final approval pays that day (or half) in the attendance like a Casual Leave; payroll reads it as it reads any paid day. Staff only. JSON is camelCase; employee endpoints also read snake_case bodies. Dates `YYYY-MM-DD`.

**Rules (the server enforces all of them; every refusal has a sentence to print and a code to branch on).**
- **Who / which birthday**: active staff with a date of birth; the birthday under the new birthday rule (`CompensationConfig.birthday_claims_apply_on`: from 1 Nov 2026 in production). A birthday whose 2026-11-19 credit claim is waiting or approved keeps it (state `credit_claim`, nothing to place); a rejected credit claim does not block placing. New birthday credit claims are refused (`POST /api/employee/compensation/claims` / `POST /api/compensation/claims` kind `birthday` → 400 `use_birthday_compensation`).
- **When**: as soon as the birthday is known to be worked (a punch on it: today's birthday can be placed once the employee has punched in), until the last day of the birthday month. What is not placed by then **lapses** (no carry). 29 Feb is the 28th in a common year.
- **Holds**: a waiting (`pending`) or `approved` use holds its days (1.00 full, 0.50 half) against the 1.00; a `rejected` or `withdrawn` one frees them.
- **Eligible dates** (`eligibleDates`, every day of the month with the portions it can take): a working day of the birthday month, never the birthday itself, never a Sunday / declared holiday / off Saturday (the shift's `saturday_off`), never before joining, never in a Payroll Done month, never a day that already holds Casual Leave (pending / approved, or proposed on the Attendance Edit page) or a compensation day off (an open `use_balance` claim). Still to come (`future`; `today` while it has no punch): full / first half / second half. Already passed: `absent` or `on_leave` → full / first / second; `half_shift` → the MISSED half or a full day (worked the morning → `second_half`, `full`; worked the evening → `first_half`, `full`; not known → all three); a day HR set by hand (`manual: true`) → `full` only; `present` → not eligible. A half already placed on the date (pending / approved) is taken (a full day takes both). Portions are also limited to what is left (0.50 left → halves only).
- **Approval**: the Department Head first (`DepartmentManager.can_approve_compensation`; never the employee's own request: an employee who is a head, or has no head who may approve compensation, cannot place it, 409 `no_hod`), then HR (approval right `birthday_compensation`, `hr_access`: an extra right on top of Edit on `compensation.leave.birthdays`; a role that never set it keeps "edit = approve"). Every approval re-checks: the date's payroll is not finalized, the OT / Compensation master switch is on, the birthday still shows as worked, and the day can still take that portion (e.g. worked meanwhile → refused) → 409 `use_refused` with the sentence. A rejection needs its reason (400 `remark_required`) and always works (even Payroll Done / switch off).
- **Applied** on HR's approval: a day that has come is worked out again at once (a day HR fixed by hand is released first: the approval is the newer decision); a future day is paid when it is computed. Full day → Present 1.00, no Late / Early-Out marks; a half → that half paid and the other half judged by the punches (worked → Present 1.00, not worked → Half Day 0.50), the covered half's mark lifted (first half: no Morning Late-In; second half: no Evening Early-Out). The day carries `compensationKind: "birthday_comp"` and `compensationNote` "Birthday compensation (birthday 5 Mar): the whole day paid, no leave balance used" (or "the first half paid" / "the second half paid"). One benefit per birthday: a birthday with an approved use is never ALSO paid birthday leave if its punches are corrected away later.
- **Switches**: placing needs the master switch, Settings → Compensation → Birthday and the `birthday_compensation` workflow on (403 `switched_off`); deciding what is already waiting does not need the Birthday switch or the workflow.

**Errors** `{error, code}`: `invalid` 400 (bad `useDate` / `portion` / ids, a reason over 500 characters), `not_staff` 403, `not_eligible` 400 (inactive, no date of birth, the date is not in the birthday month: "Birthday Compensation can only be placed in the birthday month (March 2026), so Monday 2 Apr 2026 cannot be chosen.", the birthday gives nothing to place: paid birthday leave / a day off / the old rule / not worked out yet), `not_yet` 400 (the birthday is still to come, or today with no punch), `lapsed` 400 (the month is over), `credit_claimed` 409 (an open 2026-11-19 credit claim), `nothing_left` 409 ("Only 0.50 day of Birthday Compensation is left to place: choose a first or second half.", or all of it placed), `date_not_allowed` 400 (the day's own reason, e.g. "Monday 2 Mar 2026: Comp BDC1 was present this day (a full day worked): there is nothing to make up.", "On Friday 6 Mar 2026 only a second half or full day can be placed."), `locked` 409 (Payroll Done), `already_placed` 409 (that half of that date is already placed), `switched_off` 403, `no_hod` 409, `not_found` 404, `not_pending` 400 (withdrawing a decided one), `not_yours` 403 (the employee withdrawing what HR placed, or HR what the employee placed), `withdrawn` 409 (deciding a withdrawn one). Decisions also answer the pipeline's own codes: `not_your_turn` 400 (HR before the head), `approval_not_allowed` 400 (already decided), `remark_required` 400, `approval_not_permitted` 403 (HR without the right), `use_refused` 409.

**The use row** (`use` below; the same for the employee, HR and the head, `canWithdraw` differs):
```json
{"id": 1, "kind": "birthday_compensation", "workflow": "birthday_compensation",
 "employeeId": 1, "employeeCode": "BDC1", "employeeName": "Comp BDC1", "department": "VFX Dept", "departmentId": 1,
 "designation": null, "branch": "BDC Head Office", "branchId": 2, "employmentType": "staff",
 "employee": {"id": 1, "employeeCode": "BDC1", "name": "Comp BDC1", "firstName": "Comp", "lastName": "BDC1",
              "department": "VFX Dept", "designation": null},
 "birthday": "2026-03-05", "birthdayText": "Thursday 5 Mar 2026",
 "useDate": "2026-03-03", "useDateText": "Tuesday 3 Mar 2026", "date": "2026-03-03", "weekday": "Tuesday",
 "portion": "first_half", "portionLabel": "First half", "days": 0.5,
 "status": "pending", "statusKey": "pending", "statusLabel": "Waiting for the Department Head",
 "reason": "Family function", "raisedByRole": "employee", "requestedBy": "Comp BDC1",
 "createdAt": "2026-11-25T12:21:14.504702+00:00",
 "hodReviewedBy": null, "hodReviewedAt": null, "hodReviewComment": null,
 "hrReviewedBy": null, "hrReviewedAt": null, "hrReviewComment": null,
 "reviewedBy": null, "reviewedAt": null, "reviewComment": null, "withdrawnBy": null, "withdrawnAt": null,
 "canWithdraw": true,
 "approval": {"workflow": "birthday_compensation", "label": "Birthday Compensation", "enabled": true,
              "steps": [{"roles": ["hod"], "mandatory": true, "label": "HOD", "index": 0, "state": "pending"},
                        {"roles": ["hr"], "mandatory": true, "label": "HR", "index": 1, "state": "waiting"}],
              "currentStep": 0, "waitingFor": ["hod"], "canAct": {"hod": true, "hr": false},
              "canReject": {"hod": true, "hr": false}, "hrTurn": false, "hrPermitted": true}}
```
`status`: `pending | approved | rejected | withdrawn`. `statusKey` tells the two waiting steps apart: `pending` (waiting for the Department Head, statusLabel "Waiting for the Department Head") | `pending_hr` ("Approved by the Department Head, waiting for HR") | `approved` ("Approved: first half paid on 3 Mar") | `rejected` ("Not approved") | `withdrawn` ("Withdrawn"). `reviewedBy / reviewedAt / reviewComment` = the latest decision of the trail; the `hod*` / `hr*` stamps are each step's. `canWithdraw`: employee → pending and raised by the employee; HR → pending and raised by HR; head → never.

**The entitlement** (`entitlement` below; GET of the employee and of HR):
```json
{"employeeId": 1, "employeeCode": "BDC1", "employeeName": "Comp BDC1", "department": "VFX Dept", "departmentId": 1,
 "designation": null, "branch": "BDC Head Office", "branchId": 2, "employmentType": "staff",
 "birthday": "2026-03-05", "birthdayText": "Thursday 5 Mar 2026", "weekday": "Thursday",
 "month": {"year": 2026, "month": 3, "label": "March 2026", "from": "2026-03-01", "to": "2026-03-31"},
 "state": "available", "stateLabel": "To place",
 "message": "You worked on your birthday (Thursday 5 Mar 2026): 1.00 day of Birthday Compensation to place on a day (or two halves) of March 2026, by 31 Mar. Unused compensation lapses when the month ends.",
 "worked": true, "dayStatus": "present",
 "days": {"total": 1.0, "held": 0.0, "used": 0.0, "available": 1.0, "lapsed": 0.0},
 "windowOpen": true, "lapsesOn": "2026-03-31", "canPlace": true, "placeMessage": null,
 "portions": [{"key": "full", "label": "Full day", "days": 1.0}, {"key": "first_half", "label": "First half", "days": 0.5},
              {"key": "second_half", "label": "Second half", "days": 0.5}],
 "uses": [],
 "eligibleDates": [
   {"date": "2026-03-03", "weekday": "Tue", "status": "absent", "label": "Absent", "selectable": true,
    "portions": ["full", "first_half", "second_half"], "suggested": "full", "reason": null, "worked": null,
    "firstPunch": null, "lastPunch": null, "manual": false, "halves": {"first": "08:30-13:00", "second": "14:00-17:30"},
    "placed": []},
   {"date": "2026-03-05", "weekday": "Thu", "status": "birthday", "label": "Birthday", "selectable": false, "portions": [],
    "suggested": null, "reason": "The birthday itself cannot be chosen: choose another day of March 2026.", "worked": null,
    "firstPunch": "08:30", "lastPunch": "17:30", "manual": false, "halves": null, "placed": []},
   {"date": "2026-03-06", "weekday": "Fri", "status": "half_shift", "label": "Half Day · worked the morning",
    "selectable": true, "portions": ["second_half", "full"], "suggested": "second_half", "reason": null,
    "worked": "morning", "firstPunch": "08:30", "lastPunch": "13:00", "manual": false,
    "halves": {"first": "08:30-13:00", "second": "14:00-17:30"}, "placed": []},
   {"date": "2026-03-08", "weekday": "Sun", "status": "off_day", "label": "Sunday", "selectable": false, "portions": [],
    "suggested": null, "reason": "A Sunday is already a day off: choose a working day.", "worked": null,
    "firstPunch": null, "lastPunch": null, "manual": false, "halves": null, "placed": []},
   {"date": "2026-03-16", "weekday": "Mon", "status": "future", "label": "Still to come", "selectable": true,
    "portions": ["full", "first_half", "second_half"], "suggested": "full", "reason": null, "worked": null,
    "firstPunch": null, "lastPunch": null, "manual": false, "halves": {"first": "08:30-13:00", "second": "14:00-17:30"},
    "placed": []}],
 "creditClaim": null, "approvalPath": "Employee or HR → HOD → HR", "workflowEnabled": true,
 "isStaff": true, "enabled": {"master": true, "birthday": true, "workflow": true, "canPlace": true}, "today": "2026-03-12"}
```
- `state`: `available` (something to place, the month open) | `placed` (all of it waiting / approved) | `lapsed` (the month is over: `days.lapsed` was never placed) | `upcoming` (still to come, or today with no punch) | `paid_leave` (not worked: the automatic paid birthday leave) | `credit_claim` (an open 2026-11-19 credit claim, `creditClaim` = `{id, status, shifts, workDate}`) | `off_day` | `old_rule` | `not_eligible` (switched off, no date of birth, not worked out yet ...). `stateLabel` / `message` are the words to print. `worked`: the birthday was worked (a punch on it) - true / false, null while it is still to come; `dayStatus` the birthday's stored attendance status.
- `days`: `total` 1.00 when worked (0 otherwise), `held` pending, `used` approved, `available` = what can still be placed (0 after the month), `lapsed` = what was never placed (only after the month).
- `canPlace` false → `placeMessage` says why (switched off, no Department Head who may approve compensation, nothing left, no day can take it any more ...). `eligibleDates` is filled for `available` / `placed` (empty otherwise); a day's `status`: `future | today | absent | on_leave | half_shift | present | holiday | birthday | off_day | not_joined | locked | casual_leave | compensation | none` (none = not worked out yet), `label` the words, `selectable` = `portions` not empty, `suggested` the portion to preselect, `reason` why it cannot be chosen (or why only halves), `worked` (half days), `halves` the clock times of each half on that day's shift, `placed` `[{id, portion, status}]` of the uses already on that date.
- `uses`: every use of this birthday (any status), oldest date first.

**Employee (employee token; an HR token gets 403; production: `isStaff: false`)**
- **GET `/api/employee/compensation/birthday?year=YYYY`** → the entitlement of the signed-in employee's birthday of that year (default this year's) + `isStaff`, `enabled {master, birthday, workflow, canPlace}`, `today`. The month's past days are worked out first (never a finalized month). Production: `{isStaff: false, message, state: "not_eligible", uses: [], eligibleDates: [], canPlace: false, enabled}`.
- **GET `/api/employee/compensation/birthday/uses?status=all|pending|approved|rejected|withdrawn`** → `{items: [use], total, isStaff}`, newest first (every birthday, at most 500).
- **POST `/api/employee/compensation/birthday/uses`** `{"useDate": "2026-03-03", "portion": "first_half", "reason": "Family function"}` (`reason` optional, ≤ 500; default "Birthday Compensation for my birthday, Thursday 5 Mar 2026.") → **201** the use (`raisedByRole: "employee"`). The birthday is the one whose month `useDate` is in. The Department Head is told (phone + WhatsApp Control's HOD message, deduped per employee + date + portion).
- **DELETE `/api/employee/compensation/birthday/uses/<id>`** → **200** the use with `status: "withdrawn"` (only a pending one the employee placed; audited).

**HR (`@require_hr`, branch-scoped: another branch's employee / use is 404; key `compensation.leave.birthdays`: View reads, Edit places / withdraws)**
- **GET `/api/compensation/birthday-compensation?employeeId=<id>&year=YYYY`** → the entitlement of that employee (the "Choose date for employee" dialog), worded for HR, + `isStaff`, `enabled`, `today`. The month is worked out first only for a login with Edit (a view-only read never writes). `employeeId` is required (400), unknown / out of branch 404.
- **GET `/api/compensation/birthday-compensation/uses?status=all|pending|waiting_hod|waiting_hr|approved|rejected|withdrawn&month=&year=&employeeId=&departmentId=&branchId=&q=&raisedBy=hr|employee&page=&pageSize=`** → `{items: [use], total, page, pageSize (default 50, max 200), summary: {byStatus: {pending, waiting_hod, waiting_hr, approved, rejected, withdrawn}, pendingDays, approvedDays}, enabled}`; newest first; `month` / `year` filter by `useDate`; `q` = name / code / reason words. The summary is of every row the other filters keep (the status tiles ARE the status filter).
- **POST `/api/compensation/birthday-compensation/uses`** `{"employeeId": 1, "useDate": "2026-03-16", "portion": "second_half", "reason": "At desk"}` → **201** the use (`raisedByRole: "hr"`, `requestedBy` the HR user). Same rules and refusals as the employee's; it still goes to the Department Head, then HR. The employee gets one phone notice ("Birthday Compensation placed for you", Phone Notify Control's Compensation switch).
- **GET `/api/compensation/birthday-compensation/uses/<id>`** → the use. **DELETE** → **200** the use withdrawn (only a pending one HR placed; the employee's own is rejected instead).
- **PATCH `/api/compensation/birthday-compensation/uses/<id>/decision`** `{"status": "approved" | "rejected", "comment": "..."}` → **200** the use. HR's step (after the head's: 400 `not_your_turn` before it). Needs Edit on `compensation.leave.birthdays` AND the approval right `birthday_compensation` (an extra right on top of Edit, like the other compensation decision; a role that never set it keeps "edit = approve"): otherwise 403 (`approval_not_permitted` from the view, or the permission middleware's refusal for a View-only login). The final approval pays the day (see Rules). Activity Logs: "Approved Birthday Compensation of <name> (<code>) for <date> (<part>)".

**Department Head (employee token of an active head)**
- **PATCH `/api/manager/birthday-compensation/<id>/status`** `{"status": "approved" | "rejected", "comment": "..."}` → **200** the use (after an approval `status` is still `pending`, `statusKey: "pending_hr"`, `approval.waitingFor: ["hr"]`). 403 `APPROVE_COMPENSATION_DISABLED` without `can_approve_compensation`, 403 outside the head's scope, 404 unknown, 409 `withdrawn`, 409 `use_refused`, 400 `remark_required`.

**Where it is listed (approval surfaces)**
- `GET /api/manager/pending-requests` adds `birthdayCompensationUses: [use]` (pending = what the head can decide now; `?status=approved|rejected|all` = history, withdrawn never listed); `totalPending` and `GET /api/manager/me` `pendingApprovalsCount` include it, plus `pendingBirthdayCompensationCount`.
- Mobile Approvals history: category `birthday_compensation` (aliases `birthdayCompensation`, `birthday`), behind `can_approve_compensation`: `GET /api/manager/requests/summary`, `GET /api/manager/requests?category=birthday_compensation&status=pending|approved|rejected` (approved includes "approved by you, waiting for HR").
- MD portal HOD approvals (`/api/md/approvals/hods/<id>`, `POST .../decide {kind: "birthday_compensation", id, decision, comment}`): kind `birthday_compensation`, group `other`, `requested.label` "Placed on".
- HR Requests hub (`GET /api/hr-requests`): kind `birthday_compensation` ("Birthday Compensation", mode `quick`: Approve / Reject call the HR decision endpoint above, `extra.decisionPath`), module `compensation.leave.birthdays`, Requests key `requests.list.birthday_compensation`, the date filter by `useDate`, `requested.label` "Placed on", withdrawn ones never listed; `canApprove` = the approval right. The HoD's tab / reminders list it as category `birthday_compensation`.
- The 45-day automatic rejection (Settings → Auto-Reject Requests) covers it: HR's stamps "Automatic rejection", phone notice only.
- `GET /api/approval-summary` / Approval Workflow Control: workflow `birthday_compensation`, path "Employee or HR → HOD → HR", fixed (steps cannot be edited; it can be switched off: new placements stop, waiting ones can still be decided). `GET /api/employee/hod` approvals list it (staff only).
- Notifications: the head's "waiting for your approval" (type `birthday_compensation`, Approvals → Birthday Compensation), the employee's step notice after the head approves (type `birthday_compensation`, source `approval_progress`), the final approval / rejection on WhatsApp and the phone through the shared "Approval - Approved / Rejected" templates (`whatsapp_approvals`, module `birthday_compensation`, request type "Birthday Compensation"; no new Meta template), View → the employee's Compensation page.

**What else changed**
- **`GET /api/compensation/birthdays`** (the HR Birthdays list): a worked birthday with no credit claim waiting / approved now has `outcome` `comp_to_place` ("Worked: Birthday Compensation to place") | `comp_placed` ("Birthday Compensation placed") | `comp_lapsed` ("Birthday Compensation lapsed") instead of `credit_claimable` / `credit_rejected` (`credit_pending` / `credit_approved` stay for old claims; `outcomeCounts` / `outcomeLabels` / the `outcome` filter know the new values). Every row adds `birthdayCompensation` and `canPlace`, and `claimable` is always false:
```json
"birthdayCompensation": {"state": "placed", "label": "Placed: 3 Mar (first half, approved), 16 Mar (second half, pending)",
  "total": 1.0, "held": 0.5, "used": 0.5, "available": 0.0, "lapsed": 0.0, "windowFrom": "2026-03-01", "lapsesOn": "2026-03-31",
  "windowOpen": true,
  "uses": [{"id": 1, "useDate": "2026-03-03", "portion": "first_half", "portionLabel": "First half", "days": 0.5,
            "status": "approved", "statusKey": "approved", "statusLabel": "Approved: first half paid on 3 Mar"},
           {"id": 2, "useDate": "2026-03-16", "portion": "second_half", "portionLabel": "Second half", "days": 0.5,
            "status": "pending", "statusKey": "pending", "statusLabel": "Waiting for the Department Head"}]},
"canPlace": false
```
  (`state` `available | placed | lapsed | credit_claim | null`; null = the birthday gives nothing to place.)
- **`GET /api/employee/compensation`**: a worked birthday with no open credit claim is the item `{key: "bdc-<birthday>", kind: "birthday_compensation", group: "birthday", status: "available" | "placed" | "lapsed", title, detail, shifts: 1.0, birthdayCompensation: {...as above}, canPlace, claimable: false, claimKind: null}`; a waiting / approved credit claim keeps its `birthday_credit` item. New status labels `placed` "Placed", `lapsed` "Lapsed".
- **Compensation report** (`GET /api/compensation/reports?type=birthday`): the `comp_*` outcomes are `approved` (all of it approved), `pending` (something waiting) or `not_applied` (nothing placed yet / lapsed), `assignedBy` "Birthday Compensation".
- **Attendance day records**: `compensationKind` may be `"birthday_comp"` (with the note above); reports that look for "birthday" in the marker count it as a paid birthday day.
- **`GET /api/attendance/daily`** (the punch-based daily list): a day Birthday Compensation pays with no punch reads `on_leave` with `compensationKind: "birthday_comp"` and its note (like a paid birthday leave), never Absent.

## Compensation — Sunday / holiday work as Type 2 items, Birthday deadline, expired debits (2026-12-02)

Backend: `backend/api/off_day_work.py` (detection, value, rows), `ot_claims.py` / `ot_claims_views.py` (items, calendar,
`create_off_day_claim`), `compensation_claims.py` (old path closed, system value, approval re-check),
`holiday_work_views.py` (HR raise / eligible), `compensation_placement*.py` (HR placements), `employee_compensation_views.py`
(the compensation page), `birthday_compensation*.py` (deadline), `overtime.py` (`run_detection_job` -> `offDay`), migration
`0211_off_day_work`. Tests: `tests_off_day_work.py`.

**Owner rules (2026-12-02).** (1) A worked Sunday / declared holiday / off Saturday (staff) is valued by the SYSTEM: the
day's stored shifts (`AttendanceDayRecord.shifts_earned`, the engine's punch attribution incl. night shifts) rounded DOWN
to a quarter, at most 1.00; below 0.25 nothing. The employee claims ONLY that value, whole, on a chosen day, through the
apps' existing Type 2 screens; the Department Head THEN HR approve (also when HR raises it). (2) Validity: earned in month
M, used only on a day of M, requested until day N of M+1 (`expiry_claim_until_day`, 8) - unchanged for Sunday / holiday;
Birthday Compensation moves to the same deadline (below). (3) No Department Head: unchanged (employee claims refused
`no_hod`; HR's legacy raise still raises with a warning). Days before `CompensationConfig.off_day_claims_from` (1 Oct 2026,
`db_default`) keep the earlier holiday-work rules (a chosen 0.25..1.00, the Department Head alone).

**Model.** `OvertimeRecord.ot_type = "off_day"`: ONE row per worked off day (status `detected`, `suggested_shifts` = the
value, `ot_minutes` 0, `shift_end_time` null, `last_punch_out` = the day's last punch). NOT overtime: hidden from
`OvertimeRecord.objects` (`OvertimeRecordManager`; every OT list / payroll / report / MD reader keeps using it), read with
`OvertimeRecord.all_objects`. Kept in step by `off_day_work.sync_off_days` (the 15-min OT job: last 90 days; the
employee's own `GET /employee/compensation/ot`; every HR raise / claim / approval through `ensure_record`): created,
value refreshed, removed when the day no longer qualifies; never while a waiting / approved claim names it. Gated by the
master switch + `holiday_work_enabled`. The claim is a **`holiday_work` HolidayWorkClaim** naming the row
(`overtime_record`), `shifts = use_shifts = value`, `use_date` = the chosen day, `hr_step = true` (workflow
`compensation_placement`), so the ledger credit is source `holiday_work`, the debit `redemption` on `use_date`, the report /
payroll calendar / compType say Sunday / Holiday work, and both apps' HOD screens render it as Sunday / holiday work.

**Employee API (no app change).** `GET /api/employee/compensation/ot` `shift.items[]` also lists every worked off day
(newest first, with the Type 2 items):

```json
{"type": "shift", "source": "overtime:812", "recordId": 812, "shifts": 1.0, "workDate": "2026-11-22",
 "extraMinutes": null, "shiftEnd": null, "lastPunch": "17:30", "lastPunchNextDay": false,
 "status": "available", "statusLabel": "Sunday work", "useDate": null,
 "expiresOn": "2026-12-08", "claimBy": "2026-12-08", "usableFrom": "2026-11-01", "usableUntil": "2026-11-30",
 "expiryLabel": "Claim by 8 Dec (for a November day)", "earnedMonth": "2026-11", "claim": null,
 "canClaim": true, "canUseToday": false, "title": "Sunday work 1.00 · worked Sun 22 Nov",
 "offDay": true, "workKind": "sunday", "workLabel": "Sunday work", "holidayName": null, "compType": "sunday",
 "suggestedShifts": 1.0}
```

`statusLabel` names the day only while `available` ("Sunday work" | "Holiday work: <name>" | "Off Saturday work"); waiting /
placed / expired keep the Type 2 words ("Waiting for your Department Head", "Approved by your Department Head, waiting for
HR", "Approved: given on ...", "Expired on 8 Nov"). Statuses: `available | pending_hod | pending_hr | placed | credited`
(an older dateless credit) `| expired`. October 2026 Sundays are `expired` items. A day with ANY holiday_work claim (the
row's own, or an older one of the same date) shows that claim and `canClaim: false`. Additive on every Type 2 item:
`offDay` (false for OT). `shift.enabled` = Type 2 on OR (holiday work on and an off-day item listed).
`GET .../ot/calendar?source=overtime:<id>`: like a Type 2 value (only days taking ALL the value; earned month only;
`approvalPath` "Your Department Head, then HR"); `source` adds `offDay`, `workLabel`, `suggestedShifts`.
`POST .../ot/claims {source:"overtime:<id>", useDate, reason?}` -> 201 `{claim, message: "Sent to <HOD> for approval, then
HR."}`; codes as Type 2 (`already_claimed` 409, `no_hod` 409, `day_outside_window`, `day_not_eligible`, `locked`,
`expired`, `not_eligible`, `switched_off` 403: holiday work off or the `compensation_placement` workflow off).
The claim on the HOD lists (`for_role="hod"`): `kind "holiday_work"`, `dayKind "sunday"`, `hrStep true`, `useDate`,
`useShifts`, `overtimeRecordId`, `overtime: null`, `stage "hod"|"hr"`, `reason` prefixed "Sunday work: 1.00 shift given on
Tuesday 24 Nov 2026 (the Department Head, then HR): ...", `compDetail.typeLabel` "Sunday work" / "Holiday work".

**The old free-value path is closed (from off_day_claims_from).** `POST /api/employee/compensation/claims {kind:
"holiday_work"}` -> 400 `use_ot_shift_claims` ("Sunday / holiday work is now claimed under Claims > OT shift (Type 2) ...").
`GET /api/employee/compensation` (and the mobile year history): the `hwd-<date>` item is `claimable: false`, status
`available`, `statusLabel` "Claim it under OT shift (Type 2)", `claimMessage` the pointer sentence, `suggestedShifts` /
`shifts` = the value, additive `claimIn: "ot_shift"`, `offDay: true` (below a quarter: status `not_applicable`,
"Less than a quarter shift"). A placed `hw-<id>` item's detail names the chosen day; one waiting for HR has status
`pending` + statusLabel "Approved by your Department Head, waiting for HR".

**HR.** `POST /api/compensation/holiday-work` (legacy raise, dateless credit): `shifts` omitted -> each employee's
system value; a different value -> 400 (`problems[].code = "system_value"`); the claim names the row and is `hr_step`
(Department Head, then HR: HR decides with `PATCH /api/compensation/placements/<id>/decision` / the Requests hub); 403
`switched_off` while `compensation_placement` is off. `GET /api/compensation/holiday-work/eligible?date=`: adds
`systemValue` (bool), `approvalPath`, and per employee `suggestedShifts` (null = below a quarter -> `eligible: false` with
the reason) and `shiftsEarned`. `POST /api/compensation/claims {kind:"holiday_work"}` (on behalf): the system value only
(`system_value` 400 for another), `hr_step`. Placements: source `holiday_work:<date>` (or `overtime:<off_day id>`) has
`creditFixed: true`, `wholeValue: true`, `suggestedShifts`, `total = left = value`; the calendar offers only days taking the
whole value; `POST /api/compensation/placements` needs `shifts = value` (`whole_value` 400) and `creditShifts`, if sent,
`= value` (`system_value` 400). `POST /api/compensation/ot/assign {source:"overtime:<off_day id>"}` raises the same PENDING
claim (Department Head, then HR; never applied at once). `GET /api/compensation/ot/balance` lists the off-day items too.
Approval re-check: a claim whose day now gives less than its shifts is refused (409 `claim_refused`).

**Birthday Compensation deadline.** `birthday_compensation.claim_deadline(birthday)` = day N of the month after the
birthday month (N = `expiry_claim_until_day`, 8; 0 = the month's last day). Requests (placements) are accepted until it;
the placed days stay inside the birthday month; what is not placed lapses from the next day (state `lapsed`, code
`lapsed`). `lapsesOn` (entitlement, HR Birthdays `birthdayCompensation`, employee item) now = that deadline; additive
`claimBy` (same) and `windowTo` (the month's last day; `month.to` on the entitlement). compDetail of a use: `claimBy` /
`expiresOn` = the deadline, `usableFrom` / `usableUntil` = the birthday month, `expiryLabel` "Claim by 8 Dec (for a November
day)". A December birthday stays the default of `GET /api/employee/compensation/birthday` (and is listed on the
compensation page) until its January deadline.

**`expired` debits are never a day used.** `comp_expiry`'s `expired` ledger debits no longer top a day up
(`compensation_engine.build_context`), count in `compensation_apply.granted_for_day` / the placement calendar's granted map,
appear as HR report `redemptions`, or count in the mobile year history's `takenThisYear`; `balance_figures` reports them as
`expired` (balance = earned - used - expired; `used` no longer includes them; `figures_json` adds `expired`).
`GET /api/compensation/balance` (the list) also adds `summary.expired` (every listed employee's expired shifts).

**HRMS Available / Applied / Redeemed tabs (2026-12-02, additive, read-only).** `GET /api/compensation/claims?status=applied`
= pending OR rejected (submitted and not given; the summary still ignores the status filter).
`GET /api/compensation/birthday-compensation/uses?status=applied` = every use not approved (pending, rejected, withdrawn).
Every Birthday Compensation use (`use_json` / `uses_json`, all endpoints) adds `hodName`: the employee's Department Head
(`holiday_work_views.hod_names`, read once per list; null when none is assigned).

## Compensation request details (2026-12-02)

Owner brief 2026-12-02: when a Department Head or HR reviews a compensation request (and when the employee looks at their own), every platform shows the SAME complete details. The backend builds ONE block, **`compDetail`**, in `api/compensation_detail.py` (nothing else builds it) and adds it **additively** to every row / detail listed below; nothing was removed or renamed. No migration. A block that cannot be built is `null` (logged): a client then keeps its old view (tolerant parsing).

Covered: every `HolidayWorkClaim` kind (holiday_work → `sunday_work` / `holiday_work`, ot_allowance, ot_shift incl. HR's hr_step placements, birthday → `birthday_credit`, use_balance incl. HR placements from a credit / the balance) and every `BirthdayCompensationUse` (`birthday_compensation`).

### Shape

```
compDetail: {
  type: "ot_allowance" | "ot_shift" | "sunday_work" | "holiday_work" | "birthday_credit" | "birthday_compensation" | "use_balance",
  typeLabel: "OT allowance (Type 1)" | "OT shift compensation (Type 2)" | "Sunday work" | "Holiday work" | "Birthday credit" |
             "Birthday Compensation" | "Compensation day off (from balance)",
  earned: {date, label}                      // "OT on Mon 16 Nov 2026" | "Worked on Sun 23 Nov 2026" | "Birthday on 12 Nov 2026"
        | {date, label, sources: [{date, label, shifts}]}   // use_balance: "From the balance (earned on Sun 23 Nov 2026)"
  requested: {date, label "Wed 3 Dec 2026", portion: "full"|"first_half"|"second_half"|null, shifts: number|null} | null,
  submittedAt,                               // ISO, +05:30, to the second
  submittedBy: {name, role: "employee"|"hr"}, raisedByRole,
  reason: string | null,                     // as written (NOT the HOD-prefixed `reason` of the claim row)
  why: string,                               // "Worked 2 h 40 min past the shift end 19:00 (last punch 21:40)", "Punched 09:02-18:10 on a Sunday"
  value: {shifts: number|null, minutes: number|null, text},   // "0.50 shift" | "30 min late-in allowance" | "1.00 day"
  evidence: {
    earnedDay: {date, shift: {name, start, end}|null, status, statusLabel, firstPunch, lastPunch, punches[], extraMinutes, note} | null,
    requestedDay: {date, status, statusLabel, firstPunch, lastPunch, punches[], isLate, lateMinutes, earns, note, shift} | null
  },
  status: "pending" | "approved" | "rejected" | "withdrawn" | "expired", statusLabel,
  stage: "Waiting for the Department Head" | "Waiting for HR" | "Waiting for the Department Head or HR" | null,
  trail: [{role, roleLabel, name, action: "submitted"|"approved"|"rejected"|"assigned"|"withdrawn"|"cancelled", at, comment}],
  decidedAt, remarks,
  expiresOn: date | null,                    // = claimBy, the claim deadline (2026-12-02)
  claimBy: date | null, usableFrom: date | null, usableUntil: date | null,
  expiryLabel: string | null                 // "Claim by 8 Dec (for a November day)"
}
punch: {time "HH:MM", type: "in"|"out"|"ot", source, sourceLabel, counted}
```

Additive beyond the brief's shape: `requested.shifts`, `requestedDay.shift`, `punch.counted`, and the stage text "Waiting for the Department Head or HR" (a pipeline step HR configured for either role).

What each part is, exactly:

| Part | Where it comes from |
|---|---|
| `type` | the claim kind; holiday_work = `sunday_work` on a Sunday that is no declared holiday, else `holiday_work` (declared holiday, off Saturday) |
| `earned` | the OT date / the day worked / the birthday. use_balance: the credits it takes — the source claim HR placed it from, else the balance's credit book (`comp_expiry.credit_book`: what an approved use consumed, what a waiting one holds; a rejected use takes nothing: `sources: []`, `date: null`, label "From the balance"); `date` = the oldest source day |
| `requested` | ot_allowance: `useDate`, or (an older dateless allowance) the next working day after the OT date (Sunday / declared holiday / off Saturday skipped, 10 days look-ahead, as `appliesOn`); a credit placed at once: `useDate` + `useShifts`; use_balance: the day off + its shifts; Birthday Compensation: the use date + portion. `portion` is "full" when the shifts are 1.00, else null (a claim does not say which half); `requested` is null for every other claim |
| `why` | OT: the OT record (`ot_minutes`, `shift_end_time`, `last_punch_out`, "on the next day" past midnight); without the record, the stored day's `ot_extra_minutes`, else "The overtime record of … is no longer on record (the punches were corrected)". Holiday / Sunday / birthday: the punches ("Punched 09:00-17:00 on a Sunday", "… on a holiday (Diwali)", "… on an off Saturday", "… on the birthday (Thu 12 Nov 2026)", "Punched in at 16:20 (no later punch) …", "Marked Present …" for a day HR set without punches, "No punches on record …"). use_balance: "A day off taken from the compensation balance (0.50 shift: Sunday worked on Sun 23 Nov 2026)" |
| `value` | ot_allowance: `{shifts: null, minutes, "30 min late-in allowance"}`; other claims: `{shifts, minutes: null, "0.50 shift"}` (the credit, or the shifts used); Birthday Compensation: `{shifts: days, minutes: null, "0.50 day"}` |
| `evidence.*Day` | the stored `AttendanceDayRecord` (status, first / last punch, `is_late`, `shifts_earned` → `earns`, `ot_extra_minutes` → `extraMinutes`; OT kinds: the OT record's minutes) and every punch of that date: `AttendanceLog` (IN / OUT by position, as the calendar), the On-Duty punches still with HR or turned down (`counted: false`, "On-Duty (awaiting HR)"), the On-Duty OT punches (`type: "ot"`, "OT Punch n", `counted: false`). No stored day: `status: null`, "Not worked out yet" (first / last punch then from the punches). A day still to come: `status: "future"`, "Still to come", no punches, `isLate` / `lateMinutes` / `earns` null. `lateMinutes`: minutes past start + grace of the shift in force (0 when not late, null without a punch). `note`: "Set by HR: …", "The day is still running", the day's compensation note, "Last punch 00:14 on the next day" (OT). `shift`: the assignment in force that day (custom times applied). use_balance: the earned day is shown only when all its sources are from one day |
| `status` | the stored status; `expired` = rejected by the claim-window job (`comp_expiry.SYSTEM_ACTOR`, a `system` trail entry); `withdrawn` only on Birthday Compensation (a withdrawn claim is deleted) |
| `statusLabel` | `compensation_claims.status_label` / `birthday_compensation.status_label` (unchanged); "Expired: cancelled when its claim window ended"; "Withdrawn" |
| `stage` | pending only: who holds the step under the pipeline in force (`holiday_work`, `compensation_placement` for hr_step claims, `birthday_compensation`) |
| `trail` | "submitted" (who raised it, `created_at`) + every decision of `approval_trail` (role hod / hr / system; HR's "Assigned by HR …" approval = `assigned`; a system rejection = `cancelled`) + `withdrawn` (Birthday Compensation: by the one who raised it). A claim decided before the trail existed (`approval_trail` null) shows its `reviewed_by` stamp with `role: null`. Times in +05:30 |
| `decidedAt` / `remarks` | when it reached its final state (null while pending); the latest decision remark (falls back to `review_comment` / `hr_review_comment` / `hod_review_comment`) |
| `expiresOn` | the claim deadline (`comp_window`, Settings → Compensation → expiry; since 2026-12-02 the 8th of the next month by default) of what was earned: otAllowance / otShift / holidayWork by the work date; use_balance: the latest deadline among its sources (null when one has none); a birthday credit: null; Birthday Compensation: the birthday month's last day (its own rule) |
| `claimBy` / `usableFrom` / `usableUntil` / `expiryLabel` | (2026-12-02) claimBy = expiresOn; the days it may be used on (the earned month; null = any day); "Claim by 8 Dec (for a November day)". use_balance: those of the source credit with the latest deadline; Birthday Compensation: the birthday month, "Claim by 31 Oct (for an October day)"; all null when expiresOn is |

Never in it: any salary / money figure. Nothing here writes.

### Where it is (key path)

| Endpoint | Key |
|---|---|
| `GET /api/employee/compensation/claims` (+ its POST answers, POST `/api/employee/compensation/use`) | `items[].compDetail` / `compDetail` |
| `GET /api/employee/compensation/ot` (and HR's `GET /api/compensation/ot/balance`) | `allowance.items[].claim.compDetail`, `shift.items[].claim.compDetail` (`claim` null = no claim) |
| POST `/api/employee/compensation/ot/claims` | `claim.compDetail` |
| `GET /api/employee/compensation/birthday/uses` (+ POST / DELETE answers) | `items[].compDetail` / `compDetail` |
| `GET /api/employee/compensation/birthday`, `GET /api/compensation/birthday-compensation` | `uses[].compDetail` |
| `GET /api/manager/pending-requests` | `holidayWorkClaims[].compDetail`, `birthdayCompensationUses[].compDetail` |
| `GET /api/manager/requests?category=holiday_work` / `birthday_compensation` | `items[].compDetail` |
| `PATCH /api/manager/holiday-work/<id>/status`, `PATCH /api/manager/birthday-compensation/<id>/status` | `compDetail` |
| `GET /api/md/approvals/hods/<id>` (MD portal HOD approvals) | `items[].compDetail` on kinds `holiday_work` and `birthday_compensation` only (absent on the others) |
| `GET /api/compensation/claims`, `GET /api/compensation/claims/<id>` (+ POST answers; `pendingUses` of the balance) | `items[].compDetail` / `compDetail` / `pendingUses[].compDetail` |
| `GET /api/compensation/holiday-work` (+ `/<id>`) | `results[].compDetail` / `compDetail` |
| POST `/api/compensation/placements`, PATCH `/api/compensation/placements/<id>/decision` | `claim.compDetail` |
| `GET /api/compensation/placements/calendar` | `placements[].compDetail` |
| `GET /api/compensation/birthday-compensation/uses` (+ `/uses/<id>`, POST, DELETE, `/decision`) | `items[].compDetail` / `compDetail` |
| `GET /api/hr-requests` (paged or not, `focusItem` too) | `items[].compDetail` on kinds `holiday_work`, `compensation_placement`, `birthday_compensation` only (absent on the others) |

Cost: a list reads every block at once (`compensation_detail.details_for`): the employees / OT records / source credits a list did not select, the compensation config, the balance's credit book (only when a use of the balance as a whole is listed: 4 queries), the shift assignments, the holidays, then the stored days, punches, held On-Duty punches and On-Duty OT punches of every (employee, date) — about 10-16 queries whatever the number of rows (inside one savepoint when the caller is already in a transaction). A detail / decision answer reads its own block the same way. `comp_expiry.Credit` gained `used_by` ([(claim id, shifts)] of the counted debits that consumed it; additive, read-only).

Sample (an OT allowance placed on a date, waiting for the Department Head; two of its four punches shown):

```json
{"type": "ot_allowance", "typeLabel": "OT allowance (Type 1)",
 "earned": {"date": "2026-11-05", "label": "OT on Thu 5 Nov 2026"},
 "requested": {"date": "2026-12-02", "label": "Wed 2 Dec 2026", "portion": null, "shifts": null},
 "submittedAt": "2026-12-01T09:50:47+05:30", "submittedBy": {"name": "SURYA M", "role": "employee"}, "raisedByRole": "employee",
 "reason": "Worked until 20:00 on Thursday 5 Nov 2026 (60 minutes past the shift end). The 30 min late-in allowance is placed on Wednesday 2 Dec 2026.",
 "why": "Worked 1 h past the shift end 19:00 (last punch 20:00)",
 "value": {"shifts": null, "minutes": 30, "text": "30 min late-in allowance"},
 "evidence": {
  "earnedDay": {"date": "2026-11-05", "shift": {"name": "Regular shift mens", "start": "09:00", "end": "19:00"},
                "status": "present", "statusLabel": "Present", "firstPunch": "09:03", "lastPunch": "20:00",
                "punches": [{"time": "09:03", "type": "in", "source": "biometric:HO", "sourceLabel": "Biometric", "counted": true},
                            {"time": "20:00", "type": "out", "source": "biometric:HO", "sourceLabel": "Biometric", "counted": true}],
                "extraMinutes": 60, "note": null},
  "requestedDay": {"date": "2026-12-02", "status": "future", "statusLabel": "Still to come", "firstPunch": null, "lastPunch": null,
                   "punches": [], "isLate": null, "lateMinutes": null, "earns": null, "note": "Still to come",
                   "shift": {"name": "Regular shift mens", "start": "09:00", "end": "19:00"}}},
 "status": "pending", "statusLabel": "Waiting for the Department Head", "stage": "Waiting for the Department Head",
 "trail": [{"role": "employee", "roleLabel": "Employee", "name": "SURYA M", "action": "submitted", "at": "2026-12-01T09:50:47+05:30", "comment": null}],
 "decidedAt": null, "remarks": null, "expiresOn": "2026-12-08", "claimBy": "2026-12-08", "usableFrom": "2026-11-01",
 "usableUntil": "2026-11-30", "expiryLabel": "Claim by 8 Dec (for a November day)"}
```

Tests: `api/tests_compensation_detail.py` (every kind, every endpoint family above, the MD portal, a fixed query count).

## Company Documents: Salary Slip & Document Theming Settings

- **GET `/api/document-settings`** — Lists the per-document-type `CompanyDocumentSettings` theming rows (colors, heading style, watermark, footer tagline) for every doc type. **Auth: `@require_auth`.**
- **GET/PUT `/api/document-settings/\<str:doc_type\>`** — GET returns one doc type's theming settings; PUT updates them (primary/accent color, heading style, watermark, footer tagline, logo override) but is internally gated to HR only (`is_hr(request)` check returns 403 otherwise, even though the decorator is `@require_auth`). **Auth: `@require_auth` decorator, with an internal `is_hr` check restricting PUT to HR.**
- **GET `/api/document-settings/\<str:doc_type\>/preview`** — Renders a sample PDF (offer letter, experience letter, resignation letter, or salary slip) using a synthetic dummy employee/slip, so HR can preview theme changes without touching real records. **Auth: `@require_hr`.**
- **GET `/api/salary-slips/\<int:pk\>/pdf`** — Renders the full reportlab Salary Slip PDF for one `SalarySlip`, enforcing that an employee-token caller can only fetch their own slip and that the slip's employee is within the caller's branch scope. **Auth: `@require_auth`** (with employee-ownership and branch-scope checks inside).

## Company Documents: Offer Letter

- **GET `/api/employees/\<int:employee_id\>/offer-letter/pdf`** — Renders a reportlab-generated Offer Letter PDF for a real employee record, using query-param overrides (`joiningDate`, `probationMonths`, `workingHours`, `ctcNote`) merged with employee/company data; returns inline or attachment depending on `?preview`. **Auth: `@require_hr`.**
- **POST `/api/employees/\<int:employee_id\>/offer-letter/email`** — Builds the same offer letter PDF and emails it (via configured SMTP) to the employee's email or an explicit `toEmail`; fails with 400 if SMTP isn't configured. **Auth: `@require_hr`.**
- **POST `/api/employees/\<int:employee_id\>/offer-letter/whatsapp`** — Sends the offer letter PDF as a WhatsApp document via `whatsapp_service.send_document`, logging the send under the requesting HR user. **Auth: `@require_hr`.**

## Company Documents: Experience Letter

- **GET `/api/employees/\<int:employee_id\>/experience-letter/pdf`** — Renders a Work Experience Certificate PDF, with optional overrides for last working date/certificate number/nature of work/performance note. **Auth: `@require_hr`.**
- **POST `/api/employees/\<int:employee_id\>/experience-letter/whatsapp`** — Sends the experience letter PDF via WhatsApp. (Note: there is no experience-letter/email endpoint in this codebase.) **Auth: `@require_hr`.**

## Growth: Promotions

- **GET/POST `/api/promotions`** — GET lists `Promotion` history rows (filterable by employee/code); POST records a promotion (new department/designation, effective date) and immediately applies the change to the `Employee` record itself. **Auth: `@require_hr`.**
- **DELETE `/api/promotions/\<int:pk\>`** — Deletes one promotion history record (does not revert the employee's department/designation). **Auth: `@require_hr`.**

## Growth: Salary Increments

- **GET `/api/increments/summary`** — Returns one employee's salary picture: current salary, initial salary (baseline before first increment), total increment amount, and full `SalaryIncrement` history. **Auth: `@require_hr`.**
- **POST `/api/increments`** — Adds a salary increment by percent or flat amount, updates `emp.salary_amount`, and preserves `initial_salary` as the baseline on first use. **Auth: `@require_hr`.**
- **GET `/api/increments/dashboard`** — Company-wide increment analytics: total increments/employees incremented, average percent, department-wise breakdown, and top/recent increments. **Auth: `@require_hr`.**

## Bonus Management (api/bonus/, urls_bonus.py; 2026-12-04, migration 0216)

`<c>` = `staff` | `production`. Every endpoint is `@require_hr`, branch-scoped and gated by the permission middleware on `bonus.<c>` (view for GET, edit for writes; `/api/bonus-settings/<c>` on `settings.bonus.<c>`).
- **GET `/api/bonus/summary`** — The hub: per category the login may open, `rules`, `currentYear`, the current and two previous `years` (`generated`, `status`, `employees`, `total`, `byStatus`), a live `preview` while the current year has no register, `canEdit`, `canOpenSettings`.
- **GET `/api/bonus/<c>?financialYear=`** — The register (`results` with `category`, `daysWorked`, `leftDuringYear`, `statusChangedAt/By`), `fyOptions`, `currentYear`, `fyMonths`, `rules`.
- **GET `/api/bonus/<c>/calculate?financialYear=`** — Live preview (nothing saved): rows with `eligible`, `reason`, `notes`, `daysWorked`, `minDaysWorked`, `meetsMinDays`, `base`; totals and `leavers`.
- **POST `/api/bonus/<c>/generate`** `{financialYear}` — Writes the register; Paid rows are kept as they are. Answers `{generated, keptPaid}`. Activity Log `create bonus`.
- **PATCH `/api/bonus/<c>/<id>`** `{status?, notes?, note?}` — A status change needs the `bonus_status` approval; it adds a `BonusStatusChange` and an Activity Log entry (old -> new). **GET `/api/bonus/<c>/<id>/history`** lists the changes.
- **GET `/api/bonus/<c>/export?financialYear=`** — Excel of that category's register.
- **GET/PUT `/api/bonus-settings/<c>`** — GET: `scope` (company | branch), `settings` (effective), `company`, `defaults`, `branchOwn`, `warnings`, `fyMonths`, `updatedAt/By`. PUT: any of `percent, minPercent, maxPercent, wageCeiling, eligibilityCeiling, minDaysWorked, enforceMinDays, fyStartMonth, base, includeLeavers, rounding`; 400 `{error, problems[]}` on a bad value (rate outside the band when the rate or band changes, min > max, unknown key); a branch login writes `BonusBranchOverride`. Activity Log `update settings` with `old_values` / `new_values`.
- Legacy, kept for old clients: `GET /api/bonus/calculate`, `POST /api/bonus/generate`, `GET /api/bonus`, `PATCH /api/bonus/<id>`, `GET /api/bonus/export` (both categories, each employee by their own category's rules).

Tables: `bonus_settings` (BonusSettings: `category` unique, `percent` 8.33, `min_percent` 8.33, `max_percent` 20, `wage_ceiling` 7000, `eligibility_ceiling` 21000, `min_days_worked` 30, `enforce_min_days` false, `fy_start_month` 4, `base` '' | basic | gross, `include_leavers` false, `rounding` paise | rupee | rupee_up, `updated_at`, `updated_by`); `bonus_branch_overrides` (BonusBranchOverride: `category`, `branch_id`, `overrides` JSON of the differing values, unique per category + branch); `bonus_status_changes` (BonusStatusChange: `bonus_id` FK CASCADE, `from_status`, `to_status`, `changed_by`, `changed_at`, `note`). `bonuses` gained `category` (TEXT NOT NULL DEFAULT 'staff'; production rows backfilled) and `days_worked` (DECIMAL(7,1) NULL).

## Growth: ID Cards & Public Verification

- **GET `/api/idcard`** — Returns ID-card payload data (photo, blood group, DOB, company branding, ID-card template styling) for one employee (by `employeeId`/`code`) or a bulk list (`?ids=1,2,3`); an employee token can only ever fetch their own card regardless of query params, while bulk/other-employee lookups require HR. **Auth: `@require_auth`**, with an internal `is_hr` check gating the HR-only paths.
- **GET `/api/verify-employee/\<str:code\>`** — Public QR-code verification lookup returning whether an employee code is valid/active plus basic public-safe employee and company info. **Auth: no auth decorator at all — explicitly a public/unauthenticated endpoint per its docstring.**
- **POST `/api/idcard/email`** — Renders a backend PNG of the employee's ID card (`idcard_render.render_idcard_png`) with an embedded QR verification link and emails it via configured SMTP. **Auth: `@require_hr`.**
- **POST `/api/idcard/whatsapp`** — Renders the same ID card PNG and sends it as a WhatsApp document. **Auth: `@require_hr`.**

## Settlements (Advances & Repayments)

- **GET/POST `/api/advances`** — GET lists `Advance` records (employees restricted to their own via token), filterable by employee/type/status; POST creates a new advance (general single-deduction or term/EMI-based), auto-computing EMI from months if not given. **Auth: `@require_auth` decorator; POST is internally gated to HR via `is_hr(request)` (403 otherwise).**
- **GET/PUT/DELETE `/api/advances/\<int:pk\>`** — GET/PUT/DELETE one `Advance`; approving it for the first time (`status="approved"` with no prior `approved_at`) triggers `_auto_create_repayments`, which auto-generates the full monthly repayment schedule (single deduction for "general" advances, EMI schedule for term advances). **Auth: `@require_hr`.**
- **GET `/api/advances/\<int:pk\>/repayments`** — Lists the repayment schedule (`AdvanceRepayment` rows) for one advance, ordered chronologically. **Auth: `@require_hr`.**
- **Employee apps contract additions (2026-11-28, no migration; tests_mobile_settlement EmployeeAppContractTests)** — `my_advance_json` adds `reviewStatus` (with_hr|under_review|null), `reviewLabel` ("With HR"|"Under review"), `inWorkflow`, `canWithdraw` (pending + applied by the employee + not forwarded), `approvedMore` (approved above the ask: Salary Advance rounding); a forwarded pending request has `statusLabel` "Under review" and a timeline "Under review" step; workflow decisions are titled "Approved"/"Rejected". `eligibility_json` adds `method` (normal|automation), `applyAvailable` + `applyUnavailableReason` (false for a production employee without a monthly salary: the apps show history only); `rules` and `approvalPath` ("Employee → HR → Under review") follow the method; the window message drops the "Term Loan on any day" line for production employees; `termLoan.code` adds `below_minimum` (limit < minAmount; POST answers 400 `below_minimum`). The Salary Advance `duplicate` text follows `sa_per_month`. `/api/my/pending-requests` gives a forwarded advance `stage` "Under review". Owner decisions: employees see only "With HR"/"Under review" (no MD/auditor steps); production employees see their history but cannot apply; the apps call the feature "Loan & Advance".

- **Salary Advance rounding (2026-11-27, migration `0195_settlement_rounded_amount`)** — `settlement_batch_items` adds `rounded_amount`, `rounding_limit` (decimal, null). For a Salary Advance (`general`) the amount asked for is capped at the eligible limit (`advances.earned_limit`), rounded to the nearest ₹500 (₹0-249 -> 0, ₹250-749 -> 500, ₹750-1,249 -> 1,000 ...; `service.rounded_for`), and never above the limit (a round-up past it goes to the ₹500 below). Worked out for every batch at `hr_review` on each month read / sync and once more at Forward, then FROZEN. `service.base_amount(item)` (= rounded, else requested) is the workflow's "as asked" amount: HR keep = it; HR reduce must be below it; MD approve defaults to it and may not exceed it (400 `amount`); MD bulk approve uses it; `hr_expected` / `mdChanged` compare with it. A request rounding to ₹0 cannot be kept or approved (400 `rounds_to_zero`; MD bulk skips it). Applying the settlement passes `ceiling=base_amount` to `settlement_views._apply_amount_and_start` (new optional arg), so a rounded-UP amount (₹4,800 asked -> ₹5,000) is paid while `requested_amount` stays the ask. Item JSON (HRMS, MD, auditor portal) adds `rounding {requested, limit, rounded, capped, direction: up|down|same, zero}` (null: Term Loan / older batch) and (HRMS/MD) `baseAmount`; batch `amounts.rounded`. Term Loans are not rounded.

- **Loan & Advance rework / re-approval cycles (2026-11-27, migration `0194_settlement_rework_cycles`)** — **Stages** add `md_changes` ("HR Rework (MD Changes)") between `md_review` and `hr_final`; `auditor_changes` is relabelled "HR Rework (Auditor Changes)". Tracker = 10 entries (received, hr_review, md_review, md_changes, hr_final, auditor_send, auditor_review, auditor_changes, accounts_send, completed); entries add `loop` (md_changes / auditor_changes), `cycles` (loops: how often the batch went round), `round` (md_review / auditor_review). A loop is `current` while HR reworks, `done` once gone round (detail "Reworked and resubmitted once / N times"), `skipped` when the review it hangs under passed without a return ("No MD changes" / "No auditor changes"). Batch JSON adds `flow {mdRound, auditorRound, mdCycles, auditorCycles, mdPath: hr|direct|null, accountsVia, mdReturn {at, by, note}|null}` (also on the month and the Overview types), `mdRound`, `auditorRound`, counts `pending / reviewedApproved / reviewedRejected` (with the current stage's reviewer), `mdChanges`, `rework`; actions `canRework, canReturnMd, canResolveMd, canResubmitMd, canResolveAuditor, canResubmitAuditor` (`canConfirmMd` now also needs `mdChanges == 0`; `canEditFinal` = hr_final or auditor_changes; `canEditHrNotes` = hr_review or md_changes; `canAcceptAuditorChanges` removed). Items add `review` (pending|approved|rejected with the current stage's reviewer: hr_review by `hr.action` (null = pending), md_review by the MD's own decision (pre-filled `fromHr` = pending), md_changes / auditor_changes by the `rework` flag, hr_final by `final.decision`, auditor_review by `auditor.action`), `rework` (md|auditor|null), `mdChanged` (the MD's own decision differs from HR's proposal), `mdRemarked`, `trail [{at, by, role: hr|md|hr_final|auditor, round, action, amount, remark}]`. `hr.action` gains `approve` (Keep stores it; `""` reopens). **MD**: `POST /api/md/settlement/batches/<id>/confirm` answers 409 `has_changes {changed}` when any decision differs from HR's proposal; `POST /api/md/settlement/batches/<id>/return {note}` -> md_changes, flags every changed / MD-remarked request (`rework: "md"`), 400 `no_changes` without a change, a remark or a note (>= 3 chars). **HR**: `POST /api/settlement-automation/items/<id>/rework` (reopen: hr_review clears the proposal; md_changes / auditor_changes flag it again; hr_final clears the final decision; 409 `stage` elsewhere); `POST .../items/<id>/resolve {how: accept|keep}` and `POST .../batches/<id>/resolve-bulk {itemIds, how}` (md_changes accept = the MD's decision becomes HR's proposal; auditor_changes accept = the auditor's change becomes the final settlement; keep = HR stands by its own; reply + `skipped`); PATCH items/<id> and hr-review-bulk also work in md_changes, items/<id>/final and final-bulk in auditor_changes (each answer clears the flag); `POST .../batches/<id>/resubmit-md {note}` -> md_review, round + 1 (400 `rework_open {rework}` while flags remain; a request whose proposal equals the MD's decision keeps it, the others are pre-filled from HR again); `POST .../batches/<id>/resubmit-auditor {note}` -> auditor_send, round + 1 (the auditor's changes go to `trail` and are cleared; the page then sends the revised report with `send-auditor`, which revokes every older link incl. answered ones). `accept-auditor-changes` is REMOVED: nothing reaches Accounts before the auditor approves the revised settlement; `auditor-done` answers 409 `auditor_changes_open` while the portal holds unsubmitted changes; the Accounts send refuses 409 `rework_open` while a flag remains. **Auditor portal**: `PATCH .../items/<id>` action `approve` (explicit) | reject | `""` (Rework: not reviewed again; remark kept) - `reduce` is REFUSED (400 `reduce_not_allowed`, owner 2026-11-27: the auditor rejects, or remarks and returns it; HR changes amounts in the rework); bulk approve stores `approve`; `submit changes_forward_hr` ("Return to HR for rework") is allowed with a change, any remark or a note (>= 3 chars) and flags those requests (`rework: "auditor"`); portal JSON adds items `review`, `trail` (hr_final + auditor roles), `settlement.round / resubmittedAt / resubmittedBy / resubmitNote`, `totals.pending`. History actions add `md_returned {round, changes, remarks}`, `md_resubmitted {round, count}`, `auditor_changes {round, changes, remarks}`, `auditor_resubmitted {round, approved, rejected, total}`.

- **Loan & Advance round 5 (2026-11-27, migration `0193_settlement_hr_proposal_md_direct`)** — **HR review proposals**: `PATCH /api/settlement-automation/items/<id>` `{hrNote, action: ""|keep|reduce|reject, amount}` (reduce: amount < requested; reduce/reject need a remark = hrNote); `POST .../batches/<id>/hr-review-bulk {itemIds, action: approve|reject, remark}`. Forward copies each proposal into the MD's decision (`md.fromHr: true` until the MD clicks); items add `hr {action, amount, remark}`. **Bulk**: MD `POST /api/md/settlement/batches/<id>/bulk {itemIds, decision: approved|rejected, remark}` (approve = HR's proposed amount, else the full amount; reply = batch JSON + `skipped [{id, reason}]`); HR final `POST .../batches/<id>/final-bulk {itemIds, decision, remark}` (approve only what the MD approved, at the MD's amount); auditor `POST /api/auditor-review/<token>/bulk {itemIds, action: approve|reject, remark}`. Normal Method bulk = the page calls `PUT /api/advances/<id>` per request. 400 `empty` / 409 `changed` when the ids are not the batch's. **MD Direct to Auditor**: `POST /api/md/settlement/batches/<id>/confirm {note, mode: "hr" (Forward to HR, as before) | "direct"}` + for direct multipart `pdf` + `xlsx` (the finalized report built by the MD page from the MD's decisions, the same report as HR's Send to Auditor): the MD's decisions become the final settlement (`finalizedVia: "md"`, finalized by the MD), then it is sent to the auditor (review link + e-mail) -> `auditor_review`; when the e-mail fails it stays finalized at `auditor_send` and the reply's `warning` says so (HR or the MD sends it again). Tracker: `hr_final` is `skipped` with detail "Finalized directly by the MD". Batch JSON adds `finalizedVia`. **Leave calendars**: `GET /api/advances/<id>/leave-calendar` (HR), `GET /api/md/settlement/items/<id>/leave-calendar` (MD, forwarded batches), `GET /api/auditor-review/<token>/leave/<item id>` (auditor) -> `{employee {code, name}, month, year, throughDay, days [{date, kind: absent|on_leave|half_day_leave, label, weight}], holidays [{date, name}], total, flag}`. The auditor portal's items add `advance.termLimit / salaryAtRequest / repaymentStartMonth / repaymentStartYear` and `final.months` (a Term Loan batch shows the Term Loan figures).
- **Loan & Advance rules in Settings 2026-11-27 (migrations `0191_loan_advance_rules`, `0192_advance_earned_percent`; `api/advance_rules.py`)** — every Salary Advance / Term Loan rule is HR's setting (`SettlementSettings` sa_* / tl_* columns; `advance_rules.rules()` read on each check, so a change applies at once to the apps, HR's New request, eligibility, approval and reports; requests already made keep the figures they were made with). `GET/PUT /api/settlement-settings` adds `salaryAdvanceRules {percent (1-100, default 50), windowFromDay (21), windowToDay (22), earnedThroughDay (20), perMonth (1-5, 1), rejectedAllowsReapply (true), windowText}` and `termLoanRules {limitPercent (1-1000, 100), effectivePercent, allowAboveSalary (false), maxMonths (1-12, 6), absoluteMaxMonths 12, minAmount (1,000), perYear (1-12, 1), minServiceMonths (0-120, 6), reapplyNextMonth (true), oneOpenAtATime (true), staffOnly true}`, plus `ruleLimits` and `ruleDefaults`; PUT takes the same two blocks (partial) — 400 `code: rules` + `field` (window from > to; earned day not before the window; limit above 100 % without allowAboveSalary; out of range). **Salary Advance**: window, % and the earned-salary last day follow the settings (Advance keeps `earned_through_day`, `earned_percent`; the leave check counts to the same day); `perMonth` Salary Advances a month (HR-raised ones count too), a rejected one counts only when `rejectedAllowsReapply` is false. **Term Loan (staff only)**: limit = floor(monthly salary x effective %), Advance keeps `term_limit` (advance_json `termLimit`); months 1..maxMonths (approval and HR final may change the months within it; the EMI follows the approved amount and months, whole rupees for employee / HR-by-rules loans); `advance_rules.term_loan_status(emp, today)` checks in order: staff (400 `staff_only`), salary (400 `no_salary`), service (403 `service`), one waiting (409 `duplicate`) / being repaid (409 `active`) when oneOpenAtATime, `perYear` approvals in the CALENDAR year (409 `yearly`, next eligible 1 January), a rejection this month (409 `rejected_this_month`, next eligible the 1st of next month); then the amount (min, over_limit). Eligibility `termLoan` adds `limit, limitPercent, monthlySalary, approvedThisYear, perYear, open, rejectedThisMonth, nextEligibleOn, code, rules`; `maxAmount` = the limit, `maxMonths` = Settings'; `salaryAdvance.rules`. Automation HR final takes `months` for a Term Loan (item `final.months`).
- **Auditor Review Portal 2026-11-27 (migration `0190_settlement_auditor_review`)** — replaces "auditor by e-mail + HR confirms by hand" with a digital review, per type and month batch. **When decisions take effect**: Finalize now only LOCKS HR's final settlement; the advances are decided (deduction schedule, AdvanceDecision, the employee's WhatsApp/push) once the audit is through: the auditor approves in the portal, HR accepts the auditor's changes, or HR confirms the review by hand (`auditor-done`, kept as a fallback; it revokes the link). The settlement as paid = `effective` (HR's final decision with the auditor's change: a reduced amount, or a rejection). **Stages** add `auditor_changes` ("HR Review of Auditor Changes") between `auditor_review` and `accounts_send`; the tracker has 9 entries (received, hr_review, md_review, hr_final, auditor_send, auditor_review, auditor_changes, accounts_send, completed), entries get `detail` (auditor_review: "Approved by the auditor" / "The auditor changed the settlement" / "Confirmed by HR (by hand)"; accounts_send: "Sent by the auditor" / "Sent by HR") and a new state `skipped` (auditor_changes when there were no changes, detail "No auditor changes"). **Send to Auditor** (same endpoint, multipart pdf + xlsx) now creates a secure link (secrets.token_urlsafe(32), only its SHA-256 stored in `settlement_auditor_links`, expires after Settings `auditorLinkDays` 1-30, default 7; a new send revokes older links; read-only once answered) and e-mails `settlement_auditor` (Gmail Control type, navy layout: the summary table Settlement / Month / Batch / Requests / Approved / Approved amount / Rejected / Finalized by, then a "Review & Confirm Settlement" button to `<FRONTEND_URL or the HR browser's Origin>/auditor-review/<token>`, the expiry, the address to copy; the report attached as PDF and Excel). No link is kept when the e-mail does not go. **HR**: `POST /api/settlement-automation/batches/<id>/accept-auditor-changes {note}` (stage auditor_changes -> applies the revised settlement -> accounts_send); `auditor-done` (fallback) applies HR's final settlement. Batch JSON adds `auditor {outcome: approved|changes|confirmed_by_hr|null, submittedAt, submittedNote, changes, remarks, changesAcceptedAt/By, changesNote, link (HR only, never the token): {sentTo, createdAt, createdBy, expiresAt, expired, revoked, firstOpenedAt, lastOpenedAt, openCount, submittedAt, decision, active}}`, `accounts.sentVia` hr|auditor, `amounts.payable`, `actions.canAcceptAuditorChanges`; items add `auditor {action: reduce|reject|null, amount, remark, at}` and `effective {decision, amount, remark}`; counts/totals follow `effective`. **Public portal API** (no login; `Cache-Control: no-store`, `X-Robots-Tag: noindex`; 404 `link_invalid`, 410 `link_revoked|link_expired`, 409 `submitted|stage`): `GET /api/auditor-review/<token>` `{company {name, tagline, address, contact, logo}, settlement {advanceType, typeLabel, month, year, period, number, title, stage, stageLabel, finalizedAt/By, finalNote, mdConfirmedBy, mdNote}, items [{id, advance (employee code/name/department/designation/branch/type, advanceType, typeLabel, purpose, requestedAmount, repaymentMonths, emiAmount, createdAt, earnings, leaveCheck, appliedBy; bankAccount/bankIfsc/bankName only when the effective decision is approved), requestedAmount, md {decision, amount, remark}, final {decision, amount, startMonth, startYear, remark}, auditor {action, amount, remark, at}, effective {decision, amount, remark}}], totals {requests, approved, rejected, approvedAmount (effective), hrApprovedAmount, changes, remarks}, accounts {to, cc}, link {expiresAt, submittedAt, decision}, canReview, hasChanges}`; `GET .../timecard/<item id>` (this settlement's employees only) `{employee {code, name, department, designation, type, joinDate}, shift {name, startTime, endTime}|null, month, year, days [growth_views._record_dict + holidayName, isSunday], summary (month_summary_from_records), earnings, leaveCheck}`; `PATCH .../items/<item id>` `{action: ""|reduce|reject, amount (reduce: < HR's approved), remark (required for reduce/reject; a remark alone is not a change)}` -> the portal JSON; `POST .../submit` `{decision, note}` + multipart `bank` (.xlsx, the payroll bank-file format built by the portal from the approved settlement) for `approved_send_accounts`: without changes `approved_send_accounts` (applies, e-mails Accounts -> completed, sentVia auditor; when only the e-mail fails the approval stays and `warning` says HR will send it) or `approved_forward_hr` (applies -> accounts_send, HR sends); with changes only `changes_forward_hr` (-> auditor_changes, nothing applied) (400 `has_changes` / `no_changes` / `nothing_to_pay` / `no_recipient` / `file`). Settings `GET/PUT /api/settlement-settings` adds `auditorLinkDays` (+ `auditorLinkDaysLimits`).
- **Loan & Advance 2026-11-27 (migration `0189_settlement_batch_type`)** — the Settlement page is renamed **Loan & Advance** (HRMS routes `/hr/Loan&Advance` overview, `/hr/Loan&Advance/salary-advance`, `/hr/Loan&Advance/term-loan`; sidebar sub-items; MD `/md/loan-advance`). **Salary Advance and Term Loan run independent workflows**: `SettlementBatch.advance_type` ("general" | "term"; unique month+year+type+number; 0189 typed existing batches and split a mixed one, stage and history copied). `GET /api/settlement-automation/month?month=&year=&type=general|term` (also `salary-advance` / `term-loan`; default general; reply adds `advanceType`, `typeLabel`; every batch adds `advanceType`, `typeLabel`, `title` "Salary Advance · Batch 1"); **`GET /api/settlement-automation/overview?month=&year=`** `{method, month, year, isCurrentMonth, types: [{advanceType, label, received, batchCount, completed, waitingForMd, currentBatch (batch JSON without items/files/history) | null, tracker}]}`; MD `GET /api/md/settlement/month?...&type=` adds `waitingByType {general, term}`; `GET /api/md/settlement/waiting` adds `byType {general, term}` and each batch `advanceType`, `typeLabel`. E-mails carry `{{type}}` ("Salary Advance settlement report – November 2026 (Batch 1)"); e-mail module and permission labels say "Loan & Advance". **HR manual requests** (owner: same rules as the employee apps): `POST /api/advances` `{employeeId, advanceType, amount, repaymentMonths (term), purpose}` now runs `mobile_settlement_views.apply_for` (21st-22nd window, 50 % of the 1st-20th earned salary hard limit, one Salary Advance a month, Term Loan after 6 months / 1-12 months / from Rs 1,000, fixed first deduction month; the same codes: window_closed, over_limit, duplicate, service, no_salary ...) with `applied_by = "hr"`, then the same approval workflow; `limitRemark` / `repaymentStartMonth` / `emiAmount` are no longer taken. **`GET /api/advances/eligibility?employeeId=`** (`@require_hr`) = the employee app's eligibility JSON for that employee + `employee {id, code, name, department, branch, type, joinDate}` (the New request dialog).
- **Settlement Automation Method 2026-11-26 (migration `0188_settlement_automation`, `api/settlement_automation/`, MD `api/md_portal/routes/settlement.py`)** — Settings -> Settlement chooses `method` `normal` (the Settlement page as before) or `automation`: a month-wise workflow per **batch** (requests RAISED in a month; a request raised after HR forwarded a batch waits in the month's next batch: Batch 1, Batch 2 ...). Stages (`stage`): `hr_review` -> `md_review` -> `hr_final` -> `auditor_send` -> `auditor_review` -> `accounts_send` -> `completed`. Tracker (8 entries, `tracker[]` = `{key, label, state: done|current|pending, at, by, action}`): received, hr_review, md_review, hr_final, auditor_send, auditor_review ("Auditor Review — Manual HR Confirmation"), accounts_send, completed.
  - **Rules**: MD approves (the asked amount or less; less needs a remark) or rejects (remark required), all decided before Confirm & Proceed (decisions copied into HR's final). HR final stays WITHIN the MD: never approves what the MD rejected (409 `md_rejected`), never more than the MD approved (400 `amount`), any change from the MD needs a remark (400 `remark`). **Finalize** decides every advance in one transaction with the Normal Method's own steps (amount/first month, deduction schedule, AdvanceDecision, employee WhatsApp/push notice, Activity Logs) and needs the HR approval rights (advance_general / advance_term). Send to Auditor / Accounts e-mail via Gmail Control (`email_service`, types `settlement_auditor` / `settlement_accounts`, module "Settlement", wording editable in Gmail Control); ONLY a sent e-mail moves the stage (else 400/502 `email_off|email_blocked|email_failed`; on a dev machine sending needs `EMAIL_ALLOW_SENDING=true`). Files sent are kept (`settlement_batch_files`) and downloadable. While `automation` is on: `PUT /api/advances/<id>` approve/reject/reopen -> 409 `automation_method` (Settlement page, Requests hub), the nightly auto-reject skips advances; a request in a forwarded batch can't be deleted by HR or withdrawn by the employee (409 `in_workflow`). Switching back to `normal` -> 409 `workflow_in_progress` while a batch is between Forward and Completed. Workflow actions are company-wide accounts only (403 `branch_scope`; a branch login sees its branch's requests). Every action 409 `normal_method` when the Normal Method is on, 409 `stage` when the batch is not at that step.
  - **HR endpoints** (`@require_hr`, module `settlement`; GET view, others edit): `GET /api/settlement-automation/method` `{method}`; `GET /api/settlement-automation/month?month=&year=` (default this month; syncs waiting requests into the open batch) `{method, month, year, isCurrentMonth, received, outsideWorkflow (requests of the month decided outside the workflow), currentBatchId, tracker, batches[], branchScoped, recipients {auditor, auditorCc, accounts, accountsCc}}`; `PATCH /api/settlement-automation/items/<id>` `{hrNote}` (hr_review); `POST .../batches/<id>/forward` `{advanceIds (the ids HR saw; 409 changed when different), note}`; `PATCH .../items/<id>/final` `{decision, amount?, startMonth?, startYear?, remark?}` (hr_final); `POST .../batches/<id>/finalize` `{note}`; `POST .../batches/<id>/send-auditor` multipart `pdf` (.pdf) + `xlsx` (.xlsx) (auditor_send, or again in auditor_review); `POST .../batches/<id>/auditor-done` `{note}`; `POST .../batches/<id>/send-accounts` multipart `bank` (.xlsx) (accounts_send, or again when completed); `POST .../batches/<id>/complete` `{note}` (accounts_send with nothing approved); `GET /api/settlement-automation/files/<id>` (download). Every write answers the updated batch.
  - **Batch JSON**: `{id, month, year, number, label, stage, stageLabel, nextAction, tracker, counts {total, mdDecided, approved, rejected, undecided, warning, critical}, amounts {requested, mdApproved, finalApproved}, forwardedAt/By, hrNote, mdConfirmedAt/By, mdNote, finalizedAt/By, finalNote, auditor {sentAt, sentBy, recipients, confirmedAt, confirmedBy, note}, accounts {sentAt, sentBy, recipients}, completedAt, history [{at, by, action, note, ...}], files [{id, kind: report_pdf|report_xlsx|bank_file, kindLabel, filename, size, sentTo, emailStatus, createdBy, createdAt}] (HR only), items [{id, advance (advance_json; bank fields HR only), requestedAmount, hrNote, md {decision, amount, remark, decidedAt}, final {decision, amount, startMonth, startYear, remark, changedFromMd}, applied}], actions {canEditHrNotes, canForward, canDecideMd, canConfirmMd, canEditFinal, canFinalize, canSendAuditor, canResendAuditor, canConfirmAuditor, canSendAccounts, canCompleteWithoutBankFile, canResendAccounts}}`.
  - **MD endpoints** (`@require_md`): `GET /api/md/settlement/month?month=&year=` (only forwarded batches; `waitingForHr` when a batch is still at HR Review), `GET /api/md/settlement/waiting` `{method, count, batches [{id, month, year, number, requests, forwardedAt, forwardedBy}]}`, `PATCH /api/md/settlement/items/<id>` `{decision: approved|rejected|"" (clear), amount?, remark?}`, `POST /api/md/settlement/batches/<id>/confirm` `{note}` (400 `undecided` + `undecided` ids).
  - **Settings** (`settings.settlement`, follows Settings): `GET/PUT /api/settlement-settings` `{method, methods, auditorEmails, auditorCc, accountsEmails, accountsCc (lists; PUT also takes a comma/space separated string; max 10; 400 email), updatedBy, updatedAt, canChange, inProgress [{id, month, year, number, stage, stageLabel}]}`.
  - **Leave check** (both methods; `Advance.leave_days_1_20`): every `advance_json` adds `leaveCheck` null | `{month, year, throughDay: 20, days, flag: ok|warning|critical, warningAt: 3}` = Absent days + approved leave (On Leave) on working days of the 1st-20th of the month raised, an approved half-day leave 0.5; Casual Leave, Sundays, holidays and days not judged yet never. Exactly 3 = warning (orange), more = critical (red). Kept when raised / decided / by the list fill (`fill_advance_earnings` fills it too).
- **Settlement rules 2026-11-26 (migration `0187_advance_earned_salary`, `api/advance_earnings.py`)** — owner brief:
  - **Names**: `general` = **Salary Advance** (was "General Advance" / HRMS "Term advance"), `term` = **Term Loan** (was "Term Advance (Loan)"). Model choice labels, WhatsApp summaries, approval kinds (`advance_general` "Salary advances", `advance_term` "Term loans"), MD request labels, Salary Slip page and report labels all say so. Every `advance_json` row adds `typeLabel`.
  - **Salary Advance limit**: 50 % of the salary **earned from the 1st to the 20th** of the month, priced exactly like the staff payroll: per-day salary = `salary_amount` / company month (`staff_pay_days`), paid days = present shifts (Half Day 0.5, quarter cuts as earned) on the working days 1st-20th + days HR marked Holiday + the declared holidays on/after the joining date; earned = per-day x paid days (paisa); limit = floor(50 %). Days not judged yet (still in progress, still to come) earn nothing. Production employees: no figures, no Salary Advance. Employee window: **the 21st and 22nd** only (was the 20th-22nd). HR may record a Salary Advance above the limit with `limitRemark` (POST 400 `code: over_limit` + `limit` without it); HR has no date window.
  - **Term Loan service**: only after **6 completed months** from the joining date, counted like the Casual Leave service rule (`cl_balance.months_between` / `eligible_from`, e.g. joined 31 May -> 1 December). Employee POST 403 `code: service`; HR may still record one (the New dialog shows the check).
  - **Kept figures** (Advance columns `earned_month`, `earned_year`, `earned_working_days`, `earned_paid_days`, `earned_amount`, `earned_limit`, `earned_on`, `limit_remark`; `salary_at_request` = the monthly fixed salary): worked out for the month the advance was **raised in** when it is raised, again when HR approves / rejects it, and on a list read for an advance without them (or a waiting one whose figures were taken before its month's 20th was over), at most 150 per read. `advance_json.earnings` = null | `{month, year, throughDay: 20, fixedSalary, workingDays (since 2026-11-26 the PAID days = present shifts + company holidays of the 1st-20th: declared holidays on company days on/after joining + days HR marked Holiday; split in the additive `presentShifts` + `holidayDays`; also in the eligibility `earned` and the preview), paidDays, earnedAmount, workingSalary (= earnedAmount), percent: 50, limit, workedOutOn}`; `limitRemark`.
  - **GET `/api/advances/earnings?employeeId=&month=&year=`** (`@require_hr`, module `settlement`; month/year default to this month): `{employeeId, employeeType, month, year, throughDay, percent, earnings: null | {month, year, throughDay, through, fixedSalary, dailyRate, companyDays, workingDays, paidDays, earnedAmount, percent, limit}, noSalaryReason, termLoanService: {eligible, joinDate, serviceMonths, requiredMonths: 6, eligibleFrom, reason}}` — for the New Salary Advance / Term Loan dialog.
  - **HR list bank details** (2026-11-26): HR's `GET /api/advances` rows add `bankAccount`, `bankIfsc`, `bankName` (the employee's, as on the payroll rows) for the Settlement page's Export Bank File (Payroll bank-file format, approved + completed requests of the selected month, approved amount); an employee token's rows never carry them. `manage.py fill_advance_earnings [--dry-run]` fills the 1st-20th figures of every advance without them (run once after deploying 0187; the list also fills 25 per HR read). Employees cannot withdraw an advance HR recorded (409 `recorded_by_hr`); declared holidays still to come are not earned yet; an older advance is priced at the salary of its own month (kept `salary_at_request`, else that month's staff payroll `base_salary`).
  - **Delete**: HR `DELETE /api/advances/<id>` only while `status = pending` (else **409** `{code: "not_pending", status}`); employees withdraw their own waiting application with **POST `/api/my/requests/advance/<id>/withdraw`** (aliases `advances`, `salary_advance`, `term_loan`; 404 for someone else's, 409 `not_pending` once approved / rejected; the row is deleted and audit-logged; reply `{withdrawn, module: "advance", id, message}`).
  - **Employee eligibility** (`GET /api/my/advances/eligibility`, additive): `salaryAdvance.percent` 50, `limit` = the earned limit, `limitBasis: "earned_1_to_20"`, `earned` = null (after the 22nd or no salary) | the earnings object + `final` (true once the 20th is over); a new reason when nothing was earned; `termLoan.service` = the service object above (its `reason` is the Term Loan's reason when not yet eligible); `rules` (6 lines) explain all of it. `monthlySalary` stays the monthly fixed salary. POST codes add `service`; `over_limit` messages name the earned amount.

## Recruitment — Dashboard, New Joinees & Resignations

- **GET /api/recruitment/dashboard** — `@require_hr`. Branch-scoped recruitment KPIs: total active staff, department count, leave requests in the last 30 days, new joinees in 30 days, open job count, pending/dept-approved resignation counts, a per-department current-vs-required headcount/vacancy breakdown, plus recent-joinee and recent-leave detail lists (10 each).
- **GET /api/recruitment/new-joinees** — `@require_hr`. Lists branch-scoped active employees who joined within the last `days` (default 30), with contact/department/designation/branch info.
- **GET/POST /api/recruitment/resignations** — No single auth decorator on the view itself — `resignations()` is a plain dispatcher (`@api_view(["GET", "POST"])`, no `@require_hr`/`@require_auth`) that internally wraps GET with `require_hr(_resignations_list)` (HR-only branch-scoped list, optionally filtered by `status`) and POST with `require_auth(_resignation_submit)` (an employee token submits their own resignation, blocked if one is already pending/dept_approved; notifies the relevant dept-head managers).
- **PATCH /api/recruitment/resignations/\<pk\>/action** — `@require_hr`. HR's approve/reject action under the configured pipeline (built-in: approval only once the Department Head has approved, i.e. status `dept_approved`; rejecting is allowed from any non-final status, out of turn too). Only the approval that completes the pipeline deactivates the employee (`status="inactive"`) and notifies them; an earlier approval just records HR's step.
- **DELETE /api/recruitment/resignations/\<pk\>/delete** — `@require_hr`. Branch-scoped hard delete of a resignation request.
- **GET /api/recruitment/resignations/\<pk\>/pdf** — `@require_hr`. Generates and streams the resignation-acceptance-letter PDF for an approved resignation (400 if not yet approved).
- **POST /api/recruitment/resignations/\<pk\>/email** — `@require_hr`. Emails the resignation-acceptance letter (HTML body + PDF attachment) to the employee's (or an overriding `toEmail`) address via the configured SMTP settings; 400 if SMTP isn't configured or the resignation isn't approved.
- **POST /api/recruitment/resignations/\<pk\>/whatsapp** — `@require_hr`. Sends the same resignation-acceptance PDF via WhatsApp using `whatsapp_service`; 400 if WhatsApp isn't configured or the resignation isn't approved.
- **GET/POST /api/my/resignation** — `@require_auth`. GET returns the calling employee's most recent resignation request (or `null`); POST lets the employee submit a new one, blocked while one is pending/dept_approved, and notifies the relevant dept-head managers.
- **GET /api/manager/resignations** — `@require_auth`. Department-head mobile view of resignation requests within that manager's scope (department + direct employee assignments), filterable by `status` (default "pending").
- **PATCH /api/manager/resignations/\<pk\>/action** — `@require_auth`. Department head's mobile approve/reject action (requires `can_approve_resignations` on their `DepartmentManager` row and the resignation to be in their scope and still `pending`); approve either completes the pipeline or passes it on (built-in: status `dept_approved`, awaiting HR), reject is terminal and notifies the employee either way.

## Recruitment — Department Headcount

- **GET/POST /api/recruitment/department-headcount** — `@require_hr`. GET returns every branch-scoped department's current active-staff count vs. its required headcount and resulting vacancy. POST creates/updates (`get_or_create`) the `DepartmentHeadcount` row for a department (`requiredCount`, `notes`).
- **PATCH /api/recruitment/department-headcount/\<pk\>** — `@require_hr`. Updates `requiredCount`/`notes` on one branch-scoped headcount row and returns the recomputed vacancy.

## Recruitment — Jobs & Applicants (views.py)

- **GET, POST /api/jobs** — GET lists all job postings with department name + applicant count, with **no auth check at all** (public careers-page listing); POST creates a job posting. No decorator on the outer `jobs` function; GET is dispatched with no wrapper, POST dispatches via `require_hr`.
- **GET, PATCH, DELETE /api/jobs/\<pk\>** — GET returns one job's detail with **no auth check** (public); PATCH/DELETE are HR-only. No decorator on the outer `job_detail` function; GET has no auth wrapper at all, PATCH/DELETE dispatch via `require_hr`.
- **GET, POST /api/applicants** — GET (HR-only) lists applicants filterable by jobId/status; POST is the **public** job-application submission form (validates the job is open, requires name/email/phone, creates an `Applicant` row) with **no auth decorator at all**. No decorator on the outer `applicants` function; GET dispatches via `require_hr`, POST (`_applicants_submit`) is called directly with no auth wrapper.
- **PATCH /api/applicants/\<pk\>/status** — `@require_hr`. Updates an applicant's status/interviewDate/notes.

## Resume Screening (ATS)

- **GET, POST /api/recruitment/resume-screening/rule-sets** — `@require_hr`. GET lists `HiringRuleSet` rows (filterable by `departmentId`/`isActive`); POST creates a new rule set (required skills/soft skills, education, min experience, preferred city, other requirements) for a department.
- **GET, PATCH, DELETE /api/recruitment/resume-screening/rule-sets/\<pk\>** — `@require_hr`. GET/PATCH read or partially update a rule set; DELETE is refused (409) if the rule set has screened candidates attached (must be deactivated instead) — otherwise deletes it.
- **POST /api/recruitment/resume-screening/upload-single** — `@require_hr`. Multipart upload of one resume file (`file` + `ruleSetId`); runs `resume_screening_ml.screen_resume` against the active rule set's vocabulary and creates a `ScreeningCandidate` with status `screened`.
- **POST /api/recruitment/resume-screening/candidates/\<pk\>/shortlist** — `@require_hr`. Manually promotes a candidate (from uploaded/screened/not_shortlisted) to `shortlisted`.
- **POST /api/recruitment/resume-screening/upload-bulk** — `@require_hr`. Multipart bulk upload (`files`, repeated) plus `ruleSetId` and `topN`; screens every file against the ML scorer with live progress tracking, ranks the batch by match score, and marks the top `topN` as `shortlisted` and the rest `not_shortlisted`; returns counts and any per-file failures.
- **GET /api/recruitment/resume-screening/upload-bulk-progress** — `@require_hr`. Polls the live progress snapshot for the bulk upload above.
- **GET /api/recruitment/resume-screening/candidates** — `@require_hr`. Branch-scoped (via department) candidate list ordered by match score, filterable by `status`, `ruleSetId`, `departmentId`, and a name/email/phone `search`.
- **PATCH, DELETE /api/recruitment/resume-screening/candidates/\<pk\>** — `@require_hr`. PATCH validates the requested status transition against an explicit allow-list (`_ALLOWED_TRANSITIONS`, e.g. shortlisted→selected/rejected) and, when moving to `rejected`, deletes the stored resume binary while keeping all extracted candidate data; can also update `notes`. DELETE removes the candidate row and its resume file entirely.
- **GET /api/recruitment/resume-screening/candidates/\<pk\>/resume** — `@require_hr`. Streams the candidate's stored resume file (inline, or as an attachment with `?download`).
- **POST /api/recruitment/resume-screening/candidates/\<pk\>/interview-invite** — `@require_hr`. Sends an interview-invite email (requires the candidate to be `selected`, have an email on file, SMTP configured, and a valid `interviewDateTime`); records `interviewDatetime`/`interviewInvitedAt`.
- **POST /api/recruitment/resume-screening/candidates/reject-email-all** — `@require_hr`. Bulk-sends the rejection-notice email to every `rejected` candidate who hasn't been emailed yet; returns sent/failed counts (failures include candidates with no email on file).
- **POST /api/recruitment/resume-screening/candidates/interview-invite-bulk** — `@require_hr`. Bulk-sends the interview-invite email (with one shared `interviewDateTime`) to every `selected` candidate not yet invited; returns sent/failed counts.

## Employee Documents (employee_documents_views.py)

- **GET /api/recruitment/employee-documents/\<employee_id\>** — `@require_hr`. Lists every uploaded document (PAN/Aadhaar/education/bank passbook/etc.) for one employee, branch-scoped.
- **POST /api/recruitment/employee-documents/\<employee_id\>/upload** — `@require_hr`, `@parser_classes([MultiPartParser, FormParser])`. Multipart upload of one document into a required category (PDF/JPG/PNG, ≤10MB); records the uploading HR user's name.
- **DELETE /api/employee-documents/\<pk\>** — `@require_hr`. Deletes one document's file and DB row, branch-scoped to the owning employee.
- **POST /api/employee-documents/\<pk\>/whatsapp** — `@require_hr`. Sends an already-uploaded document file as-is via WhatsApp (no PDF generation step, unlike offer/experience letters).
- **GET /api/employee-documents/\<pk\>/file** — `@require_auth`. Streams the actual file (inline or as an attachment via `?download=1`); access limited to the owning employee or branch-scoped HR — flagged in the code comments as the single most important check in this feature given the sensitivity (PAN/Aadhaar/bank details).
- **GET /api/recruitment/employee-documents/completion-stats** — `@require_hr`. Counts branch-scoped active employees (by employment type) as "uploaded" only once every required document category for their type is present, else lists what's missing, for the Documents dashboard.
- **GET /api/my/documents** — `@require_auth`. The logged-in employee's own uploaded documents.

## Notifications (views.py)

- **Notification rows and push (`push_messages.py`, `signals.py`)**: every WhatsApp message (`whatsapp_service.send_notification` and `send_document`, every catalogue type except `otp_login` / `otp_reset` / `otp_activate`) also creates a `Notification` (`type` = the workflow / module key, `title` = the bold first line of the message, `message` = the rest without the sign-off, `dedupe_key` unique per employee when not empty), independent of WhatsApp being configured or switched on. The `post_save` signal pushes every new Notification to the employee's Expo tokens (`title`, `body`, `sound: default`, `priority: high`, `data: {type, notificationId}`). A final approval or rejection makes its Notification only through `whatsapp_approvals.notify_decision`; `approval_workflow.stage_notice` makes the short notice only for a decision that passes a request on. List rows now carry `title` ("" on older rows). Migration `0135_notification_title_dedupe` is additive.
- **Mobile pages round 2026-10-31 (migration `0138_mobile_pages_round`; routes in `api/urls_mobile_{leave,requests,pay,settlement,reminders}.py`, included from `urls.py`)**. Columns: `casual_leave_requests.portion` (full | first_half | second_half, default full), `leave_requests.reason_category` (sick | emergency | personal | other | ""), `advances.requested_amount` / `salary_at_request` / `applied_by` (hr | employee; `amount` stays the APPROVED amount), table `approval_reminders` (employee, module, request_id, sent_to "hod:<id>" | "hr", created_at).
  - Casual leave: `POST /api/casual-leaves` accepts `portion` (default full; one full day OR up to two halves per month, same half of a date only once; 400 messages explain). Every CL row adds `portion`, `portionLabel`, `days` (1 | 0.5). `GET /api/casual-leaves/my-eligibility` adds per month `left` (full | one_half | nothing), `usedParts`, `usedHalves`, and top-level `waitingThisYear`, `portions`, `shift {name,start,end,firstHalfEnd,secondHalfStart}`; year counts are in days. HR board `GET /api/casual-leaves/eligibility` rows add `left`, `usedPortion`, `usedParts`. Attendance: `attendance_final._half_cl_dates_for_month` + `_apply_half_casual_leave` (CL half paid 0.50, other half by punches via `_halves_attended`); a half CL decision recomputes the day via `compute_range_records` (manual days HR set are left alone). Day-kind rows add `casualLeavePortion`. Salary Statement CL column counts a half as 0.5 (`payroll_insights.casual_leave_days`).
  - Leave: `POST /api/leave-requests` accepts `reasonCategory` (optional; with it and no type the type is stored "Leave" and no balance is deducted); leave JSON adds `reasonCategory`, `reasonCategoryLabel`; Requests hub labels "Leave · Emergency", "Casual Leave · Half day (first half)".
  - `GET /api/on-duty-sessions/mine?page&pageSize` (employee; own sessions with `approvalStatus`, punches, journey, approval block; `counts {waiting,month,approved,rejected}` over all rows).
  - Pay (employee, read-only on payroll): `GET /api/my/salary-insights?year` (periods with allocated, earnedGross, absentLoss = allocated - stored gross, lateDeduction / permissionDeduction from the slip breakdown, otPay, pf, esi, tds, advance, totalDeductions, netPayable, counts, notes for figures payroll does not store, `steps[]` waterfall, `payroll{...,hrChanged}`), `GET /api/my/salary-slips/<id>/breakdown` (one period), `GET /api/my/compensation-history?year` (staff; year timeline with `source` hr | automatic | company, `givenByHr`, new kinds compensation_day / balance_credit / alternative_day, `otPayByMonth`). `/api/employee/compensation` (90 days) is unchanged.
  - Advances (employee): `GET /api/my/advances/eligibility` (window 20th-month end IST, monthly salary = `Employee.salary_amount`, 60% limit floored - superseded 2026-11-26: the 21st-22nd, 50 % of the 1st-20th earned salary, see "Settlement rules 2026-11-26", deduction months, rules), `GET /api/my/advances`, `GET /api/my/advances/<id>` (requested/approved amounts, schedule with planned|deducted|due|upcoming, balanceDue, timeline), `POST /api/my/advances` `{advanceType: general|term, amount, repaymentMonths?, purpose}` (codes inactive, workflow_disabled, invalid, window_closed, no_salary, over_limit, duplicate). Salary Advance deducted in the application month; Term Loan 1-12 months from next month, min Rs1,000, EMI rounded up, last smaller. HR `PUT /api/advances/<id>` also takes `amount` (<= requested, only while pending), `repaymentStartMonth`, `repaymentStartYear`; `advance_json` adds `requestedAmount`, `salaryAtRequest`, `appliedBy`, `approval`.
  - Reminders: `GET /api/my/pending-requests` (employee's own waiting requests across leave, permission, casual_leave, missing_punch, on_duty, outpass, resignation, advance (employee-applied), request; stage, approver, steps, trail, `canRemind`, `nextReminderAt`); `POST /api/my/pending-requests/<module>/<id>/remind` (24 h per request: 429 `too_soon` + Retry-After; 404 not_found; 409 already_decided). Head reminded via a `Notification` (type and source `approval_reminder`, title "Reminder: request waiting", opens Approvals on the phone); HR via `GET /api/hr/approval-reminders?days=7` shown on the Requests hub. Mobile Messages has an "Approval reminder" switch (`mobile_messages.EXTRA_TYPES`).
  - Round 2 (2026-10-31): `GET /api/my/pending-requests` also lists HR-raised `attendance_correction` items and every item adds `raisedBy` (employee | hr), `raisedByLabel`, `raisedByName`, `details[]`, `change {date, fromLabel, fromShifts, toLabel, toShifts, firstPunch, lastPunch, marks[], text}`; top-level `recentHrEdits[]` (HR attendance edits decided in the last `recentDays`=30). Payroll `PATCH /api/payroll/<id>` now sets `final_salary = gross_salary + ot_amount + bonus - deductions` (OT was dropped before). Images: `api/image_compress.py` (profiles photo 800 px q70, document 1600 px q75, logo 600 px; bytes-sniffed, EXIF orientation applied and stripped, kept only when >=10 % smaller or resized/rotated, never refuses an upload) is applied in `db_file_storage.DbFileStorage._save` to every image FileField (name extension follows a format change) and to the base64 text columns `employees.photo_url` (create, PATCH, Device Control photo), `payroll_settings.company_logo/signature_image/authorized_signature`, `company_document_settings.logo_override`; management command `compress_stored_images` (dry run by default; `--apply`, `--batch-size`, `--only files|text`, `--noinput`) compresses already-stored images in place.
  - Round 3 (2026-10-31): HOD history `GET /api/manager/requests/summary` (`{categories[{key, workflow, label, pending, approved, rejected}], total}`) and `GET /api/manager/requests?category=leave|permission|casual_leave|attendance|missing_punch|outpass|holiday_work|resignation&status=pending|approved|rejected|on_duty&search&page&page_size<=50` (`{counts, items, page, pageSize, total, hasMore}`; items = the `/manager/pending-requests` row shape + `category`, `historyStatus`, `outcome{state, yourDecision, decidedByYou, decidedByRole, decidedByName, decidedAt, decisions[]}`), On-Duty rows add `date` and `punches[{id, punchDate, punchTime, punchType, punchNumber, status, hasPhoto, hasPhoto2, latitude, longitude, accuracyM, isMocked}]` (on_duty gated by `can_approve_on_duty`; approved = active|completed); active department heads only, same `hod_scope` scope and per-person switches (403 `category_disabled`), read-only (`api/mobile_approvals_views.py`, `urls_mobile_approvals.py`). Mobile sign-out rule: only `/auth/me` 401 or 403 with a JSON `{error}` clears the session.
  - Notifications (2026-11-02): every row from `GET /api/notifications`, `PATCH /api/notifications/<pk>/read` and HR `POST /api/notifications` adds `target` = null | `{kind, id, date, role: self|approver, category, label}` (kinds: leave, casual_leave, permission, missing_punch, outpass, on_duty, geo_punch, attendance, salary_slip, documents, id_card, compensation, advance, resignation, chat, approvals, my_requests, request, shift, holidays, profile). Worked out by `api/notification_targets.py` without a column, in this order: `reminder:<id>` key, `wa:` WhatsApp dedupe key (`approval:<module>:<pk>:<decision>`, `geo:`, `geopunch:`, `gate:out|in:`, alert keys with a date), catalogue `source`, then `type` + message text; covers old rows. Push data adds `target {kind, id, category}`. `view_common.paginate` gained an optional `prepare(rows)` hook (used to build the reminder lookup once per page).
  - Request window (2026-11-02): `request_window.GRACE_DAYS = 5` (last month stays open on the 1st-5th; was 2). Same rule and the same 137 shared vectors in the backend, HR portal, mobile app and Employee Web App.
- **Casual Leave policy 2026-11-21 (migration `0177_casual_leave_policy`, model `CasualLeavePolicy`, table `casual_leave_policy`, one row pk=1 created by the first save; `cl_balance.policy()` reads it without creating it and falls back to the defaults).** Columns: `eligibility_basis` months|days (default months), `eligibility_value` int (6; 0-120 months / 0-3650 days), `allocation` monthly|yearly (monthly), `monthly_allocation` decimal(4,1) (1; 0.5-31 in half days), `yearly_allocation` decimal(5,1) (12; 0.5-366), `carry_forward` bool (true), `year_end_carry` bool (false), `year_end_carry_max` decimal(5,1) null (null = no limit), `half_day_allowed` bool (true), `updated_by`, `updated_at`. Engine (`api/cl_balance.py`): a `YearLedger` per employee-year: start = max(1 Jan, `cl_balance_since`, the day the service is complete; an unknown join date sets no limit); monthly = each month from the start month gets `monthly_allocation`, yearly = `yearly_allocation` in the start month; approved / pending parts count in their own month (an HR Carry Forward CL dated before the start counts in the start month; birthday CL never). `available(month)` = with carry (always for yearly) the least that is left in that or any later month of the year (a later booking keeps its days), without carry that month's own days left. Year end: lapse, or `carried_out` = min(left, max) into next year (`ledgers()` walks the years from the cut-over). Balance block keys unchanged (`total` = given so far up to the month shown, `remaining` = available now; a month before the start shows what the start gives) plus `asOf` (YYYY-MM), `allocation`, `perMonth`, `perYear`, `carriedIn`, `carryForward`, `yearEnd` lapse|carry, `leftAtYearEnd`; an untracked year now shows total/remaining 0. `month_usage` rows add `allocated`, `available`. History kinds add `allocated`, `month_lapsed`, `carried_out` (first line stays `opening`). `GET|PUT /api/casual-leave-policy` (Settings -> Casual Leave, permission node `settings.casual_leave`, api `casual-leave-policy`; follows `settings` while unset): GET `{yearlyEntitlement, halfDayCounts, balanceSince, eligibilityMonths (null for days), staffOnly, rule, eligibilityBasis, eligibilityValue, serviceText, allocation, monthlyAllocation, yearlyAllocation, allocationText, carryForward, yearEnd, yearEndCarryMax, halfDayAllowed, updatedBy, updatedAt, canEdit, limits{monthsMax, daysMax, monthlyMax, yearlyMax}}`; PUT any of `{eligibilityBasis, eligibilityValue, allocation, monthlyAllocation, yearlyAllocation, carryForward, yearEnd, yearEndCarryMax, halfDayAllowed, balanceSince}` (missing keys kept; all or nothing; 400 `{error, errors{key: message}}`: year-end carry needs carry forward with the monthly allocation; with half days off the allocation / max in use must be whole days; branch login 403; audit module `settings` "Casual Leave policy changed: <label> <before> -> <after>; ..."). `GET /api/casual-leaves/policy` returns the same policy block (PUT `{balanceSince}` unchanged). My-eligibility adds `policy`, `halfDayAllowed`, `portions` without the halves when they are off, `yearlyEntitlement` = the days the year gives this employee; months[].`remaining` = what the month still holds. Board adds `policy`, rows `serviceDays`, `eligibleFrom` by the policy, reason "50/180 days of service"; `yearlyEntitlement` = 12 x monthly or the yearly days. Refusals: "Eligible after 30 days of service (currently 10 days)", "No Casual Leave left for November 2026: every day given so far (1 day a month) is used or waiting for approval" / "...: the month's 1 day is used ..." (no carry) / "No Casual Leave left for 2026: all 12 days ..." (yearly), "Half-day Casual Leave is switched off. Choose Full day.", "Casual Leave counts from 15 Sep 2026 (6 months of service complete). Choose a later date.". Carry Forward assign: carry = picked days <= available this month; no carry = per picked month; balanceBefore/After = this month's available before / after. Reports (Leave Report, Overall Leave, Customise `att.cl_balance` as of the report month) and MD leave analytics (`given`, `allocationText`, entitlement = a full year's days) read the same engine. Tests `api/tests_cl_policy.py`.
- **Attendance-edit round 2026-11-02 (migration `0139_cl_balance_since`: `payroll_settings.cl_balance_since` DATE, default 2026-11-02; `api/cl_balance.py`, `api/hr_edit_marks.py`)**.
  - `hrEdit` (latest HR edit of a day, waiting or decided; an applied edit reverted with "Revert to automatic" drops it): `{requestId, status: waiting_hod|waiting_hr|applied|rejected, stageLabel, from{label,shifts}, to{label,shifts}, option: worked|compensation|not_worked|permission|late|casual_leave|on_duty, type, typeLabel, reason, comment, raisedBy, raisedAt, decidedBy, decidedAt}`. In `GET /api/attendance/employee/<id>?month&year` every `records[]` row has `hrEdit` (null or object); payroll details (staff + production, also `?live=1`) add it to `days[]`, `offDays[]` and `offDays[].attendance` only when there is one; override request dicts (edit-context `requests`, HOD rows) add `option` + `hrEdit`. HR portal type `HrEdit` in `custom-hooks/payroll-insights.ts` (a contract test parses it).
  - Edit options: `GET /api/attendance/edit-context` adds `options` (groups worked, compensation, not_worked, permission, late, casual_leave, on_duty; each `{key,label,description,items[]}`, an item `{key,label,group,groupLabel,description,status,shifts,shiftChoices,choices[{value,label,description,shifts,days,durationMinutes,available,unavailableReason}],choiceRequired,worked,compensation,staffOnly,available,unavailableReason}` worked out for that day), `clBalance` (balance block, null for production) and `hrEdit`; `types` unchanged. `POST /api/attendance/override` accepts `type` `permission` + `choice` morning_late_in|evening_early_out|middle_permission (alias `permissionType`, 60 min), `late` + mark|unmark (alias `late`), `casual_leave` + full|first_half|second_half (alias `portion`), `on_duty` (+ optional `destination` <= 200 chars). Same HOD -> HR pipeline and responses. On the final approval: an approved `EmployeePermission` (counts toward the monthly allowance), a manual day with `is_late` set/cleared, an approved `CasualLeaveRequest` (source `hr_edit`, written like an approved CL) or a manual Present 1.00 day with source On-Duty (payroll calendar `onDuty {state: verified, label: "On-Duty marked by HR (attendance edit)", destination}`).
  - CL yearly balance: 12 days per calendar year from `max(cl_balance_since, 1 Jan)`; approved + pending CL count (half = 0.5), waiting HR CL edits hold days, rejected frees, lapses 31 Dec. CL dated before the cut-over keeps one-per-month. Balance block `{total, used, pending, remaining, year, since, endsOn, cutOver, tracked}`. `GET /api/casual-leaves/my-eligibility` adds `balance`, `rule` (yearly_balance | one_per_month) and `monthsUsage[12]` (`{month, label, used, pending, beforeCutOver, rule, parts[{id, requestKind, date, portion, portionLabel, days, status, source, counted}]}`); old keys kept (`usedThisYear` / `waitingThisYear` / `remainingThisYear` mirror the balance). HR board `GET /api/casual-leaves/eligibility` rows add `balance` and `reasonCode: "no_balance"` (replaces `used_this_month` under the yearly rule); top level `rule`, `cutOver`, `yearlyEntitlement`. CL rows add `source` (employee | hr_edit) and `hrEditRequestId`. New `GET /api/casual-leaves/history?year=&employeeId=` (employee: own; HR passes `employeeId`) -> `{employeeId, year, total, balance, entries[{kind: opening|approved|pending|rejected|lapsed, on, date, portion, portionLabel, days, change, balanceBefore, balanceAfter, requestId, requestKind, source, status, text}]}`. New `GET|PUT /api/casual-leaves/policy` (GET `{yearlyEntitlement, halfDayCounts, balanceSince, eligibilityMonths, staffOnly, rule}`; PUT `{balanceSince}` needs casual_leave edit, branch-limited 403). Report Center `casual-leave-eligibility-usage`: a period whose month ends on/after the cut-over uses `cl_balance.balances` (approved / pending / remaining in days, NUMBER columns; eligibility key `no_balance` "No Casual Leave left" replaces `used_this_month`); earlier periods keep one-per-month.
  - **Salary slip = Payroll Report 2026-11-04 (`api/salary_slip_figures.py`)**. `build_salary_slip_pdf` and the bulk two-per-page slip take earnings / deductions / NET / days from `statement_rows` for the slip's payroll (found by employee + month/year/week or period): staff earnings Basic salary, PTRL, Others Allow, Lop & PS amount (gross - monthly total), OT, Bonus = eSalary; deductions Advance, ESI, PF, TDS, Others = totalDeduction; NET = payroll.final_salary. Zero lines are left out; a slip without a payroll uses its own stored fields. Leave table = yearly CL balance (+ other LeaveBalance types). The Salary Statement (staff and production) no longer has a `tAdvance` column.
  - **Report sections 2026-11-04 (`api/reporting/types.py` `ReportSection`)**. A report may return `sections` (title, columns, rows, totals, notes, sheet, empty): each becomes its own sheet in the Excel export and its own section on a new page of the PDF; the run payload carries `sections` (normalised rows). `hr-salary-statement` adds *PF, ESI & TDS details* to its exports only (sheet `PF ESI TDS`): one row per payroll whose slip category is co_emp / tds or that has PF / ESI / TDS, columns `sno, code, name, department, category, wages, pfRate, pf, esiRate, esi, tdsRate, tdsBase, tds, total, how`, from the slip's `breakdown_details.deductions.statutory` and the Payroll's TDS. The statement's ESI / PF / TDS column weights went from 1 to 1.25 (amounts no longer wrap in the PDF).
  - **MD auto attendance 2026-11-05 (`api/md_auto_attendance.py`, `md_auto_attendance_scheduler.py`)**. APScheduler cron 20:00 Asia/Kolkata (job id `md_auto_attendance`, started from `apps.py`, never under tests) runs `md_auto_attendance.run()`: for employee codes `AUTO_PRESENT_CODES` (2671, 1; env `MD_AUTO_ATTENDANCE_CODES` overrides) that are active staff in department `MD`, every working day from `START_DATE` 2026-01-01 (env `MD_AUTO_ATTENDANCE_START`) up to now (a day before the first EmployeeShiftAssignment is timed by that first assignment's shift) with no AttendanceLog, no manual AttendanceDayRecord, no Attendance present row, no approved LeaveRequest (full / half) and no approved CasualLeaveRequest, not a Sunday / Holiday / Saturday-off / before join_date / without a shift, gets two `AttendanceLog` rows (IN, OUT; `source='auto:md'`, label "Auto Attendance"; times seeded per employee+day: IN in [start-15 min, start+grace-1 min:59], OUT in [end-grace, end+min(10, OT threshold-1) min], today only up to now-1 min), then `compute_range_records` recomputes those days. `attendance_final._resolve_primary_source` returns `auto:md` for a day whose only punches are these. Command: `manage.py md_auto_attendance [--dry-run] [--month YYYY-MM]`.
  - **Unit-wise Salary Statement 2026-11-04 (`hr-salary-statement`)**. Rows are unit by unit (`unit_blocks`: branch = unit, label from `api/unit_labels.unit_label` - HO / U-n / branch code, *Other* for no branch; order `unit_sort_key`: HO, natural label, no unit last): a band row (`_kind: total`, name *"HO – Head Office   119 employees"*, no money), per department the heading (`_kind: subtotal`, no money), the rows and the Sub total, then the unit total (`_kind: total`, name *"<unit title> total"*, only with more than one unit). SNO restarts at 1 per unit. New last column `unit` (TEXT) on every line of a unit; the PF ESI TDS section rows carry `unit` too (SNO per unit). Same-name departments inside one unit are merged into one heading (`_merge_same_names`, case-insensitive; rows in employee-code order, SNO renumbered; 2026-11-05, replaced the earlier `_tell_apart` relabelling). Summary gains *Units*; *Departments* = distinct department ids. The spec now has its own `pdf_builder` / `xlsx_builder` (`reporting/definitions/hr_reports_salary_statement_files.py`), fed the unit blocks through `ReportContext._cache['salary_statement_units']` (falls back to the generic builders without them or when truncated): PDF A3 landscape, type size fitted to the columns (10 to 6 pt), no ₹ per cell, grey zeros, `(contd.)` bands via `_UnitTable.split`, a blank `GAP` line (2026-11-05) after a Sub total before the next heading and before every further unit band (PDF: one-line-high row, no ruling, NOSPLIT with the line above; Excel: an empty row); Staff regeneration keeps `Payroll.status='paid'` (Mark as Cleared) since 2026-11-05 (`_generate_staff_payroll` reads the existing row's status; figures recomputed); production periods already skip paid rows. Advance column = SalarySlip.advance_deduction = the month's General + Term repayments the engine deducted. Engine fix 2026-11-05 (`payroll_views._pending_advance_repayments`): a staff payroll takes every `payment_method=payroll` repayment of its month, processed or not (`whole_month`), a production period also the ids its own slip recorded (`_deducted_before`, `again`), so generating a month/period again no longer drops the deduction; `_mark_repayments_processed` still adds a repayment to `total_repaid` once. Columns since 2026-11-05 (owner): `sno, code, name, designation, basic, otherSalary, total, present, cl, hd, totalDays, lop, companyDays (INTEGER, Payroll.total_working_days), eSalary, pf, esi, tds, [advance], others, totalDeduction, net, remarks, unit` (`report_values`: basic = 50% of total, otherSalary = total - basic, hd = slip summary holidayDays (new-format payrolls) + paidLeaveDays, present = totalDays - cl - hd, the rest the statement's own; active employees only (`employee__status='active'`, no employeeStatus filter); `totalDeduction` = statement total - exact ESI + rounded ESI; each unit's table after a PageBreak (Excel `row_breaks` before each later band); each unit ends with its totals block `unit_figures(block)` (title "<unit title> Total"; `FIGURE_ROWS`: Total Employees, basic, otherSalary, total, eSalary, net / pf, esi, tds, advance, others, totalDeduction; NET highlighted; Unit column filled in Excel), with several units each unit's block is followed by its own "<unit title>: Final Summary" (`final_figures_for(block.total)`: total, eSalary, totalDeduction, net; Net Pay highlighted); several units add an "All units" recap page (unit totals + TOTAL + "All units Total" block + the company "Final Summary" `final_figures(out)`) before the signatures; one unit: one Final Summary; one unit: its "<unit> Total" block + signatures; `esi` and `net` rounded UP to the whole rupee (`round_up`, ROUND_CEILING, 2026-11-05; since 2026-11-10 the engines store them that way - `pf_esi.round_up_rupee` on the employee ESI in `_statutory` and on the NET in `_generate_staff_payroll` / `_generate_production_payroll` / PATCH `/api/payroll/<id>` - so `round_up` here only changes payrolls generated earlier; the bank file (`frontend/src/lib/payrollExcelExport.ts`) pays `roundUpRupee(finalSalary)`; payroll lists (`/api/payroll` without employeeId, `/api/payroll/production` without employeeId, `scope_payrolls`, `/api/salary-slips` without employeeId) list `employee__status='active'` only; the PF ESI TDS section's ESI too, its `total` follows; sums are of the rounded values); PTRL / Others Allow / Lop& PSAmt dropped; `advance` always printed right after `tds`, owner 2026-11-05). SUM_KEYS = the money columns. No summary (empty `summary`: the PDF goes from the title band straight to the column headers). The files skip `notes` (screen keeps them) and close with `summary_figures` cards (Total Employees, Fixed Salary = totals.total, Earned Salary, Detection Amount = totals.others, Net Pay) + `SIGNATURES` (Prepared By, Checked By, HRM, Auditor, MD; PDF KeepTogether, Excel rows TOTAL+3 / +4 / signing row / titles), then the PF ESI TDS section (no notes either). Notes are the report's own (`column_notes`), no longer the Payroll page's `statement_notes`. Excel regular (not write-only) workbook, header row 7, merged band rows with the unit in the Unit column, auto-filter through the TOTAL row, panes frozen at D8, A3 landscape fit to width. `reporting/export_pdf._canvas_maker` takes optional `margin` / `baseline`.
  - **Production Salary Statement 2026-11-06 (`hr-production-salary-statement`, `reporting/definitions/hr_reports_production_statement.py`, module `production_payroll`, category `hr`)**. The staff statement's printed format for one pay period of one production cycle; the Production Payroll pages' Export menu downloads it (`/api/reports/export/hr-production-salary-statement?fmt=xlsx|pdf&cycle=&dateFrom=&dateTo=[&paymentStatus=]`). Filters: `cycle` (select weekly | biweekly | monthly, required, default weekly), `dateRange` labelled *Pay period* (optional, default empty, max 120 days), branch / department / designation / employee, `paymentStatus`. Period: the generated period of the cycle whose start..end equals the dates, else the one generated period overlapping them; several overlapping = 400 `invalid_filter` (field `dateFrom`) naming them; none = an empty statement; no dates = the latest generated period of the cycle in the caller's scope; the resolved dates are written back into the params so the filters echo / file header / audit log name the period. Rows: `scope_payrolls` (the Salary tab's rows for the cycle and exact period) + `ctx.emp_q` + active employees only, values from `payroll_statement_views.statement_rows` mapped by `report_values` (ESI and NET `round_up`, `totalDeduction` = statement total - ESI + rounded ESI). Columns `sno, code, name, designation, rate (CURRENCY, not summed), days, worked, absent, shifts (NUMBER, not summed), eSalary (Gross Earned), pf, esi, tds, advance, others, totalDeduction, net (summed), remarks, unit`. Unit blocks, statement lines, the PF ESI TDS section (`statutory_section(..., production=True)`: PF from the first-portion share of the period pay) and the PDF / Excel builders are the staff module's, the files taking a `StatementLayout` (`hr_reports_salary_statement_files.py`: sum keys, the totals-block rows and the Final Summary cards; staff is the default layout and its files are unchanged). Production cards: totals block (Total Employees, Gross Earned, NET / PF, ESI, TDS, Advance, Others, Total Deduction), Final Summary (Total Employees, Gross Earned, Detection Amount = others, Total Deduction, Net Pay). Rows of cards of different lengths share the width (`_cards` spans, lcm). Tests: `tests_reporting_hr_production_statement.py`.
  - **Carry Forward 2026-11-04 (migrations `0141_casual_leave_adjustments`, `0142_cl_adjustment_assign`; `api/cl_adjustment_views.py`)**. The balance stays a fixed 12 (block unchanged). Approved CL whose `approval_trail` has `via: "carry_forward"` (HR gave it for an absent / on-leave / half day) counts against the balance even when dated before the cut-over (`cl_balance.Part.assigned`; source `hr_assign` in parts and history, history text "Casual Leave given by HR for an absent / leave / half day"). Endpoints (HR, `casual_leave` module; GET view, POST edit; branch scoped): `GET /api/casual-leaves/absent-dates?employeeIds=&month=&year=` -> `{year, month, monthLabel, monthStart, monthEnd, lastDay, assignable, employees[{employeeId, balance, absent[Day], onLeave[Day], halfDay[Day], dates[Day], calendar[{date, weekday, status: absent|on_leave|half_shift|present|holiday|cl|none|future, selectable, label}]}]}` with Day `{date, weekday, status: absent|on_leave|half_shift, label, portions[], suggested, worked: morning|evening|null, firstPunch, lastPunch, manual, halves: {first, second} | null}`; a day counts when `AttendanceDayRecord.status` is absent / on_leave / half_shift, up to today, holding no pending/approved CL; `portions`: a `source="manual"` day `["full"]`, a half day with a known worked half (`attendance_final.half_period`) `[missed half, "full"]` (suggested = the missed half), otherwise all three (suggested `full`); `halves` from the day's shift (`_shift_halves_json`). `POST /api/casual-leaves/assign {reason 3-300, items[{employeeId, limit 0.5-31 in half days, dates[{date, portion: full|first_half|second_half} | "YYYY-MM-DD" (= full)]}]}` -> 201 `{count, days, items[Adjustment]}`: every date open and its portion allowed that day, each date once, sum of days (half = 0.5) `<= limit` and `<= remaining`, this year up to today, staff, active, 6 months of service; all or nothing (400 `{error, problems[{employeeId, employeeName, error}]}`); each date becomes an approved `CasualLeaveRequest` with that portion, written like an approved CL (`_write_attendance_for_cl`: full = manual Present 1.00, a half recomputes the day: the half pays 0.50 and the other half counts by the punches; the LeaveRequest of an on-leave day is untouched) and one `kind="assign"` row records the round with `dates` = `[{date, portion}]`. `GET /api/casual-leaves/adjustments?year=&employeeId=&page=&pageSize=` (GET only; POST 405) -> `{year, items[Adjustment], total, page, pageSize, summary{changes, employees, days}}`, `kind="assign"` rows only. Adjustment = `{id, employeeId, employeeCode, employeeName, department, branch, year, days (minus the days), dates[date], parts[{date, portion, portionLabel, days}], reason, balanceBefore, balanceAfter, createdBy, createdAt}` (an older row's bare dates read as full days). Audit module `casual_leave`.
- **Mobile Messages (`mobile_messages_views.py`, module `mobile_app_login`, HR only, branch scoped)**: `GET /api/mobile-app/messages/overview` (devices registered, pushes today / 7 / 30 days by result, read rate, by kind, by day); `GET|PUT /api/mobile-app/messages/controls` (`{pushEnabled, controls[{key,label,group,kind,enabled}]}`; PUT `{pushEnabled?, types:{key:bool}}`, audited; keys are the WhatsApp catalogue keys except one-time codes, plus `approval:<workflow>`; settings in `MobileMessageSettings`, singleton pk=1); `GET /api/mobile-app/messages/log` (filters `search`, `status` = sent|delivered|no_device|failed|off, `kind` = catalogue key | manual | older, `read`, `dateFrom`, `dateTo`, `page`); `GET /api/mobile-app/messages/devices` (`has=with|without`, `search`; employees with their push-token count); `POST /api/mobile-app/messages/send` (`{employeeId, title<=60, message<=500}` -> a `Notification` with `source="manual"`, pushed like any other). `Notification` gained `source`, `related_module`, `push_status` ("" | sent | delivered | no_device | off | failed), `push_error`, `pushed_at`, `push_tickets` (JSON `[[token, expo ticket id]]` kept while the receipt is pending; migrations `0135_notification_title_dedupe`, `0136_mobile_messages`, `0137_notification_push_tickets`); `push_receipts.check_pending()` (called by the overview and log endpoints, never raises) asks Expo `getReceipts` for pushes sent over a minute ago: all accepted -> `delivered`, all refused -> `failed` with the reason (`InvalidCredentials` = the app has no Firebase/FCM key), `DeviceNotRegistered` deletes the token; `signals.send_push_on_notification` records the result and honours `mobile_messages.push_allowed`.
- **GET, POST /api/notifications** — GET returns the caller's own notifications if an employee token, else HR's branch-scoped view of all employees' notifications (unscoped admins see everything), with an `unreadOnly` filter; POST creates an arbitrary notification for any employee but is explicitly blocked for employee tokens (403) so only HR/server-side logic can plant one. `@require_auth` on the outer view (POST further gated internally to HR-only).
- **PATCH /api/notifications/\<pk\>/read** — `@require_auth`. Marks one notification read; an employee token may only mark its own (403 otherwise).
- **PATCH /api/notifications/mark-all-read** — `@require_auth`. One UPDATE marks every unread notification the caller can see as read: an employee token its own; an HR token every notification the HR list shows it (its branches, all for an unscoped admin). Returns `{updated}`. (Before 2026-11-05 HR was refused and the HR page sent one PATCH per unread message, which overloaded the server.) `GET /api/notifications?countOnly=1` (with `unreadOnly=true` for the sidebar badge) returns `{count}` instead of the rows.
- **POST /api/my/push-token** — `@require_auth`. Upserts an Expo push token for the calling employee, keyed by token value (so re-registration or a different employee on the same device just reassigns it).

## Company Chat (chat_views.py)

- **GET /api/chat/channels** — `@require_auth`. Returns the caller's available channels: the branch-wide company channel plus (for an employee with a department) their department's private channel; an HR portal user (no Employee row) gets only their branch's company channel.
- **GET, POST /api/chat/channels/\<pk\>/messages** — `@require_auth`. GET polls recent messages (paginated via `before`/`after` cursors, up to 200) with reply/reaction data; POST posts a text message (optionally as a reply). Enforces that a department channel is only readable/writable by members of that department, that a channel belongs to the caller's own branch, and that an HR portal user may only use the company channel (never a department channel).
- **POST, DELETE /api/chat/messages/\<pk\>/reactions** — `@require_auth`. Adds or removes an emoji reaction from the caller on one message, gated by the same department-membership check as the parent channel.

## Backup & Restore

- **GET `/api/backup`** — Returns backup status: configured backup directory, `pg_dump` availability, list of existing backups, backup schedule config, and Google Drive configured flag. **Auth: `@require_hr`.**
- **POST `/api/backup/run`** — Builds a full application backup (DB + uploaded files) into the given/saved directory, updates the saved directory if changed, prunes old backups per retention count, and logs the action. **Auth: `@require_hr`.**
- **GET `/api/backup/download/\<str:filename\>`** — Streams a specific backup file's bytes (fetched from the database first, falling back to local disk for pre-existing backups) as a `.zip` download. **Auth: `@require_hr`.**
- **GET/PUT `/api/backup/schedule`** — GET returns the `BackupSchedule` singleton; PUT updates enabled flag/time/days-of-week/retention count and immediately re-applies the schedule to the live APScheduler. **Auth: `@require_hr`.**
- **GET/PUT `/api/backup/drive`** — GET returns Google Drive backup config (folder ID, whether a service-account key is set, last upload status) without ever echoing the stored key; PUT updates enabled/folder/service-account JSON (only overwrites the key if a new one is actually supplied). **Auth: `@require_hr`.**
- **POST `/api/backup/drive/test`** — Tests a Google Drive connection using either the supplied or the saved folder ID/service-account JSON. **Auth: `@require_hr`.**
- **POST `/api/backup/restore/validate`** — Uploads and validates a backup file (multipart), stages it, and returns its manifest, media file count, size, warnings, staleness info, and a guided-restore script — read-only with respect to the live app. **Auth: `@require_hr`** (multipart upload).
- **POST `/api/backup/restore/run`** — Takes an already-staged backup path and kicks off a fully-automated restore as a detached OS process (`manage.py restore_backup`) after first taking a pre-restore safety backup of current state; writes a maintenance-lock marker and status file. This is the destructive, irreversible-in-place operation. **Auth: `@require_super_admin`** (the strictest guard in this file, layered on top of the normal HR-level access).
- **GET `/api/backup/restore/status`** — Polls the restore progress status file. **Auth: no auth decorator at all — deliberately, per its docstring, because during an active restore the DB (and therefore any auth check) may be briefly unreachable and this endpoint must keep working through that window.**

## Mobile Login (Mobile App Access Management)

- **GET `/api/mobile-app-logins`** — Lists STAFF employees (production excluded) with mobile-app access state (`hasPassword`, `lastMobileLoginAt`, registered device count) plus summary counts, filterable by access tier/status/search, branch-scoped. **Auth: `@require_hr`.**
- **GET `/api/mobile-app-logins/export`** — Exports the currently-filtered staff list (name, code, phone, department) as an `.xlsx` file using the exact same filters as the list endpoint, and logs the export. **Auth: `@require_hr`.**
- **POST `/api/mobile-app-logins/\<int:employee_id\>/reset-password`** — Sets a new bcrypt-hashed mobile-app password for an employee, or clears it entirely (`{"clear": true}`) forcing them to re-run Set Password; never returns the stored/plaintext password since bcrypt hashes are one-way, and deliberately does not touch `last_mobile_login_at`. **Auth: `@require_hr`.**

## WhatsApp: Meta's webhook and the document senders (whatsapp_views.py)

WhatsApp goes through the official Meta WhatsApp Cloud API only (2026-11-20): every message is an approved template. How it
works end to end: `whatsapp-meta-cloud-integration.md`.

- **GET / POST `/api/whatsapp/webhook/`** (also without the slash) — Meta's webhook. Public by design (no login, no JWT,
  csrf-exempt): the verify token (GET) and the signature (POST) are the only credentials. GET with `hub.mode=subscribe` and
  `hub.verify_token` equal to `WHATSAPP_CLOUD_WEBHOOK_VERIFY_TOKEN` answers `hub.challenge` as `text/plain`, anything else
  403. POST needs `X-Hub-Signature-256: sha256=<HMAC-SHA256 of the raw body with WHATSAPP_CLOUD_APP_SECRET>` (constant-time
  compare; missing or wrong = 403, nothing read). A signed POST always answers 200 and stamps
  `whatsapp_settings.last_webhook_at`: `statuses[]` (sent / delivered / read / failed, never backwards) update the log row by
  its wamid (`delivered_at`, `read_at`, `pricing_category`, `billable`, the error); an inbound text "STOP" from an employee's
  registered number opts them out (reason "Replied STOP"; the text is never stored); template status / quality events update
  or create the `whatsapp_meta_template` row.
- Every single-document WhatsApp endpoint (salary slip, offer / experience / resignation letter, ID card, employee document)
  **queues** the message and answers `{ok, sentTo, status, queued}` (`status` = the row's status, usually `queued`; 400
  `{error}` when it was refused: not configured, no phone, switched off, its template not approved, opted out). The file is
  uploaded to Meta when its turn comes and travels in the template's header (a photo of an employee document is sent as a
  one-page PDF). The bulk salary-slip send is refused up front while the type is off or its template is not approved.
- Retired 2026-11-20 (404): `GET /api/whatsapp/status`, `GET /api/whatsapp/media/<token>`, `GET/PUT /api/whatsapp/templates…`,
  `/api/whatsapp-control/templates…` (with Meta the wording IS the approved template).

## WhatsApp Control and the send queue (whatsapp_control_views.py, whatsapp_test_views.py, whatsapp_templates.py, whatsapp_usage.py, whatsapp_dispatcher.py)

All `@require_hr`, permission module `whatsapp_control` and its tab keys `whatsapp_control.<tab>` (non-GET needs Edit),
branch-scoped where they list employees or messages. Rates are fractions 0-1; money is INR. Behaviour:
`whatsapp-meta-cloud-integration.md`.

- **GET `/api/whatsapp-control/overview`** — `{connection: {configured, sendingAllowed, blockReasons[], qualityRating,
  messagingLimitTier, tierLimit, uniqueRecipients24h, displayNumber, verifiedName, status, nameStatus, throughput, tokenOk,
  error, checkedAt, lastWebhookAt, apiVersion}, month: {sent, delivered, read, failed, skipped, expired, queued, deliveryRate,
  readRate, billable}, cost: {soFar, soFarWithGst, projected, projectedWithGst, gstRate, budget, budgetUsedPct,
  projectedBudgetPct, budgetIncludesGst: false, currency, isCurrentMonth, daysElapsed, daysInMonth}, templates: {approved,
  pending, rejected, paused, total, missingForEnabledTypes: [{type, label, templateName}]}, otp: {enabled, available, purposes,
  problems, templateName, templateStatus, expiryMinutes, templateExpiryMinutes, month: {sent, delivered, failed, verified}},
  queue: {...as GET queue}, alerts: [{level: error|warning|info, code, message}]}` plus the older `config`, `today`,
  `thisMonth`, `recentFailures`, `stalePending`, `categories`, `relatedModules`. `sent` counts sent + delivered + read; alert
  codes include `not_configured`, `token_invalid`, `meta_unreachable`, `sending_blocked`, `engine_off`, `queue_paused`,
  `templates_missing`, `templates_pending`, `template_quality`, `quality_yellow` / `quality_red`, `tier_near_limit`,
  `number_status`, `otp_template`, `webhook_never`, budget alerts.
- **GET `/api/whatsapp-control/usage?month=YYYY-MM`** (default this month) — `{month, days: [{date, sent, delivered, read,
  failed, skipped, expired, queued, billable, byCategory: {authentication, utility, marketing, service}}], totals: {sent,
  delivered, read, failed, skipped, expired, queued, billable, deliveryRate, readRate}, byCategory: {<cat>: {messages, billable,
  rate, cost}}, byType: [{type, label, module, moduleLabel, messages, billable, failed, categories, cost}], cost: {...as the
  overview}, rates, defaultRates, meta: {available, cost, volume, byCategory, lastSyncedAt, error}}`. A row's category: Meta's
  pricing category (webhook), else its template's, else the catalog's (codes = authentication); billable: Meta's flag, else
  every sent row of a non-service category; a row with no template name and no Meta pricing (sent before Meta) is counted, never
  charged. `meta` = Meta's pricing analytics, cached 10 minutes ("Meta figures unavailable" on failure). Projection =
  cost so far / elapsed days x days in the month (current month only).
- **GET / PATCH / PUT `/api/whatsapp-control/settings`** — `{groups, features: [{key, label, description, group, enabled}],
  timings, queueLimits, quietHours, engineEnabled, otpEnabled, templateOverrides, messageTypes, priceRates,
  defaultPriceRates, gstRate, currency, monthlyBudget, config, updatedAt}`. A `features` entry `type:<document_type>` exists
  for every type without a boolean of its own (or sharing one). `messageTypes`: `{<type>: {templateName (null = never sent
  through Meta), switches: [keys that must all be on besides the engine: otpEnabled, the section master, a shared switch,
  its own]}}`. PATCH (PUT still works) accepts `engineEnabled`, `otpEnabled` (the WhatsApp codes master), any feature
  key, `type:<key>` booleans, the timings and queue limits, `quietHours`, `templateOverrides` (merged; keys must be catalog
  types sent through Meta, names lowercase / digits / underscores; a blank or the default name removes the override),
  `priceRates` (`{authentication|utility|marketing|service: 0-100 or null = default}`), `monthlyBudget` (null or >= 0).
  400 `{error}` for anything else; audited. Every value a save CHANGES needs Edit on its tab (`whatsapp_control.otp` for the
  code switches, expiry and password sign-in; `.config` for prices and budget; `.templates` or `.controls` for
  `templateOverrides`; `.controls` for the rest): else 403 `{error, code: "permission_denied", tabs}`, nothing saved.
- **GET `/api/whatsapp-control/messages`** — filters `status`, `category`, `type`, `template`, `related`, `employeeId`,
  `search`, `dateFrom`, `dateTo`; with `page` / `pageSize` → `{items, total, page, pageSize}`. Each row: `{id, employeeId,
  employeeCode, employeeName, phone, documentType, typeLabel, category, categoryLabel, relatedModule, relatedLabel, status,
  error, messageText, providerMessageId, referenceId, sentBy, automatic, kind, sentAt, expiresAt, attempts, templateName,
  pricingCategory, pricingCategoryFromMeta, billable, deliveredAt, readAt, createdAt, updatedAt}`. A code's text is masked.
- **GET `/api/whatsapp-control/employees`** (`all=1`, `optOut=true|false`, `search`) and **PATCH
  `/api/whatsapp-control/employees/<id>/opt-out`** `{optOut, reason?}` — unchanged.
- **GET `/api/whatsapp-control/queue`**, **POST `/api/whatsapp-control/queue/clear`** — unchanged.
- **GET `/api/whatsapp-control/connection`** — the set-up checklist: `{env: [{name, set, secret, required}], configured,
  sendingAllowed, blockReasons, warnings, phone: {displayPhoneNumber, verifiedName, qualityRating, messagingLimitTier, status,
  nameStatus, codeVerificationStatus, throughput, platformType} | null, tokenOk, error, errorCode, apiVersion, apiBase,
  templateLanguage, webhook: {url, verifyTokenSet, appSecretSet, lastWebhookAt}, devLock: {onlyToEmployees}, templates:
  {approved, total}, machine, queue, lastFailure, checkedAt}`. Asks Meta about the number live; never a secret's value.
- **GET `/api/whatsapp-control/test-message?search=`** — `{blockReason, limitedTo, recipients: [{id, code, name, phone
  (masked), hasPhone, blockedReason}], types: [{documentType, label, module, moduleLabel, kind, variables: [{name, sample}],
  template: {name, language, status, category, approved, problem, header}}]}`. **POST** `{documentType, employeeId, params?,
  dryRun?}` → every answer has `{documentType, to, employee, template, params, header, text}` plus `status`: `preview`
  (`blockReason`), `sent` (`logId`, `providerMessageId` = wamid, `testCode` for a code type), `failed` (`logId`, `error`,
  `code` = Meta's error code, `metaMessage`, `httpStatus`, `providerResponse` without secrets) or `blocked` (`error`). Sent at
  once (not queued) as the type's template; free `text` is a 400.
- **GET `/api/whatsapp-control/meta-templates`** — `{templates: [{id, name, language, category, status, qualityScore,
  rejectedReason, messageTypes, madeFor, components, header, body, footer, variables, codeExpirationMinutes, metaId,
  lastSyncedAt, createdAt, updatedAt}], lastSyncedAt, configured, language}`. **POST** `{name, language, category, header,
  headerText, body, footer, examples, messageType?, codeExpirationMinutes?, addSecurityRecommendation?}` validates against
  Meta's rules (400 `{error, fields, warnings}`), submits to Meta and saves the row → 201 `{template, message, warnings}`; 409
  when the name is taken in that language; Meta's refusal comes back readable. A document / image header uploads a sample file
  (Resumable Upload API, app = `WHATSAPP_CLOUD_APP_ID` or Meta's `GET /app`).
- **POST `/api/whatsapp-control/meta-templates/sync`** — pulls every template from Meta, upserts by name + language, marks
  rows Meta no longer has as `DELETED` → the list plus `{synced, created, updated, deleted, message}`.
- **POST `/api/whatsapp-control/meta-templates/create-missing`** — submits a draft for every switched-on type without an
  approved or pending template (a shared template once) → `{results: [{type, label, name, ok, status, error, message}]}`.
- **GET `/api/whatsapp-control/meta-templates/draft/<type_key>`** — `{messageType, label, module, name, language,
  currentStatus, currentProblem, category, header, headerText, body, footer, examples, variables, codeExpirationMinutes,
  addSecurityRecommendation, warnings, errors, preview}`; the code types get Meta's AUTHENTICATION shape (`hrms_otp`, the
  expiry from the settings). 404 unknown type, 400 a type never sent through Meta.
- **DELETE `/api/whatsapp-control/meta-templates/<id>`** — deletes that language at Meta (by its Meta id) and here →
  `{deleted, name, language, messageTypes, message}`; a template Meta already lost still counts as deleted.

## One-time codes: sign in, forgot password, first-time password (otp_views.py, otp_service.py)

Public endpoints for the Employee Web App and the mobile app (no login; throttled per client IP: `otp_request` 300/min,
`otp_verify` 600/min, `NUM_PROXIES` says who the client is). Codes go by **WhatsApp** (the approved `hrms_otp` template,
6 digits) and / or **SMS** (2Factor, 4 digits): two INDEPENDENT channels, either alone is enough (2026-11-20). A channel is
available for a purpose when its master switch (`whatsapp_settings.otp_enabled` / `sms_settings.otp_enabled`) and its purpose
switch are on and it can deliver here (WhatsApp: configured, the engine on, the code template APPROVED; SMS: 2Factor set up
and allowed to send). A temporary pause (SMS caps, the breaker) fails a request but does not remove the channel.
`sms_settings.otp_channel` is no longer read. A throttled call answers 429 `{ error, retryAfterSeconds }` with a
`Retry-After` header; a non-text code or password, a NUL byte or a non-object body is a clean 400.

- **GET `/api/auth/login-options`** (`Cache-Control: no-store`) — `{ otpLogin, otpReset, otpActivate, passwordLogin,
  otpChannel, codeLength, otpChannels: {login: [...], reset: [...], activate: [...]}, channels: {whatsapp?: {name: "WhatsApp",
  codeLength: 6}, sms?: {name: "SMS", codeLength: 4}} }`. `otpChannels` lists what is available now, WhatsApp first;
  `channels` only the available ones. For old app builds: `otpChannel` = the first channel for login, else reset, else
  activate, else null, and `codeLength` its length (6 when none); `otpLogin` etc. = that purpose's list is not empty.
  `passwordLogin` is `true` whenever no channel can sign anyone in, so nobody is locked out.
- **POST `/api/auth/otp/request`** — `{ employeeCode, purpose: "login" | "reset" | "activate", channel?: "whatsapp" | "sms" }`
  (the mobile app sends `identifier`; no channel = the first available). Makes a code (only a salted HMAC is stored, with
  `employee_otp.code_length` and `employee_otp.channel`), sends it and returns `{ message, maskedPhone, expiresInSeconds,
  resendAfterSeconds, channel, codeLength, otherChannels }`. Each channel has its own expiry, resend wait and allowances; a new
  code on either channel kills the earlier unused codes of that purpose. 400 no valid mobile number, or `{code:
  "channel_unavailable", availableChannels, message}` for a channel that is not available; 403 `otp_off` (no channel switched
  on for the purpose) or account inactive; 404 not registered; 409 already has a password (activate); 429 resend wait / hourly
  allowance / (SMS) 10 codes in 24 hours / per-number cap / per-IP throttle; 502 the send failed (the code is discarded); 503
  `otp_unavailable` (switched on but nothing can deliver) or SMS temporarily unavailable. Errors after a channel was picked
  carry `otherChannels`.
- **POST `/api/auth/otp/login`** `{ employeeCode, otp }` returns `{ token, role, employeeId, name }`; **POST
  `/api/auth/otp/reset-password`** and **POST `/api/auth/otp/activate`** `{ employeeCode, otp, password }` (password at least
  8 characters) return `{ message }`. A code works once, expires, is bound to its purpose and allows a limited number of wrong
  tries (its own channel's limit); every verify failure is the same "incorrect or expired" sentence.

## SMS Control (sms_control_views.py, sms_service.py, twofactor_client.py)

All `@require_hr`, module `sms_control` and its tab keys (GET needs view, PUT / PATCH / POST need edit). A branch login reads
its own branch's rows and gets 403 `company_wide_settings` on a change or a test. The 2Factor API key is never accepted,
stored in the database, returned or logged. SMS carries one-time codes ONLY: `sms_service.send_otp` (4-6 digits, a known
purpose) is the only send, and no other module may import the 2Factor client (a test enforces it).

- **GET `/api/sms-control/overview`** — `{ provider: "twofactor", configured, sendingAllowed, sendingNote, otpEnabled, env: {
  authKey, senderId, templateName, apiBase }, status: { configured, sendingAllowed, sendingAllowedNow, otpEnabled, available,
  purposes: {login, reset, activate}, paused, pauseReason, devLock: { active, onlyToEmployees } }, balance: { credits,
  available, checkedAt, error }, today: { sent, failed, blocked }, last7Days, lastSentAt, limits: { hourlyCap, dailyCap,
  hourUsed, dayUsed }, circuit: { paused, until }, month: { month, requested, sent, failed, blocked, verified, deliveryRate,
  verifiedRate }, cost: { perSms, soFar, projected, budget, budgetUsedPct, projectedBudgetPct, currency, isCurrentMonth },
  alerts: [{ level, code, message }] }`. `env.authKey` is only a boolean. The balance is a real read-only 2Factor call
  (`/{key}/BAL/SMS`), cached 5 minutes. Rates are percentages with one decimal (null when there is nothing to divide by).
  Alert codes: `not_configured`, `sending_blocked`, `otp_off`, `all_switches_off`, `paused` (the breaker, or a used-up
  hourly / daily cap), `hourly_cap_near`, `daily_cap_near`, `balance_unknown`, `balance_empty`, `balance_low`,
  `budget_exceeded`, `budget_projected`, `failures`, `dev_lock`.
- **GET `/api/sms-control/usage?month=YYYY-MM`** — `{ month, days: [{ date, sent, failed, blocked, verified }], daysInMonth,
  elapsedDays, totals, byPurpose: { login, reset, activate, test }, cost, balance }`. `verified` = SMS codes used.
- **GET, PUT, PATCH `/api/sms-control/settings`** — `{ otpEnabled, otpLoginEnabled, otpResetEnabled, otpActivateEnabled,
  otpExpiryMinutes (1-15), resendCooldownSeconds (30-600), maxRequestsPerHour (1-20), maxAttemptsPerCode (3-5),
  maxPerPhonePerHour (1-20), hourlyCap (1-10000), dailyCap (1-10000), pricePerSms (0-100; null = the default),
  pricePerSmsDefault (0.20, read-only), monthlyBudget (null or 0-10,000,000), version, updatedAt, updatedBy, warnings }`.
  All-or-nothing (any problem is a 400 `{ error }` and nothing is saved), any subset of the keys, honours `expectedVersion`
  (400 code `stale_settings`). `otpChannel` is refused (400 "SMS and WhatsApp codes are now switched on separately…"), and so
  is switching `otpEnabled` on while 2Factor is not configured. Every value a save CHANGES needs Edit on its Settings sub-tab
  (`sms_control.settings.switches` / `.limits` / `.cost`): else 403 `{error, code: "permission_denied", subtabs}`, nothing
  saved. Audited (module `sms_control`, action `update`).
- **GET `/api/sms-control/messages`** — unchanged: filters `status`, `purpose` (`login` | `reset` | `activate` | `test`),
  `search`, `dateFrom`, `dateTo`, `page`, `pageSize` (at most 200) → `{ items, total, page, pageSize, statusCounts }`. Never a
  code or a full number.
- **POST `/api/sms-control/test`** — `{ employeeCode }` or `{ employeeId }` (that employee's registered number) or `{ phone }`:
  one real SMS through the OTP template with the dummy code `1234` (no free text). `200 { ok, message }` for everything about
  the send itself (accepted, refused by 2Factor, not configured, a limit, the development lock), 400 no usable employee or
  number, 429 after 3 tests an hour per HR user. Audited (masked number only). On a development machine
  `SMS_ONLY_TO_EMPLOYEES` limits every SMS to those employees' numbers (a refused one is logged `blocked`, `dev_lock`).

## HR Automation engine (hr_automation/; migration 0197)

The shared engine of Staff Onboarding, Staff Offboarding and Recruitment automation (Phase 1, owner 2026-11-28): HR-written
emails with preview / send / resend, every email logged with its recipients, HTML and files, a persistent email queue,
secure portal links opened with an e-mailed one-time code, HR-editable letter templates and issued letters, the activity
timeline of a record, and the engine's settings. Code: `api/hr_automation/` (`mail.py`, `variables.py`, `queue.py`,
`scheduler.py`, `portal.py`, `letters.py` + `letter_defaults.py`, `activity.py`, `refs.py`, `views.py`, `urls.py`); models
`api/models/hr_automation.py`; tests `api/tests_hr_automation.py`.

**Auth.** Everything under `/api/hr-automation/` is `@require_hr`, permission key `recruitment.communication` ("Emails &
letters", feature under Recruitment): GET = View, everything else = Edit, except the two read-only POSTs
`emails/preview` and `letter-templates/<id>/preview` (`permission_registry.READ_ONLY_POST_PATTERNS`). `hr-automation/settings`
is `recruitment.settings` (the Recruitment Settings page, route `/hr/recruitment/settings`). Both follow `recruitment` until a
role sets them. A branch login only sees / acts on its branch's employees (emails by Gmail Control's branch rule, letters by
employee, records of type `employee` / `resignation` -> 404); the settings are company-wide (403 `branch_scope`). Refusals
are `{error, code, ...}` with the status.

**Email sending.** Every send goes through `email_service.send_email` (Gmail Control switches, the dev-machine guard
`EMAIL_ALLOW_SENDING`, the daily limit). New optional kwargs (all callers unchanged): `body` (wording override),
`keep_attachments` (store each file as `EmailAttachment`), `manual` (HR wrote it; a refused row still keeps the subject,
text, HTML and files so it can be resent), `ref_type`, `job`, `resend_of`, `prepared=(subject, text, html)` (a resend sends
the stored email as it was). Every row now also stores `to_emails` / `cc_emails` / `bcc_emails`, `message_html`,
`is_manual`, `automatic`. Catalog: modules `onboarding` ("Staff Onboarding") and `offboarding` ("Staff Offboarding") with
switches `EmailSettings.onboarding_emails_enabled` / `offboarding_emails_enabled` (ON); types `hr_manual_email` (module
other; subject `{{subject}}`, body `{{message}}`, heading `{{heading}}`, always overridden by HR's text) and `portal_otp`
(module other: "Your verification code is **{{code}}**. It expires in {{minutes}} minutes."; the code is masked in the
stored row).

**EmailRow** = `{id, emailType, emailTypeLabel, module, refType, refId, to[], cc[], bcc[], recipientName, subject, status
(sent|failed|blocked), error, isManual, automatic, attachmentCount, attachmentNames[], sentBy, createdAt, resendOf,
employeeId, jobId}` (`to` falls back to `recipient_email` for older rows). The log shows only the engine's mail: rows with
`related_module` in onboarding / offboarding / recruitment / other, the onboarding / offboarding / recruitment catalog types,
`hr_manual_email`, `portal_otp`, or any `ref_type`; never the rest of the HRMS's mail (that is Gmail Control's).

- **GET `/api/hr-automation/emails?module=&refType=&refId=&status=&q=&manual=&page=&pageSize=`** — `{items: EmailRow[],
  page, pageSize (default 25, max 100), total, summary: {sent, failed, blocked, total}}`. `module` = onboarding | offboarding |
  recruitment | other | all (default all); `manual` = 1/true or 0/false; `q` searches addresses, name, subject; `summary`
  counts the filtered rows before the `status` filter. Newest first.
- **GET `/api/hr-automation/emails/<id>`** — EmailRow + `{text, html (the stored HTML; rebuilt in the house layout from the
  text for older rows), attachments: [{id, filename, contentType, size}], resends: [{id, status, createdAt}]}`. 404 outside
  the scope above.
- **GET `/api/hr-automation/emails/<id>/attachments/<aid>`** — the stored file, `Content-Disposition: attachment`.
- **POST `/api/hr-automation/emails/preview`** `{module, refType, refId, subject, body, heading?, employeeId?}` — `{subject,
  text, html, variablesUsed[], unknownVariables[]}`; nothing sent or stored. No record = sample values.
- **POST `/api/hr-automation/emails/compose`** — multipart/form-data (or JSON without files): `to` (comma list or repeated;
  required), `cc`, `bcc`, `subject` (required, ≤ 200), `body` (required, ≤ 20000), `heading?` (≤ 120, default the company
  name), `module`, `refType`, `refId`, `employeeId?` (default: the record's employee for refType employee /
  resignation), `letterIds` (comma list of issued letters of this record, not revoked),
  `files` (repeated; ≤ 10 files incl. letters, ≤ 10 MB each, pdf/doc/docx/xls/xlsx/jpg/jpeg/png/txt/csv; the type is
  decided by the extension). Settings' `defaultCc` is added. Sent as `hr_manual_email` with `manual=True,
  keep_attachments=True`, `{{variables}}` from the record (unknown / empty = nothing; a line whose variables are all empty is
  dropped). **201 `{log: EmailRow}`** when sent; **400 `{error, code: "email_blocked", log}`** / **502 `{error, code:
  "email_failed", log}`** when not (the row is kept, with the files). 400 before sending: `no_recipient`, `invalid_email`
  `{field}`, `no_subject`, `no_message`, `subject`, `message`, `file` `{filename?}`, `letter`, `letter_revoked`,
  `too_many_recipients` (> 50). A sent email links its letters (`IssuedLetter.sent_log`). Writes an activity line (when there
  is a `refType`) and an audit row (module `hr_automation`, action `email_compose`).
- **POST `/api/hr-automation/emails/<id>/resend`** `{to?, cc?}` — sends the stored subject / HTML / text / kept files again as
  a new row with `resendOf` = id (`to` / `cc` replace the stored ones; Bcc stays). Same answers as compose; 409
  `nothing_to_resend` (refused before it was written out) / `attachments_not_kept` (an older row whose files were not kept).
- **GET `/api/hr-automation/stats?module=`** — `{sent, failed, blocked, scheduled, cancelled, last7Days: [{date, sent, failed}]
  (7 India days, oldest first), provider: "Google Workspace SMTP" | "SMTP" | "Not configured", sendingAllowed, blockReason
  (SMTP missing, dev machine, Gmail Control's master or module switch off), total, queue: {scheduled, sending, sent, failed,
  cancelled, skipped}}`.
- **GET `/api/hr-automation/queue?module=&refType=&refId=&status=&page=&pageSize=`** — `{items: [Job], total, page,
  pageSize}`, by due time. `status` may be a comma list. **Job** = `{id, module, refType, refId, stage, eventKey, emailType,
  emailTypeLabel, to[], cc[], recipientName, dueAt, status (scheduled|sending|sent|failed|cancelled|skipped), attempts,
  maxAttempts, lastError, sentLogId, cancelledReason, createdBy, createdAt, updatedAt}`.
- **POST `/api/hr-automation/queue/<id>/cancel`** `{reason?}` (a scheduled or failed job; 409 `not_pending`),
  **`/send-now`** (a scheduled / failed / skipped job at once, one attempt, ignoring the sending hours and the queue switch;
  409 `not_pending`), **`/retry`** (a failed or skipped job -> scheduled, due now, attempts 0; 409 `not_failed`) -> Job.
- **GET `/api/hr-automation/variables?module=&refType=`** — `[{name, label, sample}]`: the company's (company_name,
  company_address, company_phone, company_email, company_website, hr_contact, today), the record type's (employee:
  employee_name, first_name, employee_code, department, designation, unit, branch, joining_date, email, phone,
  reporting_manager, fixed_salary, salary_per_shift, salary_basic, salary_da, salary_retention, salary_other, salary_petrol,
  salary_rha, salary_special, salary_ca; resignation: the employee's + resignation_date, last_working_date,
  resignation_reason, resignation_status; applicant: candidate_name, email, phone, job_title, interview_date,
  applicant_status; screening_candidate: candidate_name, email, phone, city, department), then the module's (onboarding:
  probation_period, work_location, working_hours, offer_valid_until, gross_salary, annual_ctc; offboarding: the resignation
  ones + relieving_date, notice_period, service_period, fnf_earnings, fnf_deductions, fnf_net, fnf_payment_date).
- **GET `/api/hr-automation/letter-templates?module=`** — `[{id, module, key, name, description, title, refPrefix,
  requiresAck, salaryRelated, isActive, version, updatedBy, updatedAt}]`. The first call creates the 16 defaults once
  (onboarding: offer_letter, salary_structure, appointment_letter, policy_handbook (ack), confidentiality_agreement (ack),
  joining_report, welcome_letter; offboarding: resignation_acknowledgement, resignation_acceptance, lwd_confirmation,
  no_dues_certificate, relieving_letter, experience_certificate, service_certificate, fnf_statement, farewell_letter); a
  default HR deletes is not created again (`HrAutomationSettings.seeded_letters`).
- **POST `/api/hr-automation/letter-templates`** `{module, key, name, title, body, refPrefix, requiresAck, salaryRelated,
  description, isActive?}` — 201 the template + `{body, createdAt, variablesUsed}`. 400 `module`, `key` (`^[a-z][a-z0-9_]{1,59}$`),
  `name` / `title` / `body` (required), `refPrefix` (2-8 capitals / digits; lower case is upper-cased; default LTR); 409
  `duplicate`.
- **GET / PUT / DELETE `/api/hr-automation/letter-templates/<id>`** — GET includes `body`. PUT any of `name, title, body,
  refPrefix, requiresAck, salaryRelated, description, isActive`; a changed title or body is a new `version` (+ history row);
  key and module never change. DELETE 204, or 409 `in_use` when a letter was issued from it (switch it off instead).
- **GET `/api/hr-automation/letter-templates/<id>/versions`** — `[{version, title, body, savedBy, savedAt}]`, newest first.
- **POST `/api/hr-automation/letter-templates/<id>/preview`** `{body?, title?, refType?, refId?}` — `application/pdf` (inline)
  from the unsaved text when given; the record's values, else samples; ref no `UKT/HR/<prefix>/<year>/PREVIEW`.
- **GET `/api/hr-automation/letters?module=&refType=&refId=&employeeId=`** — `[{id, refNo, title, templateId, templateKey,
  templateName, version, module, refType, refId, employeeId, issuedBy, issuedAt, requiresAck, ackStatus
  (pending|accepted|declined|not_required), acknowledgedAt, ackName, ackRemark, revokedAt, revokedReason, supersededById,
  sentLogId, hasPdf}]`, newest first (≤ 500).
- **POST `/api/hr-automation/letters`** (additive) `{templateId, refType, refId, employeeId?, values?}` — issues a letter now
  (values = the record's variables with HR's `values` on top): 201 the letter. 409 `inactive` for a switched-off template.
- **GET `/api/hr-automation/letters/<id>/pdf`** (`?download=1` for an attachment) — the PDF.
- **POST `/api/hr-automation/letters/<id>/revoke`** (additive) `{reason}` — 400 `reason`, 409 `revoked`.
- **GET `/api/hr-automation/activity?module=&refType=&refId=`** — `[{id, module, refType, refId, event, title, detail,
  actorType (hr|system|candidate|employee|department|hod|md), actorName, data, createdAt}]`, newest first (≤ 200). Events so
  far: email_sent, email_failed, email_blocked, email_skipped, email_cancelled, letter_issued, letter_accepted,
  letter_declined, letter_revoked, portal_link_issued, portal_opened, portal_verified.
- **GET / PUT `/api/hr-automation/settings`** (`recruitment.settings`) — `{queueEnabled, retryMinutes (1-1440), maxAttempts
  (1-10), sendingHoursStart / sendingHoursEnd ("HH:MM" India time | null = any time; both or neither; start ≠ end; start >
  end = overnight), portalLinkDays (1-60), otpMinutes (2-60), otpMaxAttempts (3-10), sessionHours (1-72), defaultCc,
  hrNotifyEmails (comma-separated strings; PUT also takes a list; ≤ 20 each), updatedBy, updatedAt, onboardingEmailsEnabled,
  offboardingEmailsEnabled (Gmail Control's module switches, saved to EmailSettings), limits {key: {min, max}}, canChange}`.
  PUT: any subset; 400 `{error, code: <key> | sendingHours | invalid_email}`; 403 `permission_denied` (View only) /
  `branch_scope`. Audited (module `hr_automation`, action `update`).
- **POST `/api/hr-automation/portal-test-link`** (additive) `{email}` — 201 `{url, expiresAt, email}`: a 1-day "test" portal
  link (`<frontend>/portal-test/<token>`) to try the one-time-code screens; only the code is emailed.

**Queue** (`queue.py`): `schedule(module, ref_type, ref_id, stage, event_key, email_type, to, *, due_at, params, cc=(),
attachments=None, recipient_name="", created_by="system")` (get_or_create on `event_key`), `cancel(module, ref_type, ref_id,
stage=None, reason="")` (scheduled jobs), `reschedule(event_key, due_at)`, `tick(now=None)` (every 60 s from
`hr_automation/scheduler.py`, started in `apps.py`: claims at most 50 due jobs with `select_for_update(skip_locked=True)` ->
sending; asks `register_handler(module, fn)`'s `fn(job) -> Decision(send, params, reason, employee_id, to)`; sends with
`send_email(automatic=True, keep_attachments=True, job=job)`; sent -> `sent` + `sent_log`; a Gmail Control switch off ->
`skipped`; SMTP missing / dev machine / daily limit / a mail-server failure -> attempt + 1, due + `retryMinutes`, `failed`
after `maxAttempts`; nothing claimed while `queueEnabled` is off or outside the sending hours; a job left
`sending` for 15 minutes (a restart mid-send) is failed, never re-sent on its own). `attachments
{"letterIds": [...]}` attaches those letters' PDFs. Activity lines for sent / failed / skipped / cancelled.

**Public portal** (no login; `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`;
a per-address-and-link budget in the cache: open 120 / 10 min, otp 10 / hour, verify 30 / 10 min -> 429 `rate_limited`
`{retryAfterSeconds}`). `purpose` = onboarding | offboarding | exit_clearance | test (frontend routes `/onboarding/<token>`,
`/offboarding/<token>`, `/exit-clearance/<token>`, `/portal-test/<token>`). Link errors: 404 `link_invalid` (unknown, or
another purpose), 410 `link_revoked` (a newer link for the record, or closed by HR), 410 `link_expired`.

- **GET `/api/portal/<purpose>/<token>`** — `{purpose, email ("a***n@gmail.com"), expiresAt, otpRequired: true, verified
  (the X-Portal-Session header is a live session), company: {name, logoUrl (the logo data URL) | null}}`; counts the visit.
- **POST `/api/portal/<purpose>/<token>/otp`** — `{sent: true, resendInSeconds: 60, expiresInMinutes}`: a 6-digit code to the
  link's address (`portal_otp`); a new code replaces the old and resets the wrong-code count. 429 `otp_wait`
  `{retryAfterSeconds, resendInSeconds}` within 60 s of the last; 502 `otp_not_sent` when the email could not go (on a
  development machine with DEBUG on and sending off, the code is written to the server log instead and the answer adds
  `devNote`).
- **POST `/api/portal/<purpose>/<token>/verify`** `{code}` — `{session, expiresAt}` (send it as the `X-Portal-Session`
  header; it lasts `sessionHours`, never past the link). 400 `otp_required` (no code sent / already used), 400 `otp_expired`,
  400 `otp_wrong {attemptsLeft}`, 423 `otp_locked {attemptsLeft: 0}` after `otpMaxAttempts` wrong codes (only a new code
  helps). The code is single-use.
- **POST `/api/portal/<purpose>/<token>/logout`** — `{loggedOut: true|false}` (closes the header's session).

Service side (`portal.py`): `issue_link(purpose, ref_type, ref_id, email, *, created_by, days=None) -> (link, raw token)`
(revokes the record's earlier links of that purpose and their sessions), `link_for(token, purpose, touch=False)`,
`send_otp(link, request)`, `verify_otp(link, code, request) -> (session, raw)`, `session_for(request, link)` (401
`session_required` / `session_expired`), `revoke(ref_type, ref_id, purpose)`, `public_url(request, purpose, token)`
(`settlement_automation.service.public_origin`).

**Letters** (`letters.py`): body format — blank line = paragraph, `# ` heading, `- ` bullet, `**bold**`, `{{variables}}`,
`[[signature]]` (added at the end when missing), `[[table:Label={{var}};Label 2=text]]` (empty rows left out); a line whose
variables are all empty is left out. `build_pdf(title, body, values, ref_no, *, doc_type)` = `document_pdf` premium page
(Settings -> Documents theme: offer_letter for onboarding, experience_letter / resignation_letter for offboarding), company
header, Ref + Date, title, body, signature; ₹ only where the font has it (else "Rs."). `issue(...)` numbers from
`RefCounter` key `UKT/HR/<refPrefix>/<year>` -> `UKT/HR/OFR/2026/0001` (row lock, never reused), stores the PDF and the
rendered text, supersedes the record's earlier unrevoked letter of the same template; `acknowledge(letter, accepted, name,
ip, remark)` (409 not_required / revoked / superseded / already_acknowledged); `revoke(letter, reason)`.

**Tables** (all new except the two altered): `email_message_log` + `to_emails, cc_emails, bcc_emails, message_html` (text,
default ''), `is_manual, automatic` (bool, default false), `ref_type` (text, default ''), `resend_of_id` (FK self, SET_NULL),
`job_id` (FK automation_jobs, SET_NULL); `email_settings` + `onboarding_emails_enabled, offboarding_emails_enabled` (bool,
default true); `email_attachments` (log FK CASCADE, filename, content_type, size, file → FileBlob storage, created_at);
`automation_jobs` (module, ref_type, ref_id, stage, event_key UNIQUE, email_type, to_emails, cc_emails, recipient_name,
params JSON, attachments JSON, due_at (indexed), status, attempts, max_attempts, last_error, sent_log_id, cancelled_reason,
created_by, created_at, updated_at; indexes (status, due_at), (module, ref_type, ref_id)); `portal_links` (purpose, ref_type,
ref_id, email, token_hash UNIQUE (SHA-256), created_by, created_at, expires_at, revoked_at, first/last_opened_at, open_count,
otp_hash (HMAC), otp_expires_at, otp_sent_at, otp_attempts, otp_verified_at); `portal_sessions` (link FK CASCADE,
session_hash UNIQUE, created_at, expires_at, last_seen_at, ip, user_agent, revoked_at); `letter_templates` (module, key,
name, description, body, title, ref_prefix, requires_ack, salary_related, is_active, version, updated_by, updated_at,
created_at; UNIQUE (module, key)); `letter_template_versions` (template FK CASCADE, version, title, body, saved_by,
saved_at); `issued_letters` (template FK PROTECT, template_version, module, ref_type, ref_id, employee FK SET_NULL, ref_no
UNIQUE, title, rendered_body, pdf, issued_by, issued_at, sent_log_id, requires_ack, ack_status, acknowledged_at, ack_name,
ack_ip, ack_remark, revoked_at, revoked_reason, superseded_by_id); `hr_activity` (module, ref_type, ref_id, event, title,
detail, actor_type, actor_name, data JSON, created_at; index (module, ref_type, ref_id, created_at)); `hr_ref_counters`
(key UNIQUE, value); `hr_automation_settings` (pk 1: queue_enabled, retry_minutes, max_attempts, sending_hours_start/end,
portal_link_days, otp_minutes, otp_max_attempts, session_hours, default_cc, hr_notify_emails, seeded_letters JSON,
updated_by, updated_at).

**Phase 2 additions (additive).** `queue.register_after_send(module, fn(job, log))` (called once a job was sent; a failure is
logged, never undoes the send); `portal.register_otp_policy(purpose, fn)` / `portal.otp_required(purpose)`: `GET
/api/portal/<purpose>/<token>` answers `otpRequired` from it (default true; onboarding = Settings -> Onboarding's
`requireOtp`); portal request budgets `data` (600 / 10 min) and `upload` (60 / 10 min); Compose / preview / letters refuse a
branch login a record of type `onboarding_candidate` of another unit (404).

## Staff Onboarding (onboarding/; migration 0198)

Phase 2 (owner 2026-11-28): a selected STAFF candidate from registration to "Insert into HRMS", on the HR Automation engine
above (queue, portal links + one-time codes, letters, activity, compose, variables). Code `api/onboarding/` (`constants.py`,
`crypto.py`, `records.py`, `automation.py`, `services.py`, `portal_service.py`, `insert.py`, `serializers.py`, `views.py`,
`portal_views.py`, `urls.py`); models `api/models/onboarding.py`; tests `api/tests_onboarding.py`,
`api/tests_onboarding_portal.py`. Engine identifiers: module `onboarding`, ref_type `onboarding_candidate`, portal purpose
`onboarding` (frontend route `/onboarding/<token>`).

**Auth.** `/api/onboarding/...` is `@require_hr`; keys (permission_tree.py, all follow `recruitment` until a role sets
them): `recruitment.onboarding` (page, route `/hr/recruitment/onboarding`, API prefix `onboarding`: overview and anything
not below), `recruitment.onboarding.candidates` (route `/hr/recruitment/onboarding/candidates`, API `onboarding/candidates`:
list, register, check-code, detail, PATCH, resend, cancel, reopen, employment, confirm-salary, tasks),
`.verification` (route `.../verification`; `candidates/<id>/review|request-corrections|request-document|reveal`,
`candidates/<id>/documents/<docId>/file`), `.letters` (route `.../letters`; `candidates/<id>/letters[/<lid>/revoke]`),
`.approval` (route `.../approval`; `candidates/<id>/confirm-joining|validation|insert`), `.email` (route `.../email`,
screen only: its data is `/api/hr-automation/*`, `recruitment.communication`), `.history` (route `.../history`, API
`onboarding/history`). `onboarding/settings` is `recruitment.settings`. GET = View, everything else = Edit. **Insert** also
needs the approval right **`onboarding_insert`** (hr_access.APPROVAL_KINDS, "Insert candidate into HRMS", group Recruitment,
`needs_edit`: a role with explicit approvals that never set it keeps "Edit = may"; 403 `approval_not_permitted`). A
branch login sees / acts on candidates of its own unit only (404 otherwise; registering for another unit 400 `branchId`);
settings are company-wide (403 `branch_scope`). Refusals: `{error, code, field?, ...}` with the status.

**Statuses** (`status`, `statusLabel`, `statusOwner`): `registered` (HR) -> `invitation_sent` (system: the invitation was
accepted by the mail server) -> `portal_accessed` (first visit after the code) -> `in_progress` (first save / upload) ->
`submitted` -> `under_verification` (HR's first review) -> `correction_required` -> `resubmitted` -> `verified` (every
applicable section verified, every mandatory document verified / waived, nothing uploaded-unreviewed) -> `letters_issued` ->
`acknowledgement_pending` (a letter needing acceptance is not accepted) -> `ready_to_join` (every "letters after
verification" template issued and accepted) -> `joined` (HR confirmed the actual joining date) -> `ready_for_approval` (the
10 checks pass; HR gets `onboarding_approval_hr`) -> `inserted`; closed: `cancelled`, `did_not_join`. After `verified` the
stage follows the facts (revoking a letter can move it back). `overdue` is a flag (a deadline passed), not a status;
`?status=overdue` filters it. Every change appends `{status, at, by}` to `stage_history`.

**CandidateRow** = `{id, refNo, firstName, lastName, name, email, phone, proposedEmployeeCode, branch: {id, name, unit} |
null, department: {id, name} | null, designation: {id, title} | null, recruitmentSource, sourceDetail, experienceType,
expectedJoiningDate, submissionDeadline, status, statusLabel, statusOwner, statusChangedAt, daysInStage (whole days),
overdue, pendingAction (text), createdAt, createdBy, invitedAt, firstOpenedAt, submittedAt, verifiedAt, joinedAt,
insertedAt, insertedBy, employeeId, cancelledAt, cancelledBy, cancelReason, rejoining (bool), nextEmail: {id, emailType,
label, dueAt} | null, progress: {profilePercent, documentsVerified, documentsTotal, lettersAccepted, lettersTotal}}`.

- **GET `/api/onboarding/overview`** — `{counts: {<every status>: n, overdue, total, open}, tiles: {total, overdue,
  awaitingSubmission (registered..in_progress), underVerification (submitted, under_verification, resubmitted),
  correctionRequired, readyToInsert (ready_for_approval), onboarded (inserted)}, pendingActions: [{candidateId, refNo, name,
  status, statusLabel, action, since, daysInStage, overdue}] (≤ 20, longest waiting first), recentActivity: [ActivityEntry +
  candidateRefNo, candidateName] (≤ 15), upcomingEmails: [Job + candidateRefNo, candidateName] (≤ 10)}`.
- **GET `/api/onboarding/candidates?status=&q=&department=&branch=&source=&overdue=&page=&pageSize=`** — `{items:
  CandidateRow[], total, page, pageSize (25, max 100), counts}` newest first; `status` may be a comma list and may include
  `overdue`; `q` searches names, email, phone, ref no, code; `counts` = the overview's counts of the filtered set before the
  status filter.
- **POST `/api/onboarding/candidates`** `{firstName*, lastName, email*, phone* (10-digit Indian mobile; +91 / spaces
  accepted), proposedEmployeeCode*, branchId* (a branch login: its own), departmentId*, designationId* (staff ones; the
  department of the unit, the designation of the department), recruitmentSource (naukri | indeed | linkedin | referral |
  walk_in | campus | consultant | other; default other), sourceDetail, experienceType (fresher | experienced; default
  fresher), expectedJoiningDate, submissionDays? (1-30, default Settings), documents?: [{key, requirement: mandatory |
  optional | not_applicable}] (overrides of Settings' table), notes, language? (en | ta), applicantId?, screeningCandidateId?}`
  -> **201 Detail**. Starts onboarding: ref no `ONB-<year>-0001` (`refs.next_ref("ONB-<year>")`), the code reserved, the
  rows + documents created, a portal link (lifetime max(Settings -> Automation `portalLinkDays`, deadline + 3 days)), the
  email plan (below). 400 `<field>` / `invalid_email` / `staff_only` / `documents`; **409 `code_taken` `{reason, field}`**
  (an Employee has it, or an open candidate reserved it); **409 `duplicate` `{candidateId, refNo}`** (an open candidate with
  the same email or mobile). An Employee with the same email / mobile (later: Aadhaar in `id_proof`) is noted as
  `rejoining` (never a block).
- **GET `/api/onboarding/candidates/check-code?code=&candidateId=`** — `{available, reason}`.
- **GET `/api/onboarding/candidates/<id>`** — **Detail** = `{candidate: CandidateRow + {notes, language,
  documentOverrides}, personal: {fullName, dateOfBirth, gender, maritalStatus, bloodGroup, fatherOrSpouseName, nationality,
  personalEmail, mobile, alternateMobile, currentAddress: {line1, line2, city, district, state, pincode}, permanentSame,
  permanentAddress: {...}}, emergency: {name, relation, phone}, statutory: {aadhaarNumber, panNumber (masked "XXXX XXXX
  9012"), uanNumber, esiNumber, previousPf, masked: true}, education: [{id, level, course, institution, boardUniversity,
  yearOfPassing, score}], experience: [{id, company, designation, fromDate, toDate, lastSalary, reasonForLeaving}], bank:
  {accountHolder, bankName, branchName, accountNumber (masked), ifsc, masked: true}, sections: [{key (personal | emergency |
  education | experience | bank | statutory), label, status (not_started | in_progress | submitted | verified | correction),
  remark, reviewedBy, reviewedAt, locked, applicable}], documents: [{id, key, label, helpText, requirement, applicable,
  status (missing | uploaded | verified | correction | waived), remark, version, requestedExtra, reviewedBy, reviewedAt, file:
  {name, size, contentType, uploadedAt, url} | null, versions: [{id, version, name, size, contentType, uploadedAt, status,
  remark, url}] (superseded uploads)}], employment: Employment, letters: [the engine's letter JSON], corrections: [{id,
  items: [{kind, key, label, reason}], message, requestedBy, requestedAt, deadline, resolvedAt, emailLogId}], tasks: [Task],
  portal: {linkActive, linkExpiresAt, firstOpenedAt, lastOpenedAt, openCount, verifiedAt, email}, timeline: [ActivityEntry],
  emails: [EmailRow] (last 20: the candidate's emails and portal codes), queue: [Job] (scheduled), nextEmail: Job | null,
  daysInStage, stageDurations: [{status, label, from, to, by, days (1 decimal), current}], validation: [Check], missing:
  [{step, field, label}], rejoining: {employeeId, employeeCode, name, status, matchedOn} | null, employee: {id, code, name} |
  null, allowedActions: {edit, compose, resendInvitation, cancel, reopen, review, requestCorrections, requestDocument,
  editEmployment, confirmSalary, issueLetters, confirmJoining, insert, canApproveInsert}}`.
- **PATCH `/api/onboarding/candidates/<id>`** — any registration field (`firstName, lastName, email, phone,
  proposedEmployeeCode, branchId, departmentId, designationId, recruitmentSource, sourceDetail, experienceType,
  expectedJoiningDate, submissionDeadline | submissionDays, notes, language, documents`) while open (409 `closed`) -> Detail. A
  new deadline re-plans the submission reminders (clears `overdue`; a past date 400); a new joining date re-plans the joining
  reminder; a new email issues a new link and sends the invitation again; a new experience type / overrides re-apply the
  requirement of documents not uploaded yet. 409 `code_taken` / `duplicate` as above.
- **POST `.../<id>/resend-invitation`** — a new link (the old one and its sessions revoked) + the invitation; before
  submission the reminders are re-planned -> Detail.
- **POST `.../<id>/cancel`** `{reason*, didNotJoin?: bool}` -> Detail: `cancelled` / `did_not_join`, every waiting email
  cancelled, the portal links revoked. 409 `inserted` / `closed`; 400 `reason`.
- **POST `.../<id>/reopen`** — a cancelled one back to its last open status (the code / address must still be free: 409
  `code_taken` / `duplicate`); before submission: new deadline if passed, new link, invitation, reminders -> Detail. 409
  `not_cancelled`.
- **GET `.../<id>/documents/<docId>/file[?download=1]`** — the stored file (any version of this candidate), `private,
  no-store`.
- **POST `.../<id>/review`** `{items: [{kind: section | document, key (section key | document key) or id (document),
  decision: verified | correction | waived (documents only), reason (required for correction)}]}` -> Detail. All applied
  together. A verified section is locked. submitted / resubmitted -> under_verification; everything verified -> verified;
  something un-verified after `verified` -> under_verification. 409 `not_submitted`; 400 `items`, `item`, `decision`,
  `reason`, `no_file` (verifying a document without a file).
- **POST `.../<id>/request-corrections`** `{deadlineDays? (1-30, default Settings), message?}` -> Detail: one
  OnboardingCorrection from every section / document marked `correction` plus every extra document asked for and not
  uploaded; status `correction_required`; only those items are editable in the portal; correction email now + reminder +
  the correction deadline's overdue check. An open earlier request is resolved (replaced). 400 `nothing_to_correct`.
- **POST `.../<id>/request-document`** `{label*, key? (slug; an existing not-applicable document is switched on),
  requirement (mandatory | optional), reason, sendNow? (default true)}` -> Detail. A new document row (`requestedExtra`);
  after submission with sendNow it goes out at once as a correction request (only it opens). 409 `document_exists`.
- **POST `.../<id>/reveal`** `{field: aadhaar | pan | account}` -> `{field, value}` (`private, no-store`). Edit on
  `.verification`; an audit row (module `onboarding`, action `reveal`, never the value) and an activity line. 404
  `not_found` (nothing saved), 409 `unreadable` (the secret changed).
- **GET / PUT `.../<id>/employment`** — **Employment** = `{employeeCode, branch, department, designation, reportingManager:
  {id, code, name} | null, defaultReportingManager (the department's HOD: earliest active ManagerDepartmentAssignment) |
  null, reportingManagerIsDefault, salaryAmount, salaryBreakup: {basic, da, retainingAllowance, otherAllowance,
  petrolAllowance, hra, specialAllowance, ca} | null, salaryConfirmed, salaryConfirmedBy, salaryConfirmedAt, shift: {id,
  name, startTime, endTime} | null, saturdayOff, actualJoiningDate, probationMonths, pfApplicable, esiApplicable, notes,
  updatedBy, updatedAt}` + `{candidateStatus, validation}`. PUT any of `employeeCode, branchId, departmentId, designationId
  (written to the candidate too), reportingManagerId (an active Department Head; null = the department's), salaryAmount,
  salaryBreakup (salary_split.resolve: none = the automatic / re-scaled 50 + 50 split), shiftId (an active staff shift of the
  unit or of none), saturdayOff, actualJoiningDate, probationMonths (0-24), pfApplicable, esiApplicable, notes`. A changed
  salary (amount or split) clears the confirmation. 400 `salaryAmount` / `salaryBreakup` / `reportingManagerId` / `shiftId`;
  409 `code_taken`, `closed`.
- **POST `.../<id>/confirm-salary`** -> Detail (records who and when; 400 `no_salary`).
- **GET `.../<id>/letters`** (additive) — the candidate's issued letters. **POST** `{templateKeys?: [...] (default
  Settings' letters after verification that are switched on), send?: true}` -> Detail: issued through `letters.issue`
  (module onboarding, values = the candidate's variables) in one transaction; `send` queues `onboarding_letters` with the
  PDFs attached (+ `onboarding_ack_reminder` when a letter needs acceptance). 409 `not_verified` (before `verified`),
  `salary_not_confirmed` (a salary-related template before the confirmation), `inactive`; 400 `template`.
- **POST `.../<id>/letters/<letterId>/revoke`** `{reason*}` -> Detail.
- **POST `.../<id>/confirm-joining`** `{actualJoiningDate*}` -> Detail: `joined` (then `ready_for_approval` when every check
  passes, HR notified); the first time also issues the `joining_report` letter when Settings says so. 409 `not_verified`; 400
  `future_date` (joining is confirmed on or after the day), `actualJoiningDate` (> 90 days back).
- **GET `.../<id>/validation`** — `[Check]`, **Check** = `{key, label, ok, detail}`, keys in order: `personal_verified`
  (personal, emergency, education, experience when experienced, statutory), `documents_verified`, `bank_verified`,
  `salary_confirmed`, `department_hod`, `shift_assigned`, `letters_issued`, `acknowledgements`, `joining_confirmed`,
  `code_available`.
- **POST `.../<id>/insert`** -> **201** Detail + `{employee: {id, employeeCode, name}, alreadyInserted: false}`; an inserted
  candidate answers **200** with the same employee and `alreadyInserted: true`. Needs `onboarding_insert`. One transaction
  (candidate row locked): `employee_views._create_employee_from_data` (code, names, mobile, personal email, staff,
  unit / department / designation, `joinDate` = actual joining date, monthly salary + split, DOB, gender, address,
  bank name / account / IFSC, ESI number, `idProof` "Aadhaar … | PAN …", father / spouse name, blood group, emergency
  contact, photo -> `photo_url` compressed data URL), then UAN, nationality, `reporting_manager` (chosen or the
  department's HOD), `probation_end_date`; verified documents -> `EmployeeDocument` (pan -> pan_card, aadhaar ->
  aadhaar_card, marksheets / degree -> educational_certificate, dob_proof -> voter_id_or_birth_certificate, bank_proof ->
  bank_passbook, experience_certificate / relieving_letter -> experience_letter, others -> staff_letter; the photo is not a
  document); `EmployeeShiftAssignment` (effective from the joining date, Saturday off); a `ManagerEmployeeAssignment` only
  when the reporting manager is not the department's HOD; tasks biometric_enrolment, id_card, mobile_activation; the
  candidate's letters get `employee`. After the commit: portal links revoked, waiting emails cancelled, "letters after
  insert" issued, `onboarding_welcome` queued (those letters attached). 409 `validation_failed {checks: [failing Check]}`
  (not `ready_for_approval`, or a check fails now, e.g. the code was taken meanwhile), `closed`; 400 `insert_failed` (the
  database refused something: nothing is kept).
- **POST `.../<id>/tasks/<taskId>`** `{status?: open | done, notes?}` -> **Task** `{id, key, label, status, doneBy, doneAt,
  notes}`.
- **GET `/api/onboarding/history?status=inserted|cancelled|did_not_join&q=&department=&branch=&source=&page=&pageSize=`** —
  `{items: [CandidateRow (no progress) + {employeeCode, closedAt}], total, page, pageSize, counts: {inserted, cancelled,
  did_not_join}}`.
- **GET / PUT `/api/onboarding/settings`** (`recruitment.settings`) — `{enabled, submissionDays (1-30, 3),
  firstReminderHours (1-240, 24), finalReminderHoursBefore (0-240, 24), correctionDays (1-30, 2), correctionReminderHours
  (1-240, 24), ackReminderHours (1-240, 24), joiningReminderDaysBefore (0-14, 1), reportingTime, reportingLocation,
  hrContactName, hrContactPhone, hrContactEmail (empty = Settings -> HR Contact, shown as hrContactDefault),
  documentRequirements: [{key, label, fresher, experienced, helpText}] (15 defaults: photo, identity_proof, address_proof,
  dob_proof, aadhaar, pan, resume, marksheets, degree, bank_proof, experience_certificate, relieving_letter, salary_slip,
  uan_pf, esi), lettersAfterVerification (default offer_letter, salary_structure, appointment_letter, policy_handbook,
  confidentiality_agreement), lettersAfterInsert (default welcome_letter), joiningReportOnJoin (true), requireOtp (true),
  languages (["en", "ta"]; must include en), updatedBy, updatedAt, letterTemplates: [{key, name, requiresAck,
  salaryRelated, isActive}], requirementChoices, languageChoices, sources: [{key, label}], limits: {key: {min, max}},
  approvalRight: {kind: "onboarding_insert", label, managedIn}, canChange}`. PUT any subset; 400 `<key>` /
  `documentRequirements` / `lettersAfterVerification` / `lettersAfterInsert` / `languages` / `invalid_email`; 403
  `branch_scope`. A document added later applies to candidates registered from then on.

**The emails** (catalog module `onboarding`, Gmail Control switch `onboarding_emails_enabled`, wording editable in Gmail
Control / Recruitment Settings; all through the queue, values filled when the email goes): `onboarding_invitation` (now;
event `onboarding:<id>:invitation:L<linkId>`, skipped when a newer link exists), `onboarding_reminder` (registration +
`firstReminderHours`, only if before the deadline reminder), `onboarding_deadline_reminder` (deadline's end -
`finalReminderHoursBefore`), `onboarding_overdue_hr` (deadline's end: marks `overdue`; also at a correction deadline),
`onboarding_submitted` (candidate), `onboarding_review_hr`, `onboarding_correction` (+ `onboarding_correction_reminder` at
+`correctionReminderHours`), `onboarding_resubmitted_hr`, `onboarding_letters` (PDFs attached), `onboarding_ack_reminder`
(+`ackReminderHours`), `onboarding_joining_reminder` (joining − `joiningReminderDaysBefore` days, 09:00 India),
`onboarding_approval_hr`, `onboarding_welcome`. Job stages: invitation, submission, review, correction, letters, ack,
joining, approval, welcome; each reminder is skipped once its stage is done. HR recipients: Settings -> Automation's
`hrNotifyEmails`, else the onboarding HR contact email, else Settings -> HR Contact's email (none: not planned, activity
`email_not_planned`). `enabled` off = nothing planned automatically (Resend still sends). Variables
(`/api/hr-automation/variables?module=onboarding&refType=onboarding_candidate`): the employee set + onboarding letter set +
candidate_name, onboarding_id, expected_joining_date, submission_deadline, portal_link, required_documents, pending_items,
correction_items, correction_deadline, correction_message, reporting_time, reporting_location, hr_contact,
candidate_link, letters_list, pending_acknowledgements, deadline.

**Candidate portal** (public; `Cache-Control: no-store`, noindex, no referrer; budgets `data` / `upload`; header
`X-Portal-Session` from `POST /api/portal/onboarding/<token>/verify` while `requireOtp` (401 `session_required` /
`session_expired`); a closed / inserted candidate 410 `link_revoked`; link errors as the engine's). Prefix
`/api/portal/onboarding/<token>`:

- **GET `/state`** — counts the first visit (`portal_accessed`) -> **PortalState** = `{candidate: {name, firstName, refNo,
  designation, department, unit, expectedJoiningDate, deadline, language, experienceType, status, statusLabel}, steps:
  [{key (personal | contact | emergency | education | experience (experienced only) | bank | statutory | documents | review
  | letters (after letters are issued)), label, section, status (not_started | in_progress | complete | submitted |
  verified | correction | ready | pending), editable, remark}], personal, emergency, education, experience (the HR
  shapes), bank: {..., accountNumber (in full while the step is editable, else masked), masked}, statutory:
  {aadhaarNumber, panNumber (same rule), uanNumber, esiNumber, previousPf, masked}, sections: [{key, status, editable,
  remark}], documents: [{key, label, helpText, requirement, status, remark, editable, requestedExtra, isPhoto, file: {name,
  size, contentType, uploadedAt, version} | null}] (applicable ones), letters: [{id, title, refNo, requiresAck, ackStatus,
  issuedAt, acknowledgedAt}], corrections: [{kind, key, label, reason}] (the open request), correctionDeadline,
  correctionMessage, missing: [{step, field, label}], canSubmit, submitted, readOnly, progressPercent, hrContact: {name,
  phone, email}, languages, otpRequired}`. Editable: before the first submit everything (not a verified section); during
  corrections only the open request's items; otherwise nothing.
- **PUT `/sections/<key>`** (key = a step: personal | contact (both write the personal section) | emergency | education |
  experience | bank | statutory) — auto-save: PortalState + `{savedAt, errors: {field: message}}`. Valid fields are saved; a
  badly formed one is not and is named in `errors` (formats: 10-digit mobiles, 6-digit pincode, email, DOB in the past,
  12-digit Aadhaar, PAN `ABCDE1234F`, IFSC `ABCD0123456`, 6-20 digit account, 12-digit UAN, 10 / 17-digit ESI, choices for
  gender / marital status / blood group / level). Bodies: personal / contact = the personal shape (any subset);
  emergency `{name, relation, phone}`; bank `{accountHolder, bankName, branchName, accountNumber, ifsc}`; statutory
  `{aadhaarNumber, panNumber, uanNumber, esiNumber, previousPf}`; education / experience `{items: [...]}` (replaces all, ≤
  10). 423 `locked`, 404 `not_found` / `not_applicable`.
- **POST `/documents/<key>`** multipart `file` — PortalState + `{savedAt, errors}`. pdf / jpg / jpeg / png (checked by the
  bytes) / heic / heif (converted to JPG only when pillow-heif is installed, else 400 `file_type` with advice), ≤ 10 MB
  (400 `file_too_large`); the photo must be a picture; images compressed on save (document profile). A replaced upload stays
  as a superseded version. 423 `locked` (submitted / verified / not in the corrections), 404.
- **DELETE `/documents/<key>`** — removes the candidate's own unverified upload (back to missing, or to correction during
  corrections). 423 otherwise.
- **GET `/documents/<key>/file`** — the candidate's current upload.
- **POST `/submit`** — PortalState; `submitted` (first time) or `resubmitted` (during corrections; the request is resolved);
  sections not verified -> submitted; emails: confirmation to the candidate + HR review / resubmission notice; the
  submission (or correction) reminders stop. 400 `incomplete {missing}`, 409 `already_submitted`.
- **GET `/letters/<id>/pdf[?download=1]`** — the candidate's issued letter (not revoked).
- **POST `/letters/<id>/acknowledge`** `{accepted: bool, name*, remark?}` — PortalState (`letters.acknowledge`, the IP
  recorded; the stage moves on). 400 `accepted` / `name`, 409 `already_acknowledged` / `revoked` / `superseded` /
  `not_required`.
- **PUT `/language`** `{language: en | ta}` — PortalState.

**Tables** (all new): `onboarding_candidates` (ref_no UNIQUE, first_name, last_name, email, phone, proposed_employee_code
(UNIQUE where status not in inserted / cancelled / did_not_join), branch_id, department_id, designation_id (SET_NULL),
recruitment_source, source_detail, experience_type, expected_joining_date, submission_deadline, status (indexed),
status_changed_at, stage_history JSON, overdue, invited_at, first_opened_at, submitted_at, verified_at, letters_issued_at,
joined_at, ready_at, inserted_at, inserted_by, employee_id, cancelled_at, cancelled_by, cancel_reason, created_by,
created_at, updated_at, notes, language, applicant_id, screening_candidate_id, former_employee_id (SET_NULL),
former_employee_match, document_overrides JSON, portal_link_enc (Fernet), submission_count, automation_seq; index (status,
branch)); `onboarding_personal` (candidate 1-1: personal / contact / both addresses / emergency fields, nationality,
aadhaar_number + pan_number (Fernet ciphertext), uan_number, esi_number, previous_pf, updated_at); `onboarding_education`;
`onboarding_experience`; `onboarding_bank` (account_number Fernet); `onboarding_sections` (UNIQUE candidate + key);
`onboarding_documents` (doc_type, label, help_text, requirement, status, file → FileBlob storage `onboarding_docs/%Y/%m/`,
original_filename, content_type, size, version, uploaded_at, remark, reviewed_by / at, requested_extra, superseded, sort,
created_at; UNIQUE candidate + doc_type where not superseded); `onboarding_corrections` (items JSON, message,
requested_by / at, deadline, resolved_at, email_log_id); `onboarding_employment` (1-1: employee_code, branch / department /
designation, reporting_manager_id, salary_amount, salary_breakup JSON, salary_confirmed_by / at, shift_id, saturday_off,
actual_joining_date, probation_months, pf_applicable, esi_applicable, notes, updated_by / at); `onboarding_tasks`;
`onboarding_settings` (pk 1, the Settings fields above). Encryption: `onboarding/crypto.py` (Fernet, key = SHA-256 of a
salt + `JWT_SECRET`, as gate_credentials.py; rotating the secret makes stored numbers unreadable).

## Staff Offboarding (offboarding/; migration 0199)

Phase 3 (owner 2026-11-28): a STAFF member's resignation from submission to the last exit document, on the HR Automation
engine (queue, portal links + one-time codes, letters, activity, compose, variables). Code `api/offboarding/`
(`constants.py`, `records.py`, `automation.py`, `services.py`, `settlement.py`, `portal_service.py`, `serializers.py`,
`views.py`, `portal_views.py`, `urls.py`), `api/md_portal/routes/offboarding.py`; models `api/models/offboarding.py` +
additive columns on `ResignationRequest`; tests `api/tests_offboarding.py`, `api/tests_offboarding_portal.py`. Engine
identifiers: module `offboarding`, ref_type `resignation`; portal purposes `offboarding` (frontend `/offboarding/<token>`),
`exit_clearance` (ref_type `exit_clearance_task`, frontend `/exit-clearance/<token>`), `settlement_review` (ref_type
`final_settlement`, frontend `/settlement-review/<token>`).

**Owner decision: the final resignation approval no longer deactivates the employee.** The employee stays `active`
(attendance, payroll, apps) through the notice period; only **Confirm Employee Separation** sets `Employee.status =
"inactive"`. The existing endpoints keep their calls and JSON (`POST/GET /api/my/resignation`, `GET/POST
/api/recruitment/resignations`, `PATCH /api/recruitment/resignations/<id>/action`, `GET /api/manager/resignations`, `PATCH
/api/manager/resignations/<id>/action`, the HOD / MD HOD approval screens, `/api/hr-requests`); their resignation JSON
adds `refNo, source, offboardingStage, noticeDays, requestedLastWorkingDate, computedLastWorkingDate,
confirmedLastWorkingDate, separatedAt`. `status` keeps pending / dept_approved / approved / rejected (approved = the HOD /
HR workflow is done; with management's step on, `offboardingStage` is `md_review` until it decides). A withdrawal shows as
`status: "rejected"`, `rejectedBy: "withdrawn"`; a management rejection `rejectedBy: "md"`. `lastWorkingDate` always holds
the last working day in force (the notice period's when the employee gave none). On submission (app or HR) the offboarding
starts: ref no `RES-<year>-0001` (`refs.next_ref("RES-<year>")`), the notice, the acknowledgement letter + email, the review
request. Each hook is wrapped (`services.safe`): a failure is logged and noted on the timeline (`automation_failed`), never
returned to the app.

**Auth.** `/api/offboarding/...` is `@require_hr`; keys (permission_tree.py, all follow `recruitment.resignations` until a
role sets them): `recruitment.resignations` (page, routes `/hr/resignation`, API prefix `offboarding`: overview, list,
offline registration, detail and anything not below), `.requests` (route `/hr/resignation/requests`;
`requests/<id>/decision|md-decision|withdrawal`), `.notice` (`/hr/resignation/notice-period`;
`requests/<id>/lwd|early-release|notice-waiver|handover`), `.clearance` (`/hr/resignation/clearance`;
`requests/<id>/clearance[/<taskId>[/resend|/file]]`), `.interview` (`/hr/resignation/exit-interview`;
`requests/<id>/interview`, `offboarding/analytics`), `.settlement` (`/hr/resignation/settlement`;
`requests/<id>/settlement[/prepare|items|advance|paid|bank-file]`), `.documents` (`/hr/resignation/documents`;
`requests/<id>/letters[/<lid>/pdf]|portal-link|evidence`), `.approval` (`/hr/resignation/approvals`;
`requests/<id>/separation[/validation]|complete|tasks/<taskId>`), `.email` (`/hr/resignation/email-automation`, screen
only: `/api/hr-automation/*`), `.history` (`/hr/resignation/history`, `offboarding/history`). `offboarding/settings` is
`recruitment.settings`. GET = View, the rest = Edit. **Approval rights** (hr_access.APPROVAL_KINDS, group Recruitment,
all `needs_edit`: a role with explicit approvals that never set one keeps "Edit = may"; 403 `approval_not_permitted
{kind}`): `resignation` (HR's decision, management's decision recorded by HR, approving a withdrawal; early release and
waiver by Settings' `earlyReleaseRight` / `waiverRight`, default `resignation`), **`separation_confirm`** (Confirm Employee
Separation), **`settlement_approve`** (a settlement chain step), **`exit_feedback_view`** (exit interview answers). The HR
decision `POST requests/<id>/decision` is in `hr_access.DECISION_ROUTES` (an explicit-approvals account may decide on a
view-only tab). **Salary rule:** settlement amounts, salary letters (the F&F statement) and the bank file only for
accounts passing `hr_automation.variables.salary_visible` (403 `salary_hidden`; in lists / detail the amounts are null
and `salaryHidden: true`); no amount is ever put in an activity line, a queued email's params or an email. A branch login
sees / acts on its own unit's employees only (404 otherwise); settings are company-wide (403 `branch_scope`). Refusals:
`{error, code, field?, ...}` with the status.

**Stages** (`stage`, `stageLabel`, `stageOwner`; stored in `ResignationRequest.offboarding_stage` with `stage_history`
`[{stage, at, by}]`): `submitted` -> `under_review` (HOD / HR, the existing workflow) -> `md_review` (only with
`requireMdApproval`) -> `accepted` -> `notice_period` -> `clearance` (a clearance request went out or a department
answered) -> `settlement` (every department answered) -> `ready_for_separation` (the last working day is reached, or an
early release moved it) -> `separated` (employee inactive) -> `completed`; side: `rejected`, `withdrawn`,
`withdrawal_requested`. After acceptance the stage follows the facts (`records.derive_stage`); list / overview calls and
the queue handler move it when the last working day comes. Separation and completion are separate: settlement and
documents continue after the separation.

**RequestRow** = `{id, refNo, employee: {id, code, name, email, phone, status, employmentType, department: {id, name},
designation: {id, title}, branch: {id, name, unit}, joinDate}, employeeId, employeeName, employeeCode, reason, source
(employee | hr_offline), submittedOn, createdAt, status (legacy), stage, stageLabel, stageOwner, stageChangedAt,
daysInStage, pendingAction, mdStatus ("" -> null | pending | approved | rejected), lastWorkingDate (in force), requestedLwd,
computedLwd, confirmedLwd, lwdReached, notice: Notice, earlyRelease, noticeWaiver, withdrawalRequested, handover:
{submitted, submittedAt, hodAcknowledged}, clearance: ClearanceSummary, interview: {submitted, submittedAt}, settlement:
{exists, status, statusLabel, wagesDueDate, wagesOverdue, gratuityDueDate, net (null without salary access),
salaryHidden}, documentsIssued, acceptedAt, separatedAt, completedAt, nextEmail: {id, emailType, label, dueAt} | null}`.
**Notice** = `{days, basis (calendar | working), submittedOn, requested, computed, confirmed, effective, totalDays,
daysServed, daysLeft, percent, lwdReached, short, shortByDays, earlyRelease, earlyReleaseReason, earlyReleaseApprovedBy,
noticeWaiver, noticeWaiverReason, noticeWaiverApprovedBy, history: [{from, to, reason, kind (change | early_release |
requested), by, at}]}`. Calendar: resignation date + N days (28 Nov + 30 = 28 Dec); working: the N-th day after it that is
not a Sunday or a declared holiday (company-wide or the employee's unit). **ClearanceSummary** = `{total, cleared,
notApplicable, issues, pending, decided, percent, requested, items: [{id, deptKey, label, status, statusLabel}]}`.

- **GET `/api/offboarding/overview`** — `{counts: {<every stage>: n, total, open}, tiles: {total, approvalPending
  (submitted, under_review, md_review, withdrawal_requested), noticePeriod (accepted, notice_period), clearancePending,
  readyForSeparation, exited (separated, completed), settlementPending (settlement / ready / separated without a paid
  settlement)}, pendingActions: [{resignationId, refNo, employeeName, employeeCode, stage, stageLabel, action, since,
  daysInStage}] (≤ 20), leavingSoon: [{resignationId, refNo, employeeName, employeeCode, lastWorkingDate, stage}] (next 14
  days), wagesOverdue: [{resignationId, refNo, employeeName, wagesDueDate}], recentActivity: [ActivityEntry + refNo,
  employeeName, employeeCode] (≤ 15), upcomingEmails: [Job + refNo, employeeName, employeeCode] (≤ 10)}`.
- **GET `/api/offboarding/requests?stage=&q=&department=&branch=&source=&from=&to=&interview=submitted|pending&
  clearance=pending&settlement=pending|prepared&lwdReached=1&page=&pageSize=`** — `{items: RequestRow[], total, page,
  pageSize (25, max 100), counts, tiles: {settlementPending}}`; `stage` (alias `status`) is a comma list and may use the
  groups `open`, `review`, `notice`, `exited`; `from` / `to` filter the resignation date; `q` searches names, code, ref no,
  reason.
- **POST `/api/offboarding/requests`** (multipart) `{employeeId*, reason*, submittedOn? (the letter's date, default today,
  not future), requestedLwd? | lastWorkingDate?, remarks?, evidence* (file: pdf / jpg / png ≤ 10 MB, checked by its
  bytes)}` -> **201 Detail**: an offline resignation (`source: hr_offline`), same workflow and plan as the app's (the HOD
  is notified when the first step is theirs). 400 `evidence` / `file_type` / `file_too_large` / `staff_only` / `not_active`
  / `reason` / `submittedOn` / `requestedLwd`; 404 `not_found` (another unit); 409 `open_resignation`; 403
  `workflow_disabled`.
- **GET `/api/offboarding/requests/<id>`** — **Detail** = `{request: RequestRow + {hrRemarks, registeredBy, evidence:
  {name, url} | null, surveyAnswers, personalEmail, personalPhone, personalEmailVerified, stageHistory, md: {status, by,
  at, comment, required}, withdrawal: {requestedAt, reason, requestedBy, comment, withdrawnAt, withdrawnBy}, acceptedBy,
  separatedBy, separationEffectiveDate, completedBy, hrComment, deptHeadComment}, employee: {...employee, hod: {employeeId,
  name} | null, reportingManager, headOf: [{kind, id, name}]}, approval (approval_workflow.progress of "resignation"),
  notice: Notice, handover: Handover | null, clearance: [Task], clearanceSummary, interview: Interview, settlement:
  Settlement, letters: [the engine's letter JSON], documents: {issued, expected, expectedKeys}, tasks: [{id, key, label,
  status (open | done), doneBy, doneAt, notes}], portal: {linkActive, linkExpiresAt, firstOpenedAt, lastOpenedAt,
  openCount, verifiedAt, email}, timeline: [ActivityEntry], emails: [EmailRow] (last 30: the resignation's emails and the
  portal / clearance codes), queue: [Job] (scheduled), nextEmail, daysInStage, stageDurations: [{stage, label, from, to, by,
  days, current}], validation: [Check] (after acceptance), separationChecks, allowedActions: {compose, approve, reject,
  mdDecision, changeLwd, earlyRelease, noticeWaiver, requestWithdrawal, decideWithdrawal, withdraw, handover, clearance,
  resendClearance, prepareSettlement, editSettlement, submitSettlement, advanceSettlement, markPaid, closeSettlement,
  issueLetters, sendPortalLink, confirmSeparation, canConfirmSeparation, complete, readInterview, salaryVisible}}`. An
  older row (made by older code) gets its ref no / notice when opened.
- **GET `.../<id>/evidence[?download=1]`** — the offline resignation's file (`private, no-store`).
- **POST `.../<id>/decision`** `{decision: approve | reject, comment (required to reject, 3+ chars), lastWorkingDate?
  (approve: the confirmed last working day)}` -> Detail. HR's step through `recruitment_views.resolve_resignation` (the
  pipeline's turn rules; 400 `not_your_turn`, `remark_required`; 403 `approval_not_permitted`).
- **POST `.../<id>/md-decision`** `{decision: approve | reject, comment (required to reject), lastWorkingDate?}` -> Detail.
  Management's decision recorded by HR (needs `resignation`); 409 `not_md_review`. Approve -> accepted; reject -> rejected
  (`rejectedBy: md`). The employee's WhatsApp / push decision notice goes now (not at HR's final approval).
- **POST `.../<id>/lwd`** `{date*, reason*}` -> Detail. Before acceptance it changes the requested day; after it the
  confirmed day: `lwd_history`, a new `lwd_confirmation` letter, `offboarding_lwd_changed` (employee; HR + HOD in Cc), every
  notice-period email planned again. 400 `date` (before the resignation date), `unchanged`, `reason`; 409
  `already_separated`, `closed`.
- **POST `.../<id>/early-release`** `{date* (before the current last working day), reason*}` -> Detail (right:
  `earlyReleaseRight`). Sets `earlyRelease` (no notice recovery) and changes the day as above. 409 `not_accepted`.
- **POST `.../<id>/notice-waiver`** `{waive?: true, reason* (when waiving)}` -> Detail (right: `waiverRight`).
- **POST `.../<id>/withdrawal`** `{action: request | approve | reject, reason (required for request / reject)}` -> Detail.
  request -> `withdrawal_requested`; approve (right `resignation`) -> `withdrawn`: every waiting email cancelled, every link
  closed, pending clearances not_applicable, the employee unchanged (never deactivated before separation), and a new
  resignation is possible; reject -> back to the derived stage. 409 `already_separated`, `already_requested`,
  `no_request`, `closed`.
- **GET / PUT / POST `.../<id>/handover`** `{summary, items: [{item, handedTo, status: pending | handed_over |
  not_applicable}] (≤ 50), handedToId?, acknowledge?: bool (records the HOD's acknowledgement; locks the employee's form),
  acknowledgedBy?, submit?: true}` -> `{handover: Handover, validation}`. **Handover** = `{summary, items, handedTo: {id,
  code, name} | null, submittedAt, submittedBy, submittedVia (portal | hr), hodAcknowledgedBy, hodAcknowledgedAt}`.
- **GET / POST `.../<id>/clearance`** `{action: generate | regenerate | add | send, label*, email, assigneeName,
  instructions, deptKey, sendNow?}` -> `{tasks: [Task], summary: ClearanceSummary, stage}`. generate: one task per Settings
  department (made at acceptance anyway); regenerate also adds new departments and refreshes pending addresses; add: a
  custom department (409 `duplicate`); send: every pending department's request now (409 `nothing_pending`). 409
  `not_accepted`. **Task** = `{id, deptKey, label, instructions, assigneeName, assigneeEmail, required, custom, status
  (pending | cleared | issue_found | not_applicable), statusLabel, remarks, file: {name, url} | null, decidedBy,
  decidedVia (portal | hr), decidedAt, requestedAt, reminderCount}`.
- **POST / PUT / PATCH `.../<id>/clearance/<taskId>`** (JSON or multipart) `{status*, remarks (required for issue_found),
  file?}` -> Task. HR on the department's behalf; a decided task's waiting request / reminder are cancelled. Allowed after
  the separation (a dispute never blocks it), not after completion.
- **POST `.../<id>/clearance/<taskId>/resend`** `{email?}` -> Task: a new link (the old one closed) and the request now.
  409 `already_decided`; 400 `no_email`, `invalid_email`.
- **GET `.../<id>/clearance/<taskId>/file`** — the department's uploaded file.
- **GET `.../<id>/interview[?answers=1]`** -> **Interview** = `{enabled, submitted, submittedAt, confidential: true,
  canRead, answers: {ratings: {overall, environment, manager, salary, growth, balance, support: 1-5}, primaryReason,
  primaryReasonLabel, reasons, suggestions, wouldRejoin, wouldRecommend, submittedVia} | null}`; answers only with
  `exit_feedback_view` (with `answers=1` and no right: 403 `interview_hidden`). The timeline never shows answers.
- **GET `.../<id>/settlement`** -> **Settlement** + `{allowedActions, notice}`. **Settlement** = `{exists, id, status
  (draft | hr_prepared | accounts_verified | auditor_reviewed | management_approved | paid | closed), statusLabel,
  pipeline: [{status, label}] (draft, hr_prepared, the enabled chain steps, paid, closed), nextStep: {key (accounts |
  auditor | management), label, external} | null, approved (every enabled step done), lwd, wagesDueDate (LWD + Settings'
  working days, 2: Code on Wages s.17(2)), wagesOverdue, gratuityEligible, gratuityDueDate (LWD + 30 days when eligible),
  totals: {earnings, deductions, net} | null, items: [{id, kind (earning | deduction), code, label, amount, source (auto |
  manual), basis, editable, confirmed, note, sort}], unconfirmedCount, paymentMode, paymentRef, paidAt, paidRecordedBy,
  history: [{stage, by, at, comment}], preparedBy, preparedAt, notes, salaryHidden}` (no settlement yet: `{exists: false,
  status: null, wagesDueDate, gratuityEligible, gratuityDueDate, salaryHidden}`). Item codes: earned_salary,
  current_month, arrears, leave_encashment, overtime, incentives, reimbursement, gratuity, bonus (earnings);
  advance_recovery, loan_recovery, pf, esi, professional_tax, tds, notice_recovery, asset_recovery (deductions); other
  (either). Totals count confirmed items only.
- **POST `.../<id>/settlement` | `.../settlement/prepare`** -> Settlement: a draft worked out WITHOUT writing payroll —
  for the LWD's month and the month before, when the regular payroll has no staff row for it, the Missed Payroll engine's
  rolled-back preview (`missed_payroll/engine.compute_staff`: gross incl. OT / Excess as the payroll prices it, plus its
  PF / ESI / TDS / other deductions); Casual Leave balance x daily rate (`leaveEncashmentEnabled`); compensation balance x
  daily rate (`compEncashmentEnabled`); Bonus rows calculated / approved; gratuity (service ≥ `gratuityMinYears`: 15 / 26
  x last Basic + DA x years, a part year over six months counting unless `gratuityRounding: completed`); every approved
  Advance with an outstanding balance as an UNCONFIRMED suggestion within half of the earnings (Code on Wages s.18; HR
  confirms); notice recovery (short notice, neither waived nor early-released). The daily rate is
  `payroll_views.staff_daily_rate`. HR's own items are kept, auto items worked out again. 409 `settlement_locked` (not a
  draft), `not_accepted`, `no_lwd`.
- **PUT `.../<id>/settlement` | `.../settlement/items`** `{items: [{id?, kind, code, label, amount, confirmed?, note?,
  basis?, remove?: true}], note}` -> Settlement (draft only; an edited auto item becomes `manual`, its basis kept). 409
  `settlement_locked`, `no_settlement`; 400 `items`, `code`, `kind`, `amount`.
- **POST `.../<id>/settlement/advance`** `{decision: submit | approve | reject | close, comment}` -> Settlement. draft ->
  hr_prepared (submit; 409 `no_items`, `unconfirmed_items`); each enabled chain step approve / reject (needs
  `settlement_approve`; reject needs a comment and sends it back to draft); paid -> closed (close). When the next step has
  an external email, that reviewer gets a 14-day `settlement_review` link + `offboarding_settlement_review`. 409
  `not_waiting`, `not_paid`.
- **POST `.../<id>/settlement/paid`** `{mode* (bank_transfer | cheque | cash | upi | other), ref?, date? (default today, not
  future), comment?}` -> Settlement; `offboarding_payment_confirmation` to the employee (no amount). 409 `not_approved`,
  `already_paid`.
- **GET `.../<id>/settlement/bank-file`** — xlsx, the payroll bank template with one row (net, whole rupees). 409
  `not_approved`, `bank_details`, `net_zero`.
- **GET / POST `.../<id>/letters`** `{templateKeys* (offboarding templates), send?: false}` -> [the resignation's letters]
  (201 on POST). `send` queues `offboarding_documents_ready` (PDFs attached). `fnf_statement` needs salary access (403
  `salary_hidden`) and an approved settlement (409 `not_approved`); 409 `inactive`; 400 `template`, `templateKeys`.
- **GET `.../<id>/letters/<letterId>/pdf[?download=1]`** — a letter's PDF (salary letters: salary access).
- **GET `.../<id>/separation/validation[?clearanceNote=&reassignLater=1]`** -> `{checks: [Check], ok, stage, employee:
  {status, newStatus: "inactive"}, effectiveDate, attendanceLink, separated, canConfirm}`; **POST** `{check:
  attendance_reviewed, done: bool}` records HR's tick. **Check** = `{key, label, ok, detail, waivable, needsNote}`, keys in
  order: `resignation_recorded`, `lwd_reached`, `handover_recorded`, `clearance_recorded` (pending departments allowed
  with a recorded reason: `needsNote`), `attendance_reviewed`, `payroll_prepared` (settlement prepared or the LWD month's
  payroll row exists), `personal_email_verified` (waivable with a reason), `documents_prepared` (Settings' letters on
  separation exist and are on), `statutory_tasks` (always ok), `hod_responsibilities` (an active Department Head: lists the
  departments; ok with `reassignLater`).
- **POST `.../<id>/separation`** `{attendanceReviewed?, clearanceNote?, waivers?: {personal_email_verified: reason},
  reassignLater?}` -> **201** Detail + `{alreadySeparated: false}`; again **200** with `alreadySeparated: true` (nothing
  done twice). Needs `separation_confirm`. One transaction (resignation row locked): every check must pass (409
  `validation_failed {checks: [failing]}`; 409 `withdrawal_pending`, `closed`); `Employee.status = "inactive"`,
  `location_tracking_enabled = false`, the open shift assignment(s) ended at the last working day, open app sessions
  revoked, push tokens removed, tasks biometric_removal / id_card / asset_return / pf_esi_exit / form16 (+ reassign_hod),
  stage `separated`. After the commit: Settings' letters on separation issued, the exit portal link kept open for
  `exitPortalDays`, `offboarding_relieved` (letters attached; to the verified personal email when there is one). The
  employee is never deleted.
- **POST `.../<id>/complete`** `{reason (required when the settlement is not paid)}` -> Detail: `completed`, the
  settlement closed, the `farewell_letter` + `offboarding_farewell`, every waiting email stopped. 409 `not_separated`,
  `settlement_pending`, `already_completed`.
- **POST / PATCH `.../<id>/tasks/<taskId>`** `{status?: open | done, notes?}` -> Task (separation task).
- **POST `.../<id>/portal-link`** `{email?}` -> Detail: a new exit portal link (old one closed) e-mailed (acknowledgement /
  accepted / relieved wording by the stage).
- **GET `/api/offboarding/history?stage=separated|completed|rejected|withdrawn&...`** — `{items: [RequestRow +
  {closedAt}], total, page, pageSize, counts: {separated, completed, rejected, withdrawn}}`.
- **GET `/api/offboarding/analytics?from=&to=&department=&branch=`** — aggregate only: `{total, byStage, exited, byMonth:
  [{month, count}], byDepartment: [{departmentId, name, resignations, exits}], interviews: {responses, shown,
  minimumResponses (3 without exit_feedback_view, else 0), ratings: {<key>: {label, average, responses}},
  primaryReasons: [{reason, label, count}], wouldRejoin: {yes, no, unanswered} | null, wouldRecommend}, averageDaysToSeparation}`.
- **GET / PUT `/api/offboarding/settings`** (`recruitment.settings`) — `{enabled (true: off = nothing planned or issued
  automatically), staffOnly (always true), defaultNoticeDays (0-180, 30), noticeByDesignation: [{designationId, days,
  designationTitle}], noticeBasis (calendar | working), requireMdApproval (false), earlyReleaseRight, waiverRight (approval
  kinds, default resignation), clearanceDepartments: [{key, label, email (comma list), auto (the employee's HOD), required,
  instructions, contactName}] (defaults hod, it, accounts, admin, hr, stores, security), exitInterviewEnabled (true),
  reminderOffsets: {handover 15, clearance 7, exitInterview 5, pendingClearance 3, finalDay 1} (days before the LWD, 0-90),
  approvalReminderHours (1-240, 24), settlementChain: [{key: accounts | auditor | management, label, enabled, email}]
  (accounts on, auditor off, management on; an email = an external reviewer), leaveEncashmentEnabled (false),
  compEncashmentEnabled (false), gratuityMinYears (0-40, 5), gratuityRounding (six_months | completed),
  wagesDueWorkingDays (0-30, 2), gratuityDueDays (0-90, 30), exitPortalDays (7-365, 90), separationReminder (true),
  lettersOnSubmit (resignation_acknowledgement), lettersOnAccept (resignation_acceptance), lettersOnSeparation
  (relieving_letter, experience_certificate, service_certificate), updatedBy, updatedAt, letterTemplates: [{key, name,
  salaryRelated, isActive}], approvalKinds: [{key, label}], noticeBases, reminderKeys, chainSteps, gratuityRoundings,
  limits, approvalRights: [{kind, label, managedIn}], canChange}`. PUT any subset; 400 `<key>` / `invalid_email`; 403
  `branch_scope`.

**MD** (`@require_md`): **GET `/api/md/offboarding/waiting`** -> `{requireMdApproval, items: [{id, refNo, employee: {id,
code, name, department, designation}, reason, submittedOn, noticeDays, requestedLwd, computedLwd, lastWorkingDate, stage,
stageLabel, mdStatus, mdBy, mdAt, mdComment, approvalTrail}], tookMs}`; **POST `/api/md/offboarding/<id>/decide`**
`{decision: approve | reject, comment (required to reject), lastWorkingDate?}` -> `{item, decision}` (409
`not_md_review`; audit module `md_approvals`).

**The emails** (catalog module `offboarding`, Gmail Control switch `offboarding_emails_enabled`, wording editable; all
through the queue, values filled when the email goes, never a salary figure): `offboarding_acknowledgement` (employee, the
acknowledgement letter attached), `offboarding_review_request` (the current approver: the HOD with HR in Cc, else HR;
again at each step), `offboarding_approval_reminder` (+`approvalReminderHours`, skipped once the step moved),
`offboarding_accepted` (acceptance letter attached, exit portal link), `offboarding_lwd_changed` (employee; HR + HOD Cc;
the `lwd_confirmation` letter attached), `offboarding_handover_reminder` (LWD − 15, HOD Cc; skipped once recorded),
`offboarding_clearance_request` (each department, LWD − 7 or now when that passed; the department's secure link),
`offboarding_exit_interview` (LWD − 5 or now), `offboarding_clearance_reminder` (each pending department, LWD − 3),
`offboarding_final_day` (LWD − 1, HR Cc), `offboarding_exit_checklist` (on the LWD: HR + Accounts + IT; with
`separationReminder`), `offboarding_settlement_reminder` (LWD + 1: Accounts + HR, skipped once paid),
`offboarding_settlement_review` (an external chain reviewer), `offboarding_relieved` (release letters attached),
`offboarding_payment_confirmation`, `offboarding_documents_ready`, `offboarding_farewell`. Times are 09:00 India; a
reminder whose date passed is not planned (short notice); a changed LWD cancels and re-plans them (new event keys); a
withdrawal or rejection cancels everything; a separation cancels the pre-separation ones. Job stages: submission,
approval, approval_reminder, acceptance, notice, clearance, settlement, settlement_review, lwd, separation, documents,
payment, completion, portal. HR recipients: Settings -> Automation's `hrNotifyEmails`, else Settings -> HR Contact's email;
Accounts / IT: the clearance departments' emails; no address: not planned (activity `email_not_planned`). Variables
(`/api/hr-automation/variables?module=offboarding&refType=resignation`): the employee set + resignation_ref,
resignation_date, last_working_date, relieving_date, notice_period, service_period, resignation_stage, exit_portal_link,
hr_contact, pending_departments, documents_list, checklist_items, settlement_status, settlement_due_date, payment_date,
payment_mode, payment_ref, resignation_link and (letters only, salary access) fnf_earnings, fnf_deductions, fnf_net,
fnf_payment_date.

**Exit portal** (public; `Cache-Control: no-store`, noindex, no referrer; header `X-Portal-Session` from `POST
/api/portal/offboarding/<token>/verify` always required (401 `session_required` / `session_expired`); a rejected /
withdrawn resignation 410 `link_revoked`; link errors as the engine's; it keeps working after the separation — the link
lives `exitPortalDays` after the LWD (up to 730 days), renewable by HR). Prefix `/api/portal/offboarding/<token>`:

- **GET `/state`** -> **ExitState** = `{employee: {name, firstName, code, designation, department, unit}, resignation:
  {refNo, submittedOn, reason, status, stage, stageLabel, approvals: [{label, state, at}], accepted, acceptedAt,
  requestedLwd, lastWorkingDate, lwdConfirmed, noticeDays, separated, separatedAt, withdrawalRequested,
  canRequestWithdrawal}, handover: {summary, items, submittedAt, hodAcknowledged, hodAcknowledgedAt, editable,
  itemStatuses}, clearance: {total, cleared, pending, percent, items: [{label, status, statusLabel}]} (statuses only),
  interview: {enabled, available, submitted, submittedAt, ratings: [{key, label}], reasons: [{key, label}],
  confidentialNote}, contact: {personalEmail, personalPhone, verified, verifiedAt, pendingEmail (masked)}, settlement:
  {status, statusLabel, visible, wagesDueDate, paidAt, paymentMode, paymentRef, items?: [{kind, label, amount}], totals?:
  {earnings, deductions, net}} (the employee's own figures once management approved / paid), documents: [{id, title,
  refNo, issuedAt}], queries: [{subject, sentAt}], hrContact}`.
- **PUT|POST `/handover`** `{summary, items}` -> ExitState (after acceptance; 423 `locked` once the HOD acknowledged or
  after the separation).
- **POST `/interview`** `{ratings: {overall, environment, manager, salary, growth, balance, support: 1-5}*,
  primaryReason* (career_growth | higher_salary | relocation | higher_studies | health | family | work_environment |
  manager | work_life_balance | retirement | other), reasons?: [...], suggestions?, wouldRejoin?, wouldRecommend? (yes /
  no)}` -> ExitState. Once (409 `already_submitted`); 400 `ratings {errors}`, `primaryReason`; 409 `disabled`,
  `not_accepted`.
- **PUT|POST `/contact`** `{personalPhone?, personalEmail?}` -> ExitState + `{contactResult: {phoneSaved?, codeSent?,
  email?, expiresInMinutes?, verified?}}`: a new email gets a 6-digit code (`portal_otp`, masked in the log, 15 minutes, 60
  s resend wait: 429 `otp_wait`); `{code}` verifies it (400 `otp_wrong {attemptsLeft}`, `otp_expired`, `otp_required`; 423
  `otp_locked` after 5). The verified personal email then receives the employee's emails.
- **POST `/query`** `{subject* (≤ 150), message* (≤ 3000)}` -> ExitState + `{queryResult: {sent}}`: an email to HR's
  addresses (`hr_manual_email`, ref_type resignation, logged); 502 `query_not_sent`, 409 `no_hr_email`.
- **POST `/withdrawal`** `{reason*}` -> ExitState (`withdrawal_requested`; HR decides).
- **GET `/documents/<letterId>/pdf[?download=1]`** — the employee's issued letter (not revoked).

**Department clearance portal** (`/api/portal/exit-clearance/<token>/...`, also `exit_clearance`; the engine's
`/api/portal/exit-clearance/<token>[/otp|/verify|/logout]` accept the hyphen too; one link per task, e-mailed to the
department): **GET `/state`** -> `{employee: {name, firstName, code, designation, department, unit, lastWorkingDate, refNo,
separated}, department: {key, label, contact}, tasks: [{id, deptKey, label, instructions, status, statusLabel, remarks,
decidedBy, decidedAt, file: {name} | null}], statuses: [{key, label}], canDecide}`; **POST `/decide`** (JSON or
multipart) `{taskId?, status* (pending | cleared | issue_found | not_applicable), remarks (required for issue_found),
name?, file? (pdf / jpg / png ≤ 10 MB)}` -> the same state; a decision cancels the department's waiting emails. 410
`link_revoked` once withdrawn / rejected.

**Settlement review portal** (`/api/portal/settlement-review/<token>/...`, also `settlement_review`; e-mailed to the
first address of the chain step's email; 14 days): **GET `/state`** -> `{employee: {... lastWorkingDate, refNo},
settlement: Settlement (with the amounts), step: {key, label} | null, canDecide}`; **POST `/decide`** `{decision: approve |
reject, comment (required to reject)}` -> the same (403 `not_your_step`, 409 `not_waiting`). No frontend page exists for
it yet (route `/settlement-review/<token>`): the chain works without it (HR with `settlement_approve` decides every step).

**Tables.** `resignation_requests` gains (all additive; NOT NULL ones with a database default): `ref_no` (UNIQUE, null),
`source` (employee), `submitted_on`, `evidence` (FileBlob storage `resignation_evidence/%Y/%m/`), `evidence_name`,
`registered_by`, `hr_remarks`, `requested_lwd`, `notice_days`, `notice_basis` (calendar), `computed_lwd`, `confirmed_lwd`,
`lwd_history` JSON, `offboarding_stage` (submitted, indexed), `stage_changed_at`, `stage_history` JSON, `md_status`,
`md_by`, `md_at`, `md_comment`, `early_release`, `early_release_reason`, `early_release_approved_by`, `early_release_at`,
`notice_waiver`, `notice_waiver_reason`, `notice_waiver_approved_by`, `notice_waiver_at`, `withdrawal_requested_at`,
`withdrawal_reason`, `withdrawal_requested_by`, `withdrawal_comment`, `withdrawn_at`, `withdrawn_by`, `accepted_at`,
`accepted_by`, `separated_at`, `separated_by`, `separation_effective_date`, `separation_checks` JSON, `completed_at`,
`completed_by`, `personal_email`, `personal_phone`, `personal_email_verified_at`, `contact_verification` JSON (the pending
code's HMAC), `portal_link_enc` (Fernet, the exit portal address), `automation_seq`, `updated_at`. New: `exit_handovers`
(1-1: summary, items JSON, handed_to_id, submitted_at / by / via, hod_acknowledged_by / at); `exit_clearance_tasks`
(resignation_id, dept_key, label, instructions, assignee_name, assignee_email, required, status, remarks, file
(`exit_clearance/%Y/%m/`), file_name, decided_by_name, decided_via, decided_at, requested_at, reminder_count, link_enc,
custom, sort; index (resignation, status)); `exit_interviews` (1-1: ratings JSON, primary_reason, reasons JSON,
suggestions, would_rejoin, would_recommend, submitted_at, submitted_via); `final_settlements` (1-1: status, lwd,
wages_due_date, gratuity_eligible, gratuity_due_date, total_earnings, total_deductions, net_amount, payment_mode,
payment_ref, paid_at, paid_recorded_by, history JSON, prepared_by / at, notes, review_link_enc); `final_settlement_items`
(settlement_id, kind, code, label, amount, source, basis, editable, confirmed, note, sort); `offboarding_tasks`;
`offboarding_settings` (pk 1, the Settings fields above). **Migration data step:** existing rows get a ref no (by creation
order per year, counter `RES-<year>`), `submitted_on`, and the stage of their status: approved -> separated (the old final
approval had already deactivated the employee; accepted / separated stamps = approved_at, confirmed LWD = last working
date), pending / dept_approved -> under_review (requested LWD = last working date), rejected -> rejected. Nothing is
emailed or planned.

## Recruitment & Workforce (recruitment_plus/; migration 0202)

Phase 4 (owner 2026-11-28/30): department headcount planning, hiring requirements raised from short departments and
accepted resignations, job openings published to a public careers page, applicants with a board / stages / interviews,
smarter resume screening (Gemini on PII-redacted text blended with the local scorer), all joined to Staff Onboarding
(phase 2) and Staff Offboarding (phase 3), on the HR Automation engine (compose / log / queue / activity). Code
`api/recruitment_plus/` (`constants.py`, `common.py`, `config.py`, `headcount.py`, `requisitions.py`, `openings.py`,
`applicants.py`, `interviews.py`, `screening_ai.py`, `careers.py`, `integration.py`, `automation.py`, `background.py`,
`views.py`, `urls.py`); models `api/models/recruitment_plus.py` + additive columns on `Job`, `Applicant`,
`ScreeningCandidate` (models/recruitment.py) and `OnboardingCandidate.requisition`; tests
`api/tests_recruitment_workforce.py`. Engine identifiers: module `recruitment`; ref types `applicant`, `requisition`,
`job_opening`, `interview` (Compose / EmailLogPanel / activity use them; Compose's branch check knows all four).

**Auth.** Everything under `/api/recruitment/...` below is `@require_hr`. Keys (permission_tree.py; all follow `recruitment`
until a role sets them, so every existing role keeps its access): `recruitment.headcount` (feature, API
`recruitment/workforce`), `recruitment.requisitions` (page, route `/hr/recruitment/requirements`, API
`recruitment/requisitions`), `recruitment.openings` (page, route `/hr/recruitment/openings`, API `recruitment/openings`),
`recruitment.applicants` (page, route `/hr/recruitment/applicants`, API `recruitment/applicants`: incl. scheduling a
round), `recruitment/interviews` (the schedule list, PATCH, send-invite) = the existing Interviews page key
`recruitment.interviews` (so the Interviews -> Schedule tab needs no Applicants access; tests_permission_tree compares these
paths through `NEW_UNDER_OLD_PREFIX`), `recruitment/settings` = `recruitment.settings`, `recruitment/resume-screening/*` (incl. the new
rescreen / ai-status) = `recruitment.resume_screening`; the Required Roles page stays `recruitment.required_roles`
(`/hr/recruitment/required-roles`, old API `recruitment/department-headcount`). GET = View, everything else = Edit.
Approval rights (hr_access.APPROVAL_KINDS, group Recruitment, `needs_edit`: a role with Edit keeps "edit = may" until it
sets them): **`requisition_approve`** "Approve hiring requirements" (new; approval kinds now 34) for HR's
`/decision`; the existing **`interview_result`** for moving an applicant to selected / rejected (as the old Interviews
page). Start onboarding also needs Edit on `recruitment.onboarding.candidates` (403 `onboarding_not_permitted`). A branch
login sees and acts on its own unit only (requirements by `branch`; openings by `branch`, else the department's unit;
applicants / interviews by their opening): 404 outside it, 400 `departmentId` / `branchId` when creating for another
unit. Settings are company-wide (PUT 403 `branch_scope` for a branch login). Refusals: `{error, code, field?, errors?:
{field: sentence}, ...}` with the status (`errors` is set whenever `field` is).

**Salary rule.** Requirement / opening salary ranges and an applicant's current / expected CTC reach only a login with
`variables.salary_visible` (the employee profile's salary switch AND Salary or Payroll access): otherwise the keys are
`null` and `salaryHidden: true` (lists and details also carry `salaryVisible`), and salary keys that login sends are
ignored (never stored, never refused). The public careers page shows an opening's range only when `showSalary`.

### Tables (migration 0202_recruitment_workforce, additive only)

- **HeadcountPosition** (`headcount_positions`): `department` (CASCADE), `designation` (null = the department's own total,
  CASCADE), `branch` (null), `employment_type` (staff | production, must be the department's category), `sanctioned`,
  `notes`, `effective_from`, `updated_by`, `updated_at`, `created_at`. Unique (department, designation, branch,
  employment_type) with a null designation / branch counted as one value (expression constraint
  `headcount_position_uniq`).
- **HeadcountChange** (`headcount_changes`): `position` (SET_NULL), department / designation / branch FKs + their names
  copied, `employment_type`, `old_value` (null = created), `new_value`, `removed`, `notes`, `source` (headcount |
  required_roles), `changed_by`, `changed_at`.
- **HiringRequisition** (`hiring_requisitions`): `ref_no` "REQ-2026-0001" (`refs.next_ref("REQ-<year>")`), department /
  designation / branch FKs (SET_NULL), `employment_type`, `title` (blank = the designation's title), `count`, `reason`
  (new_position | replacement | expansion | temporary), `replacement_for` (ResignationRequest, SET_NULL), `priority` (low |
  normal | high | urgent), `required_by`, `salary_min/max`, `experience_min/max` (years, 0.1), `qualification`, `skills`
  (JSON list), `job_description`, `notes`, `status` (below), `status_changed_at`, `status_before_hold`, `filled_count`,
  `approval_trail` (JSON [{step, role, decision, by, at, comment}]), `raised_by`, `raised_role` (hr | hod | md | system),
  `submitted_at`, `approved_at/by`, `md_status` ("" | pending | approved | rejected), `md_by/at/comment`, `hold_reason`,
  `cancel_reason`, `reject_reason`, `filled_at`, `auto_created`, `created_by`, `created_at`, `updated_at`.
- **Interview** (`recruitment_interviews`): `applicant` (CASCADE; related name `interview_rounds`), `round`, `title`,
  `scheduled_at`, `duration_min`, `mode` (in_person | phone | video), `location_or_link`, `interviewers` (JSON [{name,
  employeeId?, email?}]), `status` (scheduled | completed | cancelled | no_show), `feedback`, `rating` 1-5,
  `recommendation` (strong_yes | yes | maybe | no), `decided_by/at`, `cancel_reason`, `invite_sent_at`, `invite_log`
  (EmailMessageLog), `reminder_seq`, `created_by`, timestamps.
- **RecruitmentSettings** (`recruitment_settings`, pk 1): `require_md_requisition` (F), `careers_enabled` (T),
  `careers_intro`, `company_blurb`, `ack_email_enabled` (T), `auto_screen_on_apply` (T), `ai_enabled` (T), `ai_model`
  ("" = the MD assistant's model + its fallbacks), `ai_weight` (0.60), `daily_ai_limit` (200), `summary_language` (en | ta),
  `auto_replacement_draft` (F), `default_interview_minutes` (30), `interview_reminder_hours` (0 = no reminder),
  `duplicate_window_days` (90), `applicant_retention_days` (180), `updated_by/at`. Redaction is not a column: always on.
- **Job** (`jobs`, additive; every new NOT NULL column has a database default): `requisition` (SET_NULL, related name
  `openings`), `ref_no` "JOB-2026-0001" (unique), `branch`, `designation`, `employment_type`, `openings` (1), `location`,
  `experience_min/max`, `salary_min/max`, `show_salary`, `skills`, `qualification`, `employment_terms`, `closing_date`,
  `published_at`, `closed_at`, `slug` (unique; the careers address part "<title>-job-2026-0001"), `channels` (careers |
  naukri | indeed | linkedin | referral | walk_in, tracking only), `rule_set` (HiringRuleSet, SET_NULL: auto-screens its
  applicants), `views`, `created_by`, `updated_at`. **`status`**: draft | open | paused | closed | filled - a PUBLISHED
  opening is stored as the old `"open"` (the HR dashboard, the MD portal, the Report Center and the old apply form keep
  counting it) and the new API answers `"published"`.
- **Applicant** (`applicants`, additive): `ref_no` "APP-2026-0001", `resume` (FileField `applicant_resumes/%Y/%m/`, served
  only by the HR view below), `resume_name`, `resume_text` (extracted), `resume_purged_at`, `source` (careers | naukri |
  indeed | linkedin | referral | walk_in | consultant | other; old rows "other"), `referred_by`, `city`,
  `current_company`, `current_designation`, `experience_years`, `current_ctc`, `expected_ctc`, `notice_days`, `stage`
  (applied | screening | shortlisted | interview | selected | offered | hired | rejected | withdrawn | on_hold),
  `stage_changed_at`, `stage_history` [{stage, at, by, reason}], `rating` 1-5, `tags`, `owner`, `rejected_reason`,
  `consent_at`, `duplicate_of` (self, SET_NULL), `onboarding_candidate` (SET_NULL), `filled_counted_at`, screening:
  `match_score` (THE score), `local_score`, `score_breakdown`, `extracted`, `ai_score` (Gemini's own), `ai_summary`,
  `ai_strengths`, `ai_gaps`, `ai_recommendation`, `engine` (gemini | local), `ai_model`, `ai_note` (why local),
  `ai_redacted`, `screened_at`, `screened_with_ai_at`, `updated_at`. The old **`status`** (applied | attended | selected |
  rejected) is kept in step with the stage: applied / screening / shortlisted -> applied, interview -> attended, selected /
  offered / hired -> selected, rejected / withdrawn -> rejected; and the old page's `PATCH /api/applicants/<id>/status`
  moves the stage (applied, attended -> interview, selected, rejected).
- **ScreeningCandidate** (additive): `local_score`, `ai_score`, `ai_summary`, `ai_strengths`, `ai_gaps`,
  `ai_recommendation`, `engine`, `ai_model`, `ai_note`, `ai_redacted`, `screened_with_ai_at`. `match_score` stays THE score
  (now the blend when Gemini answered).
- **OnboardingCandidate.requisition** (SET_NULL, related name `onboarding_candidates`).

### Headcount (Required Roles)

Per department row and per designation row: `sanctioned` (a department's own figure = its department-level position when
there is one, else the sum of its designation positions, else the old `DepartmentHeadcount.required_count`), `active`
(employees status active of that department (+ designation) and of the department's kind), `joining` (onboarding
candidates not inserted / cancelled / did-not-join), `leaving` (resignations in accepted / notice_period / clearance /
settlement / ready_for_separation, not withdrawn / separated, last working day today or later), `open` (approved / open
requirements: count - filled), **`gap` = sanctioned - active + leaving - joining - open**, `status` short (> 0) |
balanced (0) | over (< 0), `planned` (false = no figure at all: listed, left out of the totals). Positions changing ->
`DepartmentHeadcount.required_count` = the department's sanctioned figure; the old `POST /api/recruitment/department-
headcount` and `PATCH .../<id>` on a department that has positions update its department-level position (history source
`required_roles`), so both stay one number.

**HeadcountRow** = `{key "dept:desig", positionId|null, departmentId, departmentName, designationId|null,
designationTitle|null, branchId, branchName, employmentType, sanctioned, active, joining, leaving, open, gap, status,
planned, notes, effectiveFrom, updatedBy, updatedAt}`; a department row adds `allocated` (sum of its designation
positions) and `designations: HeadcountRow[]`.

- **GET `/api/recruitment/workforce/headcount?branch=&employmentType=staff|production&department=`** -> `{rows:
  HeadcountRow[] (every designation row), departments: HeadcountRow[] (department rows, each with designations), totals:
  {sanctioned, active, joining, leaving, open, gap (planned departments only), status, departmentsShort,
  departmentsBalanced, departmentsOver, departmentsNotSet, activeAll}, departmentOptions: [{id, name, branchId,
  category}], canEdit}`. Designation rows are listed for designations with a position or with active / joining / leaving
  / open people.
- **PUT `/api/recruitment/workforce/headcount`** `{positions: [{departmentId*, designationId?, branchId? (default the
  department's unit), employmentType? (default the department's category), sanctioned* 0-100000, notes?, effectiveFrom?,
  remove?: true}], reason?}` (<= 500, all or nothing) -> the GET body + `saved` (rows changed). One HeadcountChange per
  changed figure (notes = the row's notes, else `reason`). 400 `positions` / `departmentId` / `designationId` (not the
  department's) / `branchId` / `employmentType` (not the department's kind) / `sanctioned`, each with `index`.
- **GET `/api/recruitment/workforce/headcount/history?department=&designation=&page=&pageSize=`** -> `{items: [{id,
  positionId, departmentId, departmentName, designationId, designationTitle, branchId, branchName, employmentType, before,
  after, removed, notes, source, changedBy, changedAt}], total, page, pageSize}` newest first.

### Hiring requirements

Statuses (`status`, `statusLabel`): `draft` -> `submitted` (Waiting for HR) -> HR approves -> `approved` (no MD step) or
`md_review` (Settings `require_md_requisition`; `mdStatus` pending) -> the MD approves -> `approved` | rejects ->
`rejected`; HR rejects -> `rejected` (remark required); `approved` -> `open` when an opening of it is published -> `filled`
(filled_count reaches count: onboarding inserts / hired applicants; or Mark filled; its draft / published / paused
openings become filled). `on_hold` (from submitted / md_review / approved / open; reopen returns to the status it had),
`cancelled` (from any open status; its draft / published / paused openings are closed). Reopen: on_hold -> previous,
filled -> open (a published opening) or approved, cancelled / rejected -> draft. `hr_approved` is in the vocabulary but
the engine never leaves a requirement in it (an HR approval goes straight to approved or md_review). Tabs (`tab=`):
`open` = approved, open, on_hold; `waiting` = draft, submitted, hr_approved, md_review; `filled`; `closed` = cancelled,
rejected.

**RequisitionRow** = `{id, ref, refNo, title, department {id, name}|null, designation {id, title}|null, branch {id,
name}|null, employmentType, count, filledCount, remaining, reason, reasonLabel, replacementFor {id, refNo, employeeName,
employeeCode, lastWorkingDate, stage}|null, priority, requiredBy, salaryMin, salaryMax, salaryHidden, experienceMin,
experienceMax, qualification, skills[], jobDescription, notes, status, statusLabel, statusChangedAt, mdStatus, raisedBy,
raisedRole, submittedAt, approvedAt, approvedBy, holdReason, cancelReason, rejectReason, filledAt, autoCreated,
createdBy, createdAt, updatedAt, openingsCount, applicantsCount}`.
**RequisitionDetail** = `{requisition: RequisitionRow, trail: [{step (raised | submitted | hr | md | hold | cancel |
reopen | opened | filled), label, decision, by, role, comment, at}], openings: OpeningRow[], pipeline: {<stage>: n}
(applicants of its openings), activity: [ActivityEntry], allowed: {edit, submit, decide, hold, cancel, reopen,
markFilled, createOpening}, salaryVisible, requireMd}`.

- **GET `/api/recruitment/requisitions?status=a,b&tab=&department=&branch=&priority=&employmentType=&reason=&q=&page=&
  pageSize=`** -> `{items: RequisitionRow[], total, page, pageSize (25, max 200), counts: {<every status>, open,
  waiting, filled, closed, all} (of the filtered set before the status / tab filter), salaryVisible, requireMd}` newest
  first; `q` = ref, title, department, designation, notes.
- **POST `/api/recruitment/requisitions`** `{departmentId*, designationId?, branchId?, employmentType?, count (1-500, 1),
  reason (new_position), replacementForId?, priority (normal), requiredBy?, title?, salaryMin?, salaryMax?, experienceMin?,
  experienceMax?, qualification?, skills[]?, jobDescription?, notes?, submit?: bool}` -> **201 RequisitionDetail** (draft,
  or submitted with `submit`). A `replacementForId` makes the reason replacement; 409 `replacement_exists` {requisitionId,
  refNo} when another non-cancelled / non-rejected requirement replaces that resignation.
- **GET `/api/recruitment/requisitions/<id>`** -> RequisitionDetail. **PATCH** (same fields) while draft / submitted (409
  `not_editable`) -> RequisitionDetail.
- **POST `.../<id>/submit`** (draft only, 409 `not_draft`) - **`.../<id>/decision`** `{decision: approve | reject, comment
  (required to reject, >= 3)}` (submitted only, 409 `not_waiting`; approval right `requisition_approve`, 403
  `approval_not_permitted`) - **`.../<id>/hold`** `{reason*}` - **`.../<id>/cancel`** `{reason*}` - **`.../<id>/reopen`**
  `{reason?}` - **`.../<id>/mark-filled`** `{comment?}` (approved / open / on_hold, 409 `not_open`) -> RequisitionDetail.
  A missing reason / comment is 400 `remark_required`.
- **GET `/api/recruitment/requisitions/suggestions`** -> `{items: [{key, kind: gap | resignation, title, detail,
  departmentId, departmentName, designationId, designationTitle, branchId, branchName, employmentType, count, resignation
  (as replacementFor)|null, prefill: {the POST body}}]}`: planned designation rows with gap > 0 (else the department row),
  and accepted resignations (notice stages, or separated within 60 days) no requirement replaces yet.
- **MD (require_md):** **GET `/api/md/recruitment/requisitions`** -> `{requireMdRequisition, items: [RequisitionRow with
  department / designation / branch as NAMES, replacementFor {id, name, code}|null, approvalTrail [{step, role, decision,
  by, at, comment}], salary shown, headcount {sanctioned, active, gap}|null]}` (md_review + pending, oldest first;
  read-only); **POST `/api/md/recruitment/requisitions/<id>/decide`** `{decision, comment}` -> `{item, decision}` (409
  `not_md_review`; reject needs the comment). Audited (`md_approvals`).

### Job openings

**OpeningRow** = `{id, ref, refNo, title, slug, status (draft | published | paused | closed | filled), statusLabel,
requisition {id, ref, status}|null, department, designation, branch, employmentType, openings, location, experienceMin,
experienceMax, salaryMin, salaryMax, salaryRange (the old text), showSalary, salaryHidden, skills[], qualification,
employmentTerms, closingDate, publishedAt, closedAt, channels[], ruleSet {id, name}|null, views, applicantsCount,
stageCounts {<stage>: n}, hiredCount, careersUrl (full address while published and the careers page is on, else null),
acceptingApplications (published and not past the closing date), description, requirements, createdBy, createdAt,
updatedAt}`. Detail = OpeningRow + `{salaryVisible, careersEnabled, allowed: {edit, publish, pause, close, duplicate},
activity}` (flat).

- **GET `/api/recruitment/openings?status=a,b&tab=published|drafts|closed&department=&branch=&requisition=&
  employmentType=&q=&page=&pageSize=`** -> `{items, total, page, pageSize, counts: {draft, published, paused, closed,
  filled, published|drafts|closed (tabs: drafts = draft + paused, closed = closed + filled), total, all}, salaryVisible,
  careersEnabled}`.
- **POST `/api/recruitment/openings`** `{requisitionId? (approved / open only: 409 requisition_not_approved), title*,
  departmentId*, designationId?, branchId?, employmentType?, openings (1-500), location, experienceMin/Max, salaryMin/Max,
  showSalary, salaryRange?, skills[], qualification, employmentTerms, description (may be simple HTML / markdown-lite),
  requirements?, closingDate?, channels[] (default [careers]), ruleSetId?, publish?: bool}` -> **201** Detail (draft or
  published). From a requirement, every field the body leaves out is taken from it (title = its title / designation,
  openings = remaining, experience, salary, qualification, skills, description = job description).
- **GET / PATCH `/api/recruitment/openings/<id>`** (PATCH: the same fields; 409 `closed` once closed / filled).
- **POST `.../<id>/publish`** (draft / paused; 400 `incomplete` without title + department, 400 `closingDate` when past,
  409 `requisition_not_open` when its requirement is no longer approved / open; the requirement approved -> open) -
  **`.../pause`** (published) - **`.../close`** `{reason?}` - **`.../duplicate`** (-> 201, a draft copy "… (copy)") ->
  Detail. The old `POST/PATCH /api/jobs` now also give a ref + slug (`job_json` gains `refNo`, `slug`).

### Public careers page (no login)

Throttled per address (`DEFAULT_THROTTLE_RATES`: `careers` 120/min for the GETs, `careers_apply` 10/min; 429
`{error, retryAfterSeconds}`). Settings `careers_enabled` off: the list answers `enabled: false` with no openings; one
opening / apply answer 404 `careers_disabled`. The four public paths are on `tests_permission_tree.API_ALLOWLIST`.

**CareerCard** = `{slug, ref, title, department (name), location (the opening's, else its unit's location / name),
employmentType, employmentTypeLabel, experienceMin, experienceMax, showSalary, salaryMin, salaryMax (null unless
showSalary), closingDate, publishedAt, summary (plain text, <= 220 chars), openings}`.

- **GET `/api/careers?q=&department=<name>&location=&type=staff|production`** -> `{enabled, company: {name, logoUrl
  ("/api/careers/logo?v=<settings version>" when Settings -> Company has a logo, else null), tagline: null}, intro, blurb,
  openings: CareerCard[], items (same list), filters: {departments[], locations[], types[]}}`: published openings with a
  slug, not past the closing date, newest first.
- **GET `/api/careers/logo`** -> the logo's bytes (PayrollSettings.company_logo data URL decoded; png / jpeg / webp / gif /
  svg), `Cache-Control: public, max-age=86400`, `ETag` (304 on `If-None-Match`); 404 `not_found` when there is none.
- **GET `/api/careers/<slug>`** -> CareerCard + `{description, requirements, qualification, skills[], employmentTerms,
  acceptingApplications, status, company}`; drafts are 404; paused / closed / filled / past closing date are shown with
  `acceptingApplications: false`. Each read of a published opening counts a view.
- **POST `/api/careers/<slug>/apply`** multipart: `name*` (<= 120), `email*`, `phone*` (10-digit Indian mobile; +91 /
  spaces accepted, stored as 10 digits), `city`, `experience_years` (0-60), `current_company`, `expected_ctc`,
  `notice_days` (0-365), `cover_letter` (<= 5000), `resume*` (.pdf / .docx by extension AND content, <= 5 MB), `consent*`
  ("true"), `website` (the honeypot: must stay empty). camelCase keys are accepted too. -> **201 `{ref, message}`**.
  400 with `errors` keyed by the form's names (`consent`, `resume`, `email`, `phone` ...); 409 `closed` (not taking
  applications); 409 `already_applied` `{ref}` (this email already has an open application to this opening). A filled
  honeypot answers 201 with a dummy ref and stores nothing. The same email / phone on another open application (within
  Settings' duplicate window) only sets `duplicateOf`. After the commit: the acknowledgement (catalog type
  `recruitment_application_received`, queue job `recruitment:applicant:<id>:ack`, Settings `ack_email_enabled`) and, when
  the opening has a rule set and `auto_screen_on_apply` is on, the screening runs off the request (a daemon thread;
  inline under tests / settings `RECRUITMENT_SYNC`). The old `POST /api/applicants` keeps working (any opening stored as
  "open" and not past its closing date) and now gives the applicant a ref, source careers, stage history and the
  duplicate flag.

### Applicants

**ApplicantRow** = `{id, ref, refNo, name, email, phone, city, opening {id, title, ref, employmentType, status,
departmentName}, source, sourceLabel, referredBy, currentCompany, currentDesignation, experienceYears, currentCtc,
expectedCtc, salaryHidden, noticeDays, stage, stageLabel, stageChangedAt, status (the old one), rating, tags[], score (the
final screening score), aiScore (= score: the screening score the pages show and filter), geminiScore (Gemini's own),
aiRecommendation, engine, duplicateOf {id, name, ref, openingTitle}|null, owner, hasResume, resumeUrl,
onboardingCandidateId, onboarding {id, refNo, status}|null, rejectedReason, interviewsCount, createdAt, updatedAt}`.
**ApplicantDetail** = `{applicant: ApplicantRow + {coverLetter, experience (old text), notes, consentAt, resumeText,
interviewDate (old field)}, resume: {filename, contentType, size, url}|null, resumePurgedAt, screening: {score,
localScore, geminiScore, breakdown, summary, strengths[], gaps[], recommendation, engine, model, redacted, screenedAt,
screenedWithAiAt, note, extracted}|null, interviews: InterviewRow[], stageHistory: [{stage, at, by, reason}], activity,
duplicates: [{id, ref, name, stage, openingTitle, createdAt}] (same email / phone, any time), allowed: {edit, move, reject,
schedule, screen, startOnboarding, decide}, salaryVisible, onboarding}`.

- **GET `/api/recruitment/applicants?opening=&requisition=&stage=a,b&source=a,b&scoreMin=&scoreMax=&from=&to=&tag=&q=&
  sort=score|oldest&page=&pageSize=`** -> `{items: ApplicantRow[], total, page, pageSize (max 200), counts: {<stage>: n,
  total} (the board's columns: the filtered set before the stage filter), salaryVisible}`; `from` / `to` = applied dates;
  `q` = name, email, phone, ref, city, company.
- **POST `/api/recruitment/applicants`** multipart (or JSON without a resume): `openingId*` (or `jobId`), `name*`,
  `email*`, `phone*`, `source` (default other), `referredBy`, `city`, `currentCompany`, `currentDesignation`,
  `experienceYears`, `currentCtc`, `expectedCtc`, `noticeDays`, `coverLetter`, `notes`, `tags` (list or comma text),
  `rating`, `owner` (default HR's name), `resume` (pdf / docx <= 5 MB), `screen` (default true) -> **201
  ApplicantDetail**; with a resume it is screened at once (against the opening's rule set, else the opening's own
  requirements). 409 `closed` for a closed / filled opening.
- **GET / PATCH `/api/recruitment/applicants/<id>`** (PATCH: the profile fields above + `openingId`; a new email / phone
  re-checks duplicates) -> ApplicantDetail.
- **POST `.../<id>/stage`** `{stage*, reason, sendEmail?}` -> ApplicantDetail (+ `email: {status, logId, error}` when an
  email was sent). Rejected needs the reason (400 `remark_required`); `sendEmail` sends `recruitment_application_rejected`
  (logged, ref applicant). Selected / rejected need `interview_result` (403). Hired is final (409 `hired_final`); an
  applicant with an onboarding still running becomes hired only through Insert into HRMS (409 `onboarding_pending`). A
  hire (stage hired, any path) counts once into the requirement (the onboarding candidate's, else the opening's) and
  fills the opening when every opening is hired.
- **POST `.../<id>/screen`** `{ruleSetId?}` -> ApplicantDetail (Re-screen with AI; 409 `no_resume_text`).
- **GET `.../<id>/resume[?download=1]`** -> the file (`Cache-Control: private, no-store`, `X-Content-Type-Options:
  nosniff`); HR only, branch-scoped.
- **POST `.../<id>/start-onboarding`** `{proposedEmployeeCode*, expectedJoiningDate?, notes?, firstName?, lastName?,
  email?, phone?, branchId?, departmentId?, designationId?, experienceType?, sourceDetail?, submissionDays?, language?,
  documents?}` -> **201 `{onboardingCandidateId, refNo, status, applicant: ApplicantDetail}`**. Staff openings only (400
  `not_staff`); 409 `already_started` {candidateId, refNo}; 409 `closed` (hired / rejected / withdrawn); every refusal of
  Staff Onboarding's registration is passed on (409 `code_taken`, 409 `duplicate`, 400 `designationId` ...). It calls
  `onboarding.services.register` with the name split (first word / the rest), email, phone, the opening's unit /
  department / designation, the source (careers -> other "Careers page", referral -> "Referred by …"), `applicantId` and
  the opening's `requisitionId`; the applicant moves to `offered`.
- **POST `/api/recruitment/applicants/bulk`** `{ids[] (<= 200), action: stage | reject | screen, stage?, reason?,
  sendEmail?}` -> `{done, skipped: [{id, reason}], emails: {sent, failed}}` (a rule that holds for every row, e.g. the
  missing reason or the approval right, refuses the whole request).

### Interviews

**InterviewRow** = `{id, applicantId, round, title, scheduledAt, endsAt, durationMin, mode, modeLabel, locationOrLink,
interviewers [{name, employeeId?, email?}], status, feedback, rating, recommendation, decidedBy, decidedAt, cancelReason,
inviteSentAt, inviteLogId, createdBy, createdAt, updatedAt}`; on the schedule list also `applicant {id, name, email, ref,
stage}` and `opening {id, title}`.

- **POST `/api/recruitment/applicants/<id>/interviews`** `{scheduledAt* ("2026-12-05T10:30" = India time, or with an
  offset), round? (next), title?, durationMin? (Settings' default), mode (in_person), locationOrLink, interviewers? (<= 10;
  an `employeeId` fills name / email), sendInvite (default true)}` -> **201 InterviewRow + `invite: {status, logId,
  error}|null`**. The invitation is catalog type `recruitment_interview_invite` with `interview.ics` (text/calendar,
  METHOD:REQUEST) attached; the applicant moves to `interview` when before it; `Applicant.interview_date` is kept for the
  old page. 400 `scheduledAt` when it has passed; 409 `closed` for a hired / rejected / withdrawn applicant.
- **GET `/api/recruitment/interviews?range=today|week|upcoming|past|all&from=&to=&status=&applicantId=&opening=`** ->
  `{items (<= 500; past newest first, else soonest first), total, range}` (week = Monday-Sunday, India).
- **GET / PATCH `/api/recruitment/interviews/<id>`** `{scheduledAt, durationMin, mode, locationOrLink, interviewers, title,
  round, feedback, rating, recommendation, status (completed | cancelled | no_show | scheduled), reason (required to
  cancel), sendInvite?}` -> InterviewRow + `invite`. Completing / no-show / feedback stamps `decidedBy/At`.
- **POST `/api/recruitment/interviews/<id>/send-invite`** -> the same (scheduled only, 409 `not_scheduled`).
- Reminder: Settings `interview_reminder_hours` > 0 queues `recruitment_interview_reminder` to the candidate and every
  interviewer with an email that many hours before (only when still ahead); re-planned on reschedule, cancelled with the
  interview; the queue handler skips it when the interview was cancelled / completed / moved.

### Smarter screening (screening_ai.py)

`screen(text, rule_set= | opening=)` -> `{score, localScore, aiScore, breakdown, summary, strengths[], gaps[],
recommendation shortlist | consider | reject, engine gemini | local, model, redacted, note, extracted {name, email, phone,
city, skills, softSkills, experience_years, education, current_company, current_designation}}`.
1. The local engine (`resume_screening_ml.screen_text`, the old pipeline: WEIGHTS skills 35 / soft 5 / TF-IDF 25 /
   experience 20 / education 10 / location 5) always runs and alone supplies name, email, phone and city. Without Gemini
   its own summary / strengths / gaps are written from the breakdown, recommendation >= 70 shortlist, >= 45 consider.
2. Gemini (only when Settings `ai_enabled`, `GEMINI_API_KEY` set, today's count < `daily_ai_limit`): the text is
   REDACTED first - email addresses, phone numbers (+91 / 0 / 10 digits / landlines), Aadhaar (12 digits), PAN, web links,
   address lines (an "Address:" line + the next 3 lines, any line with a pincode that is not a salary line), personal
   lines (date of birth, father's name, marital status, religion, mobile / email labels ...), a "Personal details" section,
   and the locally found name (never words of the requirement's skills) - then sent with the requirements (title,
   department, skills, experience, education, city, other requirements / description) as one prompt that treats the
   resume as data, JSON mode (`generationConfig.responseMimeType`), read timeout 30 s, the MD assistant's per-minute limit,
   Settings' model else the MD assistant's (at most 2 models). The reply is validated (score 0-100, lists <= 6 items).
   Each attempt counts against `RefCounter "AI-SCREEN-<date>"` and the MD assistant's usage table.
3. **final = ai_weight x Gemini + (1 - ai_weight) x local**; `breakdown.ai = {score, model, recommendation, redactions
   {email, phone, ...}}`, `breakdown.blend = {aiWeight, local, ai, final}`; skills / company / designation / education /
   experience from Gemini fill what the local parser missed. Any problem (off, no key, limit, quota, timeout, overloaded,
   invalid JSON, out-of-range score, blocked) -> engine local, `note` says why.
Resume Screening: `upload-single` screens with it; `upload-bulk` scores every file locally, then Gemini screens the best
min(max(topN x 2, 5), 20) by local score within 150 s (the rest keep the local score with a note), then ranks and
shortlists top-N as before; the progress endpoint adds `phase` (idle | local | ai | done), `aiTotal`, `aiCompleted`. Every
candidate JSON adds `aiScore, aiSummary, aiStrengths, aiGaps, aiRecommendation, engine, model, screenedWithAiAt,
aiFallbackReason, redacted, localScore`.
- **POST `/api/recruitment/resume-screening/candidates/<id>/rescreen`** -> the candidate JSON (its stored resume, else the
  kept text excerpt; 409 `no_resume_text`).
- **GET `/api/recruitment/resume-screening/ai-status`** -> `{enabled, configured, model, weight, dailyLimit, usedToday,
  redactPii: true, summaryLanguage}`.

### Settings

- **GET / PUT `/api/recruitment/settings`** -> `{requireMdRequisition, careersEnabled, careersIntro, companyBlurb,
  ackEmailEnabled, autoScreenOnApply, aiEnabled, aiModel ("" = the MD assistant's), aiModelInUse, aiWeight (0-1),
  dailyAiLimit (0-5000), redactPii (always true; sending false is 400), summaryLanguage (en | ta),
  autoReplacementDraft, defaultInterviewMinutes (10-480), interviewReminderHours (0-168; 0 = off),
  duplicateWindowDays (1-730), applicantRetentionDays (7-3650), updatedBy, updatedAt, aiConfigured, aiUsedToday,
  aiModels [{value, label}], summaryLanguages [{value, label}], careersUrl, limits {key: {min, max}}, canChange}`. PUT takes
  any subset (400 `<field>`), audited.

### Integration

- **Accepted resignation** (`offboarding.services.accept`, once): Settings `auto_replacement_draft` on -> a DRAFT
  replacement requirement (department / designation / unit / kind of the employee, count 1, required by the last working
  day, raised_role system, `autoCreated`), and an activity line `replacement_drafted` on the resignation. Off (default):
  the resignation is a suggestion until a requirement replaces it.
- **Onboarding inserted** (`onboarding.insert`, after the commit, once): the linked applicant -> `hired` (stage history
  "Inserted into the HRMS as <code>"), the requirement's `filled_count` + 1 (-> filled at the count), the opening filled
  when every opening is hired; a candidate with a requirement but no applicant counts it once. Never undoes the insert
  (`integration.safe`). Staff Onboarding's register takes an additive `requisitionId` (approved / open / on hold, else 400)
  and its CandidateRow gains `applicantId`, `requisitionId`.
- **New Joinees** (`GET /api/recruitment/new-joinees`): every row gains `source: {onboardingId, onboardingRef,
  recruitmentSource, applicantId, applicantRef, openingId, openingTitle, requisitionId, requisitionRef}|null`.
- **Recruitment dashboard** (`GET /api/recruitment/dashboard`) gains `workforce {sanctioned, active, joining, leaving,
  open, gap, departmentsShort, departmentsNotSet}`, `requisitionsByStatus`, `requisitionsWaiting`, `openingsPublished`,
  `pipeline {<stage>: n}`, `applicantsBySource` (this month), `applicantsThisMonth`, `timeToHireDays` (median days
  applied -> hired, null without hires), `interviewsThisWeek`, `upcomingJoiners [{id, refNo, name, department,
  designation, expectedJoiningDate, status}]` (open onboarding candidates, <= 10), `suggestions {departmentsShort,
  resignationsWithoutReplacement}`; every old key unchanged.
- **Retention**: the daily screening-retention job (01:00 India) also removes the resume file AND text of rejected /
  withdrawn applicants `applicant_retention_days` after the decision (`resume_purged_at`; the row and its screening stay).
- **Email catalog** (module `recruitment`): `recruitment_application_received`, `recruitment_interview_invite` (.ics),
  `recruitment_interview_reminder`, `recruitment_application_rejected`. Queue handler of module `recruitment` (skips an
  acknowledgement switched off meanwhile / of a deleted applicant, a reminder of a moved / cancelled interview; fills fresh
  values). `{{variables}}` providers: `applicant` (the old keys + application_ref, application_stage, department,
  opening_ref, interview_location, interview_mode; interview_date = the next scheduled round), `requisition`,
  `job_opening`, `interview`.

## Company Vehicle (vehicles/; migration 0200)

Owner brief 2026-11-28: an independent module, "Company Vehicle" in the sidebar's Recruitment section (a sibling of
Recruitment), to see at once which company vehicles are available, which are in use, who has them and whether for a trip
(temporary) or for good (permanent). It reads the HRMS employees and branches and changes nothing else. Code
`api/vehicles/` (`constants.py`, `records.py` (refusals, parsing, branch scope, time rules, availability, alerts),
`files.py`, `services.py` (every write), `serializers.py`, `dashboard.py`, `reports.py`, `exports.py`,
`notifications.py`, `scheduler.py`, `views.py`, `urls.py`); models `api/models/vehicles.py`; tests `api/tests_vehicles.py`.

**Auth.** Every endpoint is `@require_hr_or_vehicle_portal`: an HR token is exactly `@require_hr` (the photo endpoints
also take a signed link with no token, below); a Company Vehicle portal token is the next section's. Keys
(permission_tree.py `VEHICLES`, group Recruitment): `vehicles` "Company Vehicle" (page, route `/hr/vehicles`, API prefix
`vehicles`: lookups, people, activity) with tabs `vehicles.dashboard` (`/hr/vehicles/dashboard`, API
`vehicles/dashboard`), `vehicles.fleet` (`/hr/vehicles/fleet`, incl. the profile `/hr/vehicles/fleet/<id>`; API
`vehicles`, `vehicles/<id>`, `vehicles/<id>/status|photo`), `vehicles.assignments` (`/hr/vehicles/assignments`; API
`vehicles/trips`, `vehicles/availability`, `vehicles/permanent`, `vehicles/<id>/permanent(/end)`), `vehicles.service`
(`/hr/vehicles/service`; API `vehicles/service`), `vehicles.drivers` (`/hr/vehicles/drivers`; API `vehicles/drivers`),
`vehicles.reports` (`/hr/vehicles/reports`; API `vehicles/reports`), `vehicles.settings` (`/hr/vehicles/settings`; API
`vehicles/settings`, `vehicles/categories`). GET = View, every other method = Edit. **`vehicles` follows `recruitment`
until a role sets it** (`inherits`), so every existing role keeps exactly the access it had (tests_permission_tree
`NEW_SINCE_SNAPSHOT`); a role can then hide the module or a tab, or make it view-only. No approval rights. **Branch scope:**
a login for one unit sees and acts on its unit's vehicles (and their trips, service records, activity) and drivers only;
anything else is a 404. A new vehicle / driver of a unit login is filed under its unit whatever it sends; employees it
books for must be of its unit. Categories and settings are company-wide: a unit login's change is 403
`{code: "branch_scope"}`.

**Refusals** are `{error, code, ...extra}` with the status: 400 `invalid` (validation, message says which field),
`reason_required`, `purpose_required`, `invalid_window`, `too_long`, `too_far_ahead`, `invalid_file`; 404 `not_found`,
`employee_not_found`, `driver_not_found` (also for a record of another unit); 409 `duplicate_registration` (+ `conflict
{id|null, registrationNo}`), `retired` (a retired vehicle is read-only), `unchanged`, `overlap` (+ `conflict`: the trip
JSON), `vehicle_unavailable` (+ `reason`: `retired | inactive | under_service | under_maintenance | permanent |
permanent_release_required`, + `permanent` brief for the last two), `employee_busy` (+ `conflict`), `vehicle_in_use`,
`has_bookings` (+ `conflicts [{id, startAt}]`), `permanent_assigned`, `open_service`, `no_permanent`, `not_started`,
`already_returned`, `already_cancelled`, `trip_cancelled`, `trip_closed`, `started`, `service_closed`,
`duplicate_category`, `duplicate_driver`, `duplicate_licence` (+ `conflict {id}`), `conflict`; 403 `branch_scope`; 400
`employee_inactive`, `driver_inactive`, `category_inactive`.

**Conventions.** Date-times are ISO 8601 with the India offset (`2026-11-28T10:00:00+05:30`); an input without an offset is
India time. Dates `YYYY-MM-DD`. Money in JSON is a number with 2 decimals (stored as Decimal). Lists that page take
`page` (1-based) and `pageSize` (default 50, max 500) and answer `{items, total, page, pageSize, ...}`.

### The rules

- **Availability** (computed, never stored) of a vehicle, in this order: `retired`, `inactive` (its status), `service`
  (status under_service / under_maintenance), `overdue` / `in_use` (a trip that has started and is not returned: overdue
  once now > expected return + Settings' grace minutes), `permanent` (a current permanent assignment), else `available`.
  Colours (the owner's): available `green`, in_use `blue`, permanent `purple`, service `orange`, overdue `red`, inactive /
  retired `grey`.
- **Operational status** (stored, `vehicles.status`): `active | under_service | under_maintenance | inactive | retired`.
  POST status needs a reason except for `active`. Retired is permanent (everything about the vehicle 409 `retired`).
  inactive / retired: refused while a trip is out (`vehicle_in_use`), while trips are open or booked (`has_bookings`) or
  while a permanent assignment is current (`permanent_assigned`). under_service / under_maintenance by hand: refused while a
  trip is out. Back to active: refused while a service record is open (`open_service`).
- **Trips (temporary assignments).** Computed status: `scheduled` (start in the future), `active` (out), `overdue` (out
  and past expected return + grace), `returned`, `cancelled`; stored `vehicle_trips.status` is scheduled | active |
  returned | cancelled (scheduled / active as when last written; answers always compute it). **No overlaps:** a booking
  (POST trips, PATCH trips/<id> moving it) locks the vehicle row (SELECT ... FOR UPDATE) and refuses (409 `overlap`) when
  another trip's busy window overlaps `[start, expected return)`: a cancelled trip blocks nothing; a returned one frees the
  vehicle from its actual return; an open one blocks until its expected return - and one that is out PAST its expected
  return blocks every later booking until it is marked returned. Behind it, the database's own exclusion constraint
  `vehicle_trips_no_overlap` (btree_gist): `EXCLUDE USING gist (vehicle_id WITH =, tstzrange(start_at, LEAST(actual_return_at,
  expected_return_at), '[)') WITH &&) WHERE (status <> 'cancelled')`; a violation is answered as the same 409. Also
  refused: a vehicle whose status is not active (`vehicle_unavailable`); a permanently assigned one unless Settings'
  `allowTempOnPermanent` and the booking says `holderReleased: true` (the permanent holder's own booking needs neither);
  with Settings' `oneActivePerEmployee` an employee's overlapping trips on any vehicle (`employee_busy`, serialised by a
  transaction advisory lock on the employee); longer than `maxTripHours` (0 = no limit); a start date more than
  `bookingDaysAhead` days ahead; no purpose when `requirePurpose`. A start in the past is allowed (recording a trip that
  already began). Return: only a started, open trip; actual return between the start and now (+5 min); end odometer >=
  start odometer. Odometer readings raise `vehicles.current_odometer`.
- **Permanent assignments.** An employee and / or a driver, `fromDate` today or earlier. Assigning ends the current one
  (to_date = the day before the new fromDate, or the same day when it started that day; ended_by / end_reason kept) -
  history is never lost; at most one current per vehicle (partial unique constraint `vehicle_one_current_permanent`).
  Refused while the vehicle has open or booked trips (unless `allowTempOnPermanent`), or is inactive / retired.
- **Service & maintenance.** An open record makes the vehicle `under_service` (types service, inspection) or
  `under_maintenance` (maintenance, repair, accident; wins when both are open) until completed / cancelled, then `active`
  again (an inactive vehicle stays inactive). `costTotal` = parts + labour when either is given, else the total sent.
  Completing a `service` sets the vehicle's last service date / odometer (service due = last + the category's interval
  days / km). Start date and completion date are today or earlier.
- **Alerts.** Documents (insurance, FC, PUC, permit, road tax) expired or due within `documentAlertDays`; driving licences
  of active drivers within `licenceAlertDays`; service due by date within `serviceAlertDays` or by km within
  `serviceAlertKm` (not while a record is open; inactive / retired vehicles have none). Alert JSON: `{kind, label,
  dueDate, daysLeft, severity: "expired" | "due"}` (+ `documentLabel` for documents; service: kind `service_date |
  service_km`, `dueKm`, `kmLeft`).
- **Overdue email** (Settings `notifyOverdueEmail`, OFF by default): every 5 minutes (`vehicles/scheduler.py`, started in
  `apps.py`, never under the test runner) each overdue trip not yet emailed gets ONE email (catalog type
  `vehicle_overdue`, module `vehicles` "Company Vehicle") to `notifyEmails`, via `email_service.send_email(automatic=True)`
  (the Gmail Control switches, history and limit apply; switched off there = tried again later). Extending a trip past now
  allows a new email.
- **History.** Every change writes a `vehicle_activity` line (who, when, what; `data.changes = {field: [old, new]}`) and an
  `audit_logs` row (module `vehicles`; exports as action `export`).

### JSON shapes

- **person** (an HRMS employee): `{id, name, employeeCode, department, phone, photoUrl}` (photoUrl = the employee's signed
  photo link or null; a deleted employee: id null, the stored name).
- **driver mini**: `{id, name, phone, employeeId, licenceNo, licenceExpiry, photoUrl}`.
- **category**: `{id, name, group: "two_wheeler" | "four_wheeler_other", groupLabel, icon (a lucide name: Bike,
  CarTaxiFront, Car, Truck, Bus ...), isActive, sort, serviceIntervalDays, serviceIntervalKm, vehicleCount?}`. Category
  mini `{id, name, group, icon}`. Seeded: Two-Wheeler, Auto, Car, Lorry, Other.
- **vehicle mini**: `{id, registrationNo, name, category (mini), status, branchId}`.
- **branch**: `{id, name, code, unit}` (unit = "HO", "U-1" ...).
- **vehicle**: `{id, registrationNo, name, make, model, category, photoUrl, year, fuelType, fuelTypeLabel, colour (paint),
  seatingCapacity, loadCapacity (text), chassisNo, engineNo, branch, notes, insuranceExpiry, fitnessExpiry,
  pollutionExpiry, permitExpiry, roadTaxExpiry, currentOdometer, lastServiceOn, lastServiceOdometer, serviceDue {byDate
  {dueOn, daysLeft} | null, byKm {dueAtKm, kmLeft} | null}, status (operational), statusLabel, statusReason,
  statusChangedAt, statusChangedBy, isReadOnly (retired), availability {status, statusLabel, colour}, permanent
  (brief | null), currentTrip (brief | null), nextTrip (brief | null), openService {id, type, typeLabel, reason,
  startDate, expectedCompletion} | null, alerts [], createdBy, createdAt, updatedBy, updatedAt}`.
  - permanent brief `{id, employee (person | null), driver (mini | null), since, reason}`;
  - trip brief `{id, employee, driver, startAt, expectedReturnAt, purpose, destination, status, overdueMinutes}`.
- **trip**: `{id, vehicleId, vehicle (mini), employee, driver, startAt, expectedReturnAt, actualReturnAt, end (actual or
  expected), status, statusLabel, colour (scheduled slate, active blue, overdue red, returned green, cancelled grey),
  overdueMinutes (minutes past the expected return when overdue, else 0), durationMinutes, purpose, destination,
  startOdometer, endOdometer, distanceKm, notes, returnRemarks, holderReleased, createdBy, createdAt, updatedBy, updatedAt,
  returnedBy, returnedAt, cancelledBy, cancelledAt, cancelReason}`.
- **permanent assignment**: `{id, vehicleId, vehicle? (mini), employee, driver, fromDate, toDate, isCurrent, reason,
  assignedBy, assignedAt, endedBy, endedAt, endReason}`.
- **service record**: `{id, vehicleId, vehicle (mini), type, typeLabel, reason, providerName, providerPhone, startDate,
  expectedCompletion, actualCompletion, odometer, costParts, costLabour, costTotal, invoiceUrl
  ("/api/vehicles/service/<id>/invoice" | null, fetch with the token), invoiceName, notes, status: open | completed |
  cancelled, statusLabel, isOverdue (open past its expected completion), createdBy, createdAt, updatedBy, updatedAt,
  completedBy, completedAt, cancelledBy, cancelledAt, cancelReason}`.
- **driver**: `{id, employee (person | null), isExternal, name, phone, licenceNo, licenceClass, licenceExpiry,
  licenceDaysLeft, licenceStatus: none | valid | expiring | expired, photoUrl, branch, isActive, notes, createdBy,
  createdAt, updatedBy, updatedAt}`.
- **activity**: `{id, vehicleId, registrationNo, event, title, detail, actor, data, refType, refId, createdAt}`. Events:
  vehicle_created, vehicle_updated, status_changed, permanent_assigned, permanent_ended, trip_booked, trip_updated,
  trip_returned, trip_cancelled, service_opened, service_updated, service_completed, service_cancelled, driver_created,
  driver_updated, category_created, category_updated, settings_updated, overdue_notified.
- **Photos.** `photoUrl` of a vehicle / driver is a signed link an `<img>` loads with no token:
  `<api origin>/api/vehicles/<id>/photo?v=<digest>&s=<signature>` (drivers: `/api/vehicles/drivers/<id>/photo?...`), like
  employee photos; a new photo is a new link (cached for a year), the old one 404s. Without v / s the endpoint needs an
  HR (or portal: its tab rules) token in the vehicle's unit. Uploads: `photo` (jpg / jpeg / png / webp, 10 MB, compressed to 800 px JPEG),
  `invoice` (pdf / jpg / jpeg / png / webp, 10 MB); stored in Postgres (HybridFileStorage), never MEDIA_URL.

### Endpoints (`/api/vehicles/...`)

| Method + path | Key | Body / query -> answer |
|---|---|---|
| GET `vehicles/lookups` | vehicles | `{categories [category], vehicles [vehicle mini], drivers [driver mini + isActive], branches [branch], availabilityStatuses [{key, label, colour}], vehicleStatuses, tripStatuses [{key, label, colour}], serviceTypes, serviceStatuses, categoryGroups, fuelTypes [{key, label}], documentKinds [{key, field, label}], reports [catalog], rules {maxTripHours, overdueGraceMinutes, requirePurpose, allowTempOnPermanent, oneActivePerEmployee, bookingDaysAhead}, unitScoped}` - every picker / filter of every tab, under the page key. |
| GET `vehicles/people?q=&ids=1,2&limit=20` | vehicles | Active employees of the login's unit: `[person + designation, branch]` (max 50). The employee picker without the Employees page. |
| GET `vehicles/dashboard?date=&categoryId=&branchId=&status=a,b&q=` | vehicles.dashboard | `{date, generatedAt, graceMinutes, counts {total, available, inUse (in use + overdue), permanent, temporaryToday, service, retired (retired + inactive), inactive, overdue}, vehicles [card], today [{vehicleId, registrationNo, name, category, status, trips [{id, startAt, end, expectedReturnAt, actualReturnAt, employee, driver, purpose, status, colour}]}], charts {byStatus [{status, label, colour, count}], tripsPerDay [{date, label (Mon), trips, hours}] (7 days ending date)}, alerts {documents [{vehicleId, registrationNo, vehicleName, ...alert}], licences [{driverId, driverName, licenceNo, ...alert}], serviceDue [{vehicleId, registrationNo, vehicleName, ...alert}]}}`. Card: `{id, registrationNo, name, make, model, vehicleColour, category (mini), branch, photoUrl, status (availability), statusLabel, colour, operationalStatus, permanent (brief), currentTrip (brief), nextTrip (brief), openService, alerts}`; cards come overdue, in use, available, permanent, service, inactive, retired, then by registration. Counts use the category / branch / q filters but not `status` (which filters the cards). `temporaryToday` = vehicles with a trip out or still to come on `date` (any non-cancelled trip on another date). `today` (the timeline) = trips touching the date (an overdue trip still out is on today's board; its `end` is now). |
| GET `vehicles?q=&categoryId=&branchId=&status=&operationalStatus=&includeRetired=&page=&pageSize=` | vehicles.fleet | `{items [vehicle], total, page, pageSize, counts {availability: n}}` (`status` = availability keys, `q` searches registration ignoring spaces, name, make, model). |
| POST `vehicles` (JSON or multipart with `photo`) | vehicles.fleet | `{registrationNo*, categoryId*, name, make, model, year, fuelType, colour, seatingCapacity, loadCapacity, chassisNo, engineNo, branchId, notes, insuranceExpiry, fitnessExpiry, pollutionExpiry, permitExpiry, roadTaxExpiry, currentOdometer, lastServiceOn, lastServiceOdometer}` -> 201 vehicle. Registration is shown upper-case with single spaces and must be unique ignoring spaces / punctuation. Name defaults to make + model. |
| GET `vehicles/<id>` | vehicles.fleet | vehicle + `permanentHistory [permanent]`, `trips [trip]` (latest 100), `service [record]`, `activity [activity]` (latest 100), `stats {trips, serviceRecords, serviceCostTotal}`. |
| PATCH `vehicles/<id>` (JSON or multipart) | vehicles.fleet | any create field, `photo` (file), `removePhoto: true` -> vehicle. |
| POST `vehicles/<id>/status` | vehicles.fleet | `{status, reason}` -> vehicle. |
| GET `vehicles/<id>/photo[?v=&s=]` | vehicles.fleet | the picture (signed link: no token). |
| GET `vehicles/<id>/permanent` | vehicles.assignments | `[permanent]` of the vehicle, newest first. |
| POST `vehicles/<id>/permanent` | vehicles.assignments | `{employeeId?, driverId? (one at least), fromDate (default today), reason}` -> 201 permanent (with vehicle). |
| POST `vehicles/<id>/permanent/end` | vehicles.assignments | `{toDate (default today), reason}` -> permanent. |
| GET `vehicles/permanent?current=1&vehicleId=&employeeId=&driverId=&page=` | vehicles.assignments | `{items [permanent with vehicle], total, page, pageSize}`. |
| GET `vehicles/availability?start=*&end=*&categoryId=&branchId=&employeeId=&excludeTripId=` | vehicles.assignments | The window is checked like a booking (400 when it is not allowed). `{start, end, vehicles [vehicle mini + photoUrl, branch, available, needsHolderRelease, reason (retired / inactive / under_service / under_maintenance / permanent / overlap) | null, reasonLabel, conflict (trip) | null, permanent (brief) | null], availableCount, employeeConflict (trip) | null (only with employeeId and oneActivePerEmployee)}` - free vehicles first; retired ones left out. |
| GET `vehicles/trips?status=a,b&vehicleId=&employeeId=&driverId=&categoryId=&branchId=&from=&to=&q=&order=asc&page=&pageSize=` | vehicles.assignments | `{items [trip], total, page, pageSize, counts {scheduled, active, overdue, returned, cancelled}}`. status also takes `open` (scheduled + active + overdue). from / to = trips touching those days. |
| POST `vehicles/trips` | vehicles.assignments | `{vehicleId*, employeeId*, driverId, startAt*, expectedReturnAt*, purpose, destination, startOdometer, notes, holderReleased}` -> 201 trip + `warnings []` (a driver's licence expiring before the return). |
| GET / PATCH `vehicles/trips/<id>` | vehicles.assignments | PATCH `{expectedReturnAt, startAt (only before it starts), purpose, destination, notes, driverId, startOdometer}` -> trip (overlaps and max hours re-checked). |
| POST `vehicles/trips/<id>/return` | vehicles.assignments | `{actualReturnAt (default now), endOdometer, remarks}` -> trip. |
| POST `vehicles/trips/<id>/cancel` | vehicles.assignments | `{reason*}` -> trip. |
| GET `vehicles/service?vehicleId=&status=a,b&type=a,b&categoryId=&branchId=&from=&to=&q=&page=&pageSize=` | vehicles.service | `{items [record], total, page, pageSize, counts {open, completed, cancelled}, totals {costParts, costLabour, costTotal} (not cancelled), upcomingDue [{vehicle (mini), serviceDue, alerts}]}`. |
| POST `vehicles/service` (JSON or multipart with `invoice`) | vehicles.service | `{vehicleId*, type (service / maintenance / repair / accident / inspection), reason*, providerName, providerPhone, startDate (default today), expectedCompletion, odometer, costParts, costLabour, costTotal, notes}` -> 201 record + `conflictingTrips [trip]` (open / booked trips up to the expected completion: a warning). |
| GET / PATCH `vehicles/service/<id>` (multipart for a new `invoice`) | vehicles.service | PATCH the create fields (type only while open), `removeInvoice: true` -> record. A cancelled record is read-only. |
| POST `vehicles/service/<id>/complete` | vehicles.service | `{completedOn (default today), costParts, costLabour, costTotal` or `costs {parts, labour, total}, odometer, notes}` -> record. |
| POST `vehicles/service/<id>/cancel` | vehicles.service | `{reason*}` -> record. |
| GET `vehicles/service/<id>/invoice[?download=1]` | vehicles.service | the file (HR token). |
| GET `vehicles/drivers?q=&active=true|false&branchId=&employeeId=` | vehicles.drivers | `{items [driver], total}`. |
| POST `vehicles/drivers` (JSON or multipart with `photo`) | vehicles.drivers | `{employeeId (link to an employee: name / phone default from it), name, phone, licenceNo, licenceClass, licenceExpiry, isActive, notes, branchId}` -> 201 driver. One driver per employee; a licence number once. |
| GET / PATCH `vehicles/drivers/<id>` | vehicles.drivers | PATCH the create fields, `photo`, `removePhoto` -> driver. |
| GET `vehicles/drivers/<id>/photo[?v=&s=]` | vehicles.drivers | the picture. |
| GET `vehicles/reports` | vehicles.reports | `[{kind, title, description, filters [param names]}]`. |
| GET `vehicles/reports/<kind>?...` | vehicles.reports | `{kind, title, description, columns [{key, label, type, total}], rows, totals {key: sum} | null, summary [{label, value, format}], notes [], filters [{label, value}], rowCount, generatedAt}`. Column types and values as the Report Center (`text, integer, currency, date, datetime ("YYYY-MM-DD HH:MM" IST), badge, hours`). |
| GET `vehicles/reports/<kind>/export?fmt=xlsx|pdf&...` | vehicles.reports | the file (Report Center writers: letterhead, filters line, totals row; 413 `too_many_rows` above 30,000 / 5,000 rows; 400 `invalid_format`). |
| GET / POST `vehicles/categories?active=1` | vehicles.settings | `[category + vehicleCount]`; POST `{name*, group, icon, sort, serviceIntervalDays, serviceIntervalKm}` -> 201. |
| GET / PATCH `vehicles/categories/<id>` | vehicles.settings | PATCH the fields + `isActive` (an inactive category cannot be picked for a new vehicle; its vehicles keep it). |
| GET / PUT `vehicles/settings` | vehicles.settings | `{maxTripHours (72), overdueGraceMinutes (30), requirePurpose (true), allowTempOnPermanent (false), oneActivePerEmployee (false), bookingDaysAhead (30), documentAlertDays (30), licenceAlertDays (30), serviceAlertDays (15), serviceAlertKm (500), notifyOverdueEmail (false), notifyEmails [], serviceIntervals [{categoryId, categoryName, isActive, days, km}], updatedBy, updatedAt}`; PUT any of them (partial; `serviceIntervals [{categoryId, days, km}]` writes the categories; `notifyEmails` a list or a comma string, max 20; turning the email on needs an address). |
| GET `vehicles/activity?vehicleId=&event=&refType=&refId=&page=&pageSize=` | vehicles | `{items [activity], total, page, pageSize}` (a unit login: its vehicles' lines only). |

**Reports** (kinds; all branch-scoped; filters `categoryId, branchId, vehicleId, employeeId`, `from` / `to` (default: the
1st of this month to today; daily usage today; service history and expenses the 1st of January; at most 366 days, daily
usage 93), `status` (availability keys), `assignmentType` (temporary | permanent | all), `maintenanceStatus` (open |
completed | cancelled), `serviceType`, `groupBy` (vehicle | category | month), `at` (a date-time)):
`availability` (each vehicle's availability at `at`, default now; rows also carry `statusKey`; summary counts),
`daily_usage` (per day and vehicle: trips, hours used inside the day, km of trips started that day, who; started trips
only), `employee_usage` (per employee: trips, hours inside the period, km, late returns, vehicles), `assignment_history`
(temporary trips incl. cancelled + permanent assignments touching the period, newest first), `service_history` (records
started in the period with costs; totals), `maintenance_expenses` (not-cancelled records by completion month (an open
one: its start month), grouped; totals).

**Tables.** `vehicle_categories` (name unique ignoring case, group, icon, is_active, sort, service_interval_days,
service_interval_km, created_at, updated_at); `vehicles` (registration_no, registration_key UNIQUE, name, make, model,
category_id PROTECT, photo (`vehicles/photos/%Y/%m/`), photo_name, year, fuel_type, colour, seating_capacity,
load_capacity, chassis_no, engine_no, branch_id SET NULL, notes, insurance_expiry, fitness_expiry, pollution_expiry,
permit_expiry, road_tax_expiry, current_odometer, last_service_on, last_service_odometer, status, status_reason,
status_changed_at / by, created_by / at, updated_by / at; index status); `vehicle_drivers` (employee_id SET NULL, name,
phone, licence_no, licence_class, licence_expiry, photo (`vehicles/drivers/%Y/%m/`), photo_name, branch_id, is_active,
notes, created / updated by / at); `vehicle_permanent_assignments` (vehicle_id, employee_id, driver_id, employee_name,
driver_name, from_date, to_date (NULL = current; unique per vehicle where NULL), reason, assigned_by / at, ended_by / at,
end_reason); `vehicle_trips` (vehicle_id, employee_id SET NULL + employee_name, driver_id, start_at, expected_return_at
(CHECK > start_at), actual_return_at, status, purpose, destination, start_odometer, end_odometer, notes, return_remarks,
holder_released, created / updated / returned / cancelled by + at, cancel_reason, overdue_notified_at; indexes (vehicle,
start_at), (employee, start_at), (status, expected_return_at); the exclusion constraint above);
`vehicle_service_records` (vehicle_id, service_type, reason, provider_name, provider_phone, start_date,
expected_completion, actual_completion, odometer, cost_parts / cost_labour / cost_total numeric(12,2), invoice
(`vehicles/invoices/%Y/%m/`), invoice_name, invoice_content_type, notes, status, created / updated / completed / cancelled
by + at, cancel_reason; index (vehicle, status)); `vehicle_activity` (vehicle_id NULL for category / driver / settings
lines, event, title, detail, actor, data JSON, ref_type, ref_id, created_at); `vehicle_settings` (pk 1). **Migration
0200** is additive: the tables, then `CREATE EXTENSION IF NOT EXISTS btree_gist` + the exclusion constraint inside a
guarded `DO` block (where the extension cannot be installed it only raises a NOTICE: the locked check alone guards it, the
migration never fails), then the settings row and the five categories.

## Company Vehicle — dedicated portal (vehicle_portal; migration 0201)

Owner brief 2026-11-28: a SEPARATE sign-in (`/vehicle-login`, portal `/vehicle-portal/<tab>`) for someone who manages the
company vehicles without an HR login and without any other HRMS module. Built exactly like the gate / reception logins
(gate_credentials.py, gate_monitor_views.py, gate_admin_views.py). The portal's pages use the SAME API as the HR pages:
every `/api/vehicles/...` call above, with the portal token, so data, rules, workflows and the overdue email are shared,
never copied. Code `api/vehicle_portal/` (`credentials.py`, `access.py`, `views.py`, `admin_views.py`, `urls.py`); the
decorators `auth.require_vehicle_portal` and `auth.require_hr_or_vehicle_portal`; models `api/models/vehicle_portal.py`;
tests `api/tests_vehicle_portal.py`.

**The token.** A 30-day JWT `{"role": "vehicle_portal", "accountId", "accountName", "vsid"}` (`vsid` = the `sid` of one
`vehicle_portal_sessions` row; never `jti`, never role `hr`, no `hrUserId`). It is accepted ONLY by:

- `/api/vehicles/...` (every view is `@require_hr_or_vehicle_portal`): an HR token there is exactly `@require_hr` as
  before (HrPermissionMiddleware + the `vehicles.*` keys + the HR user's branch: nothing changed for HR); a portal token
  goes through `require_vehicle_portal` and then the login's OWN permissions for the tab of the path;
- `/api/vehicle-portal/me` and `/logout` (`@require_vehicle_portal`).

Every other endpoint refuses it: `require_auth` takes only `hr` / `employee`, `require_hr` only `hr`, the gate / desk /
MD / Super Admin decorators their own (403 `{"error": "This token cannot be used here"}` from `auth._authenticate`, or 403
"HR access required"), and the HR permission middleware ignores any role but `hr`. tests_vehicle_portal proves it on a
representative set (employees, payroll, production payroll, HR requests, employee / leave requests, payroll settings,
attendance, Manage Gates, the gate monitor, Manage Reception and the desk console, auth/me, the employee apps' my/... and
employee/..., notifications, the MD portal, roles, hr-users, vehicle-portal-accounts, audit logs, login sessions, theme,
approval summary, dashboards) and by a sweep of EVERY GET path Django serves: the portal token never gets a 2xx where a
caller with no token does not.

**What a portal login may do on /api/vehicles** (`vehicle_portal/access.py`). The tab of a path is its HR key
(`permission_registry.resolve_module`, the same URL -> key map): `vehicles.dashboard` -> `dashboard`, `vehicles.fleet` ->
`fleet` (incl. `vehicles/<id>/photo`), `vehicles.assignments` -> `assignments`, `vehicles.service` -> `service` (incl.
the invoice), `vehicles.drivers` -> `drivers` (incl. the photo), `vehicles.reports` -> `reports` (incl. exports),
`vehicles.settings` -> `settings` (settings + categories). The module's own paths (key `vehicles`: `lookups`, `people`,
`activity`) need any tab that is not hidden. A path that maps to nothing of the module is refused (fail closed).
Levels: `hidden` -> 403 `{error, code: "permission_denied", tab, level}`; `view` -> GET / HEAD / OPTIONS (and a POST
listed in `permission_registry.READ_ONLY_POST_*`) only, anything else 403 `{code: "view_only", tab, level}`; `edit` ->
everything. A stored level that is not hidden / view / edit, or a missing tab, counts as hidden. Permissions and branch
are read from the database on every request: a change in Account Management applies on the next request without signing
out. **Branch:** `request.hr_branch_id` = the login's branch (null = every branch), so the module's own branch scope
applies exactly as for a branch HR login (another branch's records 404; a new vehicle / driver is filed under the login's
branch whatever it sends; categories and settings are company-wide: a change from a one-branch login is 403
`branch_scope`, even with Settings on edit). **Names:** every created_by / updated_by / returned_by ..., activity line,
report "generated by" and audit row of a portal request names `"<account name> (vehicle portal)"` (the account's current
name); its `audit_logs` row has `user_type "vehicle_portal"`, no `hr_user_id`, `branch_id` = the login's branch.

### The portal's own endpoints (`/api/vehicle-portal/...`; not in the permission tree: API_ALLOWLIST)

- **POST /api/vehicle-portal/login** — public, throttle scope `login`. `{username, password}` (letter case and spaces
  around the username do not matter). 200 `{token, expiresAt (ISO, UTC), account}`. `account` = `{id, name, username,
  branch ({id, name, code, unit} | null = every branch), permissions {dashboard, fleet, assignments, service, drivers,
  reports, settings: "hidden" | "view" | "edit"}}`. 400 `{code: "missing"}` (an empty field; not counted); 401
  `{error: "Wrong username or password.", code: "wrong"}`; 403 `{error: "This login is switched off. Ask HR to switch it
  on.", code: "switched_off"}` (the right password of a switched-off login; counted as a failed try); 429 `{error: "Too
  many wrong tries. Wait 15 minutes or ask HR to reset the password.", code: "locked", retryAfter: <seconds>}` + header
  `Retry-After`. Every try is a `vehicle_portal_login_attempts` row (written as a failure BEFORE the bcrypt check, marked
  a success after; an unknown username still costs one bcrypt check). The lock: the last 5 tries of a username within 15
  minutes all wrong; only tries after the login's `updated_at` count, and every Account Management change stamps it, so
  a password reset unlocks at once. A success opens a session (`expires_at` = now + 30 days), stamps `last_login_at` and
  prunes tries older than 30 days.
- **GET /api/vehicle-portal/me** — `{account, session {id, deviceLabel, createdAt, lastSeenAt}, expiresAt}` plus `token`
  (a fresh 30-day token for the SAME session; the session's `expires_at` moves with it) when fewer than 15 days are left.
  Call it on load, every few minutes and when the tab comes back into view.
- **POST /api/vehicle-portal/logout** — ends THIS session only (other browsers of the login stay signed in) -> 204.

Refusals of a portal token (from `auth.require_vehicle_portal`, on every portal call incl. `/api/vehicles/...`): 401
`{code: "account_revoked"}` (the login was switched off or deleted), 401 `{code: "session_ended"}` (logout, password
reset, username change, switch-off, "Sign out everywhere", or a token naming no open session of that login). On either,
the portal forgets its token and shows `/vehicle-login`. A 403 (`permission_denied`, `view_only`, `branch_scope`) is a
refusal of that one request, not a sign-out.

### Account Management -> Vehicle portal logins (`/api/vehicle-portal-accounts/...`)

Super Admin only (`auth.require_super_admin`, like `roles` / `hr-users`; tree node `account_management.vehicle_logins`
"Vehicle portal logins", locked "Super Admin only"; API_ALLOWLIST). Refusals `{error, code}`.

| Method + path | Body / query -> answer |
|---|---|
| GET `vehicle-portal-accounts?q=&status=active\|inactive&branchId=<id>\|all` | `[account]` by name (`q` searches name, username, phone, email, employee code / first name; `branchId=all` = the every-branch logins). |
| POST `vehicle-portal-accounts` | `{name*, username*, password*, phone, email, employeeId, branchId (null = every branch), isActive (true), permissions (partial; the rest default: every tab edit, settings view)}` -> 201 account. |
| GET `vehicle-portal-accounts/<id>` | account + `sessions [session]` (the signed-in browsers). |
| PATCH `vehicle-portal-accounts/<id>` | any POST key (`permissions` may name only some tabs: merged onto the current ones; `employeeId` / `branchId` null to clear; `password` optional) -> account. A new username, a new password or switching it off ends every session (`username_changed` / `password_changed` / `deactivated`). |
| DELETE `vehicle-portal-accounts/<id>` | never signed in: deleted -> `{deleted: true, deactivated: false}`. Signed in before: switched off instead (sessions end, history kept) -> `{deleted: false, deactivated: true, signedOut, account}`. |
| POST `vehicle-portal-accounts/<id>/password` | `{password*}` -> `{account, signedOut}`; every session ends; ends a lock. |
| POST `vehicle-portal-accounts/<id>/reveal-password` | `{password}` (`Cache-Control: no-store`; audit `view_password`, the value never logged) or **409 `not_stored`** when no readable copy is kept (none, or the server secret changed): fails closed, nothing shown, nothing logged. |
| POST `vehicle-portal-accounts/<id>/sign-out-everywhere` | `{signedOut}` (`hr_signed_out`). |
| GET `vehicle-portal-accounts/<id>/sessions?open=1` | `{items [session], openCount}` (newest first, at most 100; `open=1`: only the signed-in ones). |
| GET `vehicle-portal-accounts/<id>/login-history?page=&pageSize=` | `{items [{id, at, success, ipAddress}], total, page, pageSize}` (the tries of its current username, newest first; kept 30 days; pageSize default 50, max 200). |

- **account**: `{id, name, username, phone, email, employee ({id, name, employeeCode} | null), branch ({id, name, code,
  unit} | null), isActive, permissions {7 tabs}, permissionsSummary ("Full access" | "View only" | e.g. "6 edit, 1 view"),
  passwordViewable (a copy is kept), openSessions, lastSeenAt, lastLoginAt, createdBy, createdAt, updatedBy, updatedAt,
  canDelete (never signed in)}`. Never the password, its hash or the encrypted copy.
- **session**: `{id, deviceLabel, userAgent, ipAddress, createdAt, lastSeenAt, expiresAt, revokedAt, revokedReason
  (logout | password_changed | hr_signed_out | deactivated | username_changed | null), isOpen}`.
- **Rules.** `name` 1-120 characters; `username` 3-40 characters `[a-z0-9._-]`, stored lower case, unique among the
  portal logins (409 `username_taken`) and not an HR login's username, ignoring case (409 `username_hr`); `password` 8-128
  characters with at least one letter and one digit; `phone` digits, spaces, `+ - ( )`, at most 30; `email` a valid
  address; `employeeId` / `branchId` must exist (404 `employee_not_found` / `branch_not_found`); `permissions` an object
  over the 7 tabs with hidden / view / edit (400 `invalid`), at least one tab open (400 `no_access`: switch the login off
  instead). Other 400s `invalid` with the message.
- **Audit.** Module `user_management`, descriptions `"Vehicle portal login: created / changed / switched on / switched off
  / reset the password of / signed out every browser of / viewed the password of / deleted <username> (<name>) ..."`; the
  MD's activity page flags them (`vehicle-login-password-viewed`, `vehicle-login-changed`; a delete is
  `account-deleted`).

**Tables (migration 0201, additive: three new tables).** `vehicle_portal_accounts` (name, username UNIQUE (lower case),
password_hash (bcrypt), password_encrypted (Fernet, key from JWT_SECRET; NULL = cannot be shown), phone, email,
employee_id SET NULL, branch_id PROTECT (NULL = every branch; a branch can never be removed from under a login, which
would widen it), is_active, permissions JSON (default every tab edit, settings view), created_by / at, updated_by / at
(every change; ends a lock), last_login_at); `vehicle_portal_sessions` (account_id CASCADE, sid UNIQUE (the token's
`vsid`), device_label, user_agent, ip_address, created_at, expires_at, last_seen_at (touched at most once a minute),
revoked_at, revoked_reason; index (account, revoked_at)); `vehicle_portal_login_attempts` (username (lower case),
ip_address, success, created_at; index (username, created_at)).

## Endpoint Sharing (shared_endpoint_views.py, shared_endpoint_admin_views.py, shared_datasets.py)

Settings → Endpoint Sharing: the **super administrator** publishes chosen HR data to other applications as read-only addresses. The rules and the security model are in `backend.md` Section 4.16.

**Public call (no HR login, no auth decorator by design; `shared/` is exempt from the permission middleware and `/api/shared/` from the global CORS)**

- **GET `/api/shared/<slug>`** (and the browser preflight **OPTIONS**) — read-only JSON. Auth: `Authorization: Bearer <key>` or `X-API-Key: <key>` (never the query string); a key belongs to exactly one endpoint. Checks in order: endpoint exists and is enabled (404 `not_found`), `Origin` (403 `origin_not_allowed` / `origin_required`), key (401 `invalid_key`), per-key rate limit (429 `rate_limited` + `Retry-After`), parameters (400 `invalid_parameter`, with `parameter`). Query: the dataset's declared filters (an unknown or repeated name is a 400), `page`, `pageSize`. The key's **data category** (`staff` | `production`) is applied to the dataset before it is counted and paged, so only that category's rows are ever returned and `meta.total` counts only them (see the category table below). 200: `{ data: [ {selected fields only} ], meta: { endpoint, dataset, category, fields, page, pageSize, total, hasMore, generatedAt } }` (`meta.category` is `"staff"`, `"production"` or `null` for an older key) with `Cache-Control: no-store`. An allowed origin gets `Access-Control-Allow-Origin: <that origin>` on every response (never `*`, never credentials). Other methods: 405.

**Management (`require_company_super_admin`: an active super administrator not tied to a branch; everyone else 403, no token 401; audited, module `shared_endpoints`)**

- **GET `/api/shared-endpoints/catalog`** — the datasets with their fields (`key`, `label`, `type`, `sensitivity`, `description`), filters and `categoryScope` (`"employee"` = the key's category cuts the rows; `"neutral"` = holidays, the same for both), the plain-text list of what can never be shared, the sensitivity levels and the limits.
- **GET, POST `/api/shared-endpoints`** — list (`{ endpoints, limits }`, each with live keys, calls in the last 24 h, last call, `sensitiveFields`) and create (`slug`, `dataset`, `name`, `description`, `fields`, `lockedFilters`, `origins`, `allowNoOrigin`, `pageSizeDefault`, `pageSizeMax`, `rateLimitPerMinute`, `enabled`; 201). Selecting a personal or financial field needs `acknowledgeSensitive: true` (else 400 code `sensitive_confirmation_required`).
- **GET, PUT, DELETE `/api/shared-endpoints/<id>`** — one endpoint; `PUT` replaces its settings all-or-nothing (the slug and dataset can never change; `expectedVersion` stale guard, 400 code `stale_settings`; a save that changes nothing writes nothing); `DELETE` removes it with its keys and origins (the access log is kept).
- **GET, POST `/api/shared-endpoints/<id>/keys`** and **DELETE `/api/shared-endpoints/<id>/keys/<kid>`** — list keys (never a key or hash; each `{ id, label, prefix, category, permanent, createdBy, createdAt, expiresAt, revokedAt, lastUsedAt, lastUsedIp, status }`, `category` = `"staff"` / `"production"` / `null` for an older key, `permanent` = no expiry), create one (`{ label, category, permanent | expiresAt }`, 201: the plaintext key is returned **once**, at most 10 live keys; `category` is required and exactly `"staff"` or `"production"`; exactly one of `permanent: true` (a real boolean, stored as `expires_at` NULL) or `expiresAt` (a date = the end of that day in factory time, or an ISO date-time, naive = IST; in the future, at most 10 years); a category that contradicts the endpoint's locked `employmentType` is a 400), revoke (immediate; repeating it is a no-op).
- **POST `/api/shared-endpoints/<id>/preview`** — `{ limit ≤ 5, filters?, category? }`: the first rows exactly as the public call would shape them; no key, no log row. `category` (`"staff"` | `"production"`, anything else 400) shows what a key of that category sees (`meta.category` echoes it); without it the preview is unscoped.
- **GET `/api/shared-endpoints/<id>/activity`** and **GET `/api/shared-endpoints/activity`** — the access log (`page`, `pageSize` ≤ 200, `status` = `ok` | `error` | an HTTP code; the second form takes `endpointId`).
- **GET `/api/shared-endpoints/<id>/guide`** — the generated integration guide data for that endpoint (address, headers, parameters, response schema, error table, example code in six languages).

**Datasets** (a field is shared only if it is in the endpoint's saved list **and** in this catalog; sensitivity in brackets):

| Dataset | Fields | Filters |
|---|---|---|
| `employees` | employeeCode, firstName, lastName, fullName, status, employmentType, department, designation, branch, joinDate (basic); phone, email, gender, dateOfBirth, address (personal); salaryAmount, salaryPerShift, salaryType (financial) | status (`active` default, `inactive`, `all`), employmentType, departmentId, branchId, employeeCode, visibleToExternal |
| `departments`, `branches`, `designations` | id, name, branch / id, name, code / id, title, department, level (all basic) | none |
| `attendance-days` | employeeCode, employeeName, date, status, firstPunch, lastPunch, shiftsEarned, isLate, earlyLeave, isHalfShift, compensationKind (basic) | **dateFrom and dateTo required (at most 31 days)**, employeeCode, departmentId, branchId, employmentType |
| `attendance-punches` | employeeCode, date, time, source (basic; the source is a kind, never a device id) | **dateFrom and dateTo required (at most 7 days)**, employeeCode, departmentId |
| `leave-requests` | employeeCode, employeeName (basic); leaveType, startDate, endDate, days, status, reason (personal) | dateFrom, dateTo (at most 366 days), status, employeeCode |
| `holidays` | date, name, type (basic) | year |
| `payroll-summary` | employeeCode, employeeName, month, year, periodStart, periodEnd (basic); paidDays, grossPay, totalDeductions, netPay (financial) | **month (YYYY-MM) required**, employmentType |

**How a key's category applies** (strict, enforced by `shared_datasets.apply_category` on every call; every dataset must declare one of the two ways, a start-up error otherwise):

| Dataset | Staff key / Production key sees |
|---|---|
| `employees` | only employees whose `employment_type` is the key's category |
| `attendance-days`, `attendance-punches`, `leave-requests`, `payroll-summary` | only rows of employees of that category (`employee__employment_type`) |
| `departments`, `branches`, `designations` | only rows that have at least one employee of that category (any status) |
| `holidays` | everything: the company calendar is not employee data, identical for both keys |

A parameter such as `employmentType=production` sent with a staff key returns no rows (it is ANDed, never widens). A key made before categories existed (`category` null) sees both kinds, as it always did.

Never shareable: password hashes, tokens, OTPs, device secrets and API keys; Aadhaar, PAN and any government ID; bank names, account numbers and IFSC; PF / ESI / UAN numbers; photographs; biometric and device ids; HR user accounts, roles and sessions; any column not in the catalog. Money is rupees as a number with two decimals, dates `YYYY-MM-DD`, times `HH:MM:SS`, date-times ISO 8601 with the +05:30 offset.
## Themes (theme_views.py)

- **GET /api/theme-settings** — `@require_auth`. Returns the org's active theme name plus any custom CSS-variable color overrides; open to any signed-in user so the theme applies immediately on load.
- **PUT /api/theme-settings/update** — `@require_hr`. Updates the theme name (strict `[a-z0-9_-]` pattern) and/or up to 40 custom HSL-triple color-token overrides (both the CSS variable name and the HSL value are validated by strict regex before being accepted, since they're injected straight into inline styles); logs the change to the audit trail.

## Salary Records — Legacy (views.py)

- **GET, POST /api/salary-records** — GET returns salary history for one `employeeId` (optionally filtered by month/year), preferring `Payroll` rows and falling back to legacy `SalaryRecord` rows if none exist; POST creates a raw `SalaryRecord`. No decorator on the outer `salary_records` function; GET dispatches via `require_auth`, POST via `require_hr`.
- **POST /api/salary-records/calculate** — `@require_hr`. Batch-computes a simple per-day-rate `SalaryRecord` (26-day basis for monthly, 6-day for weekly) for every active employee based on raw `Attendance` present/total-day counts for the given month/year, upserting per employee.
- **PATCH /api/salary-records/\<pk\>** — `@require_hr`. Updates amount/status/notes on one legacy `SalaryRecord`.

## HR User Management — Roles & Users (hr_user_views.py)

- **GET, POST /api/roles** — `@require_super_admin`. GET lists all `Role`s with their permission JSON, `approvals` (`{kind: bool}`, or `null` = the old rule: approve = edit on the module) and `category` (`""` any account, `hr_manager`, `hr_assistant`); POST creates a new role (rejects duplicate names; 400 for an unknown request type in `approvals`, a non-boolean, an unknown category, and `code: "approval_locked"` when a role for HR Assistants switches on `missing_punch` or `attendance_correction`).
- **GET, PUT, DELETE /api/roles/\<pk\>** — `@require_super_admin`. GET/PUT/DELETE one role; PUT also takes `approvals` (send `null` to go back to the old rule) and `category` (400 when accounts of another category use the role); every change is logged with the old and new values; DELETE refuses on system roles.
- **GET, POST /api/hr-users** — `@require_super_admin`. GET lists HR portal accounts (branch-scoped, hidden accounts excluded unless the requester is the master admin AND passes `includeHidden=1`), each with `category`, `displayCategory`, `categoryLabel` and `permissionOverrides` (`{modules: {key: level}, approvals: {kind: bool}}`); POST creates a new HR account (bcrypt-hashed password) and takes `category` (default `admin`) and `permissionOverrides` (HR Manager / HR Assistant accounts only). 400 when the role is made for another category, when the overrides name an unknown module or request type or a level other than hidden/view/edit, and `code: "approval_locked"` when an HR Assistant would get a locked approval; an HR Manager / HR Assistant can't be the MD.
- **GET, PUT, DELETE /api/hr-users/\<pk\>** — `@require_super_admin`. GET/PUT one HR account (email, fullName, role, department, branch, isActive, category, permissionOverrides, and optionally a new password) with the same checks; the Super Admin and the MD stay `admin` (400). A category change keeps only the own changes that still fit (none for `admin`; never a locked approval for an assistant). Every change is logged (`user_management`) with old and new values (`category`, `roleId`, `branchId`, `isActive`, `permissionOverrides`, ...; a new password only as "changed"). DELETE refuses to remove a super admin account.
- **GET /api/hr-users/master** — `@require_master_admin`. Every HR account including hidden ones, for the Master admin page — a structurally separate endpoint from `/hr-users` so the stricter guard can't be bypassed by a query param.
- **PATCH /api/hr-users/\<pk\>/master-flags** — `@require_master_admin`. The sole writer of `is_hidden` and `master_features` (a small explicit allow-list, currently just the inert `"co"` key); cannot touch role/branch/password/isActive.

## HR account categories and approval rights (hr_access.py, hr_activity_views.py; migration 0146)

- **Rule.** An account may approve / reject a kind of request when (1) its role's `approvals[kind]` is true or, for a role with no approvals (`null`: every role made before 2026-11-10), it has Edit on the module that owns the kind (leave -> `leave`; permission, outpass, request -> `requests`; `casual_leave`; `missing_punch`; attendance_correction -> `attendance`; on_duty, on_duty_punch -> `geo_attendance`; resignation -> `recruitment.resignations`; advance -> `settlement`); then (2) the account's own `permissionOverrides.approvals[kind]` wins; then (3) nobody approves a kind whose module they cannot open; then (4) an HR Assistant never approves `missing_punch` or `attendance_correction`. The Super Admin approves everything; the MD always keeps the old rule. Module access is the role's levels with `permissionOverrides.modules` on top (a section change takes its sub-modules with it).
- **Refusals.** Every HR decision endpoint answers **403** `{error, code: "approval_not_permitted", kind}` with a plain reason (e.g. "HR Assistants can't approve missing-punch requests. An HR Manager or the Super Admin decides them.") when the account may not approve that kind, and the approval engine (`approval_workflow.decide`) refuses the same for any HR decision that reaches it. A decision on a request of another branch is **404** for a branch-scoped account. Guarded: `PATCH leave-requests/<id>/status` (decisions and revisions), `PUT permissions/<id>` (decisions and revisions) and `POST permissions` with a decided `status`, `PATCH casual-leaves/<id>`, `PATCH missing-punch-requests/<id>/status`, `PATCH attendance/override-requests/<id>`, `PATCH on-duty-sessions/<id>/status`, `PATCH on-duty-sessions/<id>/punches`, `PATCH on-duty-punch-verifications/<id>/status`, `PUT outpass-requests/<id>/hr-status`, `PUT employee-requests/<id>/action` (approved / rejected), `PATCH recruitment/resignations/<id>/action`, `PUT advances/<id>` (approve, reject, or back to pending). Each decision is logged (`approve` / `reject`, stamped with the account).
- **Approving with View only.** For an account with explicit approvals the permission middleware lets those decision calls through on a module the account may only view, when it may approve that kind (and answers `approval_not_permitted` when it may not); the view then refuses anything that is not a decision (403 `permission_denied`, "Your account can approve or reject these requests, but not change them.").
- **The `approval` block** gains `hrTurn` (HR's turn under the pipeline, whoever is looking) and `hrPermitted` (the account looking may approve this kind); `canAct.hr` / `canReject.hr` need both. For accounts on the old rule `hrPermitted` is always true, so their screens are unchanged. The "waiting for HR" list (`attendance/override-requests?waiting=hr`) and the dashboard's `pendingLeaves` / On-Duty counts follow it; **GET /api/hr-requests** kinds carry `canApprove`.
- **GET /api/hr-activity?category=hr_assistant|hr_manager&accountId=&module=&action=&dateFrom=&dateTo=&search=&page=&pageSize=** — `@require_hr`, then the Super Admin or an HR Manager only (403 otherwise; `category=hr_manager` is the Super Admin's only). The Activity Logs rows of the HR Assistants (by `audit_logs.hr_user_id`), newest first: `{category, total, page, pageSize, results: [{id, at, accountId, username, fullName, action, module, moduleLabel, recordId, description, oldValues, newValues, ipAddress}], summary: {today, last7Days, approvals}, accounts: [{id, username, fullName, roleName, branchName, isActive, lastLogin}], modules: [{key, label}], canSeeManagers}`. A manager limited to one branch sees that branch's assistants only, and only rows of modules the manager can open (plus sign-ins and `general`). Besides what the views log themselves, every successful POST / PUT / PATCH / DELETE by an HR Manager or HR Assistant that its view did not log gets one row (`module` = its sidebar module, description like "Changed in Payroll (PATCH /api/payroll/12)", `new_values: {request: <the JSON sent, without passwords, tokens, codes, bank / account details, photos and files>}`). Admin accounts, the Super Admin and the MD are not logged this way.

## The full permission tree and every approval kind (permission_tree.py; 2026-11-11, no migration)

Every page, tab, sub-tab and feature of the HR portal has its own permission key (325 keys, up from 55; the full list with
the address, the API paths and how each is enforced is **`permission-inventory.md`**, generated from the tree). Nothing
changed in the stored data: `Role.permissions` / `HRUser.permission_overrides.modules` stay `{key: "hidden"|"view"|"edit"}`,
and a key with no entry follows its dotted parent (`payroll.issues` follows `payroll`) or, for the four keys that were part of
another module before (`biometric_connectors` -> `attendance`, `settings.idcard` -> `id_cards`, `settings.pf_esi` ->
`settings.payroll`, `settings.production_shifts` -> `settings.attendance`), that module (`INHERITS`). Proven unchanged for
every role shape and the real roles: `tests_permission_tree.py` (API paths, approvals), `permission-tree.test.ts` (portal
addresses).

- **Which key guards a call**: `permission_registry.resolve_module(path)`: an `URL_PATTERNS` full match first (paths with an
  id in the middle: `employees/<id>/offer-letter|experience-letter...` -> `employees.letters`, `employees/<id>/status` ->
  `employees.status`, `payroll/<id>/details` -> `payroll.details`, `payroll/production/<id>/details`,
  `on-duty-sessions/<id>/punches` -> `geo_attendance.verifications`, `tracking/journeys/<id>/export`,
  `salary-slips/<id>/email|whatsapp` -> `salary_slip.send`, `attendance/device-control/employees/<id>/photo|links`,
  `mobile-app-logins/<id>/reset-password`, `recruitment/employee-documents/<id>[/upload]`, `gmail-control/templates/<type>`,
  `live-location/team/<id>/route` -> `geo_attendance`), else the longest `URL_MODULE_MAP` prefix (the tree's own prefixes
  merged in: e.g. `payroll/issues` -> `payroll.issues`, `attendance/report-log/sheet` ->
  `attendance.report_log.monthly`, `hr/hod-reminders/send` -> `requests.notify.send`, `idcard-settings` -> `settings.idcard`,
  `attendance/biometric-status` -> `biometric_connectors.device_status`, `attendance/device-control/fetch` ->
  `biometric_connectors.device_control.fetch` ...). View = GET (and `READ_ONLY_POST_PATHS`), Edit = every write, as before.
- **Checked inside the view** (`VIEW_CHECKED_KEYS`): **GET /api/hr-requests** (and the HoD board) leaves out a kind whose
  `requests.list.<kind>` is hidden (it follows `requests` until set); **reports** (`reporting/access.py`): a report of a
  category whose `reports.<category>` is hidden is answered as not found and the catalog drops the group (the groups since
  2026-11-19: `reports.hr|attendance|shift|payroll|employees|customise`; `reports.md` stays MD only); **PUT /api/payroll-settings**: `FIELD_GROUPS` now names the Settings SUB-TAB
  of each field (`settings.payroll.rates|bonus|ot_compensation`, `settings.attendance.staff`,
  `settings.late_detection.staff|production`, `settings.production_payroll.<cycle>|pay_bonus`); each follows its tab until
  set, so a role can be given one sub-tab of a tab; **hr/hod-reminders/settings** saves need `requests.notify` edit;
  **employees/production/assign** needs `employees.production_employees` edit.
- **Approval kinds** (`hr_access.APPROVAL_KINDS`, 27; `/auth/me` `approvals` and `Role.approvals` use these keys):
  `leave`, `permission`, `casual_leave`, `missing_punch`, `attendance_correction`, `on_duty`, `on_duty_punch`, `outpass`,
  one per employee-request type `request_leave | request_salary_enquiry | request_shift_correction | request_advance |
  request_permission | request_general` (they replace `request`), `resignation`, `interview_result`, `resume_decision`,
  `advance_general | advance_term` (they replace `advance`), `payroll_hold`, `payroll_add`, `payroll_finalize`,
  `payroll_mark_paid`, `payroll_release`, `payroll_mark_cleared`, `compensation_ot`, `bonus_status`. Holiday / Sunday work
  claims stay HOD-only (`INFO_KINDS`, no switch).
  - **Older keys**: `request` and `advance` are still accepted in `Role.approvals` / `permissionOverrides.approvals`
    (older clients); a new kind with no switch of its own follows the old one (`replaces`). Asking about `request` /
    `advance` (the middleware's `DECISION_ROUTES`, hr-requests `canApprove`) means "any of its types"; the views check the
    exact type: `hr_access.kind_for("request", obj)` by `request_type`, `kind_for("advance", obj)` by `advance_type`.
  - **Needs Edit** (`needs_edit`: interview / screening results, the payroll month decisions, Mark as Cleared, OT, bonus):
    an extra right on top of Edit on the module, never instead of it. Unset on a role with switches = Edit decides, so
    nothing changed for existing roles. Payroll Done / Mark as Paid / Release & pay keep the whole-company rule.
  - **New 403 `approval_not_permitted`** (the same shape as the other decisions): `POST payroll/<id>/hold`,
    `/add-to-payroll`, `/release-and-pay`, `POST payroll/month-finalize`, `/month-paid`, `PATCH payroll/<id>` changing
    `status` (Mark as Cleared), `POST compensation/ot/assign|reject|announce`, `PATCH bonus/<id>` changing `status`,
    `PATCH applicants/<id>/status` to selected / rejected, `PATCH recruitment/resume-screening/candidates/<id>` to selected
    / rejected; `PUT employee-requests/<id>/action` and `PUT advances/<id>` now by type.
  - **GET /api/payroll/month-status** `can` adds `markCleared` (edit, month open, `payroll_mark_cleared`); `finalize`,
    `markPaid`, `hold`, `addToPayroll`, `releaseAndPay` also need their switch.

## Audit Logs (hr_user_views.py)

- **GET /api/audit-logs** — `@require_super_admin`. Paginated, filterable (module/action/userName/date range) audit trail; branch-scoped for rows that carry a branch (older rows without one stay admin-only-visible).
- **GET /api/audit-logs/stats** — `@require_super_admin`. Today/this-week/total audit log counts, breakdowns by module and action, and the 5 most recent acting users, using the same branch scope as the log list.

## Login Sessions

- **GET /api/login-sessions** — `@require_hr`. Lists every currently non-revoked `LoginSession` (HR portal login sessions) across all HR accounts, with device label, IP, created/last-seen timestamps, and an `isCurrent` flag comparing each session's JWT `jti` against the caller's own.
- **POST /api/login-sessions/\<session_id\>/revoke** — `@require_super_admin` (stricter than most endpoints — only a super admin may force-revoke another account's session). Sets `revoked_at` on the session if it isn't already revoked (404 if not found or already revoked).

## Dashboard (views.py)

- **GET /api/dashboard/hr-summary** — `@require_hr`. Aggregates a large branch-scoped snapshot for the HR dashboard: employee counts (total/active/inactive), pending leaves, unread notifications, department count, monthly/weekly salary totals, open jobs, pending applicants, gender breakdown, today's geo-punch count, on-duty pending/active/completed-today counts, pending punch verifications, live-tracking-enabled count, and pending production payroll count.
- **GET /api/dashboard/employee-summary** — `@require_auth`. Per-employee mobile-home dashboard: working/present/half-shift/absent/late/leave days for the current month (sourced from the shared `attendance_final.compute_month_records` engine so it agrees with the Attendance tab and HRMS), leave balance total, pending leave+permission counts, last 6 salary records (Payroll-first, SalaryRecord fallback), and manager/approval-queue flags if the employee is also a Department Manager.
- **GET /api/dashboard/interview-summary** — `@require_hr`. Applicant funnel counts by status (attended/selected/rejected/pending=applied) across all applicants.
- **GET /api/dashboard/salary-trends** — `@require_hr`. Last 12 months of total salary paid, preferring `Payroll.final_salary` sums and falling back to legacy `SalaryRecord.amount` sums if no payroll rows exist.

## Gate Pass, Visitors & Tea Break (rebuilt 2026-11-18)

Three kinds of caller use these endpoints, and they never share a token:

- **HR portal** (`@require_hr`): keys under `outpass_visitors` (GET needs View, every other method Edit), branch-scoped (a branch-limited HR account only ever sees its own branch: another branch's gate, desk, visit or pass is "not found", and a `branchId` it sends is ignored).
- **Gate monitor** (`/gatemonitor`, `require_gate_device`): the gate's own session token. Not in the permission tree (`tests_permission_tree.API_ALLOWLIST`: `gate-monitor/.*`).
- **Reception desk** (`/reception-login`, `require_reception_device`): the desk's own session token, always limited to the desk's branch. The desk's paths sit under the `reception-devices` prefix, which the permission middleware only ever applies to HR tokens.

Architecture (sessions, lockout, encryption, the record union, exports): `backend.md` Section 4.19. The QR pages (`outpass/gate/*`, `visitor/gate/*`), the employee apps' `tea-break/qr-token` and `tea-break/my-status`, and `tea-break/summary` are unchanged.

**Shared conventions.**
- Dates are `YYYY-MM-DD` India days, inclusive (`from`, `to`); a start after the end is a 400. `q` takes up to 4 words and every word must match. `page` starts at 1, `pageSize` defaults to 25 and is capped at 100. A bad filter is `400 {"error": "<plain words>"}`.
- **Files** (`?fmt=xlsx|pdf` on every `.../export`): made by the Report Center's own writers and letterhead (`gate_exports.file_response`). `Content-Disposition: attachment; filename="<slug>_<YYYYmmdd_HHMM>.<ext>"`, `Cache-Control: no-store`, an audit row `export` on module `outpass_visitors`. Errors: 400 `{"error": "invalid_format", "message": "Choose Excel (xlsx) or PDF."}`; 413 `{"error": "too_many_rows", "message": "Too many rows for one file. Narrow the dates.", "limit"}` above 30,000 rows (Excel) or 5,000 (PDF); 500 `export_failed`. No file ever holds a password, a password hash, a login link token, a pass QR code or a full Aadhaar number.
- **Gate record row** (`gate_records.py`, shared by Manage Gates and the gate monitor): `{id ("scan-<pk>" | "teaout-<pk>" | "teain-<pk>"), at, type ("exit" | "return" | "tea_out" | "tea_in"), result ("allowed" | "denied"), reason (the denied scan's result code, else null), reasonLabel, message, gateId, gateName ("Removed gate" for a deleted gate), employee {id, employeeCode, name, department, photoUrl} | null, destination, passId, minutes (tea_in only)}`. Sources: every `OutpassGateScan` (exit -> `exit`, entry -> `return`; success -> allowed, anything else -> denied), and each `TeaBreakLog` twice (its out scan -> `tea_out`, its in scan -> `tea_in`, always allowed). A refused tea-break scan (`OutpassGateScan.scan_type = "tea"`, from migration 0164) is a **denied tea-break record** (type `tea_out`), counted under `denied` and never as an exit. Reason labels: Already scanned, Pass expired, Not approved, QR not recognised, Not gone out yet, Not allowed at this gate. `photoUrl` is a signed link.
- **Record filters** (gate records): `gateId` (one id or `"1,2"`), `from`, `to`, `type` (one of the four, or a comma list), `result` (`allowed`, `denied`, or one reason code), `q` (employee code or name, or the pass destination), `branchId` (the GATE's branch; an HR account not bound to a branch only), `page`, `pageSize`. Every list answers `{items, total, page, pageSize, counts: {exits, returns, teaOut, teaIn, denied, total}}`: `counts` are for the same gates, dates, search and branch across every type and result (the numbers on the chips); `total` is the filtered count.

### Device sessions (gates and reception desks)

- A gate token is a 30-day JWT `{"role": "gate_device", "deviceId", "gateName", "gsid"}`; a desk token is `{"role": "reception_device", "deviceId", "deskName", "rsid"}`. `gsid` / `rsid` is the `sid` of one row of `gate_sessions` / `reception_sessions`. The claim is deliberately not `jti` (the HR sign-in reads any `jti` as an HR `LoginSession`).
- Every device request checks the session: missing, revoked or another device's session -> **401** `{"error": "This gate's sign-in has ended. Sign in again." | "This desk's sign-in has ended. Sign in again.", "code": "session_ended"}`. A token without `gsid` / `rsid` (the 24-hour sign-ins issued before this release) is refused the same way, so every gate and desk screen signs in once after the update. A switched-off or deleted device -> **403** `{"error", "code": "gate_revoked" | "desk_revoked"}`.
- `GET .../me` hands out a fresh token for the same session when fewer than 15 days are left, so a screen in daily use is never signed out. Normal use never ends a session; only Sign out, an HR change (password, username, switch off), HR "Sign out everywhere" or deleting the device does.
- **Sign-in lock:** 5 wrong attempts for one username within 15 minutes -> **429** `{"error": "Too many wrong tries. Wait 15 minutes or ask HR to reset the password.", "code": "locked"}` until the window passes or HR saves any change to that gate / desk (a password reset included). A correct password for a switched-off device counts as a failed attempt. Every attempt is a row of `gate_login_attempts` / `reception_login_attempts` (the username trimmed and lower-cased; never the password).

### Gate monitor (gate_monitor_views.py)

- **POST /api/gate-monitor/login** — public, throttle scope `login`. `{username, password}` (the username decides the gate; letter case does not matter). 200 `{token, gate: {id, name, branchName, location, allowOutpass, allowTeaBreak}}`. 400 `{code: "missing"}` for an empty field (not counted as an attempt); 401 `{error: "Wrong username or password.", code: "wrong"}`; 403 `{error: "This gate is switched off. Ask HR to switch it on.", code: "switched_off"}`; 429 `code: "locked"`. A success opens a `GateSession` and stamps `last_login_at`.
- **GET /api/gate-monitor/me** — `{gate, session: {id, deviceLabel, createdAt, lastSeenAt}, expiresAt}` plus `token` when the current one has fewer than 15 days left. The monitor calls it on load, every 5 minutes, when its tab comes back into view and when the network returns.
- **POST /api/gate-monitor/logout** — ends this session only (other screens of the same gate stay signed in) -> 204.
- **POST /api/gate-monitor/scan** — `{qrToken}`; the same answers as `POST /api/gate-devices/scan` (`gate_scanner_views.resolve_gate_scan`). A recognised code of a kind the gate does not take (`allowOutpass` / `allowTeaBreak` off) -> **403** `{result: "not_allowed_here", kind: "outpass" | "tea_break", message: "This gate does not take gate passes." | "This gate does not take tea-break scans.", employee?, scanType? and the pass details}`, and a denied `OutpassGateScan` row is written (`scan_type` exit / entry for a pass, `"tea"` for a tea-break code).
- **GET /api/gate-monitor/summary** — today (IST) at this gate: `{exits, returns, teaOut, teaIn, denied, total, passesOutNow, teaOutNow, outNow, date}`.
- **GET /api/gate-monitor/records** — this gate's records (record filters above); `gateId` and `branchId` are ignored: a gate only ever sees its own rows.
- **GET /api/gate-monitor/records/export** — the same rows as a file titled "Gate records - \<gate\>" (no Gate column).
- **Older kiosk calls, kept:** `POST /api/gate-devices/login` (same keys `{token, gateId, gateName}`; now opens a session with a 30-day `gsid` token, records the attempt and answers 429 when locked; a wrong password and a switched-off gate both stay the old 401 "Invalid username or password"), `GET /api/gate-devices/login-info/<token>` (`{gateName, branchName, isActive}`; only a hint on the sign-in page), `POST /api/gate-devices/scan` and `GET /api/gate-devices/scan-log` (unchanged contracts).

### Manage Gates (gate_admin_views.py; key `outpass_visitors.outpass.gate_devices`)

The HR views moved here from `gate_scanner_views.py`. Every write is audited (`create`, `update` with old / new values and the password only as "changed", `delete`, `view_password`; module `outpass_visitors`) and stamps `updated_at` / `updated_by`.

- **GET /api/gate-devices** — `?q` (name, username, location, branch), `?status=active|inactive`, `?branchId` (unbound HR only). An array of gates: the old keys `{id, name, branchId, branchName, username, isActive, loginToken, createdBy, createdAt, lastLoginAt}` plus `location, notes, allowOutpass, allowTeaBreak, updatedAt, updatedBy, passwordViewable, activeSessions, lastActivityAt, counts: {today, exits, returns, teaOut, teaIn, denied, total}` (`today` = every record of today; the others all time). The counts of a whole list come from a fixed number of grouped queries.
- **POST /api/gate-devices** — `{name, username, password, branchId, location?, notes?, allowOutpass? (true), allowTeaBreak? (true)}` -> 201 gate. A branch-limited account always creates in its own branch. 400: missing field, username not 3-60 characters or with spaces, password not 6-128 characters, location over 200 / notes over 1,000 characters, a flag that is not true / false; 404 branch; 409 "That username is already taken" (any letter case).
- **GET /api/gate-devices/\<id\>** — the gate plus `sessions: [{id, deviceLabel, createdAt, lastSeenAt}]` (open sessions seen within the token lifetime).
- **PUT /api/gate-devices/\<id\>** — any of `name`, `branchId` (unbound HR; a branch-limited account may only name its own branch, else 403 "You can only keep gates in your own branch."), `username` (409 when taken), `location`, `notes`, `allowOutpass`, `allowTeaBreak`, `isActive`, `password`. Signs the gate out everywhere (revoke reason): switching it off (`deactivated`), a new password (`password_changed`), a new username other than a letter-case change (`username_changed`). Any saved change also ends a sign-in lock of that username.
- **DELETE /api/gate-devices/\<id\>** — 204. Hard delete: its sessions go with it, its records stay (shown under "Removed gate"; only an HR account not bound to a branch sees them).
- **POST /api/gate-devices/\<id\>/reveal-password** — key `outpass_visitors.outpass.gate_devices.view_password` ("See gate passwords"), which is **off unless a role is given it explicitly**: it does not follow its parent, the MD's section access does not include it, the Super Admin always has it. 200 `{password}` with `Cache-Control: no-store`, and an audit row `view_password` (the password is never logged); 409 `{error: "This gate's password was set before 18 Nov 2026, so it cannot be shown. Set a new password to see it.", code: "not_stored"}` when there is no readable copy (set before 18 Nov 2026, or `JWT_SECRET` changed since).
- **POST /api/gate-devices/\<id\>/sign-out** — ends every session of the gate (`hr_signed_out`) -> `{signedOut: n}`.
- **GET /api/gate-devices/summary** — `?from&to&branchId` -> `{gates, active, signedInNow (a session seen in the last 10 minutes), recordsToday, deniedToday, records, denied}` (`records` / `denied` for the dates; no dates = all time).
- **GET /api/gate-devices/records** — the record filters above, across the gates in scope.
- **GET /api/gate-devices/records/export** — the same records as a file: "Gate records" (with " - \<gate\>" when one gate is chosen), the filters line and the counts.
- **GET /api/gate-devices/export** — the gate list (`?q&status&branchId&fmt`): gate, branch, location, username, status, what it takes, its counts, signed-in screens, last activity, last sign-in, created and changed by / on, notes. Never a password or a login link.

### Gate Pass -> In/Out (outpass_inout_views.py; key `outpass_visitors.outpass.in_out`, all GET)

Before 2026-11-18 the tab read the Requests module's `/api/outpass-requests`; these are its own. Rows are passes that went out through a gate (`exited_at` set). A pass's QR codes are never sent.

- **Filters:** `from`, `to` (on the exit scan; neither = today), `gateId` (the exit OR the return gate), `employeeId`, `departmentId`, `status` (`back` | `out` | `overdue` | `not_returned` | `early_dismissal`; `out` = everyone still out today, overdue included), `q` (employee name or code, destination, reason), `branchId` (unbound HR; a bound account sees its branch's employees), `page`, `pageSize`.
- **GET /api/outpass/in-out** — `{items, total, page, pageSize}`. Row: `{id, employee: {id, employeeCode, name, department, designation, photoUrl}, passType, passTypeLabel, destination, reason, source, sourceLabel, approvedBy, approvedAt, expectedReturnAt, exitGateId, exitGateName, exitedAt, entryGateId, entryGateName, enteredAt, minutesOut (door to door; running while still out today), allowedMinutes, overMinutes, overdue, status, statusLabel}`. Status (the Report Center's `pass_state`): Back, Out, Overdue (still out past the expected return), Not returned (out on an earlier day, never scanned back), Left for the day (an early-dismissal pass).
- **GET /api/outpass/in-out/summary** — `{wentOut, cameBack, stillOut, overdue, notReturned, earlyDismissal, avgMinutesOut, longestMinutesOut, totalMinutesOut}` for the same filters (the same figures as the Report Center's "Gate In / Out Register").
- **GET /api/outpass/in-out/\<id\>** — the row plus `requestedAt`, `reviewComment`, `approvalTrail` (the requests list's approval block; null for an On-Duty pass) and `scans: [{id, at, type, result, reason, reasonLabel, gateName, message}]` (every scan of the pass, denied ones too). 404 when unknown, out of scope or not gone out yet.
- **GET /api/outpass/in-out/export** — the filtered rows as "Gate pass in / out", the headline figures on top.
- **GET /api/outpass/in-out/options** — `{gates: [{id, name, isActive, branchName}], departments: [{id, name, category, branchName}]}` for the filter selects (the account's branch only; a repeated name gets its branch / kind added). The employee filter uses `GET /api/employees?search=&status=active&lite=1` (needs the Employees permission).

### Visitors, HR side (outpass_visitor_views.py, visitor_admin_views.py; key `outpass_visitors.visitors`)

A visit's status is worked out, never stored: **checked_out** (a check-out was recorded), **inside** (checked in today, India time, and not checked out), **not_checked_out** ("Left without check-out": an earlier day with no check-out). Check-in and check-out exist from 18 Nov 2026; a QR self check-in has no check-out unless HR or a desk records one. A check-out can be recorded up to 24 hours after check-in, so a visitor still inside after midnight can still be checked out.

- **GET /api/visitor/records** — as before (`range` today / week / month, month by default; `page`, `pageSize`) plus `from`, `to`, `status` (`inside` | `checked_out` | `not_checked_out`), `branchId` (unbound HR), `hostEmployeeId`, `departmentId` (the host's), `source` (`qr` | `hr` | `reception`), `q` (visitor name or phone, company, host, purpose, vehicle, badge). Each item keeps every old key and adds `visitorId, branchId, source, sourceLabel, checkedInBy, checkedOutAt, checkedOutBy, checkoutSource, company, vehicleNumber, peopleCount, idProofType, badgeNumber, notes, status, statusLabel, minutesInside, visitCount`. `minutesInside` uses the same rounding as the summary and the files.
- **GET /api/visitor/summary** — keeps `{today, thisWeek, thisMonth}` and adds `insideNow`, `checkedOutToday`, `longStayNow` (inside over 2 hours), `repeatThisMonth`, `inRange: {visits, checkedOut, avgMinutes}` for the same filters. `?options=1` adds `options: {hosts, departments}` (the people visitors came to meet at this branch, and their departments).
- **POST /api/visitor/visits** — HR registers a visitor = checked in now (`source "hr"`, `checkedInBy` = the HR user). `{name, phone, aadhaarNumber?, company?, vehicleNumber?, peopleCount? (1-50), idProofType?, badgeNumber?, whomToMeet, meetingEmployeeId?, purpose, whyCame?, notes?, branchId}` (`branchId` only for an unbound account). The phone finds a returning visitor (that row is reused, a name or Aadhaar sent updates it), else a new visitor is created (then `name` is required). The host must be an employee of the visit's branch. The host is told by email and WhatsApp like the QR form (best effort, never fails the request). 201 + the visit. 400 with plain words (missing phone / purpose / whom, phone under 6 digits, an Aadhaar that is not 12 digits, too long a field, people outside 1-50, host not found or not of this branch, no branch); 409 `{code: "already_inside", visitId}` when the visitor is still inside at this branch.
- **GET /api/visitor/visits/\<id\>** — the visit plus `history` (that visitor's latest 20 visits this account may see, this one included).
- **POST /api/visitor/visits/\<id\>/check-out** — `{note?}` (at most 300 characters, added to the notes) -> 200 + the visit. Once only, and up to 24 hours after check-in (a visitor still inside after midnight can still be checked out). 404 unknown / other branch; 409 `{code: "already_checked_out", checkedOutAt}`; 409 when the check-in was more than 24 hours ago.
- **GET /api/visitor/people** — the visitors directory, most recent first: `?q` (name or phone), `?phone` (one visitor by number however it is typed: the register form's returning-visitor check), `?branchId` (unbound HR), `page`, `pageSize` -> items `{id, name, phoneMasked, lastVisitAt, visitCount, lastHost, insideNow, lastVisitId, lastCompany}` (visits counted at the account's branch).
- **GET /api/visitor/export** — the records filters as a file "Visitors": checked in, visitor, phone, Aadhaar (only `XXXX XXXX 1234`), company, people, vehicle, meeting, department, purpose, status, checked out, time inside, checked in by, branch; summary visits / checked out / inside now / average time inside.

### Reception desk, the desk's side (reception_views.py; desk token)

Everything is limited to the desk's own branch: a `branchId` is ignored, a visit of another branch is 404, and a returning visitor or host is only looked up there.

- **POST /api/reception-devices/login** — public, throttle scope `login`. `{username, password}` -> `{token, deviceId, deskName, desk: {id, name, branchName, location}}` (`token` / `deviceId` / `deskName` are the keys the console stored before). Same errors as the gate monitor's sign-in (`missing` 400, `wrong` 401, `switched_off` 403 "This desk is switched off. Ask HR to switch it on.", `locked` 429). One sign-in for every desk: the username decides the desk.
- **GET /api/reception-devices/login-info/\<token\>** — public: `{deskName, branchName, isActive}` of an old per-desk link (a hint on the sign-in page), 404 when unknown.
- **GET /api/reception-devices/me** — `{desk, session, expiresAt}` plus `token` when fewer than 15 days are left. **POST .../logout** — ends this session only -> 204.
- **GET /api/reception-devices/summary** — `{today, thisWeek, thisMonth, insideNow, checkedOutToday}` at the desk's branch.
- **GET /api/reception-devices/visits** — the branch's visits: `range` (today by default) or `from` / `to`, `status`, `q`, `page`, `pageSize` -> `{items (the visit JSON above), total, page, pageSize}`.
- **POST /api/reception-devices/visits** — a walk-in registered at the desk (the body of HR's register without `branchId`; the same checks and host message) -> 201; `source "reception"`, checked in by the desk, `checked_in_desk` = this desk.
- **GET /api/reception-devices/visits/export** — the list's filters as a file "Visitors - \<desk\>".
- **POST /api/reception-devices/visits/\<id\>/check-out** — `{note?}`; the HR check-out rules, own branch only; records `checked_out_desk` and `checkout_source "reception"`.
- **POST /api/reception-devices/host-lookup** — `{phone}` -> `{found, employee?}` (the employee the visitor is meeting); 400 for an empty phone.
- **GET /api/reception-devices/visitor-lookup** — `?phone` -> `{visitor: {id, name, visitCount, lastVisitAt, insideNow, lastVisitId} | null}`; someone who only visited other branches is `null`.

### Visitors -> Manage Reception (reception_admin_views.py; key `outpass_visitors.visitors.reception_devices`)

The twin of Manage Gates for the desk logins (the old Reception logins dialog read the same list). Audited and stamped the same way.

- **GET /api/reception-devices** — `?q`, `?deskStatus=active|inactive`, `?branchId` (unbound HR). Desks: the old keys `{id, name, branchId, branchName, username, isActive, loginToken, createdBy, createdAt, lastLoginAt}` plus `location, notes, updatedAt, updatedBy, passwordViewable, activeSessions, lastActivityAt, counts: {today, checkIns, checkOuts, total}`.
- **POST /api/reception-devices** — `{name, username, password, branchId, location?, notes?}` -> 201 (same rules and errors as a gate). **GET .../\<id\>** (+ `sessions`), **PUT .../\<id\>** (`name, branchId, username, location, notes, isActive, password`; the same sign-out rules), **DELETE .../\<id\>** (204; the visits it checked in or out keep the desk's name as text).
- **POST /api/reception-devices/\<id\>/reveal-password** — key `outpass_visitors.visitors.reception_devices.view_password` ("See desk passwords"), off unless given explicitly, like the gate key. `{password}` or 409 `not_stored`; audited `view_password`.
- **POST /api/reception-devices/\<id\>/sign-out** — `{signedOut}`.
- **GET /api/reception-devices/overview** — `?from&to&branchId` -> `{desks, active, signedInNow, checkInsToday, checkOutsToday, checkIns, checkOuts}`.
- **GET /api/reception-devices/records** — what the desks did (from 18 Nov 2026): `deskId` (one or `"1,2"`), `from`, `to`, `type` (`check_in` | `check_out`), `q`, `branchId`, `page`, `pageSize` -> `{items: [{id ("in-<visit>" | "out-<visit>"), at, type, typeLabel, desk: {id, name} | null, visit: {id, visitorName, company, peopleCount, host, hostDepartment, purpose, badgeNumber, status, statusLabel, visitedAt, checkedOutAt, minutesInside, branchName}}], total, page, pageSize, counts: {checkIns, checkOuts, total}}`.
- **GET /api/reception-devices/records/export** and **GET /api/reception-devices/export** — the records and the desk list as files (never a phone number, an Aadhaar number, a password or a login link).

### Tea Break (tea_break_views.py, tea_break_admin_views.py; key `outpass_visitors.tea_break.records`)

Numbers come from the Report Center's `gate_visitor_tea_common` (the page, the Report Center and the MD portal cannot disagree). The rule stays `GET/PUT /api/tea-break/rule` (key `.rule`).

- **Filters** (every endpoint below): `from`, `to` (on the break's start; without them the old `range` today / week / month, today by default), `departmentId` (one or a comma list), `employeeId`, `gateId` (the gate the break started OR ended at; one or a list), `status` (`on_break` | `on_time` | `overtime` | `not_returned`; the old `filter=overtime|not_returned` still works), `q` (employee code or name), `branchId` (unbound HR).
- **GET /api/tea-break/records** — now filtered and paged in SQL. Each item is the unchanged `{id, employee {id, employeeCode, name, department, photoUrl}, outGateName, outAt, inGateName, inAt, takenMinutes, remark}` plus `designation, branchName, overMinutes, flag ("long" | "left_open" | null), flagLabel, allowedMinutes, status, statusLabel, outGateId, inGateId`; the answer adds `allowedMinutes`. Not returned = not scanned back within an hour.
- **GET /api/tea-break/records/summary** — `{breaks, onBreakNow, onTime, overtime, notReturned, avgMinutes, longestMinutes, employees, overMinutesTotal, allowedMinutes, completed, totalMinutes, longOrOpen, from, to}`.
- **GET /api/tea-break/records/\<id\>** — the break plus `employeeMonth: {month, label, breaks, onTime, overtime, notReturned, avgMinutes, totalMinutes, overMinutesTotal}` (the month it started in) and `recent` (that employee's latest 10 breaks). 404 unknown / out of scope.
- **GET /api/tea-break/records/employees** — one row per employee: `{employee {..., designation, branchName}, breaks, completed, onTime, overtime, notReturned, onBreak, onBreakNow, totalMinutes, avgMinutes, longestMinutes, overMinutesTotal}`; `sort` = `name | code | breaks | total | avg | longest | overtime | notReturned | over`, a leading `-` for high to low (default `-breaks`).
- **GET /api/tea-break/records/export** — `?view=breaks|employees&fmt=` plus the filters (and `sort` for employees).
- **GET /api/tea-break/records/options** — `{departments, gates (a switched-off gate is labelled so), branches (unbound HR only), branchScoped, allowedMinutes, ruleUpdatedAt}`.

## Reports (api/reporting/)

The Report Center. All endpoints are `@api_view(["GET"])` + `@require_hr`, branch-scoped through `ReportContext.emp_q()`, and sit under `/api/reports/` (module `reports`).

- **GET /api/reports/catalog** — Every report the caller may run (id, title, description, category, icon, tags, family/variant, filters with resolved defaults, columns, export formats, `exportLimits` {screen, xlsx, pdf}, `autoRun`) plus the department/designation/branch option lists and the categories with counts. Since 2026-11-19 only the reports `reporting/layout.py` lists appear, in its order (HR Reports, Attendance, Shift, Salary = `payroll`, Employee Details = `employees`), then the saved Customise reports (`custom-<id>`, category `customise`, shown to whoever has `reports.customise` even with none saved) and, for the MD only, the `md` reports. Reports whose owning modules the role lacks are omitted. Every other registered report is retired: not listed, and `run` / `export` answer 404 `not_found`.
- **GET /api/reports/run/\<id\>?\<filters\>** — Runs one report: `{ id, title, category, generatedAt, generatedBy, filters[] (echo), columns[], rows[], totals, summary[], notes[], rowCount, truncated, limit }`. Filter parameters: `period=YYYY-MM`, `year`, `dateFrom`/`dateTo`, `departmentIds`/`designationIds`/`branchIds`/`employeeIds` (comma lists), `employmentType`, `employeeStatus`, plus report-specific select/boolean/number/text filters. Errors: 400 `invalid_filter` (with `field`), 403 `report_forbidden`, 404 `not_found`, 500 `report_failed`.
- **GET /api/reports/export/\<id\>?fmt=xlsx|pdf&\<filters\>** — The same data as a file (`Cache-Control: no-store`, audited). 413 `too_many_rows` when the result exceeds the format's limit (PDF 5,000, Excel 30,000).
- **GET /api/reports/options/employees?q=&ids=&departmentIds=** — Employee picker search (max 40 hits; `ids` resolves chips). Refused for roles that can open no report with an employee filter.
- **Customise (the report builder, `reporting/custom/views.py`, key `reports.customise`: GET = view, every write = edit)** — **GET /api/reports/custom/datasets** (the five data sources `employees`, `attendance_days`, `punches`, `requests`, `payroll` with their filters, field sections and default fields; a field the role cannot view is left out), **GET /api/reports/custom/preview?dataset=&fields=a,b&sort=key:asc&\<filters\>** (the run payload, 200 rows at most; 400 `field_forbidden` for a field the role cannot view), **GET / POST /api/reports/custom/saved**, **GET / PUT / PATCH / DELETE /api/reports/custom/saved/\<id\>** (delete: the creator or a super admin) and **POST /api/reports/custom/saved/\<id\>/duplicate** ("\<name\> (copy)"). A saved report runs and exports through the normal `run/custom-<id>` and `export/custom-<id>` endpoints, its saved filters being the catalog defaults; every change is audited.
- **Legacy (deprecated, unused)** — `/api/reports/attendance-log`, `attendance-summary`, `leave`, `leave-balance`, `payroll`, `pf-esi`, `employees`, `headcount`, `settlement`, `new-joinings` (`reports_views.py`) remain for one release only.

## MD Portal & AI Assistant (api/md_portal/)

Everything is for the one account with `HRUser.is_md`. Every `/api/md/*` view is GET-only, `@require_md` (re-reads the database each request) and runs inside `read_only_db()`: the database refuses writes there. Anyone else gets 401 (no token) or 403. Common query parameters: `period` (`today`, `last_7_days`, `last_30_days`, `this_month`, `last_month`, `last_90_days`, `last_12_months`, `this_year`, `this_financial_year`, `custom` with `from`/`to`), and the scope `branch` (unit id), `department` (name), `type` (`staff`/`production`). Every answer is an envelope: `{ ...data, generatedAt, period, scope, provenance[] (id, title, dataset, definition, formula, rows, filters, caveats), notes[], tookMs }`; a bad parameter is a 400 with a readable message.

- **GET /api/md/me, /api/md/org** — who the MD is and which pages they have (the same list the assistant may suggest); units, departments and their unit for the filter bar.
- **GET /api/md/dashboard/overview, trends, briefing** — the first screen: up to 8 headline cards (each module's own `headline()`), merged exceptions (`insights()` of every page), today's attendance by unit, a plain-words briefing; the three trend charts; the briefing alone. A module that fails shows as an error entry, never takes the page down.
- **GET /api/md/attendance/summary, trend, departments, weekday, heatmap, exceptions, overtime, leave, day** — attendance %, absenteeism, late, overtime, half days, missing punches with the previous period; trend by day/week; ranking by department/unit/type; weekday pattern; department-by-day heat map; chronic absentees, late-comers, long absences, absences after a day off; overtime; leave; one day's roster. Today is provisional and never part of a rate.
- **GET /api/md/employees/summary, composition, movement, attrition, insights, milestones, directory, employee/\<id\>** — headcount, joiners, leavers, attrition, tenure; composition by type/unit/department/designation/age/gender and planned vs actual staff; monthly movement; attrition by group, reasons, time served, early leavers; milestones; a searchable directory (no salary or contact details); one person's story.
- **GET /api/md/visitors/summary, trend, visitors, outpass, units, exceptions, activity, day** and **GET /api/md/tea-break/summary, trend, departments, shifts, offenders, heatmap, rule, attention** — gate, visitor, outpass and tea-break analytics. Check-out is recorded from 18 Nov 2026 for visits checked out by HR or a reception desk; QR self check-ins and older visits have none, so the MD analytics still show nobody as "inside" (the payload keys are unchanged; only the wording of the notes changed).
- **GET /api/md/payroll/summary, trend, bridge, departments, distribution, components, advances, exceptions, status, attention** — gross/net/cost per head from salary slips, the month-on-month cost bridge, cost by department/unit/type, take-home distribution (counts only), earnings and deductions by head, advances outstanding, exceptions, whether the month is generated and paid.
- **GET /api/md/recruitment/summary, positions, funnel, joiners, resignations, sources, trend, attention** and **GET /api/md/activity/summary, trend, heatmap, users, modules, sensitive, sign-ins, after-hours, feed, attention** — hiring pipeline, open positions, resignations; what people did in the system and what looks unusual.
- **Reports:** the MD reads the Report Center through the ordinary `/api/reports/*` endpoints (read-only; the `md_only` executive reports appear only for the MD).
- **POST /api/md/assistant/ask** — `{ question, conversationId?, inputMode: "text"|"voice", language?, pageContext? }` stores the question and starts the answer as a background job; returns the two message ids. **GET /api/md/assistant/messages/\<id\>** polls it (status `pending|running|done|error`, live `progress[]`, then `answer`, `spokenSummary`, `explanation` {what I did, data used, assumptions, confidence}, `suggestedPages[]`, `followUps[]`). **POST /api/md/assistant/messages/\<id\>/cancel** stops a running job. **GET /api/md/assistant/status** says whether it is set up (key present, enabled, today's usage, models). **GET, DELETE /api/md/assistant/conversations** and **GET, DELETE .../conversations/\<id\>** list, read and delete the MD's own history. **POST /api/md/assistant/transcribe** (audio upload) turns a spoken question into text with Gemini when the browser cannot.
- **GET, PUT /api/hr-users/md-assistant** and **POST /api/hr-users/md-assistant/test** — `@require_super_admin`. Read/change the assistant's settings (enabled, model, fallback models, thinking level, privacy mode, lookup rounds, requests per minute; the API key is never accepted or returned) and test the connection with one tiny request. **POST /api/hr-users** and **PUT /api/hr-users/\<pk\>** accept `isMd` (and `replaceMd` to move the identity from the current MD); the change is audited.

---

# Part 2 — Database Tables

## Core & Organization Structure

### Branch
**Table name:** `branches`

Represents one physical company unit/factory location (e.g. Head Office, Unit1). It is the top-level scoping entity for branch-isolated multi-tenancy — departments, employees, shifts, settings overrides, and chat channels all key off it — and also carries the geofence center used by the Geo Attendance feature.

**Key fields:**
- `code` — TextField, `unique=True`, nullable
- `is_head_office`, `is_active` — BooleanField
- `next_employee_seq` — IntegerField, auto-incrementing counter behind the per-branch employee "Unit Code" (HO-1, HO-2, …)
- `geofence_lat`, `geofence_lng` — DecimalField(9,6), nullable geofence center for location-based attendance
- `geofence_radius_m` — IntegerField, default 200
- `created_at` — DateTimeField (auto_now_add)

### Department
**Table name:** `departments`

A department within a branch (e.g. ADMIN, CUTTING, PRODUCTION). Deliberately unique per-branch rather than globally, since two branches legitimately run their own same-named department as separate staffing units.

**Key fields:**
- `branch` — ForeignKey → `Branch`, `on_delete=SET_NULL`, null/blank, related_name `departments`
- `name` — TextField (unique together with `branch` via `UniqueConstraint uniq_department_name_per_branch`)
- `created_at` — DateTimeField (auto_now_add)

### Designation
**Table name:** `designations`

A job title/role level within a department (e.g. Tailor, Supervisor, Manager), used for org-chart and promotion tracking.

**Key fields:**
- `department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, related_name `designations`
- `title` — TextField
- `level` — TextField, default `"staff"` (junior/mid/senior/manager/executive convention)
- `created_at` — DateTimeField (auto_now_add)

## User Management, RBAC & Auth

### Role
**Table name:** `roles`

An HR-portal role (e.g. HR Admin, HR Executive, Payroll Officer) that bundles a set of module-level permissions assigned to `HRUser` accounts.

**Key fields:**
- `name` — TextField, `unique=True`
- `permissions` — JSONField, default `dict`; `{module_key: "hidden"|"view"|"edit"}` per sidebar module
- `approvals` — JSONField, nullable (migration `0146`); `{approval kind: bool}`, separate from the levels. NULL = the role keeps the old rule (approve = edit on the module); every role made before 2026-11-10 is NULL
- `category` — CharField(20), default / db_default `""` (migration `0146`); `""` = for any account, `hr_manager` / `hr_assistant` = only for accounts of that category
- `is_system` — BooleanField, protects built-in roles
- Migration `0146` adds two starter roles (only when no role of that name exists yet): **HR Manager - default** and **HR Assistant - default** (their levels and approvals: user-guide.md, Account Management)
- `created_at`, `updated_at` — DateTimeField

### HRUser
**Table name:** `hr_users`

An HR-portal login account (as opposed to an `Employee`, who uses the mobile self-service app). Carries RBAC assignment, branch/department scoping, and per-account capability overrides.

**Key fields:**
- `username` — TextField, `unique=True`
- `password_hash` — TextField (bcrypt hash)
- `role` — ForeignKey → `Role`, `on_delete=SET_NULL`, null/blank, related_name `users`
- `department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, related_name `hr_users`
- `branch` — ForeignKey → `Branch`, `on_delete=SET_NULL`, null/blank, related_name `hr_users`
- `is_active`, `is_super_admin`, `is_hidden` — BooleanField (`is_hidden` only affects the Account Management list, never auth/permissions)
- `is_md` — BooleanField, default False; the one Managing Director account (partial unique index `uniq_single_md` on `is_md` where true, so at most one). Only a super admin sets it, never on a super admin or a branch-scoped account. Grants `/api/md/*` and nothing else (migration `0111`)
- `master_features` — JSONField, default `dict`; grant-only per-account capability flags (e.g. `{"co": true}`)
- `category` — CharField(20), default / db_default `"admin"` (migration `0146`); `admin` | `hr_manager` | `hr_assistant`. Every account made before is `admin` (the Super Admin and the MD stay `admin`). Set by a super admin only; access always reads it from here, never from the token
- `permission_overrides` — JSONField, nullable, default `dict` (migration `0146`); `{modules: {key: level}, approvals: {kind: bool}}`, the account's own changes on top of its role (HR Manager / HR Assistant accounts only; NULL / empty = follows the role)
- `last_login`, `created_at`, `updated_at` — DateTimeField

### LoginSession
**Table name:** `login_sessions`

One row per HR-portal login, making an otherwise-stateless JWT into a revocable, listable session (matched by the token's `jti` claim). Powers the Login Devices page and logout/revocation.

**Key fields:**
- `hr_user` — ForeignKey → `HRUser`, `on_delete=CASCADE`, related_name `login_sessions`
- `jti` — TextField, `unique=True`, indexed
- `device_label`, `user_agent`, `ip_address` — TextField
- `created_at`, `last_seen_at`, `revoked_at` — DateTimeField
- Index on `(hr_user, revoked_at)`

### HrLoginAttempt
**Table name:** `hr_login_attempts`

One row per HR-portal login attempt (success or failure), kept separate from `AuditLog` to keep brute-force lockout queries fast and simple.

**Key fields:**
- `username` — TextField, indexed
- `ip_address` — TextField, nullable
- `success` — BooleanField, default False
- `created_at` — DateTimeField
- Index on `(username, created_at)`

### AuditLog
**Table name:** `audit_logs`

A generic, cross-module audit trail entry (login/logout/create/update/delete/approve/reject/export/lock) recording who did what to which record, with before/after JSON snapshots.

**Key fields:**
- `branch` — ForeignKey → `Branch`, `on_delete=SET_NULL`, null/blank, related_name `audit_logs`
- `user_type` — TextField, default `"hr"` (hr/employee/erp)
- `action` — TextField, `choices=ACTION_CHOICES` (login, logout, create, update, delete, approve, reject, export, lock)
- `module`, `record_description` — TextField
- `record_id`, `user_id` — IntegerField, nullable bare references (no FK)
- `hr_user_id` — IntegerField, nullable, indexed (migration `0146`); the HR portal account that acted, stamped from the token's `hrUserId` from 2026-11-10 on (an HR token carries no `userId`, so `user_id` stays NULL on HR rows; older rows are NULL)
- `old_values`, `new_values` — JSONField, nullable
- `ip_address` — TextField
- `created_at` — DateTimeField, ordering `-created_at`

## Employees

### Employee
**Table name:** `employees`

The central record for a person employed by the company — staff or production floor worker — covering identity, org placement, salary basis, statutory IDs, bank details, mobile self-service login, and geo-tracking opt-in. Nearly every other domain table hangs off this one.

**Key fields:**
- `employee_code` — TextField, `unique=True`
- `unit_code` — TextField, `unique=True`, nullable; auto-generated from `Branch.code` + `Branch.next_employee_seq`
- `gender` — TextField, `choices=GENDER_CHOICES` (male/female/other)
- `employment_type` — TextField, `choices=EMPLOYMENT_TYPES` (production/staff), default staff
- `department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, related_name `employees`
- `designation` — ForeignKey → `Designation`, `on_delete=SET_NULL`, null/blank, related_name `employees`
- `branch` — ForeignKey → `Branch`, `on_delete=SET_NULL`, null/blank, related_name `employees`
- `reporting_manager` — ForeignKey → `"self"`, `on_delete=SET_NULL`, null/blank, related_name `subordinates`
- `salary_type`, `salary_amount`, `salary_per_shift` — TextField / DecimalField, basis for payroll computation
- `production_pay_cycle` — TextField, `choices=CYCLE_CHOICES` (weekly/biweekly/monthly), nullable, indexed; the production pay cycle the employee is paid on (null = not assigned yet, so no cycle's payroll includes them); set on Employees → Production Employees
- `salary_basic`, `salary_da`, `salary_retaining_allowance` (first portion) and `salary_other_allowance`, `salary_petrol_allowance`, `salary_hra`, `salary_special_allowance`, `salary_ca` (second portion) — nullable DecimalField(10,2), the mandatory **50% + 50% split** of `salary_amount` (`salary_split.py`, migration `0106_salary_split`). All null = no split recorded (no salary amount, or created before the split existed). Descriptive only: payroll, attendance and salary slips never read them. Weekly and monthly salaries are split alike (`salary_type` only says how often the amount is paid). **Names:** these were first called `salary_retention_allowance` / `salary_rha` (typos: Retention -> Retaining, RHA -> HRA); migration `0110_salary_split_component_names` renames the model attributes only, so the two DATABASE COLUMNS are still `salary_retention_allowance` and `salary_rha` (`db_column`), nothing was moved or rewritten, and the previous release keeps working during a rollout. The API/JSON keys are `retainingAllowance` and `hra`; a submitted split or a bulk sheet that still uses the old names (`retentionAllowance`, `rha`, headers `Retention Allowance`, `RHA`) is understood (`salary_split.LEGACY_JSON_KEYS` / `LEGACY_LABELS`), only the new names are ever produced. A physical column rename can follow in a later release. This `hra` is unrelated to payroll's own HRA (`Payroll.hra`, `hra_percent`).
- `initial_salary` — DecimalField, baseline for increment tracking
- `status` — TextField, default `"active"`
- `password_hash` — TextField, nullable; bcrypt hash for mobile self-service login
- `last_mobile_login_at` — DateTimeField, nullable
- `location_tracking_enabled` — BooleanField, default False (Geo Attendance opt-in)
- `co_emp_enabled`: BooleanField, default False. Two meanings on one switch: visible to the CoPortal, and **PF / ESI apply to this employee** (and to nobody else)
- `tds_enabled`: BooleanField, default False (`db_default` False); `tds_percent`: DecimalField(5,2), nullable (migration 0126). The employee has TDS (that percentage of the period's earned pay) and no PF / ESI; mutually exclusive with `co_emp_enabled`; stays visible in the CoPortal
- `bank_name`, `bank_account`, `bank_ifsc`, `pf_number`, `esi_number`, `uan_number` — TextField
- `created_at`, `updated_at` — DateTimeField

## Shift Management

### ShiftTemplate
**Table name:** `shift_templates`

A reusable shift definition (timing, gender restriction, grace periods, staff 4-punch half/lunch structure) that employees are assigned to via `EmployeeShiftAssignment`. Branch- and department-scoped.

**Key fields:**
- `branch` — ForeignKey → `Branch`, `on_delete=SET_NULL`, null/blank, related_name `shift_templates`
- `department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, related_name `shifts`
- `shift_type` — TextField, `choices=SHIFT_TYPES` (production/staff)
- `gender_rule` — TextField, `choices=GENDER_RULES` (all/male-only/female-only)
- `start_time`, `end_time`, `first_half_end` — TimeField
- `grace_period_minutes`, `lunch_duration_minutes`, `lunch_grace_minutes` — IntegerField
- `is_default`, `is_active` — BooleanField
- `created_at` — DateTimeField

### EmployeeShiftAssignment
**Table name:** `employee_shift_assignments`

Assigns one employee to one shift template for a date range, with optional per-employee timing overrides and a Saturday-off flag.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `shift_assignments`
- `shift` — ForeignKey → `ShiftTemplate`, `on_delete=CASCADE`, related_name `assignments`
- `effective_from`, `effective_to` — DateField
- `custom_start_time`, `custom_end_time` — TimeField, nullable per-employee overrides
- `saturday_off` — BooleanField, default False
- `created_at` — DateTimeField

## Department Managers & Approval Delegation

### DepartmentManager
**Table name:** `department_managers`

Marks an employee as a department-level approver (created via User Management), with individually toggleable approval capabilities across leave, permission, resignation, attendance, casual leave, and on-duty/missing-punch workflows.

**Key fields:**
- `employee` — OneToOneField → `Employee`, `on_delete=CASCADE`, related_name `manager_profile`
- `can_approve_leaves`, `can_approve_permissions`, `can_approve_resignations`, `can_approve_attendance`, `can_approve_casual_leave`, `can_approve_on_duty`, `can_approve_missing_punch` — BooleanField, default True
- `is_active` — BooleanField, default True
- `created_at` — DateTimeField

### ManagerDepartmentAssignment
**Table name:** `manager_department_assignments`

Links a `DepartmentManager` to one department they approve for (many-to-many via explicit through table).

**Key fields:**
- `manager` — ForeignKey → `DepartmentManager`, `on_delete=CASCADE`, related_name `department_assignments`
- `department` — ForeignKey → `Department`, `on_delete=CASCADE`, related_name `manager_assignments`
- `created_at` — DateTimeField
- `unique_together`: (`manager`, `department`)

### ManagerEmployeeAssignment
**Table name:** `manager_employee_assignments`

Links a `DepartmentManager` directly to an individual employee they approve for, independent of department membership.

**Key fields:**
- `manager` — ForeignKey → `DepartmentManager`, `on_delete=CASCADE`, related_name `employee_assignments`
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `direct_manager_assignments`
- `created_at` — DateTimeField
- `unique_together`: (`manager`, `employee`)

### ManagerEmployeeExclusion
**Table name:** `manager_employee_exclusions`

HR took one employee **out of** a department an HOD covers, without un-assigning the department. The employee stays in the department but no longer reports to this HOD (`hod_scope.py`: department coverage skips the pair, so the employee falls to the next active holder of the department or to nobody, i.e. HR). An individual `ManagerEmployeeAssignment` still beats it. New joiners to the department are not affected.

**Key fields:**
- `manager` — ForeignKey → `DepartmentManager`, `on_delete=CASCADE`, related_name `employee_exclusions`
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `hod_exclusions`
- `created_at` — DateTimeField
- `unique_together`: (`manager`, `employee`)

### ApprovalWorkflowConfig
**Table name:** `approval_workflow_configs`

HR's override of one approval workflow's pipeline and ON/OFF switch (User Management → Approval Workflow Control). A workflow with no row runs its built-in pipeline; a row is deleted again when it equals the built-in pipeline and the workflow is ON.

**Key fields:**
- `key` — CharField(40), unique (`leave`, `permission`, `casual_leave`, `missing_punch`, `on_duty`, `on_duty_punch`, `attendance_correction`, `outpass`, `request`, `resignation`, `advance`)
- `enabled` — BooleanField, default true, `db_default=True` (OFF = new requests are refused with 403 `workflow_disabled`)
- `steps` — JSONField, nullable (`[{roles: ["hod"|"hr", ...], mandatory: bool}]`; NULL = the built-in pipeline)
- `updated_by` — TextField; `updated_at` — DateTimeField

## Leave & Holiday

### LeaveType
**Table name:** `leave_types`

A category of leave (CL, SL, EL, ML, PL) with its annual entitlement, carry-forward, paid/unpaid, and gender-applicability rules.

**Key fields:**
- `code` — TextField, `unique=True`
- `max_days_per_year`, `max_carry_forward_days` — IntegerField
- `carry_forward`, `is_paid`, `is_active` — BooleanField
- `applicable_gender` — TextField, default `"all"`
- `created_at` — DateTimeField

### LeaveBalance
**Table name:** `leave_balances`

An employee's allocated/used/remaining leave balance for one leave type in one calendar year.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `leave_balances`
- `leave_type` — ForeignKey → `LeaveType`, `on_delete=CASCADE`, related_name `balances`
- `year` — IntegerField
- `allocated`, `used`, `remaining`, `carried_forward` — DecimalField(5,1)
- `unique_together`: (`employee`, `leave_type`, `year`)

### Holiday
**Table name:** `holidays`

A company/national/regional holiday date, optionally scoped to a branch and/or department, with a recurrence flag.

**Key fields:**
- `holiday_type` — TextField, `choices=HOLIDAY_TYPES` (national/regional/company)
- `branch` — ForeignKey → `Branch`, `on_delete=SET_NULL`, null/blank, related_name `holidays`
- `department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, related_name `holidays`
- `date` — DateField
- `is_recurring` — BooleanField
- `created_at` — DateTimeField

### LeaveRequest
**Table name:** `leave_requests`

An employee's leave application spanning a date range, approved by HR and/or the Department Head as the leave pipeline in Approval Workflow Control says.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `leave_requests`
- `leave_type_ref` — ForeignKey → `LeaveType`, `on_delete=SET_NULL`, null/blank, related_name `requests`
- `start_date`, `end_date` — TextField (stored as text, not DateField)
- `total_days` — DecimalField(4,1)
- `status` — TextField, default `"pending"` (pending/approved/rejected convention)
- `approver_role` — TextField, nullable (`"hr"` | `"dept_head"`)
- `approval_trail` — JSONField, nullable. The approvals recorded under the approval pipeline (`[{role, decision, by, at, comment, skipped?}]`); `[]` for a request made under the pipeline, NULL for a row from before it (its progress is then derived from the older per-role stamps). See Approval Workflow Control.
- `created_at` — DateTimeField

### CasualLeaveRequest
**Table name:** `casual_leave_requests`

A staff-only Casual Leave request for a single day, entirely independent of `LeaveRequest`/permissions — limited to one per calendar month and only after 6 months of service (enforced in views). Approval marks that date's attendance Present; rejection marks it Leave.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `casual_leaves`
- `date` — DateField
- `status` — TextField, `choices=STATUS_CHOICES` (pending/approved/rejected)
- `reviewer_role` — TextField, nullable (hr | dept_head)
- `reviewed_by`, `reviewed_at` — TextField / DateTimeField
- `approval_trail` — JSONField, nullable. The approvals recorded under the approval pipeline (`[{role, decision, by, at, comment, skipped?}]`); `[]` for a request made under the pipeline, NULL for a row from before it (its progress is then derived from the older per-role stamps). See Approval Workflow Control. A Casual Leave HR gave for an absent day (Carry Forward) has one entry with `via: "carry_forward"`.
- `created_at` — DateTimeField

### CasualLeaveAdjustment
**Table name:** `casual_leave_adjustments` (migrations `0141_casual_leave_adjustments`, `0142_cl_adjustment_assign`)

The log of the Casual Leave page's Carry Forward tab: one row each time HR turned some of an employee's absent / on-leave / half days into approved Casual Leave (full or half days). A record only (the approved CL lowers the fixed 12-day balance). Never edited or deleted.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `casual_leave_adjustments`
- `year` — PositiveSmallIntegerField (index with `employee`)
- `kind` — TextField, default `balance`: every row written is `assign`; `balance` rows come from the first build's dropped "Add days" and are ignored everywhere
- `dates` — JSONField, nullable: the dates given as Casual Leave, `[{date, portion}]` (older rows: bare date strings = full days)
- `days` — Decimal(5,1): minus the days given (a half = 0.5)
- `reason` — TextField; `balance_before`, `balance_after` — Decimal(6,1): what was left to use before / after
- `created_by` — TextField (HR display name); `created_at` — DateTimeField

## Employee Self-Service & Approval Requests

### EmployeeRequest
**Table name:** `employee_requests`

A generic support ticket raised by an employee from the mobile app (leave, salary enquiry, shift correction, advance, permission, or general query), tracked through an HR review pipeline.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `requests`
- `request_type` — TextField, `choices=REQUEST_TYPES` (leave/salary_enquiry/shift_correction/advance/permission/general)
- `status` — TextField, `choices=STATUS_CHOICES` (pending/in_review/approved/rejected/more_info), default pending
- `handled_by`, `handled_at` — TextField / DateTimeField
- `created_at`, `updated_at` — DateTimeField

### EmployeePermission
**Table name:** `employee_permissions`

A request for short-notice permission time on a given date (e.g. arriving late/leaving early with prior notice), which feeds into the payroll late-detection "free allowance" pool.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `permissions`
- `date` — DateField
- `permission_time` — TimeField, nullable
- `status` — TextField, `choices=STATUS_CHOICES` (pending/approved/rejected)
- `approver_role` — TextField, nullable (hr | dept_head)
- `approval_trail` — JSONField, nullable. The approvals recorded under the approval pipeline (`[{role, decision, by, at, comment, skipped?}]`); `[]` for a request made under the pipeline, NULL for a row from before it (its progress is then derived from the older per-role stamps). See Approval Workflow Control.
- `created_at`, `updated_at` — DateTimeField

### ResignationRequest
**Table name:** `resignation_requests`

An employee's resignation with an exit survey. Built-in it flows through `pending → dept_approved → approved` (or rejection at either stage); the statuses mean "awaiting the Department Head" / "awaiting HR" whatever order Approval Workflow Control gives the pipeline.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `resignation_requests`
- `dept_head` — ForeignKey → `Employee`, `on_delete=SET_NULL`, null/blank, related_name `resignation_reviews`
- `last_working_date` — DateField, nullable
- `survey_q1_answer`, `survey_q2_answer`, `survey_q3_answer` — TextField
- `status`, `dept_head_status` — TextField (pending/dept_approved/approved/rejected convention)
- `dept_head_approved_at`, `approved_at` — DateTimeField
- `approval_trail` — JSONField, nullable. The approvals recorded under the approval pipeline (`[{role, decision, by, at, comment, skipped?}]`); `[]` for a request made under the pipeline, NULL for a row from before it (its progress is then derived from the older per-role stamps). See Approval Workflow Control.
- `created_at` — DateTimeField

### AttendanceOverrideRequest
**Table name:** `attendance_override_requests`

HR's proposed manual edit to an `AttendanceDayRecord`, held for Department Head approval before being applied, preventing unaccountable silent edits.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `attendance_override_requests`
- `date` — DateField
- `previous_values`, `requested_values` — JSONField, default `dict` (before/after snapshots)
- `status` — TextField, `choices=STATUS_CHOICES` (pending/approved/rejected)
- `requested_by`, `reviewed_by`, `reviewed_at` — TextField / DateTimeField
- `approval_trail` — JSONField, nullable. The approvals recorded under the approval pipeline (`[{role, decision, by, at, comment, skipped?}]`); `[]` for a request made under the pipeline, NULL for a row from before it (its progress is then derived from the older per-role stamps). See Approval Workflow Control.
- `created_at` — DateTimeField

### MissingPunchRequest
**Table name:** `missing_punch_requests`

An employee's self-service "I forgot to punch" request for a specific punch slot on a date, approved by the Department Head then HR (built-in; the order is configurable); on final approval it is written as an ordinary `AttendanceLog` row rather than directly editing the day's record.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `missing_punch_requests`
- `date` — DateField
- `punch_time` — TimeField
- `punch_type` — TextField, `choices=AttendanceLog.PUNCH_CHOICES` (IN/OUT)
- `punch_slot` — TextField, `choices=PUNCH_SLOT_CHOICES` (morning_in/lunch_out/lunch_in/evening_out), nullable
- `status` — TextField, `choices=STATUS_CHOICES` (pending_hod/pending_hr/approved/rejected)
- `hod_reviewed_by`, `hr_reviewed_by` — TextField
- `approval_trail` — JSONField, nullable. The approvals recorded under the approval pipeline (`[{role, decision, by, at, comment, skipped?}]`); `[]` for a request made under the pipeline, NULL for a row from before it (its progress is then derived from the older per-role stamps). See Approval Workflow Control.
- `created_at` — DateTimeField

## Attendance & Biometric — Punch Capture

### Attendance
**Table name:** `attendance`

A simple legacy present/absent record per employee per day with hours worked; superseded in practice by `AttendanceDayRecord` but retained.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `attendance_records`
- `date` — TextField
- `present` — BooleanField, default True
- `hours_worked` — DecimalField(4,2), nullable
- `unique_together`: (`employee`, `date`)

### AttendanceLog
**Table name:** `attendance_logs`

The raw, individual punch-in/punch-out events for an employee — the ground truth that the shift engine, payroll, and every override/approval workflow ultimately write into or read from.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `attendance_logs`
- `date` — DateField
- `punch_time` — TimeField
- `punch_type` — TextField, `choices=PUNCH_CHOICES` (IN/OUT)
- `source` — TextField, default `"manual"` (also carries values like `on_duty:approved`, `missing_punch:approved`)
- `unique_together`: (`employee`, `date`, `punch_time`, `punch_type`); ordering `["date", "punch_time"]`

### BiometricDevice
**Table name:** `biometric_devices`

Configuration for a physical biometric attendance terminal (AiFace-Mars, ZKTeco, eSSL, generic HTTP, etc.), including connection details for pull-based sync and identification for ADMS push ingestion.

**Key fields:**
- `device_type` — TextField, `choices=DEVICE_TYPE_CHOICES` (aiface_mars/zkteco/essl/generic_http/other)
- `connection_config` — JSONField, default `dict`
- `is_active`, `is_default` — BooleanField
- `serial_number` — TextField, identifies device on ADMS push (auto-filled on first push)
- `last_synced_at`, `last_push_at` — DateTimeField, nullable
- `last_heartbeat_at` — DateTimeField, nullable; last time the device polled the ADMS listener (about every 10 s while online). The "connected" signal.
- `last_data_at`, `last_punch_date`, `last_punch_time` — when an ATTLOG push last arrived and the newest punch in it (the device's clock)
- `last_remote_ip` — TextField (db default `""`); the public address the last contact came from
- `last_error`, `last_error_at` — what last went wrong receiving from it (e.g. unreadable attendance lines)
- `reported_config`, `reported_config_at` — JSONField (nullable); the device's own options upload (IP, firmware, time zone...)
- `last_sync_error`, `last_sync_error_at`, `last_reachable_at` — the pull direction: why the last attempt failed and when it last got through
- `users_read_at`, `users_read_error`, `capacity` (JSONField, nullable) — Device Control: when its user table was last read, why the last read failed, and what the device reported (users, faces, punches and their limits, serial, model, firmware, pin width)
- `connector` — ForeignKey to `BiometricSiteConnector` (SET_NULL), nullable, `related_name="devices"` (migration `0115`): the Site Connector that reaches this device, when the server cannot; null = the server connects itself
- ordering `["-is_default", "name"]`

All columns added by migration `0113_biometric_device_status` are nullable or carry a database default, so a release still running the previous code keeps working.

### BiometricProbe
**Table name:** `biometric_device_probes`

One connection check of one device, run from the server. Kept as a short history (the latest 30 per device) so the status page can show a slow or flapping device, not only its last state.

**Key fields:**
- `device` — ForeignKey to `BiometricDevice` (CASCADE), `related_name="probes"`
- `checked_at` — DateTimeField; `status` — TextField (reachable / timeout / refused / unreachable / dns / auth / error)
- `latency_ms`, `icmp_ms` — FloatField, nullable (TCP connect time and ping time)
- `error` — TextField; `detail` — JSONField (what the device reported about itself); `steps` — JSONField (`[{key, label, ok, ms, note}]`)
- `checked_from` — TextField, the host the check ran on
- ordering `["-checked_at"]`; index (`device`, `-checked_at`)

### BiometricUnknownPusher
**Table name:** `biometric_unknown_pushers`

A device that contacts the ADMS listener under a serial number no configured device carries: a new machine nobody added, or a configured one whose serial was mistyped.

**Key fields:**
- `serial_number` — TextField, unique
- `first_seen_at`, `last_seen_at` — DateTimeField; `last_remote_ip` — TextField
- `contact_count`, `punch_count` — IntegerField
- ordering `["-last_seen_at"]`

### BiometricDeviceUser
**Table name:** `biometric_device_users`

One user as a device holds it, as last read (Device Control -> Data Push). A snapshot so the page can filter every device at once; the device is the source of truth. The device password is never stored, only whether there is one.

**Key fields:**
- `device` — ForeignKey to `BiometricDevice` (CASCADE), `related_name="device_users"`
- `uid` — IntegerField, the device's own record number; `unique_together` (`device`, `uid`)
- `user_id` — TextField, indexed; the PIN on the device, which is the Employee Code
- `name`, `group` — TextField; `privilege` — IntegerField (0 user, 2 enroller, 6 administrator, 14 super admin); `card` — BigIntegerField; `has_password` — BooleanField
- `read_at` — DateTimeField, when this row was last confirmed on the device

### BiometricFetchRun
**Table name:** `biometric_fetch_runs`

One manual fetch of punches (Device Control -> Data Fetch), kept as a history. A background thread fills it in device by device; the page polls it.

**Key fields:**
- `mode` — `preview` or `update`; `status` — `running`, `done` or `failed`
- `started_by`, `range_label`, `date_from`, `date_to`, `device_ids` (JSON)
- `results` — JSONField, one entry per device; `summary` — JSONField, nullable; `error`
- `created_at`, `updated_at`, `finished_at`; a run with no update for 20 minutes is marked failed so it cannot block the next one

### BiometricSiteConnector
**Table name:** `biometric_site_connectors`

A Site Connector: the program at a factory. Created in the HRMS (which makes a pairing code), then paired.

**Key fields:**
- `name` — TextField, unique; `notes`; `is_active` — BooleanField (off = locked out at its next call)
- `token_hash` — CharField(64), indexed; SHA-256 of the token, empty until paired. `pairing_hash`, `pairing_expires_at` — the one-time code (SHA-256) and its expiry; `paired_at`
- `punch_sync_minutes` (default 15, 0 = never), `punch_sync_days` (default 2) — how it reads punches on its own
- `last_seen_at`, `last_remote_ip`, `version`, `hostname`, `os_info`; `status` — JSONField (`reportedAt`, `uptimeSeconds`, `outbox`, `devices{id: probe}`, `sync{id: last read}`); `created_by`, `created_at`
- online = heard from in the last 45 seconds

### BiometricDeviceOperation
**Table name:** `biometric_device_operations`

A read or change of devices that includes a device behind a connector, which cannot be answered inside the request.

**Key fields:**
- `kind` — refresh / apply / delete; `status` — running / done / failed
- `params` — JSONField (what was asked, without any device password); `actor` — JSONField (`jwtUser`, `branchScope`, `remoteAddr`: who asked, for the branch rules and the audit entry when it is finished later)
- `results` — JSONField (`{device id: result}`), `final` — JSONField (the answer the request would have returned), `error`
- `created_at`, `updated_at`, `finished_at`; finished operations older than 7 days can be pruned (`device_remote.prune_operations`)

### BiometricConnectorJob
**Table name:** `biometric_connector_jobs`

One thing a connector is asked to do on one device. The connector asks for work; nothing is pushed to it.

**Key fields:**
- `connector` — ForeignKey (CASCADE), `related_name="jobs"`; `device` — ForeignKey to `BiometricDevice` (CASCADE); `operation` — ForeignKey, nullable (CASCADE)
- `kind` — probe / read_users / apply_users / delete_users / read_punches; `payload` — JSONField (includes `target` = host, port, Comm Key; emptied when the job ends)
- `status` — queued / running / succeeded / failed / expired / cancelled; `result` — JSONField; `error_code`, `error_message`
- `attempts`; `last_seq` (the last punch chunk stored); `created_at`, `claimed_at`, `finished_at`, `expires_at` (probe 90 s, read users 4 min, writes 7 min, punches 30 min; a running job is given up on 3 minutes after it)
- indexes (`connector`, `status`) and (`operation`)

### BiometricConnectorPunch
**Table name:** `biometric_connector_punches`

Punches a connector read for a `read_punches` job, held until the manual fetch has processed them, then deleted. `job` — ForeignKey (CASCADE), `user_id`, `punch_date`, `punch_time`, `status`.

### UnmatchedPunch
**Table name:** `unmatched_punches`

An aggregated (not per-punch) record of a device user ID that doesn't match any `Employee` — surfacing attendance that would otherwise be silently discarded, so HR can reconcile it.

**Key fields:**
- `device_user_id` — TextField, indexed
- `device_serial`, `device_label` — TextField
- `punch_count` — IntegerField
- `resolved`, `resolved_note` — BooleanField / TextField
- `unique_together`: (`device_user_id`, `device_serial`)

### AutoSyncRule
**Table name:** `auto_sync_rules`

An HR-configurable schedule (time + days-of-week + device selection + sync mode) driving a background APScheduler job that pulls punches from biometric devices automatically.

**Key fields:**
- `time` — TimeField
- `days_of_week` — TextField, default `"*"` (cron-style)
- `device_selection` — JSONField, default `list`
- `mode` — TextField, `choices=MODE_CHOICES` (day/week/month/all)
- `is_enabled` — BooleanField
- `last_run_at`, `last_run_status`, `last_run_summary` — DateTimeField / TextField
- ordering `["time"]`

## Attendance — Computed Engine

### DailyShiftLog
**Table name:** `daily_shift_logs`

The computed 4-punch result for one staff employee on one day (P1–P4 morning-in/lunch-out/lunch-in/evening-out), derived from `AttendanceLog`, including lateness flags and fractional shift value.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `daily_shift_logs`
- `shift` — ForeignKey → `ShiftTemplate`, `on_delete=SET_NULL`, null/blank, related_name `daily_logs`
- `punch1`–`punch4` — TimeField, nullable
- `shifts_completed` — DecimalField(3,2)
- `first_half`, `second_half`, `late_morning`, `late_return` — BooleanField
- `unique_together`: (`employee`, `date`)

### MonthlyShiftSummary
**Table name:** `monthly_shift_summaries`

Per-employee, per-month aggregation of lateness and shift totals, feeding the payroll late-deduction formula (combined pool of lates + permission overages minus a free allowance).

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `monthly_shift_summaries`
- `total_shifts`, `shift_deductions` — DecimalField(5,2); `shift_deductions` is the TOTAL shifts cut (the late pool plus, with Permission Deduction Slabs ON, the excess permissions priced on their own) and `salary_deduction_amount` the matching rupees, both worked out by `payroll_views.late_pool_pricing`, the same function payroll uses
- `total_late_count`, `permission_overage_count`, `permissions_used`, `billable_late_count` — IntegerField
- `salary_deduction_amount` — DecimalField(10,2)
- `unique_together`: (`employee`, `year`, `month`)

### AttendanceDayRecord
**Table name:** `attendance_day_records`

The single authoritative, final attendance verdict for one employee on one day — auto-computed from punches (strict or simple mode) and optionally HR-overridden. Payroll and salary generation always read from this table first.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `attendance_day_records`
- `status` — TextField, `choices=STATUS_CHOICES` (present/absent/half_shift/on_leave/holiday)
- `is_late`, `is_half_shift`, `early_leave`, `late_in_without_permission`, `early_out_without_permission` — BooleanField
- `shifts_earned` — DecimalField(3,2) (0.50 per half; staff max 1.00, production max 1.50)
- `shifts_earned` note: from the production shift rules' start date (`ProductionShiftConfig.rules_effective_from`) a production day is worth up to its group's top ladder value (3.00 with the default Day table), not 1.50; production `first_punch` / `last_punch` are the resolved shift day's (a night's closing punch is the next morning's clock time)
- `first_punch`, `last_punch` — TimeField, nullable
- `source` — TextField, default `"auto"` (auto | manual — manual is authoritative)
- `primary_source` — TextField, nullable, display-only (Biometric/On-Duty/Geo Punch/HR Entry)
- `unique_together`: (`employee`, `date`); ordering `["date"]`

### SessionConfig
**Table name:** `session_configs`

Defines a named work "session" window (e.g. Morning, Afternoon) with its own pay amount, used by session-based (non-monthly) salary employees.

**Key fields:**
- `start_time`, `end_time`, `minimum_checkout_time` — TimeField
- `pay_amount` — DecimalField(8,2)
- `is_overtime` — BooleanField
- `order` — IntegerField, ordering `["order"]`

### WorkSession
**Table name:** `work_sessions`

One employee's completed session on a given date (check-in/out against a `SessionConfig`), with computed hours and pay for that session — used to build session-based `Payroll` rows.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `work_sessions`
- `session_config` — ForeignKey → `SessionConfig`, `on_delete=SET_NULL`, null/blank, related_name `work_sessions`
- `check_in`, `check_out` — TimeField
- `hours_worked`, `session_amount` — DecimalField
- `is_overtime` — BooleanField
- ordering `["date", "check_in"]`

## Night Shift Relaxation

### NightShiftRule
**Table name:** `night_shift_rules`

A DB-driven relaxation rule: if an employee's last night punch-out is at or before `worked_until`, their allowed next-morning punch-in is relaxed to `allowed_first_punch` without triggering late/half-shift.

**Key fields:**
- `worked_until`, `allowed_first_punch` — TimeField
- `crosses_midnight` — BooleanField, marks early-morning `worked_until` values as belonging to the previous night
- `order` — IntegerField, `is_active` — BooleanField
- ordering `["order", "id"]`

### NightShiftRelaxation
**Table name:** `night_shift_relaxations`

One row per employee per night they worked late, auto-detected from `AttendanceLog`, recording which `NightShiftRule` applied and whether the next day's arrival stayed within the allowance.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `night_relaxations`
- `rule` — ForeignKey → `NightShiftRule`, `on_delete=SET_NULL`, null/blank, related_name `relaxations`
- `night_date`, `relaxation_date` — DateField
- `last_punch_out`, `allowed_until`, `reported_at` — TimeField
- `within_allowance` — BooleanField, nullable
- `unique_together`: (`employee`, `relaxation_date`)

## Production Shift Workflow

### ProductionShiftConfig
**Table name:** `production_shift_config`

Singleton holding the reference punch times (arrival, lunch out, lunch return, departure) and grace window for the production-floor 4-punch day, gender-agnostic across all production employees.

**Key fields:**
- `punch1_time`…`punch4_time` — TimeField (defaults 08:30/12:45/13:30/20:00)
- `grace_minutes` — IntegerField, default 10
- `updated_at` — DateTimeField
- `rules_enabled` — BooleanField, default true: the master switch of the production shift rules (October 2026)
- `rules_effective_from` — DateField, nullable: the first day the new rules judge (the migration sets the IST day it ran; a fresh row created later starts today; NULL = legacy only). Every earlier day keeps the calculation of `punch1_time`…`punch4_time`, `grace_minutes` (10) and `ProductionShiftSegment`, byte for byte
- `rules_grace_minutes` — IntegerField, default 5 (0..30); `rules_min_credit` — DecimalField(4,2), default 0.00; `rules_rounding_step` — DecimalField(4,2), default 0.01 (0.01/0.05/0.25); `rules_rounding_mode` — TextField, default `nearest` (or `down`); `rules_full_day_value` — DecimalField(4,2), default 1.00 (a day below it is `half_shift`)
- `rules_night_session_hours` — IntegerField, default 24 (1..24): the longest gap between an open "in" punch and the next day's first punch for that punch to close the night session
- All eight columns were added by an additive migration (`0121_production_shift_rules`) with Python and database defaults; no `AttendanceDayRecord`, payroll or salary-slip row is touched

### ProductionShiftSegment
**Table name:** `production_shift_segments`

An ordered, editable list of shift-value segments (time window → fractional shift credit) that together define the production 1.50-shift day, e.g. 4 × 0.25 plus a 0.50 overtime segment.

**Key fields:**
- `start_time`, `end_time` — TimeField
- `shift_value` — DecimalField(4,2)
- `order`, `is_active` — IntegerField / BooleanField
- ordering `["order", "id"]`

### ProductionShiftGroup
**Table name:** `production_shift_groups` (migration `0121_production_shift_rules`)

One kind of production day: where it starts, which first punches it takes, and its ladder of `ProductionShiftRule` rows.

**Key fields:**
- `label` — TextField; `kind` — TextField (day/night/sunday/custom, default custom); `applies_on` — TextField (mon_sat/sunday/all, default mon_sat)
- `start_time` — TimeField, the reference in-time (08:30 Day, 21:00 Night)
- `first_punch_from`, `first_punch_to` — TimeField: a day whose FIRST punch (clock time) falls in this window uses the group
- `main_out_time` — TimeField, nullable, with `main_out_next_day` BooleanField: the standard departure, used only for the early-leave flag
- `enabled` — BooleanField (default true), `order` — IntegerField, `created_at`, `updated_at`
- ordering `["order", "id"]`. Seed: Day shift (day, mon_sat, 08:30, first punch 04:00-16:59:59, main out 20:00), Night shift (night, all, 21:00, first punch 17:00-23:59:59, main out 05:30 next day), Sunday shift (sunday, sunday, 08:30, first punch 04:00-16:59:59, main out 17:00)

### ProductionShiftRule
**Table name:** `production_shift_rules`

One ladder point of a group: "a worker who leaves at `out_time` earned `shift_value`". Between two points the value grows in proportion to PAID time (breaks excluded). One out time appears once per group among the enabled rows (checked by the API, not by a database constraint).

**Key fields:**
- `group` — ForeignKey → `ProductionShiftGroup`, `on_delete=CASCADE`, related_name `rules`, column `group_id`
- `label` — TextField, blank allowed; `out_time` — TimeField; `out_next_day` — BooleanField (the next morning)
- `shift_value` — DecimalField(4,2); `enabled`, `order`, `created_at`, `updated_at`
- ordering `["order", "id"]`. Seed (11 rows): Day 10:30 0.25, 12:45 0.50, 15:30 0.75, 17:45 1.00, 20:00 1.50, 22:30 2.00, 00:30 next day 2.50, 05:30 next day 3.00; Night 00:00 next day 0.50, 05:30 next day 1.50; Sunday 17:00 1.00

### ProductionBreak
**Table name:** `production_breaks`

An UNPAID same-day window (tea, lunch, dinner), the same for every group on every day; nobody has to punch for it.

**Key fields:**
- `label` — TextField, blank allowed; `start_time`, `end_time` — TimeField (start before end); `enabled`, `order`, `created_at`, `updated_at`
- ordering `["order", "id"]`. Seed (5 rows): Morning tea 10:30-10:45, Lunch 12:45-13:30, Afternoon tea 15:30-15:45, Evening tea 17:45-18:00, Night dinner 20:00-21:00

## Geo Attendance & On-Duty

### OnDutySession
**Table name:** `on_duty_sessions`

An employee's declared day working away from the branch (field visit, driver, offsite work), provisionally active immediately but subject to the On-Duty approval pipeline (built-in: optional Department Head, then HR) before its captured punches become real attendance.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `on_duty_sessions`
- `branch` — ForeignKey → `Branch`, `on_delete=SET_NULL`, null/blank (snapshot of assigned branch at request time)
- `status` — TextField, `choices=STATUS_CHOICES` (pending_hod/pending_hr/active/completed/rejected)
- `completion_reason` — TextField, `choices=COMPLETION_CHOICES` (manual/auto_4th_punch/auto_day_end), nullable
- `started_at`, `employee_ended_at`, `completed_at` — DateTimeField, nullable
- `approval_trail` — JSONField, nullable. The approvals recorded under the approval pipeline (`[{role, decision, by, at, comment, skipped?}]`); `[]` for a request made under the pipeline, NULL for a row from before it (its progress is then derived from the older per-role stamps). See Approval Workflow Control.
- ordering `["-created_at"]`

### OnDutyPunchVerification
**Table name:** `on_duty_punch_verifications`

One of an on-duty employee's 4 daily punches, captured with a selfie + GPS instead of going straight to `AttendanceLog` — only becomes a real punch once HR approves it (the fraud check unsupervised offsite punching needs).

**Key fields:**
- `session` — ForeignKey → `OnDutySession`, `on_delete=CASCADE`, related_name `punch_verifications`
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `on_duty_punch_verifications`
- `punch_type` — TextField, `choices=AttendanceLog.PUNCH_CHOICES`
- `latitude`, `longitude` — DecimalField(9,6); `accuracy_m` — FloatField, nullable
- `is_mocked` — BooleanField (fake-GPS detection)
- `photo` — FileField
- `photo2` — FileField, null/blank (migration 0132): the second selfie, required while `GeoTrackingSettings.onduty_punch_photos` is 2
- `status` — TextField, `choices=STATUS_CHOICES` (pending/approved/rejected)
- ordering `["-created_at"]`

### LiveLocationPing
**Table name:** `live_location_pings`

An append-only GPS sample from an employee with `location_tracking_enabled=True`, used to draw a live breadcrumb trail on the HR map; pruned to the last 24h on write.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `location_pings`
- `latitude`, `longitude` — DecimalField(9,6); `accuracy_m` — FloatField, nullable
- `is_mocked` — BooleanField
- `recorded_at` — DateTimeField (auto_now_add)
- Index on `(employee, -recorded_at)`; ordering `["-recorded_at"]`

## Geo-Tracking (api/models/geo_tracking.py; migration 0132_geo_tracking)

Seven new tables (the only change to an existing table is `on_duty_punch_verifications.photo2`). Every time column is a timezone-aware UTC `timestamptz`; coordinates are `numeric(9,6)`; every simple column has a `db_default`, so an old release can still insert. Behaviour: `backend.md` section 4.18; JSON shapes: Part 1, "Geo-Tracking".

```
Employee 1--* DutyTrack *--1 OnDutySession   (DutyTrack.session is OneToOne, so one track per On-Duty request)
DutyTrack 1--* DutyTrackPoint        raw GPS fixes (the largest table; purged after retention_days)
DutyTrack 1--* DutyTrackEvent        connectivity / integrity / lifecycle events (purged with the points)
DutyTrack 1--* DutyTrackSegment *--0..1 DutyTrackEvent   derived travel / stop / gap rows (kept for ever)
Employee 1--* TrackingDevice         one row per phone (unique employee + device id)
Employee 1--* TrackingConsent        append-only: who accepted which notice version
GeoTrackingSettings                  one row (pk=1)
```

### GeoTrackingSettings
**Table name:** `geo_tracking_settings` — singleton (pk=1, `GeoTrackingSettings.get()`).

**Key fields:** `enabled` (True); pipeline thresholds `stop_seconds` (180), `stop_radius_m` (50), `stop_accuracy_factor` (2.0), `merge_stop_gap_seconds` (120), `gap_seconds` (300), `signal_lost_seconds` (600), `max_accuracy_m` (100), `max_speed_kmh` (200); the cadence the apps follow `sample_moving_seconds` (3), `sample_still_seconds` (60), `distance_filter_m` (10), `upload_batch_points` (30), `upload_interval_seconds` (60); `retention_days` (365: raw points and events; segments and summaries stay); `day_end_time` (TimeField, **23:50**: the automatic close of On-Duty sessions); `onduty_punch_photos` (1 | 2); `notice_version` (1) and `notice_text`; `reverse_geocode_provider` (`off` | `nominatim`); `updated_by` (FK `HRUser`, SET_NULL) and `updated_at`. Ranges are enforced on write by `geo_tracking/settings.py`.

### DutyTrack
**Table name:** `duty_tracks` — one tracking session per On-Duty request; starts at submission, ends only through `end_track`.

**Key fields:**
- `session` — OneToOneField → `OnDutySession`, CASCADE, related_name `track`; `employee` — FK → `Employee`, CASCADE, related_name `duty_tracks`; `branch` — FK → `Branch`, SET_NULL (snapshot at request time)
- `status` (`active` | `ended`), `started_at`, `ended_at` (null while active), `end_reason` (`manual` | `auto_4th_punch` | `auto_day_end` | `rejected` | `admin`, '' while active)
- live snapshot: `state` (`waiting_first_fix` | `moving` | `stationary` | `offline` | `location_off` | `ended`), `state_since`, `last_point_at`, `last_latitude`, `last_longitude`, `last_accuracy_m`, `last_battery_pct`, `last_network`, `last_device_id`
- counters (`F()` updates under the row lock): `points_count`, `events_count`, `mock_points`
- summary (rebuilt by the pipeline): `distance_m`, `travel_s`, `stop_s`, `gap_s`, `stop_count`, `longest_stop_s`, `max_speed_kmh`, `first_point_at`, `summary_through`, `rebuilt_at`, `flags` (JSON: dropped-point counts, `mockPoints`, `noData`, `allInaccurate`, `leadingIdleS`, `trailingIdleS`, `gapStraightLineM`, `purgedAt`, ...)
- **Constraints/indexes:** partial UNIQUE `uniq_active_duty_track_per_employee` on `(employee)` WHERE `status = 'active'`; indexes `(employee, -started_at)`, `(status)`, `(started_at)`, `(branch, started_at)`

### DutyTrackPoint
**Table name:** `duty_track_points` — BigAutoField id; one row per recorded fix (the live feed and the travel history).

**Key fields:** `track` (FK CASCADE, related_name `points`), `employee` (FK CASCADE), `device_id` (char 64), `seq` (BigInteger, the device-wide counter), `recorded_at` (device time, UTC), `received_at` (server), `latitude`, `longitude`, `accuracy_m`, `speed_mps`/`bearing_deg`/`altitude_m` (null), `activity` (`still|walking|running|vehicle|bicycle|unknown`), `battery_pct` (smallint, null), `charging` (null), `network` (`wifi|cell|none|unknown`), `provider` (`gps|fused|network|passive|unknown`), `is_mock`, `time_suspect` (the device clock was far from the server's).
- **Constraints/indexes:** UNIQUE `(employee, device_id, seq)` (the idempotency key; inserted with `bulk_create(ignore_conflicts=True)`); indexes `(track, recorded_at)`, `(employee, recorded_at)`.
- **Volume:** one on-duty day is ~100-10000 points (3 s while moving, 1 min while still, 10 m distance filter; about 60 rows an hour while the phone stands still, which gives a 3-minute stop three fixes and lets the pipeline notice a departure within a minute); with tens of employees on duty a day this is ~10^4-10^5 rows a day and, at the default 365-day retention, a few million rows in steady state (~100-150 bytes + two indexes each). The retention purge keeps it bounded.

### DutyTrackEvent
**Table name:** `duty_track_events`.

**Key fields:** `track` (FK CASCADE, related_name `events`), `employee`, `device_id`, `seq` (null for events the server makes), `kind`, `source` (`device` | `server`), `started_at`, `ended_at` (interval events: null while open, closed by the matching END event or by the end of the track), `latitude`/`longitude` (last known place, null), `meta` (JSON; an END's seq is kept as `endSeq` in the interval it closed), `created_at`. Kinds: `TRACKING_STARTED, TRACKING_STOPPED, GPS_OFF, NETWORK_LOST, AIRPLANE_ON, POWER_SAVE_ON` (intervals), `PERMISSION_CHANGED, LOW_BATTERY, MOCK_LOCATION, CLOCK_CHANGED, APP_RESTARTED, APP_KILLED, DEVICE_SHUTDOWN, DEVICE_BOOT, BACKGROUND_RESTRICTED, SERVER_NOTE`, and `SIGNAL_LOST` (a server-made interval: no data for `signal_lost_seconds`, closed when data arrives again). The `GPS_ON / NETWORK_RESTORED / AIRPLANE_OFF / POWER_SAVE_OFF` ENDs are never stored as rows.
- **Constraints/indexes:** UNIQUE `(employee, device_id, seq)` WHERE `seq IS NOT NULL`; indexes `(track, started_at)`, `(track, kind)`. A few rows per duty (volume is negligible next to the points).

### DutyTrackSegment
**Table name:** `duty_track_segments` — DERIVED history, deleted and re-created as a whole by `rebuild(track)` in one transaction; kept after the raw rows are purged. The "stationary / waiting periods" are the `kind='stop'` rows.

**Key fields:** `track` (FK CASCADE, related_name `segments`), `seq_no`, `kind` (`travel` | `stop` | `gap`), `started_at`, `ended_at`, `duration_s`, `distance_m` (travel only), `start_lat/lng`, `end_lat/lng`, `center_lat/lng` + `radius_m` (stop), `point_count`, `avg_speed_kmh`, `max_speed_kmh`, `polyline` (JSON, travel: RDP-simplified `[[lat, lng], ...]`, at most 400 vertices), `address` (stop; filled by the optional reverse-geocode worker), `cause` (gap), `estimated`, `event` (FK → `DutyTrackEvent`, SET_NULL: the event that explains a gap), `meta` (JSON: `mockPoints`, `gapInsideS`, `straightLineM`, `edge` = leading/trailing/no_data/jump; a stop also carries `detectionRadiusM` = `coreRadiusM` (the radius R the stay was DETECTED with: the larger of `stop_radius_m` and `stop_accuracy_factor` x the median accuracy), `fixCount` and `centreAccuracyM` (the median accuracy of its fixes, null when unknown); `radius_m` of a stop is its spread, the farthest fix from the centre of the trimmed core, NOT a threshold).
- **Constraints/indexes:** UNIQUE `(track, seq_no)`; index `(track, started_at)`. The segments of a track are one contiguous time partition, so `travel_s + stop_s + gap_s` = the covered duty time.

### TrackingDevice
**Table name:** `tracking_devices` — `employee` (FK CASCADE, related_name `tracking_devices`), `device_id`, `platform`, `os_version`, `model`, `app_version`, `permission_level` (`always|while_using|denied|unknown`), `location_enabled`, `background_restricted`, `battery_optimised`, `power_save` (nullable booleans), `last_seen_at`, `last_battery_pct`, `last_network`, `last_heartbeat_at`. UNIQUE `(employee, device_id)`. Updated by every batch.

### TrackingConsent
**Table name:** `tracking_consents` — `employee` (FK CASCADE, related_name `tracking_consents`), `device_id`, `notice_version`, `accepted_at`, `ip`. Append-only record that the employee saw and accepted the notice; a batch is refused until one exists for the CURRENT `notice_version` (per employee, any device). Index `(employee, notice_version)`.

## Payroll — Runs & Line Items (Enterprise)

### PayrollRun
**Table name:** `payroll_runs`

A single execution of the payroll process for a given month/year (or bi-weekly week), moving through draft → processing → approved → locked, aggregating totals across all employees processed in it.

**Key fields:**
- `run_code` — TextField, `unique=True`
- `run_type` — TextField, `choices=RUN_TYPES` (monthly/biweekly)
- `status` — TextField, `choices=STATUS_CHOICES` (draft/processing/approved/locked)
- `total_gross`, `total_deductions`, `total_net` — DecimalField(12,2)
- `approved_at`, `locked_at` — DateTimeField, nullable
- `updated_at` — DateTimeField

### EarningItem
**Table name:** `earning_items`

One earning line (basic, HRA, allowance, incentive, bonus, overtime, session pay) attributed to one employee within one `PayrollRun`.

**Key fields:**
- `payroll_run` — ForeignKey → `PayrollRun`, `on_delete=CASCADE`, related_name `earnings`
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `earnings`
- `item_type` — TextField, `choices=ITEM_TYPES` (basic/hra/allowance/incentive/bonus/ot/session)
- `amount` — DecimalField(10,2)

### DeductionItem
**Table name:** `deduction_items`

One deduction line (PF, ESI, advance recovery, loan recovery, penalty, other) attributed to one employee within one `PayrollRun`.

**Key fields:**
- `payroll_run` — ForeignKey → `PayrollRun`, `on_delete=CASCADE`, related_name `deductions`
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `deductions`
- `item_type` — TextField, `choices=ITEM_TYPES` (pf/esi/advance/loan/penalty/other)
- `amount` — DecimalField(10,2)

### SalarySlip
**Table name:** `salary_slips`

The generated payslip document data for one employee for one payroll period — full breakdown of earnings, deductions, attendance-derived day counts, and a JSON day-by-day audit trail.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `salary_slips`
- `payroll_run` — ForeignKey → `PayrollRun`, `on_delete=SET_NULL`, null/blank, related_name `salary_slips`
- `slip_number` — TextField, `unique=True`
- `gross_salary`, `net_salary`, `total_deductions` — DecimalField(10,2)
- `pf_deduction`, `esi_deduction`, `tds_deduction`: DecimalField(10,2), default 0; `tds_percent`: DecimalField(5,2), nullable, the percentage the TDS was taken at (a snapshot; null for an employee not on the TDS list). `total_deductions = pf + esi + tds + advance + late`
- `breakdown_details` — JSONField, nullable (full day-by-day traceability)
- `period_start`, `period_end` — DateField, nullable
- `pay_cycle` — TextField, `choices=CYCLE_CHOICES`, nullable; same meaning as `Payroll.pay_cycle`
- `unique_together`: (`employee`, `month`, `year`, `week_number`); plus a conditional `UniqueConstraint uniq_salary_slip_employee_period` on (`employee`, `period_start`, `period_end`) when `period_start` is set

## Payroll — Per-Employee Records (Legacy/Simple)

### Payroll
**Table name:** `payrolls`

A computed payroll record for one employee for one period (monthly, session-based, or shift-based/production), holding attendance-derived totals and the final salary figure — the simpler, per-employee counterpart to the `PayrollRun`/`SalarySlip` enterprise flow.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `payrolls`
- `salary_mode` — TextField, `choices=MODE_CHOICES` (monthly/session/shift)
- `status` — TextField, `choices=STATUS_CHOICES` (pending/paid)
- `base_salary`, `gross_salary`, `final_salary`, `deductions`, `bonus` — DecimalField
- `tds_deduction`: DecimalField(10,2), default 0, and `tds_percent`: DecimalField(5,2), nullable: the TDS part of `deductions` and the percentage it was taken at (same meaning as on `SalarySlip`)
- `period_start`, `period_end` — DateField, nullable (configurable-period production payroll)
- `pay_cycle` — TextField, `choices=CYCLE_CHOICES`, nullable; the production pay cycle the row was generated on (null for staff rows and for production rows generated before the cycles existed, which follow their employee's cycle)
- `pay_category` — TextField, nullable (migration `0215_payroll_pay_category`, 2026-12-04): the worker's PAY CATEGORY when a production row of the weekly grid was generated (`weekly` / `biweekly` / `monthly` / `unassigned`); which page pays the row (the Weekly page's Mark as Paid, or the BiWeekly / Monthly window). Re-stamped when a draft is generated again; fixed once its week is finalized. NULL for staff rows and rows from before (their category = `pay_cycle`). Since 2026-12-04 every new production row has `pay_cycle = "weekly"`
- `paid_ranges` — JSONField, nullable (migration `0144_payroll_paid_ranges`, 2026-11-06): the days a production period row actually pays, a sorted non-overlapping list of `{"from": "YYYY-MM-DD", "to": "YYYY-MM-DD"}`. NULL = the whole `period_start..period_end` (every row before 2026-11-06 and every ordinary run). Set only after a pay-cycle change (`api/production_coverage.py`): days another payroll of the employee already paid are left out and catch-up days before `period_start` (paid by no cycle) are added. Read by the coverage of every later run, so the same day is never paid twice
- **Staff month workflow** (migration `0145_payroll_month_workflow`, 2026-11-10, `api/payroll_month_workflow.py`; never a figure, kept by every regeneration because `_generate_staff_payroll`'s `update_or_create` defaults leave them out): `on_hold` BooleanField default/db_default False + `hold_changed_at` DateTimeField null + `hold_changed_by` TextField null (Hold / Unhold); `new_joiner_parked` BooleanField default/db_default False (join date inside the month: set by `park_if_new_joiner` right after the engine saves the row, with an UPDATE, unless `added_to_payroll_at` is set or the row was released) + `added_to_payroll_at` / `added_to_payroll_by`; `payment_status` TextField `not_paid`|`paid` (default/db_default `not_paid`) + `payment_paid_at` / `payment_paid_by`: paid as the EMPLOYEE sees it, set only by Mark as Paid or release-and-pay (`status='paid'` stays HR's "Cleared"); `released_from` TextField null (`hold` | `new_joiner`): released and paid on its own after the month was finalized. Lists: main payroll (the `/api/payroll` month list, its totals and the bank file) = `on_hold=False, new_joiner_parked=False, released_from IS NULL` (`MAIN_PAYROLL_Q`); the month's statement (`scope_payrolls` staff, `hr-salary-statement`) = `ON_STATEMENT_Q` = `new_joiner_parked=False AND released_from <> 'new_joiner'` (held rows print Remarks `HOLD`, a held row released after the lock `PAID SEPARATELY dd-mm-yyyy`); the Skipped Employees' own statement (`hr-salary-statement?section=skipped`) and bank file = `SKIPPED_Q` = `on_hold OR new_joiner_parked OR released_from IS NOT NULL` (Remarks `HOLD` / `NEW JOINER` / `PAID SEPARATELY dd-mm-yyyy`; the bank file only the unpaid held / parked rows); existing rows start not held, not parked (until their month is generated again) and `not_paid`
- `unique_together`: (`employee`, `month`, `year`, `week_number`); plus conditional `UniqueConstraint uniq_payroll_employee_period` on (`employee`, `period_start`, `period_end`)

### PayrollMonthClose
**Table name:** `payroll_month_closes` (migration `0145_payroll_month_workflow`, 2026-11-10)

One staff payroll month's close: created by **Payroll Done** (the month is then LOCKED for good, no reopen) and completed by **Mark as Paid**.

**Key fields:**
- `month`, `year` — IntegerField, `UniqueConstraint uniq_payroll_month_close`
- `finalized_at` (DateTimeField), `finalized_by` (TextField, the HR user's name)
- `paid_at` (DateTimeField, null until Mark as Paid), `paid_by`
- `first_generated_at`, `last_computed_at` — DateTimeField, null: min(`created_at`) / max(`updated_at`) of the month's staff rows at finalization (the timeline)
- `snapshot` — JSONField: `{inPayroll, notCleared, onHold, newJoiners, mainNet}` at finalization
- `created_at`

### SalaryRecord
**Table name:** `salary_records`

An older/simpler salary payment record per employee per month, independent of `Payroll`/`PayrollRun`.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `salary_records`
- `amount` — DecimalField(10,2)
- `type` — TextField, default `"monthly"`
- `status` — TextField, default `"pending"`
- `created_at` — DateTimeField

## Settlement — Advances & Loans

### Advance
**Table name:** `advances`

An employee's advance or term loan request, tracking disbursement, EMI schedule, and running repayment/outstanding balance.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `advances`
- `advance_type` — TextField, `choices=ADVANCE_TYPES` (general/term)
- `status` — TextField, `choices=STATUS_CHOICES` (pending/approved/rejected/closed)
- `amount`, `emi_amount`, `total_repaid`, `outstanding` — DecimalField(10,2)
- `repayment_start_month`, `repayment_start_year`, `repayment_months` — IntegerField, nullable
- `approved_at`, `disbursed_at` — DateTimeField, nullable

### AdvanceRepayment
**Table name:** `advance_repayments`

One repayment installment against an `Advance`, for a specific month/year, optionally linked to the `PayrollRun` that processed it as a deduction.

**Key fields:**
- `advance` — ForeignKey → `Advance`, `on_delete=CASCADE`, related_name `repayments`
- `payroll_run` — ForeignKey → `PayrollRun`, `on_delete=SET_NULL`, null/blank, related_name `advance_repayments`
- `payment_method` — TextField, `choices=PAYMENT_METHODS` (cash/gpay/payroll)
- `amount` — DecimalField(10,2)
- `is_processed` — BooleanField

### Emergency Term Loan (2026-12-05, migration 0219, `api/emergency_loan/`)
HR-only emergency loans, kept apart from `advances` (own tables, rules, approval right `advance_emergency`, payroll line).
Staff only; no amount limit; EMI tenure 1-12 months (Settings max); EMI = amount / tenure (whole rupees UP by default, last
EMI smaller; or to the paisa). Normal Method only: HR approves; "forwarded to MD / Auditor / Accounts" are manual marks.

**Tables:**
- `emergency_loans` (EmergencyLoan): employee FK, `loan_number` unique ("ETL/2026/0001"), `amount`/`emi_amount`/
  `total_repaid`/`outstanding` Decimal(12,2), `tenure_months`, `issued_on` date, `repayment_start_month/year`, `purpose`,
  `notes`, `status` pending|approved|rejected|closed (Pending/Active/Rejected/Completed), `forwarding` JSON
  `{md|auditor|accounts: {at, by, note}}`, `created_by`, `approved_by/at`, `decided_at`, `decision_remark`, `closed_at`.
- `emergency_loan_repayments`: loan FK, `instalment` (EMI no.; null = a payment HR recorded), `month`, `year`, `amount`,
  `payment_method` payroll|cash|gpay|bank, `is_processed`, `processed_at`, `paid_on`, `notes`, `created_by`.
- `emergency_loan_events`: loan FK, `action` created|edited|forwarded|unforwarded|approved|rejected|reopened|payment|completed,
  `remark`, `data` JSON, `actor_name`, `at`.
- `emergency_loan_settings` (one row): `max_tenure_months` 12, `min_amount` 0, `first_deduction` next|same, `emi_rounding`
  rupee|paise, `one_open` true, `min_service_months` 0.
- `salary_slips.emergency_loan_deduction` Decimal(12,2) db_default 0: the month's EMIs (never inside `advance_deduction` or
  `other_deductions`; `total_deductions` includes it). Staff breakdown `deductions.emergencyTermLoan` (number) and
  `deductions.emergencyLoanDetails` [{loanId, loanNumber, repaymentId, instalment, of, amount}]. Generate again takes the
  month's deducted EMIs again (never twice); `mark_processed` counts them repaid once and closes a repaid loan.

**API (HRMS, module `settlement.emergency`; approve/reject/reopen need approval `advance_emergency`):**
`GET/POST /api/emergency-loans`, `GET /api/emergency-loans/eligibility?employeeId=`, `GET/PUT/DELETE /api/emergency-loans/<id>`
(PUT/DELETE pending only), `POST .../<id>/approve {repaymentStartMonth?, repaymentStartYear?, remark?}` (reply may carry
`notice` when the first EMI month already has a payroll), `POST .../<id>/reject {remark}`, `POST .../<id>/reopen` (nothing
repaid yet), `POST .../<id>/forward {to: md|auditor|accounts, note?, undo?}`, `POST /api/emergency-loans/forward-bulk {ids,
to}`, `POST .../<id>/payments {amount, paymentMethod: cash|gpay|bank, paidOn, notes?}` (EMI stays, remaining EMIs shorten),
`GET/PUT /api/emergency-loans/settings` (module `settings.settlement`). No employee endpoint. Staff payroll details JSON adds
`emergencyLoan` (a loans-card-shaped block); payroll details deductions list a line `emergency_term_loan`; the final
settlement suggests `emergency_loan_recovery` for an outstanding loan.

## Promotion & Increment

### Promotion
**Table name:** `promotions`

A record of an employee's department/designation change (promotion or transfer), preserving both the previous and new placement.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `promotions`
- `previous_department`, `new_department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, `related_name="+"`
- `previous_designation`, `new_designation` — ForeignKey → `Designation`, `on_delete=SET_NULL`, null/blank, `related_name="+"`
- `effective_date` — DateField
- ordering `["-effective_date", "-created_at"]`

### SalaryIncrement
**Table name:** `salary_increments`

A record of an employee's salary change, storing the before/after amount and computed percentage.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `increments`
- `previous_salary`, `new_salary` — DecimalField(10,2)
- `percent` — DecimalField(6,2)
- `effective_date` — DateField
- ordering `["-effective_date", "-created_at"]`

### SalaryRevision, SalaryApprovalLink, SalaryRevisionSettings (2026-12-04, migration 0217)
Promotion & Increment requests (`api/models/salary_revision.py`, rules in `api/salary_revision/`, backend.md 4.39).
- `salary_revisions`: employee, kind (staff | production), revision_type (increment | promotion | correction), status
  (draft | pending | approved | rejected | applied | cancelled), previous_amount / new_amount (monthly salary or rate per
  shift), previous_split / new_split (JSON, camelCase split keys), effective_date, reason, previous / new department and
  designation, approver (+ approver_role hod | factory_manager, approver_name), requested_by(_id), submitted_at,
  decided_at / decided_by / decision_note, applied_at / applied_by, cancelled_at / cancelled_by / cancel_reason,
  increment (1-1 `SalaryIncrement`, related_name `revision`), promotion (1-1 `Promotion`, related_name `salary_revision`),
  trail (JSON). Partial unique `uniq_open_salary_revision` (one draft / pending / approved per employee); index
  `salary_rev_lookup`.
- `salary_approval_links`: revision, token_hash (SHA-256, unique), approver, channels (JSON per channel: status, to, detail,
  logId), created_by, created_at, expires_at, revoked_at, first_opened_at, last_opened_at, open_count, used_at, decision.
- `salary_revision_settings` (one row): factory_manager (Employee, SET NULL), link_days (default 7), updated_by, updated_at.
- Also: `salary_increments.pay_basis` (monthly | per_shift, db_default monthly) and `employees.production_rate_split`
  (`Employee.production_split`, JSON). Since 2026-12-05 it holds the production salary structure
  `{shiftSalary, others}`: Overall Shift Salary (`salary_per_shift`) = Per-Day Shift Salary + Others. Null means the whole
  rate is Per-Day Shift Salary. An older eight-part `{basic, da, ...}` record is read as basic = shiftSalary, the rest
  summed = others. No migration.

**Endpoints** (`/api/`, HR token unless said; errors `{error, code, field?}`; `<kind>` = staff | production, each with its
own permission key `increment.staff` / `increment.production`; branch logins see their branch only):

| Method | Path | What |
|---|---|---|
| GET | `increments/<kind>/overview` | counts per status, `approverRule`, `factoryManager` (production), `linkDays` |
| GET | `increments/<kind>/check?employeeId=` | the employee now, `approver`, `problem` / `problemCode` (no_approver, open_request, ...), `openRequest`, `earliestEffectiveDate`, `history` |
| GET, POST | `increments/<kind>/requests` | list (`status=open/all/<status>`, `q`, `employeeId`, `limit`) / create `{employeeId, type, newAmount, newSplit?, effectiveDate, reason, newDepartmentId?, newDesignationId?, submit?}` |
| GET, PATCH | `increments/<kind>/requests/<id>` | detail (link state, trail, `payrollNote`) / edit a draft |
| POST | `increments/<kind>/requests/<id>/submit`, `/resend`, `/cancel {reason}` | send for approval, a new link (older ones revoked), cancel a draft / pending request |
| GET, PUT | `salary-approval-settings` | `{factoryManagerId, linkDays}` (PUT: whole-company login only; key `user_management.approval_workflow`) |
| GET | `salary-approval/<token>` | **no login**: the approver's page (request, salaries, splits, period, history, `canApprove`, `blockedReason`) |
| POST | `salary-approval/<token>/decide` | **no login**: `{decision: approve/reject, note}` (reject needs a note); single use |

`POST /api/increments` (the old direct increment) answers 409 `salary_locked`. `GET /api/increments/history` rows gained
`payBasis`, `kind`, `revisionId`, `approvedBy`; the Employee Profile salary section gained `productionSplit` and
`salaryRevision` (the open request); `employee_json` gained `productionSplit`.

**Production salary structure (2026-12-05).** Employee JSON, the profile salary section, factory rows and Production
Employees rows return `productionSplit` as `{shiftSalary, others, overall, recorded}`, or null without a rate. Create,
PATCH, the profile salary save and factory Set payroll accept `productionSplit: {shiftSalary, others}`. Rules:
shiftSalary > 0, others >= 0, and the two must add up to `salaryPerShift` exactly; without `salaryPerShift`, their sum is
used. The split is locked like the salary. Production revisions accept `newSplit {shiftSalary, others}`, with
`newAmount` optional when `newSplit` is sent. The Bulk Upload production layout is `Per-Day Shift Salary`, `Others`,
`Overall Shift Salary` (Overall may be blank); the old `Salary Per Shift` layout is still accepted.

Pay is unchanged: shifts × salaryPerShift. PF / ESI are taken on the Per-Day Shift Salary share only
(`pf_esi.production_shares`). Production payroll breakdowns gained `rateSplit {shiftSalary, others, overall,
shiftSalaryAmount, othersAmount}` and `earnings.shiftSalaryRate / othersRate / shiftSalaryAmount / othersAmount`. `PATCH /api/employees/<id>` (and the
profile salary section) answers 409 `{code: "salary_locked", field: "salaryType"}` when `salaryType` differs from the
value on record (fixed at creation, 2026-12-04); sending the same value passes.

## Recruitment

### Job
**Table name:** `jobs`

An open (or closed) job posting for a department, with description, requirements, and salary range, that applicants apply against.

**Key fields:**
- `department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, related_name `jobs`
- `status` — TextField, default `"open"`
- `created_at` — DateTimeField

### Applicant
**Table name:** `applicants`

A candidate's application to a specific `Job`, including cover letter, experience, and interview scheduling.

**Key fields:**
- `job` — ForeignKey → `Job`, `on_delete=CASCADE`, related_name `applicants`
- `status` — TextField, default `"applied"`
- `interview_date` — TextField, nullable
- `created_at` — DateTimeField

### DepartmentHeadcount
**Table name:** `department_headcounts`

The required staffing level for a department, compared against actual headcount to drive hiring decisions.

**Key fields:**
- `department` — OneToOneField → `Department`, `on_delete=CASCADE`, related_name `headcount`
- `required_count` — IntegerField, default 0
- `updated_at` — DateTimeField

## Resume Screening (ATS)

### HiringRuleSet
**Table name:** `hiring_rule_sets`

Department-scoped hiring criteria (required/soft skills, education, min experience, preferred city) used to automatically score uploaded resumes. Multiple rule sets can exist per department for different roles.

**Key fields:**
- `department` — ForeignKey → `Department`, `on_delete=CASCADE`, related_name `hiring_rule_sets`
- `required_skills`, `soft_skills` — JSONField, default `list`
- `min_experience_years` — DecimalField(4,1)
- `is_active` — BooleanField
- `created_at`, `updated_at` — DateTimeField

### ScreeningCandidate
**Table name:** `screening_candidates`

One uploaded resume, its ML-extracted fields, its computed match score against the `HiringRuleSet` it was screened with, and its position in the shortlist → selected/rejected pipeline.

**Key fields:**
- `rule_set` — ForeignKey → `HiringRuleSet`, `on_delete=PROTECT`, related_name `candidates` (protected so historical scoring records survive rule-set edits)
- `department` — ForeignKey → `Department`, `on_delete=SET_NULL`, null/blank, related_name `screening_candidates` (denormalized snapshot)
- `resume_file` — FileField
- `source` — TextField, default `"single"` (single | bulk)
- `extracted_skills`, `extracted_soft_skills` — JSONField, default `list`
- `match_score` — DecimalField(5,2), nullable; `score_breakdown` — JSONField, nullable
- `status` — TextField, default `"uploaded"` (uploaded → screened → shortlisted/not_shortlisted → selected/rejected)
- `screened_at`, `interview_invited_at`, `interview_datetime`, `rejection_emailed_at` — DateTimeField, nullable

## Documents & File Storage

### EmployeeDocument
**Table name:** `employee_documents`

One uploaded file (image/PDF) attached to an employee's record — identity documents, certificates, or scanned letters — distinct from on-demand generated PDFs. Multiple files per category are allowed, deleted individually.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `documents`
- `category` — TextField, `choices=CATEGORY_CHOICES` (pan_card, aadhaar_card, educational_certificate, voter_id_or_birth_certificate, bank_passbook, offer_letter, experience_letter, resignation_letter, staff_letter, production_employee_documents)
- `file` — FileField
- ordering `["-uploaded_at"]`

### FileBlob
**Table name:** `file_blobs`

Backing store for the application's custom `HybridFileStorage`, holding uploaded file bytes directly in Postgres (rather than local disk, which is wiped on redeploy). Only new uploads go here; pre-existing on-disk files continue to be served via fallback.

**Key fields:**
- `name` — TextField, `unique=True` (relative path, matches FileField's `.name`)
- `content` — BinaryField
- `content_type` — TextField
- `size` — BigIntegerField, default 0

### CompanyDocumentSettings
**Table name:** `company_document_settings`

Per-document-type styling configuration (colors, heading style, watermark, footer tagline, logo override) for generated Offer Letter / Experience Letter / Salary Slip / Resignation Letter PDFs.

**Key fields:**
- `doc_type` — TextField, `unique=True`, `choices=DOC_TYPES` (offer_letter/experience_letter/salary_slip/resignation_letter)
- `show_watermark` — BooleanField
- `updated_at` — DateTimeField

### IdCardSettings
**Table name:** `idcard_settings`

Singleton (pk=1) holding the visual template settings for generated employee ID cards (colors, font, background style, logo position, corner style, QR code toggle).

**Key fields:**
- `background_style`, `logo_position`, `corner_style` — TextField (informal choice conventions: gradient/solid/pattern, left/center, rounded/sharp)
- `show_qr_on_back` — BooleanField
- `updated_at` — DateTimeField

## Notifications & Push

### Notification
**Table name:** `notifications`

An in-app notification message sent to an employee (mobile app), with a read/unread flag.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `notifications`
- `type` — TextField, default `"general"`
- `is_read` — BooleanField, default False

### PushToken
**Table name:** `push_tokens`

An Expo push notification token for one of an employee's mobile devices; an employee may have several (one per device), and re-registering the same token reassigns it.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `push_tokens`
- `token` — TextField, `unique=True`
- `platform` — TextField, default `"expo"`
- `created_at`, `updated_at` — DateTimeField

### HodReminderSettings / HodReminderRun / HodReminderDelivery
**Table names:** `hod_reminder_settings`, `hod_reminder_runs`, `hod_reminder_deliveries` (migration `0140_hod_reminders`, additive)

The Requests page's Notify tab: reminders to Department Heads about the requests waiting for them (`api/models/hod_reminders.py`, rules in `hod_reminders.py`).

**Key fields:**
- Settings (singleton pk=1, company-wide): `enabled` (default false), `times` JSON `["10:00","16:00"]`, `days` JSON `[0..5]` (0 = Monday), `channel_whatsapp|channel_email|channel_push` (default true), `template` (blank = the built-in default), `updated_by`, `updated_at`
- Run: `trigger` (`schedule`|`manual`), `slot` ("HH:MM" or ""), `run_date` (IST), `status` (`running`|`done`|`failed`), `sent_by`, `sent_by_user_id`, `channels` JSON, `manager_ids` JSON (null = all), `template`, `prepared`, `hods`, `error`, `claim_token` + `heartbeat_at` (which processor holds it), `started_at`, `finished_at`; **unique (`run_date`, `slot`) where `trigger='schedule'`** (`hod_reminder_run_unique_slot`)
- Delivery: `run` FK CASCADE (`deliveries`), `manager` FK `DepartmentManager` SET_NULL, `employee` FK SET_NULL, `name`, `pending`, `by_category` JSON, `text`, `whatsapp_status|email_status|push_status` (`pending`|`sending`|`sent`|`failed`|`skipped`|`off`) + `*_note`; unique (`run`, `manager`)

## Staff Chat

### ChatChannel
**Table name:** `chat_channels`

Either the single company-wide channel for a branch (`department=None`) or a per-department channel, created lazily on first access. Company channels are unique per branch; department channels are unique per department.

**Key fields:**
- `channel_type` — TextField, `choices=CHANNEL_TYPES` (company/department)
- `department` — ForeignKey → `Department`, `on_delete=CASCADE`, null/blank, related_name `chat_channels`
- `branch` — ForeignKey → `Branch`, `on_delete=CASCADE`, null/blank, related_name `chat_channels`
- `UniqueConstraint`s: one department channel per department; one company channel per branch; one legacy (pre-branch) company channel

### ChatMessage
**Table name:** `chat_messages`

One message in a `ChatChannel`, sent either by an `Employee` or (when `sender` is null) an HR-portal user identified by `sender_label`. Supports threaded replies.

**Key fields:**
- `channel` — ForeignKey → `ChatChannel`, `on_delete=CASCADE`, related_name `messages`
- `sender` — ForeignKey → `Employee`, `on_delete=CASCADE`, null/blank, related_name `chat_messages`
- `reply_to` — ForeignKey → `"self"`, `on_delete=SET_NULL`, null/blank, related_name `replies`
- ordering `["created_at"]`

### ChatReaction
**Table name:** `chat_reactions`

An emoji reaction by one employee on one chat message.

**Key fields:**
- `message` — ForeignKey → `ChatMessage`, `on_delete=CASCADE`, related_name `reactions`
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `chat_reactions`
- `emoji` — TextField
- `unique_together`: (`message`, `employee`, `emoji`)

## WhatsApp Integration

### WhatsAppMessageLog
**Table name:** `whatsapp_message_log`

One row per WhatsApp message (every catalogue type: documents, codes, alerts, approvals, Geo, visitors, gate, HoD reminders), whatever happened to it. Since 2026-11-06 it is also **the send queue** (an outbox): a non-code message is written `queued` and the dispatcher (`whatsapp_dispatcher.py`, every 10 s) sends it.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=CASCADE`, related_name `whatsapp_messages`
- `sent_by` — ForeignKey → `HRUser`, `on_delete=SET_NULL`, null/blank, related_name `whatsapp_messages_sent`
- `document_type` — TextField, a `whatsapp_catalog` key; `related_module` — the workflow behind a shared message
- `status` — TextField: `pending` (a code being sent, or a row from before the queue) | `queued` | `sending` | `sent` | `delivered` | `read` | `failed` | `expired` (too late to be useful, never sent) | `skipped` (quiet hours, opted out, daily limit, duplicate, switched off, cleared by HR); `error_message` holds the reason
- `message_text` (codes redacted), `provider_message_id`, `dedupe_key` (unique when not empty), `document_ref_id`
- Migration `0143_whatsapp_send_queue` (additive, all with database defaults): `kind` TextField (`code|requested|automatic|document`, "" on older rows), `priority` SmallInteger (default 5; code 0, document 3, requested 4, automatic 5, bulk 6), `send_after` / `expires_at` / `sent_at` DateTime null, `attempts` SmallInteger (default 0), `payload` JSON (default `{}`: a document's `media_url` / `filename` / `mime_type` or `build` + `build_args` + `base_url`, `contact`, `on_sent`, `batch`, the real `text` when the logged one is redacted)
- Migration `0169_meta_cloud_independent_otp` (additive): `template_name` Text (the Meta template it went as; "" before Meta), `pricing_category` Text (Meta's, from the webhook: `authentication|utility|marketing|service`), `billable` Boolean null, `delivered_at` / `read_at` DateTime null. `payload["params"]` holds a queued row's template variables (a row queued before Meta, without them, is skipped as legacy); a document waits as a `WhatsAppMediaAsset` and is uploaded to Meta at its turn.
- Indexes `(employee, document_type)`, `(status, -created_at)`, `(document_type, -created_at)`, `whatsapp_log_queue_idx (status, priority, send_after)`, `whatsapp_log_sent_at_idx (sent_at)`; ordering `["-created_at"]`

### WhatsAppSettings
**Table name:** `whatsapp_settings` — singleton (pk=1, `WhatsAppSettings.get()`), edited on WhatsApp Control.

- The OTP / feature / alert switches and timings (`otp_*_enabled`, `*_notifications_enabled`, `attendance_alerts_enabled`, `absent|late|four_punch|missing_punch_alert_enabled`, `geo_approval_enabled`, `disabled_approval_modules`, `password_login_enabled`, `otp_expiry_minutes`, `absent_extra_minutes`, `four_punch_lead_minutes`, `missing_punch_after_minutes`)
- Migration `0143`: `engine_enabled` Boolean (default true; master switch, codes included), `disabled_message_types` JSON list (default `[]`; types switched off one by one), `min_gap_seconds` (30), `max_per_hour` (60), `max_per_day` (200), `max_per_employee_per_day` (3), `quiet_hours_enabled` (true), `quiet_start` Time (21:00), `quiet_end` Time (07:00). Its data step set `four_punch_alert_enabled = false` on the existing row (owner decision: punch reminders off).
- Migration `0169`: `otp_enabled` Boolean (WhatsApp codes master, default true; independent of SMS), `template_overrides` JSON (`{type_key: template_name}`, default `{}`), `price_rates` JSON (`{category: rupees}`, default `{}` = the built-in India rates), `monthly_budget` Decimal null, `last_webhook_at` DateTime null (stamped by every signed webhook POST).

### WhatsAppTemplate
**Table name:** `whatsapp_meta_template` (migration `0169`)

The local mirror of the Meta message templates (filled by Templates -> create / Sync now and by the webhook's template events). A type is sent only while its template's row is `APPROVED`. `name`, `language` (unique together), `category` (`UTILITY|AUTHENTICATION|MARKETING`), `status` (`DRAFT|PENDING|APPROVED|REJECTED|PAUSED|DISABLED|IN_APPEAL|DELETED`...), `meta_id`, `parameter_format` (`named|positional`), `components` JSON (Meta's shape), `rejected_reason`, `quality_score`, `message_type` (the catalog type it was made for), `last_synced_at`, `created_by` ForeignKey → `HRUser` (SET_NULL), `created_at`, `updated_at`.

### WhatsAppOptOut
**Table name:** `whatsapp_opt_out` (migration `0143`)

An employee who gets no WhatsApp notifications or documents (codes they ask for still go). `employee` OneToOne → `Employee` (CASCADE, related_name `whatsapp_opt_out`), `reason` Text, `created_at`, `created_by` Text (the HR user's name).

### WhatsAppMessageTemplate
**Table name:** `whatsapp_message_template`

**Retired 2026-11-20 (kept, no migration; read by nothing):** the old per-type custom wording and its `is_enabled` switch. With the Meta Cloud API the wording is the approved template (`whatsapp_meta_template`).

**Key fields:**
- `document_type` — TextField, `unique=True`
- `meta_template_name`, `meta_language_code` — TextField
- `is_enabled` — BooleanField, default False
- `updated_at` — DateTimeField

## SMS one-time codes (api/models/sms.py; migrations 0123, 0169)

Codes go by WhatsApp and / or SMS (2Factor): two independent channels, each with its own master switch (2026-11-20). Setup and behaviour: `twofactor-sms-otp-integration.md`. The code table `employee_otp` (`EmployeeOtp`, shared by both channels) keeps only a salted HMAC of each code with its purpose, expiry, attempts counter, requesting IP, the number it was sent to, `code_length` and (migration `0169`) `channel` (`whatsapp` | `sms` | "" for older rows).

### SmsSettings
**Table name:** `sms_settings` — singleton (pk=1, `SmsSettings.get()`), edited on SMS Control.

**Key fields:**
- `otp_enabled` — BooleanField, default False (migration `0169`, set from the old `otp_channel`): the SMS codes master switch
- `otp_channel` — CharField, **deprecated 2026-11-20, never read** (kept, no migration)
- `otp_login_enabled`, `otp_reset_enabled`, `otp_activate_enabled` — BooleanField, default True (they apply while `otp_enabled` is on)
- `otp_expiry_minutes` (5, range 1–15), `resend_cooldown_seconds` (60, 30–600), `max_requests_per_hour` (5, 1–20, per employee), `max_attempts_per_code` (5, 3–10), `max_per_phone_per_hour` (5, 1–20, per mobile number across employee records) — PositiveSmallIntegerField
- `hourly_cap` (default 300), `daily_cap` (default 1500) — PositiveIntegerField, 1–10000, the hourly cap never above the daily one
- `price_per_sms` (Decimal null = ₹0.20), `monthly_budget` (Decimal null = no budget) — migration `0169`, for the estimate on SMS Control
- `updated_at` (null until somebody saves), `updated_by` — ForeignKey → `HRUser`, `on_delete=SET_NULL`

### SmsMessageLog
**Table name:** `sms_message_log`

One row per SMS attempt, written as `sent` before the call and corrected to `failed` afterwards, or `blocked` when a cap or the circuit breaker stopped it. It never holds the code, the message text, the auth key or a full phone number.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=SET_NULL`, related_name `sms_messages` (null for a test); `sent_by` — ForeignKey → `HRUser`, `SET_NULL` (who sent a test)
- `phone_masked` (`••••••3210`), `phone_hash` (keyed HMAC-SHA256 of the normalised number, so the per-number cap can count without storing the number)
- `purpose` — `login` | `reset` | `activate` | `test`; `provider` (`twofactor`); `status` — `sent` | `failed` | `blocked`
- `provider_message_id` (2Factor's session id), `error` (one plain sentence, at most 300 characters), `error_code` (`ip`, `auth`, `template`, `balance`, `number`, `timeout`, `hourly_cap`, `daily_cap`, `phone_cap`, `paused`, `dev_lock` ...), `requested_ip`, `created_at`
- Indexes on `(status, created_at)`, `(phone_hash, created_at)` and `(created_at)`; ordering `["-created_at", "-id"]`

## Endpoint Sharing (api/models/shared_endpoints.py; migrations 0122, 0131)

Four new tables behind Settings → Endpoint Sharing (super administrator only). What an endpoint may serve is the code catalog in `shared_datasets.py`; these tables hold the owner's choices. See `backend.md` Section 4.16.

### SharedEndpoint
**Table name:** `shared_endpoints`

**Key fields:**
- `slug` — unique, 3–60 lower-case letters, digits and hyphens, immutable (it is the public address `/api/shared/<slug>`); `name`, `description`
- `dataset` — key in the catalog (immutable); `fields` — JSON list of field keys, the only fields ever returned (the order is the response order)
- `locked_filters` — JSON object of filters a caller can never override
- `allow_no_origin` — BooleanField, default True (accept calls with no `Origin` header, such as servers); `enabled` — BooleanField, default True (a new endpoint serves nothing until it has a key)
- `page_size_default` (50), `page_size_max` (200, never above the dataset's), `rate_limit_per_minute` (60, 1–6000) — PositiveIntegerField
- `created_by`, `created_at`, `updated_at`

### SharedEndpointOrigin
**Table name:** `shared_endpoint_origins` — `endpoint` ForeignKey (CASCADE), `origin` (lower-case `scheme://host[:port]`, http only for localhost); unique `(endpoint, origin)`; at most 20 per endpoint.

### SharedEndpointKey
**Table name:** `shared_endpoint_keys` — `endpoint` ForeignKey (CASCADE), `label`, `prefix` (the 8 characters after `uks_`; not secret), `key_hash` (unique SHA-256 of the full key; **the key itself is never stored**), `created_by`, `created_at`, `category` (`CharField(12)`, default and `db_default` `''`, migration 0131: `'staff'` or `'production'` for every key made since; `''` = a key made before categories existed, unscoped, shown as `category: null`; the public call restricts every dataset to it), `expires_at` (NULL = a **permanent** key, never expires until revoked; shown as `permanent: true`), `revoked_at`, `last_used_at`, `last_used_ip`; at most 10 live keys per endpoint.

### SharedEndpointAccessLog
**Table name:** `shared_endpoint_access_logs` — `endpoint` ForeignKey (`SET_NULL`, so deleting an endpoint keeps its history), `endpoint_slug`, `key` ForeignKey (`SET_NULL`), `at`, `status` (HTTP code), `rows`, `origin`, `ip`, `duration_ms`, `error` (a short code such as `invalid_key`, `origin_not_allowed`, `rate_limited`). Kept 90 days. Indexes on `(endpoint, at)`, `(key, at)` and `(at)`.
## Email (Gmail Control)

Every email the HRMS sends goes through `email_service.send_email()` and is logged. Full write-up, setup and switch defaults: `gmail-integration.md`. The Gmail account itself stays in `PayrollSettings.smtp_*` (Settings → SMTP).

### EmailMessageLog
**Table name:** `email_message_log`

One row per email attempt (salary slip, offer letter, ID card, resignation letter, visitor arrival, rejection / interview invite, test email), success or not.

**Key fields:**
- `employee` — ForeignKey → `Employee`, `on_delete=SET_NULL`, null/blank, related_name `email_messages` (empty for candidates and other outside recipients)
- `recipient_name`, `recipient_email` — TextField (kept when the employee is deleted)
- `email_type` — TextField (a key of `email_catalog.TYPES`); `related_module` — TextField; `ref_id` — IntegerField null (SalarySlip.id, ScreeningCandidate.id, ...)
- `subject`, `message_text` (plain-text wording that went out), `attachment_name` — TextField
- `status` — TextField: `sent` (the mail server accepted it) | `failed` (an attempt that could not complete) | `blocked` (deliberately not attempted: switched off, dev machine, daily limit, SMTP not set up); `error_message` — TextField
- `sent_by` — ForeignKey → `HRUser`, `on_delete=SET_NULL`, null/blank, related_name `emails_sent`
- Indexes on `(employee, email_type)`, `(status, -created_at)`, `(email_type, -created_at)`; ordering `["-created_at"]`

### EmailSettings
**Table name:** `email_settings` — singleton (pk=1) of the Gmail Control switches: `emails_enabled` (master), `document_emails_enabled`, `visitor_emails_enabled`, `recruitment_emails_enabled` (all default True) and `daily_send_limit` (0 = no limit).

### EmailMessageTemplate
**Table name:** `email_message_template` — per-type `email_type` (unique), `subject`, `message_body` (blank = the catalog default) and `is_enabled`.

## Gmail Control (HR page)

All `@require_hr`, module `gmail_control` (view to read, edit to change or send). A branch login sees its own branch's rows.

- **GET `/api/gmail-control/overview?days=`** — totals, today / this month, per-module and per-type counts, daily series, recent failures, and the read-only Gmail configuration (password never included).
- **GET `/api/gmail-control/messages`** — history, newest first. Filters: `status`, `category`, `type`, `employeeId`, `search`, `dateFrom`, `dateTo`; `page` / `pageSize` for the paged shape.
- **GET `/api/gmail-control/employees`** — employee-wise email counts (`search`, paged).
- **GET / PUT `/api/gmail-control/settings`** — the switches and `dailySendLimit` (0-5000). Non-boolean switches or out-of-range limits are a 400 and nothing is saved.
- **GET `/api/gmail-control/templates`** — every email type with its subject, wording, defaults, variables, details table, a rendered preview (text and HTML), switch state and usage.
- **PUT `/api/gmail-control/templates/<type>`** — `subject`, `messageBody`, `isEnabled`. Unknown `{{placeholders}}`, an over-long subject (200) or text (5,000) are a 400.
- **POST `/api/gmail-control/templates/<type>/preview`** — renders unsaved wording with sample values.
- **POST `/api/gmail-control/test-email`** — `{ toEmail }`. Answers 200 with `ok` / `status` / `error` whether or not it went out (a missing address is a 400).

The senders behind the Documents, Visitors and Resume Screening pages keep their endpoints and response shapes; each now sends through the service, so a failure carries the service's reason (400 for a request that can't be done: no address, switched off, SMTP not set up; 502 when the mail server said no).

## Compensation — OT & Compensation Leave (api/models/payroll.py, attendance.py, core.py; migrations 0118, 0119, 0120, 0166)

### CompensationConfig
**Table:** `compensation_config` — singleton (pk=1, `CompensationConfig.get()`): `off_day_claims_from` (2026-12-02, migration 0211, db_default 2026-10-01: Sunday / holiday work valued by the system from this day), `allowance_enabled`, `allowance_effective_from`, `shift_enabled`, `shift_min_extra_minutes` (150), `relaxation_enabled`, `pay_enabled`, `windows_enabled`, `holiday_work_enabled`, `birthday_enabled`, `birthday_effective_from`, `updated_by`, `updated_at`. **Added (migration 0166):** `claims_from` — DateField, nullable: the effective date of the claim workflow (Type 1 by approved claim, Type 2 claimed, the birthday rule); the data step sets it to the IST day 0166 ran on the existing row; NULL (a row created later, a fresh install) = every day; read through `claims_apply_on(day)`; not editable through the API. `ot_quarter_rule` — BooleanField, default and `db_default` True: the Type 2 credit in quarters of the working shift from `claims_from` on (off = the last-punch ladder). "Birthday claims" are not stored: `birthday_enabled` and `claims_apply_on(day)`. The master switch stays `PayrollSettings.compensation_feature_enabled`. Migration 0119 seeds it (Type 2 on when the old `ot_detection_enabled` was on; a customised old threshold T becomes `shift_min_extra_minutes` = max(1, T-1), the default 60 becomes the owner's 150). Migration 0120 adds three partial unique indexes (additive, no column changes; it stops with a message naming the rows first if any row already violates one): one open (pending or approved) holiday-work claim per employee and work date, one ledger credit per claim, one `ot_shift` credit per OT record. **Added (migration 0204, 2026-11-30):** `ot_claims_from` — DateField, default and `db_default` 2026-11-01: from this day no automatic Type 1 allowance applies to any arrival, and Type 1 allowances / Type 2 shift values are claimed or assigned on a chosen date (`ot_claims_apply_on(day)`); read-only in the API (`claims.otClaimsFrom` of GET compensation/settings and compensation/config). **Added (migration 0205, 2026-12-01):** the expiry / claim-window rules `expiry_enabled` (true), `expiry_validity` ('month' | 'days'), `expiry_validity_days` (30), `expiry_carry_enabled` (true), `expiry_carry_from_day` (29), `expiry_carry_until_day` (2), `expiry_use_day_in_window` (true), `expiry_pending_survives` (true), `expiry_types` (JSON {otAllowance, otShift, holidayWork, balance}), `expiry_applies_from` (date, null) - every one with a database default equal to the owner's rule; edited in Settings -> Compensation -> `expiry` (see "Compensation — expiry / claim window (2026-12-01)").

### CompensationRule
**Table:** `compensation_rules` — editable rule rows. `kind` `allowance | shift`, `label`, `enabled`, `sort_order`; allowance: `min_extra_minutes`, `allowance_minutes`; shift: `until_minutes` (minutes after the OT day's midnight, null = no limit), `shifts`.

### HolidayWorkClaim
**Table:** `holiday_work_claims`. Since migration 0166 THE compensation claim of every kind (the table keeps its name and every column): `employee`, `work_date` (the claim's date for every kind), `shifts`, `reason`, `status` (`pending | approved | rejected`), `requested_by` (the HR user's or the employee's name), `reviewed_by / review_comment / reviewed_at`, `approval_trail` (workflow `holiday_work`), `created_at`.

**Added (migration 0166):**
- `kind` — TextField, choices `holiday_work` (Sunday / holiday work) | `ot_allowance` (OT late-in allowance) | `ot_shift` (OT shift credit) | `birthday` (Birthday credit) | `use_balance` (Use balance), default and `db_default` `holiday_work` (every existing row, and a row an older release inserts, is a holiday-work claim)
- `overtime_record` — ForeignKey → `OvertimeRecord`, nullable, `on_delete=SET_NULL`, related_name `claims` (ot_* kinds)
- `minutes` — IntegerField, nullable (ot_allowance: the allowance minutes)
- `raised_by_role` — TextField, choices `hr` | `employee`, default and `db_default` `hr`
- Constraints: `uniq_open_comp_claim` (employee, kind, work_date) where status is pending or approved, replacing `uniq_open_holiday_work_claim` (employee, work_date); `uniq_open_comp_claim_per_ot` (overtime_record) where pending or approved and the record is set. A rejected claim can be raised again.
- Model constants: `KIND_*`, `KIND_CHOICES`, `OT_KINDS`, `CREDIT_KINDS` (holiday_work, ot_shift, birthday), `OPEN_STATUSES`, `RAISED_BY_HR` / `RAISED_BY_EMPLOYEE`.

**Added (migration 0196, 2026-11-28, compensation days on a chosen date):**
- `hr_step` — BooleanField, default and `db_default` false: a date HR chose on the calendar; the row follows the approval workflow `compensation_placement` (the Department Head, then HR) instead of `holiday_work` (`approval_workflow_key` property; `approval_workflow.routed_key`).
- `use_date` — DateField, nullable: a CREDIT claim (holiday_work / ot_shift) placed at once — the day its compensation is taken on (approval writes the credit, a debit of `use_shifts` dated `use_date`, and relaxes that day). Null on every other row (a use_balance claim's day off stays `work_date`).
- `use_shifts` — DecimalField(3,2), nullable: how much of that credit goes on `use_date` (the rest stays in the balance).
- `source_claim` — ForeignKey → `HolidayWorkClaim` (self), nullable, `on_delete=SET_NULL`, related_name `placements`: the approved credit a use_balance placement comes from (left to place = its shifts less the open placements naming it).
- Properties: `approval_workflow_key`, `placed_at_once`.

**Added (migration 0204, 2026-11-30, OT claims on a chosen date):** constraint `uniq_open_ot_allowance_per_day` (employee, use_date) where kind = `ot_allowance`, status pending or approved and use_date is set: at most one open Type 1 allowance placed on a day. An `ot_allowance` claim now may carry `use_date` (the chosen day it applies on; null = a legacy claim applying to the next working day after the OT date); an `ot_shift` claim raised by the employee on a chosen date is `hr_step` with `use_date` / `use_shifts` = its whole value. See "Compensation — OT claims on a chosen date (2026-11-30)".

### BirthdayCompensationUse
**Table:** `birthday_compensation_uses` (migration 0186, 2026-11-25). One placement of a worked birthday's 1.00 day of Birthday Compensation: `employee` (FK, CASCADE, related_name `birthday_compensation_uses`), `birthday` (the celebrated date it comes from), `use_date` (always in the birthday's month), `portion` (`full | first_half | second_half`), `days` (1.00 | 0.50, check `bday_use_days_full_or_half`), `status` (`pending | approved | rejected | withdrawn`), `reason`, `raised_by_role` (`employee | hr`), `requested_by`, `approval_trail` (JSON, workflow `birthday_compensation`), `hod_reviewed_by / _at / hod_review_comment`, `hr_reviewed_by / _at / hr_review_comment`, `withdrawn_by / withdrawn_at`, `created_at`, `updated_at`. Indexes `bday_use_emp_birthday` (employee, birthday), `bday_use_date_status` (use_date, status). Constraints `uniq_bday_use_first_half` / `uniq_bday_use_second_half`: one open (pending / approved) use of each half of a date per employee (a full day covers both halves, so it conflicts with any other open use of that date; first + second half of one date are allowed). A pending or approved use holds its days against the birthday's 1.00; what is left when the birthday month ends lapses. The attendance engine reads the APPROVED ones (`compensation_engine.CompContext.birthday_uses`).

### CompensationLedger
**Table:** `compensation_ledger`. The compensation balance: `employee`, `entry_type` (`credit | debit`), `shifts`, `date`, `source` (`holiday_work | ot_shift | birthday | legacy_credit | redemption`; `birthday` added 2026-11-19, a value only), `claim` (FK to the claim), `overtime_record`, `note`, `created_by`. A credit comes from an approved claim of a credit kind (or a migrated legacy credit); a debit is HR redeeming (claim null) or an approved `use_balance` claim (claim set). Constraints: one credit per claim (`uniq_ledger_credit_per_claim`), one `ot_shift` credit per OT record, and **one debit per claim** (`uniq_ledger_debit_per_claim`, migration 0166: entry_type debit and claim set). Balance = credits + still-available legacy `CompensationLeaveCredit` rows − debits (a debit that only mirrors a legacy credit being used is not subtracted twice). **Added (migration 0205, 2026-12-01):** source `expired` (a value only: the unused remainder of a credit whose claim window ended, written by the nightly expiry job, counted like any debit), `expires_entry` (FK -> compensation_ledger, SET_NULL, related_name `expiries`) and `expires_leave_credit` (FK -> compensation_leave_credits, SET_NULL): the credit an `expired` debit takes the remainder of (an expired legacy credit keeps status available; its expired debit cancels it in the balance).

### Changed models
- **OvertimeRecord** (2026-12-02, migration 0211) — `ot_type` gains `off_day`: one row per worked Sunday / holiday / off Saturday (staff, from `CompensationConfig.off_day_claims_from`), `suggested_shifts` = the system value; hidden from `OvertimeRecord.objects` (read with `OvertimeRecord.all_objects`): see "Sunday / holiday work as Type 2 items".
- **OvertimeRecord** — gained `ot_type` (`legacy | allowance | shift`), `allowance_minutes`, `suggested_shifts`, `shifts`, `claim_date`, status `auto` (Type 1); an assigned Type 2 record keeps status `announced` (+ `compensation_type` `relaxation | pay`).
- **CompensationDayAnnouncement** — gained `kind` (`day` legacy exemption | `late_in` | `early_out`) and `allowed_time`.
- **AttendanceDayRecord** — gained `compensation_kind`, `compensation_minutes`, `compensation_note`, `ot_extra_minutes` (all with DB defaults).
- **DepartmentManager** — `can_approve_compensation` (default true), the eighth approval switch.
- **PayrollSettings** — `ot_detection_enabled` / `ot_threshold_minutes` are legacy mirrors of the Compensation tab (see above); the master switch is unchanged. Migration 0166 adds the staff next-morning cut-off (`staff_next_morning_enabled`, `staff_next_morning_cutoff`, `staff_next_morning_from`; see *Settings & Configuration → PayrollSettings*).
- **OvertimeRecord** (2026-11-19, no column change) — a record that has a claim of any status is never updated or pruned by detection again; from `claims_from` with the quarters rule on a Type 2 record's `suggested_shifts` is the quarters credit and a Type 1 record covers everything below a quarter; an approved `ot_shift` claim sets it `announced` / relaxation with no `claim_date`.
- **AttendanceDayRecord** (2026-11-19, no column change) — from `claims_from` a birthday's `compensation_kind = "birthday"` means paid birthday leave (no punch); today's birthday with no punch yet is stored with `provisional_until` = next midnight IST until it is decided.

## Gate Pass, Visitors & Tea Break (api/models/gate.py; migrations 0162, 0163, 0164)

All three migrations are additive (new tables; new columns nullable or with `db_default`; indexes; choice lists), so a backend still running the previous release keeps working against the new schema. Gate and visitor data has no link to attendance or payroll.

### GateDevice (changed)
**Table name:** `gate_devices` — one gate login (a gate PC or tablet). Existing: `name`, `branch` (FK), `username` (unique, matched case-insensitively), `password_hash` (bcrypt, the only sign-in check), `is_active` (the switch), `login_token` (the old per-gate link, now only a hint), `created_by`, `created_at`, `last_login_at`.

**Added (migration 0162):**
- `password_encrypted` — TextField, nullable. The current password, Fernet-encrypted with a key derived from `JWT_SECRET`, for HR's View password. Null = set before 18 Nov 2026 (cannot be shown until a new one is set). Never part of a list, detail or file.
- `location`, `notes` — TextField, nullable
- `allow_outpass`, `allow_tea_break` — BooleanField, default and `db_default` True: what the gate may scan (gate passes out and back; tea-break codes)
- `updated_at` — DateTimeField, nullable; `updated_by` — TextField, nullable. Stamped by every HR change; a change also ends a sign-in lock of the username.

### GateSession (new)
**Table name:** `gate_sessions`

One signed-in gate monitor screen. The gate's token carries `gsid` = `sid` of one row, so one screen (Sign out) or all of a gate's screens (HR) can be signed out.

**Key fields:**
- `gate` — ForeignKey → `GateDevice`, `on_delete=CASCADE`, related_name `sessions`
- `sid` — TextField, unique (a random hex id; never sent in any payload)
- `device_label`, `user_agent` — TextField, default ""; `ip_address` — TextField, nullable
- `created_at` — auto; `last_seen_at` — nullable, touched at most once a minute
- `revoked_at` — nullable; `revoked_reason` — nullable: `logout` | `password_changed` | `hr_signed_out` | `deactivated` | `username_changed`
- Index on `(gate, revoked_at)` (`gate_sessions_gate_rev_idx`)

### GateLoginAttempt (new)
**Table name:** `gate_login_attempts`

One row per gate sign-in attempt (the shared `/gatemonitor` sign-in and the old kiosk sign-in), for the 5-wrong-tries-in-15-minutes lock. Never holds a password.

**Key fields:** `username` (trimmed, lower-cased), `ip_address` (nullable), `success` (default False), `created_at`; index on `(username, created_at)` (`gate_login_att_user_idx`).

### OutpassGateScan (changed)
**Table name:** `outpass_gate_scans` — one row per gate scan, allowed or denied.
- `result` gains the choice `not_allowed_here` ("Not allowed at this gate"): the gate is set not to take that kind of code (migration 0162, choices only).
- `scan_type` gains the choice `tea` (migration 0164, choices only): a tea-break code refused at a gate with tea breaks switched off. Such a row is always denied; the gate records show it as a denied tea-break attempt, never as an exit, and the Report Center and MD readers of `scan_type` treat it the same way.
- Index on `(gate, scanned_at)` (`outpass_gate_scans_gate_idx`).

### TeaBreakLog (changed)
**Table name:** `tea_break_logs` — index on `out_at` (`tea_break_logs_out_at_idx`, migration 0162). No column change.

### VisitorVisit (changed)
**Table name:** `visitor_visits` — one visit of a `Visitor` (the person, by phone).

**Added (migration 0162):**
- `source` — TextField, choices `qr` (QR self check-in) | `hr` (registered by HR) | `reception` (registered at a desk), default and `db_default` `qr`
- `checked_in_by` — TextField, nullable: the HR user's or desk's name (null for a QR check-in)
- `checked_out_at` — DateTimeField, nullable; `checked_out_by` — TextField, nullable; `checkout_source` — TextField, nullable (`hr` | `reception`)
- `company`, `vehicle_number`, `id_proof_type`, `badge_number`, `notes` — TextField, nullable
- `people_count` — PositiveSmallIntegerField, default and `db_default` 1
- Index on `visited_at` (`visitor_visits_visited_idx`)

**Added (migration 0163):**
- `checked_in_desk` — ForeignKey → `ReceptionDevice`, nullable, `on_delete=SET_NULL`, related_name `checked_in_visits` (a walk-in registered at that desk)
- `checked_out_desk` — ForeignKey → `ReceptionDevice`, nullable, `on_delete=SET_NULL`, related_name `checked_out_visits`. Deleting a desk never deletes a visit; the `checked_in_by` / `checked_out_by` text keeps its name.

### ReceptionDevice (changed)
**Table name:** `reception_devices` — one reception desk login. Existing: `name`, `branch`, `username`, `password_hash`, `is_active`, `login_token`, `created_by`, `created_at`, `last_login_at`.

**Added (migration 0163):** `password_encrypted` (nullable; the same scheme and rules as the gate's), `location`, `notes`, `updated_at`, `updated_by` (all nullable).

### ReceptionSession (new)
**Table name:** `reception_sessions` — one signed-in reception desk screen; the desk's token carries `rsid` = `sid` of one row. The same columns and revoke reasons as `gate_sessions`, with `desk` (ForeignKey → `ReceptionDevice`, CASCADE, related_name `sessions`) instead of `gate`; index on `(desk, revoked_at)` (`reception_sessions_desk_idx`). Migration 0163.

### ReceptionLoginAttempt (new)
**Table name:** `reception_login_attempts` — one row per desk sign-in attempt, like `gate_login_attempts` (kept apart: a username is unique per table, so a desk and a gate may share one). Index on `(username, created_at)` (`reception_login_att_user_idx`). Migration 0163.

## Salary Slip page - standalone slips (api/models/salary_slip_center.py, api/salary_slip_center/; migration 0170)

Additive (two new tables). Permission key `salary_slip_center` (API prefix `salary-slip-center/`, route `/hr/salary-slip`). No link to `Payroll` / `SalarySlip` in either direction.

### StandaloneSalarySlip (`standalone_salary_slips`)
`employee` (FK, CASCADE), `month`, `year` (unique together), `kind` (`staff` | `production`), `slip_number` (`SSL/<code>/<yyyy>/<mm>`), `figures` (JSON: the whole worked-out slip - employee, period, rate, days, earnings, deductions, net, statement columns, calendar, notes, options), `gross`, `deductions`, `net` (12,2), `options` (`{"statutory", "lateDeductions", "advances"}`), `counted_to` (date), `generated_at`, `generated_by` (FK HRUser, SET_NULL) + `generated_by_name`.

### StandaloneSalaryHold (`standalone_salary_holds`)
`employee`, `month`, `year` (unique together), `reason`, `held_at`, `held_by` (FK HRUser, SET_NULL) + `held_by_name`. A row = on hold for that month.

### Endpoints (`/api/salary-slip-center/...`, HR only, branch-scoped)
| Method | Path | What |
|---|---|---|
| GET | `employees?month=&year=` | every employee (active and inactive) with `category`, `status`, department / designation / unit, `isNewJoiner`, hold, salary, `payIssue`, `bankAccountMasked`, `bankIssue`, the saved `slip` summary; plus `departments`, `designations`, `units`, `canEdit`, `defaultOptions`, `inProgress` |
| GET | `preview?month=&year=&employeeId=&statutory=&late=&advances=` | the month worked out now, not saved (`{"result": SlipResult}`) |
| GET | `slip?month=&year=&employeeId=` | the saved slip (404 when not generated) |
| POST | `generate` `{month, year, employeeIds (max 50), options}` | work out and save; `{"generated": [...], "skipped": [{employeeId, code, name, reason}]}` (edit) |
| POST | `hold` `{month, year, employeeIds, hold, reason}` | Hold / Release (edit) |
| GET | `bank-check?month=&year=&ids=` | `{"included", "total", "leftOut": [{..., reason}]}` |
| GET | `download/slips?...&ids=&layout=single\|double` | PDF (409 `missing` when a slip is not generated) |
| GET | `download/statement?...&ids=&fmt=pdf\|xlsx` | Salary Statement |
| GET | `download/bank-file?...&ids=` | bank template .xlsx (audited) |

## Missed Payroll (api/models/missed_payroll.py, api/missed_payroll/; migration 0178)

Additive: one new table and one new column on `payrolls`. Permission key `missed_payroll` (API prefix `missed-payroll/`, route `/hr/missed-payroll`; follows `payroll` until a role sets it).

### Payroll.source (`payrolls.source`, TEXT NOT NULL DEFAULT '')
`""` = written by the regular Staff / Production Payroll; `"missed_payroll"` = written by Done on the Missed Payroll page. Such a row: is in the month's records, totals and Salary Statement (remark `MISSED PAYROLL`, or `MISSED PAYROLL, PAID dd-mm-yyyy`); is left out of the month's Mark as Paid (`payroll_month_workflow.mark_paid`, `production_period_workflow.mark_paid`) and of every bank file built on the payroll pages (`isBankFileEligible`, `periodBankRows`); is never worked out again by `_generate_staff_payroll` / `_generate_production_payroll` (PayrollSkip `MISSED_PAYROLL_OWNS`); refuses PATCH `/api/payroll/<id>` and Hold (409 "managed on the Missed Payroll page"); counts as FINAL production coverage (`production_coverage.spans_for_employees`). Every payroll row JSON (`payroll_flags`) adds `source` (null or "missed_payroll").

### MissedPayroll (`missed_payrolls`)
`employee_id` FK, `kind` staff|production, `month`, `year` (unique employee+kind+month+year), `category` (not_generated | no_salary | on_hold | new_joiner | not_cleared | inactive, as generated), `replaces_payroll_id` (the held / parked / earlier row Done replaces; NULL = a new row), `payroll_id` (the month's row after Done), `figures` JSON (`payroll` + `slip`: every value the regular engine produced, `advanceDetails`, `payRanges`, `gross` = E salary, `deductions`, `net`, `replaces`), `gross` / `deductions` / `net`, `status` generated|cleared|done|paid, `generated_at/by`, `regenerated_at`, `cleared_at/by`, `done_at/by`, `paid_at/by`, `paid_on`.
Figures: `_generate_staff_payroll(emp, month, year, allow_locked=True)` / `_generate_production_payroll(..., allow_locked=True)` (new kwarg, dry runs only) inside a transaction that is always rolled back. Production: the month's days no payroll row pays (final, draft or staff month; up to yesterday), one row `period_start..period_end` = the calendar month with `paid_ranges` = those days and the worker's cycle (Monthly when none); a parked new joiner: their row's own period via `plan_period`. Production needs the month ended; staff the month started.
Done (`engine.write`, run slot `payroll_progress`, atomic per employee): the row it replaces must be unchanged (or, with no replaced row, the month still has no row for them; production: the unpaid days unchanged), then Payroll + SalarySlip get the saved values, `status` paid (Cleared), `on_hold`/`new_joiner_parked` false, `released_from` NULL, `source` missed_payroll, hold / added stamps; the advance repayments in `advanceDetails` are marked processed once (`_mark_repayments_processed`). Paid: `payment_status` paid + `payment_paid_at/by`; staff get `notify_salary_paid` (dedupe per employee-month).

### Endpoints (`/api/missed-payroll/...`, HR only, branch-scoped; GET = view, POST = edit)
- `GET employees?kind=staff|production&month=&year=` -> `{kind, month, year, periodLabel, monthStart, monthEnd, monthStarted, monthEnded, mainGenerated, mainFinalized, mainPaid, canEdit, wholeCompany, summary{total, active, inactive, byCategory, byStatus, netByStatus}, categories, departments, units, employees[{id, code, name, status, departmentId, department, designationId, designation, branchId, unit, joinDate, salary, payCycle, bankIssue, category, categoryLabel, reason, detail, payroll{id, net, cleared, onHold, newJoinerParked, paymentStatus, periodStart, periodEnd, payCycle, source}|null, entry{id, status, category, gross, deductions, net, payRanges, payDays, replacesPayrollId, payrollId, generatedAt/By, clearedAt/By, doneAt/By, paidAt/By, paidOn}|null, canGenerate, cannotGenerate, payDays{ranges, text, days, worked}|null}]}`. Staff: not_generated (active, salary set, no row), no_salary, on_hold, new_joiner (parked or join in month), not_cleared (in the payroll, status pending: check only), inactive (punched / day record with shifts in the month, or a row); a row released and paid separately, a Done row, a Cleared payroll row or a join after the month is not listed. Production: workers who worked (punch or day record with shifts) on days no payroll pays, a parked row ending in the month, or an uncleared period row ending in the month.
- `GET entry?id=` -> `{entry, employee, kind, month, year, periodStart, periodEnd, earnings, deductions, statement, summary, days, notes}`.
- `POST generate {kind, month, year, employeeIds (<=20)}` -> `{generated[{employeeId, employeeCode, name, entryId, net, gross}], skipped[{..., reason}]}`; `POST clear | unclear | discard | done {kind, month, year, employeeIds}` and `POST paid {..., paidOn}` -> `{done, refused[{employeeId, employeeCode, name, reason}]}` (+ `notified` for paid). Clear needs approval `payroll_mark_cleared`; Done `payroll_finalize` and a whole-company login (403); Paid `payroll_mark_paid`, whole company, paidOn <= today. 409 while a payroll run holds the slot.
- `GET bank-check|download/report|download/statement(fmt=pdf|xlsx)|download/bank-file ?kind&month&year&ids=` (entries only; the bank file pays Done, not paid, with account + IFSC, NET > 0; 409 when nobody). Statement rows come from `payroll_statement_views._staff_values / _production_values` with the saved figures, plus `Why missed` and `Status` columns.
Audit module `payroll`. Tests `api/tests_missed_payroll.py`.

## Employees -> Investigation (api/models/investigation.py, api/investigation/; migration 0179)

Additive (two new tables). Permission key `employees.investigation` (API prefix `employee-investigation/`, route `/hr/employees/investigation`; follows `employees.status` until a role sets it).

### InvestigationSettings (`employee_investigation_settings`, one row pk=1)
`auto_enabled` (default true), `auto_days` (30: the Auto Trigger acts after MORE than this), `last_run_at`, `last_run_summary` JSON `{ran, at, day, inactivated, employeeIds}`, `updated_by`, `updated_at`. Read without creating (`service.settings_row`).

### EmployeeInvestigation (`employee_investigations`)
Every decision: `action` inactivated | auto_inactivated | kept_active | reactivated, `employee_id`, `spell_start` (first day away of the absence it is about), `last_attended`, `absent_days`, `calendar_days`, `bucket` "15"|"30"|"auto", `reason`, `by`, `at`, `details` JSON (gapDays, leaveDays, workingDays, coveredByLeave, neverAttended). A kept_active / reactivated decision holds while `spell_start` equals the current spell's start.

### Rules (`investigation/engine.py`, read-only)
Attended day = any punch (AttendanceLog), or an AttendanceDayRecord present/half_shift with shifts > 0 that is On-Duty (`primary_source`) or a manual day without compensation marker and not an approved Casual Leave date. Spell = last attended day + 1 .. yesterday (calendar days); never attended = from the join date (read with `join_date_of(decode_serial=True)`; a date after today = none). No-data day = a non-Sunday, non-holiday day on which fewer than 1 in 10 of the employee's unit's active employees punched (units under 5 never judged); `absent_days` = calendar days - no-data days. Lists: 15-29 / 30+. Approved leave (`hr_analytics.collect.approved_leave`) on every working day of the spell = `covered_by_leave`. Auto Trigger (nightly 01:00 IST, `investigation/scheduler.py`, switch): active, absent_days > auto_days, not covered by leave, not kept active for this spell, not never-attended -> `status` inactive + decision `auto_inactivated` (by "Auto Trigger") + one Activity Logs line.

### Endpoints (`/api/employee-investigation/...`, HR only, branch-scoped lists; GET = view, POST/PUT = edit)
`GET summary` {d15, d30, tonight, autoEnabled}; `GET list?bucket=15|30&kind=all|staff|production` {bucket, kind, asOf, counts, settings, employees[{id, code, name, kind, status, department, designation, unit, phone, joinDate, lastAttended, awayFrom, calendarDays, absentDays, noDataDays, workingDays, leaveDays, coveredByLeave, neverAttended, bucket, decision, keptActive, autoTonight, autoWhyNot}]}; `GET auto?kind=` {settings, tonight[row], history[decision + employee + since]}; `GET detail?employeeId=` {employee, decisions, calendarFrom, calendar[{date, kind leave|half_leave|holiday|sunday|no_data|leave_pending|absent, holiday}], leaves, casualLeaves, punches}; `POST inactivate|keep-active {employeeIds (<=200), reason 3-500, bucket}`, `POST reactivate {employeeIds, reason}` -> {done, refused}; `PUT settings {autoEnabled}` (403 for a unit login). Activity Logs module `employees`. Tests `api/tests_employee_investigation.py`.

## Settings -> Auto-Reject Requests (api/models/request_auto_reject.py, api/request_auto_reject/; migration 0180)

Additive (two new tables). Permission key `settings.request_auto_reject` (API prefix `request-auto-reject/`, tab `/hr/settings?tab=request_auto_reject`; follows `settings` until a role sets it). Owner 2026-11-24: every waiting request nobody decided within N days (default 45) of being SUBMITTED is rejected automatically; resignations never.

### RequestAutoRejectSettings (`request_auto_reject_settings`, one row pk=1)
`enabled` (default true), `days` (45; 7-365), `last_run_at`, `last_run_by` ("" = nightly), `last_run_result` JSON `{ran, at, day, days, trigger, runBy, branchId, rejected, byKind, skipped, attendanceSkipped, failed, failures[{kind, id, error}]}`, `updated_by`, `updated_at`. Read without creating (`service.settings_row`).

### AutoRejectedRequest (`auto_rejected_requests`)
One row per request rejected automatically: `kind` (approval workflow key), `request_id`, `employee_id` (SET_NULL) + `employee_code` / `employee_name` snapshot, `branch_id` (the Requests hub's scope: the employee's branch, an On-Duty request's own), `what` / `summary` (the hub's words), `submitted_at`, `days_waited`, `days_setting`, `remark`, `trigger` nightly | run_now, `run_by`, `rejected_at`, `effects` JSON (`notified`, `voidedPunches`, `trackingEnded`, `attendance` written | skipped | failed + `attendanceNote`, `voidedWith {kind, id}` on the row of an On-Duty punch voided with its request).

### Rules (`engine.py` read-only, `service.py`)
Kinds = the Requests hub's (`hr_requests_views.KINDS`: model, waiting statuses, extra filter, scope) minus `resignation`, in the order leave, permission, casual_leave, missing_punch, on_duty, on_duty_punch, attendance_correction, holiday_work, outpass (source manual), request (pending / in_review / more_info), advance. Due = `created_at` before 00:00 India time of (today - days): submitted 10 Oct with 45 days waits on 24 Nov (45 days) and is rejected in the run of 25 Nov. Each request in its own transaction with `select_for_update` and a re-check (still waiting, still due); a failure is logged in `failures` and the run goes on. Rejection = the module's own rejected status and stamps (trail entry `{role "hr", decision "rejected", by "Automatic rejection", auto true, at, comment, runBy?}` where the model keeps a trail; reviewer / approver fields "Automatic rejection", role "hr") and every side effect of the manual path except WhatsApp: On-Duty voids its waiting punches and ends geo tracking; Casual Leave writes the day's verdict (`_write_attendance_for_cl`) unless `attendance_edit.lock_refusal` (Payroll Done) - then skipped and recorded; compensation claim runs `after_claim_decided` on commit; advance gets an `AdvanceDecision` row. The employee gets the manual rejection's notice + push only: `push_messages.announce` with `whatsapp_approvals.decision_message` / `whatsapp_notifications.geo_session_rejection` / `geo_punch_rejection` (same type, variables, dedupe key; approver "Automatic rejection"). Remark: "Automatically rejected: no decision within 45 days of being submitted (submitted 3 Oct 2026)." Nightly 01:30 IST (`scheduler.py`, apps.py; does nothing while switched off; one Activity Logs line `user_type system`).

### Endpoints (`/api/request-auto-reject/...`, HR only; GET = view, PUT / POST = edit)
`GET config[?days=N]` {enabled, days, limits{min, max, default}, runAt, lastRunAt, lastRunBy, lastRun, updatedBy, updatedAt, canChange, canRun, branchScoped, kinds[{key, label}], neverRejected, due{total, byKind, items[{key, kind, kindLabel, id, employee{id, code, name, branch}, what, summary, submittedAt, submittedOn, daysWaiting, voidedWith?}] (oldest first, max 300), truncated, days, saved}} - `due` in the caller's branch scope, `?days=` previews an unsaved number; `PUT config {enabled?, days?}` (400 `{error, errors}`; 403 for a unit login or without edit; Activity Logs module `settings` "Auto-Reject Requests: switched off; days 45 -> 30"); `POST run-now` -> {summary, config} (the saved days, whatever the switch says; a unit login rejects only its unit's requests; Activity Logs "Auto-Reject Requests run now: N waiting request(s) rejected (...)"); `GET history?page=&pageSize=&kind=&trigger=` {items[{id, kind, kindLabel, requestId, employee, what, summary, submittedAt, daysWaited, daysSetting, remark, rejectedAt, trigger, runBy, by, effects, effectsText}], page, pageSize, total, pages} (branch-scoped). Tests `api/tests_request_auto_reject.py`.

## Payroll Excess / Detection (api/models/payroll_excess.py; migrations 0171, 0172)

### PayrollExcessEntry (`payroll_excess_entries`)
`employee`, `month`, `year` (production: the month the period ends in), `pay_cycle`, `period_start`, `period_end` (NULL for staff), `kind` (`excess` | `detection`), `amount` (> 0), `remark`, `source` (`manual` | `bulk` | `migrated`), `status` (`active` | `removed`, never deleted), `created_by` / `_name`, `created_at`, `updated_by` / `_name`, `updated_at`.

### PayrollExcessHistory (`payroll_excess_history`)
`entry`, `employee`, month / year / period fields, `kind`, `action` (`added` | `changed` | `removed`), `previous_amount`, `new_amount`, `remark` (mandatory), `source`, `actor` / `actor_name`, `at`, `payroll_net_before`, `payroll_net_after`.

### Endpoints (HR, branch-scoped)
| Method | Staff (key `salary`) | Production (key `production_payroll.salary`, `?cycle=&periodStart=&periodEnd=`) | What |
|---|---|---|---|
| GET | `payroll-excess/month?month=&year=` | `production-payroll-excess/period` | department-wise breakdown, summary, employee picker with eligibility |
| POST | `payroll-excess/entries` | `production-payroll-excess/entries` | add for one or more employees `{kind, amount, remark, employeeIds}` |
| PATCH | `payroll-excess/entries/<id>` | `production-payroll-excess/entries/<id>` | change the amount `{amount, remark}` |
| POST | `payroll-excess/remove` | `production-payroll-excess/remove` | `{entryIds, remark}` |
| GET | `payroll-excess/history` | `production-payroll-excess/history` | filters month / period, department, employee, kind, action; paginated |
| GET | `payroll/not-included?month=&year=` | `payroll/production/not-included` | who is not in the payroll, and why |
| GET | `payslips/staff?month=&year=` (+ `/pdf?ids=&layout=`) | `payslips/production` (+ `/pdf`) | the payroll's payslips with their printed lines |

## Factory Employees (api/models/factory.py; migration 0173)

`Employee.is_factory` (bool, `db_default` false), `Employee.factory_label` (FK `FactoryLabel`, SET_NULL). `FactoryLabel` (`factory_employee_labels`): `name` (unique, case-insensitive), `color` (#rrggbb), `description`, `sort_order`, `created_by_name`, timestamps.

| Method | Path (`/api/`, key `employees.factory`) | What |
|---|---|---|
| GET | `employees/factory?status=&labelId=&search=&departmentId=&designationId=&employmentType=` | rows (label, department, designation, unit, salary, pay cycle, current shift, payrollIssue), labels with counts, counts, canEdit |
| POST | `employees/factory` | create a new employee (the employee create body + `labelId`) as a factory employee |
| GET | `employees/factory/candidates?search=` | employees not in Factory Employees yet (max 50) |
| POST | `employees/factory/add` / `remove` / `label` | `{employeeIds, labelId?}` mark, unmark (still an employee), set the label |
| GET, POST | `employees/factory/labels` | list / create a label |
| PATCH, DELETE | `employees/factory/labels/<id>` | edit / delete (409 while carried, `?unassign=1` clears it first) |
| GET | `employees/factory/<id>/history` | the employee's audit trail |
| GET | `employees/factory/shifts` | every existing shift with its factory employees, and who has none |
| POST | `employees/factory/shifts/plan` / `apply` / `remove` | the Manage Shifts planner for factory employees (`plan` is read-only); `remove {employeeIds, lastDay?}` |
| POST | `employees/factory/payroll` | `{employeeIds, category, payCycle, salaryAmount?, salaryBreakup?, salaryPerShift?, confirm?, reason?}`: Staff Payroll (monthly) or Production Payroll Weekly / BiWeekly / Monthly |

## On-Duty tracking alerts (api/models/geo_tracking.py; migration 0175)

`GeoTrackingAlert` (`geo_tracking_alerts`): one episode of an automatic tracking alert (geo_tracking/alerts.py). `track` (FK DutyTrack, CASCADE), `employee` (FK), `kind` (`location_off` | `permission_restricted` | `background_restricted` | `tracking_failure` | `missing_punch` | `punch_reminder`), `key` ("" | `first` | `day` | a reminder's wait `YYYY-MM-DDTHH:MM`), `detected_at`, `last_seen_at`, `detail` (JSON: since, permission, punches, anchor ...), the employee stage (`employee_sent_at`, `employee_push`, `employee_notification` FK Notification SET_NULL, `employee_whatsapp`, `employee_whatsapp_log` FK WhatsAppMessageLog SET_NULL), the Department Head stage (`hod` FK Employee, `hod_sent_at`, `hod_push`, `hod_notification`, `hod_whatsapp`, `hod_whatsapp_log`), `resolved_at`, `resolution` (`fixed` | `track_ended` | `day_over` | `alerts_off`), `created_at`. Partial unique index `uniq_open_geo_alert` (track, kind, key) WHERE resolved_at IS NULL. Outcome codes: `made`, `queued`, `off`, `master_off`, `not_recipient`, `not_configured`, `not_sent`, `duplicate`, `no_head`, `error`.

`GeoTrackingSettings` gains (all `db_default`): `alerts_enabled` (true), `alert_debounce_minutes` (2), `alert_hod_enabled` (true), `alert_hod_grace_minutes` (15), `alert_cooldown_minutes` (30), `missing_first_punch_minutes` (30), `punch_check_time` (19:00), `punch_reminder_minutes` (180); on `GET/PUT /api/tracking/settings` as `alertsEnabled`, `alertDebounceMinutes`, `alertHodEnabled`, `alertHodGraceMinutes`, `alertCooldownMinutes`, `missingFirstPunchMinutes`, `punchCheckTime` ("HH:MM"), `punchReminderMinutes`.

`WhatsAppSettings` gains six booleans, default false: `geo_location_off_enabled`, `geo_permission_restricted_enabled`, `geo_background_restricted_enabled`, `geo_missing_punch_enabled`, `geo_punch_reminder_enabled`, `geo_tracking_failure_enabled` (`whatsapp-control/settings` keys `geoLocationOffEnabled` ... `geoTrackingFailureEnabled`, group `geo_alerts`). Phone kinds (Phone Notify Control `mobile-app/messages/controls`): `geo_location_off`, `geo_permission_restricted`, `geo_background_restricted`, `geo_missing_punch`, `geo_punch_reminder`, `geo_tracking_failure` (group `tracking`, audience `employee_hod` / `employee`).

| Method | Path (`/api/`) | What |
|---|---|---|
| GET | `tracking/live/alerts?status=open\|all&days=1-31&kind=&employee=&page=&pageSize=` (key `geo_attendance.live_map`, branch-scoped) | `{results: [{id, kind, kindLabel, summary, trackId, sessionId, destination, employeeId, employeeName, employeeCode, department, detectedAt, lastSeenAt, resolvedAt, resolution, resolutionLabel, open, waiting, escalates, hodDueAt, stages: [{stage: employee\|hod, recipientName, sentAt, push: {outcome, label, status, error}, whatsapp: {...}}]}], total, page, pageSize, open, openByKind, kinds, settings}` |

## Employee apps — approval transparency, CL summary, slip CL split (2026-11-28)

Owner request 2026-11-28 for the mobile app and the Employee Web App. **Additive JSON only** (every older key unchanged, no migration), **read-only** (nothing written; payroll is never run), the signed-in employee's OWN figures. Code: `api/employee_transparency.py` (amount_story, cl_summary, slip_casual_leave / slips_casual_leave_short), hooked into `mobile_settlement_views.my_advance_json`, `casual_leave_views.my_casual_leave_eligibility` + `casual_leave_history`, `mobile_pay.breakdown_for`, `salary_slip_views.employee_salary_slips`. Tests: `api/tests_employee_app_transparency.py`. Money = JSON numbers to 2 places; day counts = numbers (a whole count stays whole, a half is 0.5); `at` = ISO datetime or null.

### 1. Loan & Advance — `amountStory` (GET `/api/my/advances`, GET `/api/my/advances/<id>`, POST `/api/my/advances` reply)

Every application (Salary Advance and Term Loan, raised by the employee or by HR) gets:

```
amountStory: {
  type: "general"|"term", status: "pending"|"approved"|"rejected"|"closed",
  method: "normal"|"automation",        // automation = decided (or waiting) in the Loan & Advance review (SettlementBatchItem)
  isFinal: bool,                        // a decision was made; false = what is known so far
  raisedBy: "employee"|"hr",
  requested: number,                    // what was asked (requested_amount; amount on an old HR record)
  eligibleLimit: number|null,           // Salary Advance: the limit the rounding used (item.rounding_limit) else earned_limit; Term Loan: term_limit
  limitBasis: string|null,              // "50% of the ₹24,000 salary you earned from 1 to 20 October 2026 (24 paid days)." | "100% of your fixed monthly salary of ₹30,000."
  limitBasisCode: "earned_salary"|"monthly_salary"|null,
  roundingApplies: bool,                // true only for a Salary Advance in the automation method
  roundingIsFinal: bool|null,           // false while still at HR Review / not in a batch yet (a preview); null when no rounding
  beforeRounding: number|null,          // the amount rounding works on = min(requested, limit)
  afterRounding: number|null,           // nearest ₹500, ₹250+ up, never above the limit (service.rounded_for)
  rounded: bool,                        // afterRounding != beforeRounding
  cappedAtLimit: bool,                  // requested > limit (brought down to the limit first)
  roundsToZero: bool,
  roundingNote: string|null,            // the policy sentence + what happened; Term Loan: "Term Loans are not rounded: ..."; normal method: "This Salary Advance was not rounded: HR approved the amount directly."
  finalApproved: number|null,           // the approved amount (null while waiting / rejected)
  difference: number|null,              // finalApproved - requested (negative = less, positive = rounded up)
  reductionReason: string|null,         // when finalApproved < requested: each step that lowered it, e.g. "Management: Pending canteen dues. Auditor: Leave in the 1st-20th."
  rejectionReason: string|null,         // when rejected: "<role>: <remark>" of the step that rejected it, else the decision remark
  steps: [{
    stage: "requested"|"rounding"|"hr_review"|"md_review"|"hr_final"|"auditor_review"|"final",
    role: "employee"|"hr"|"md"|"auditor"|"policy",
    by: "You"|"HR"|"Management"|"Auditor"|"Company policy",   // a ROLE label
    name: string|null,                  // only HR's own decision in the normal method (= approvedBy, already shown); null everywhere else
    action: "requested"|"rounded_up"|"rounded_down"|"unchanged"|"capped"|"approved"|"reduced"|"increased"|"rejected"|"remark",
    from: number|null, to: number|null, // the amount before / after the step (to null = rejected)
    reason: string|null,                // system wording (requested / rounding / final)
    remark: string|null,                // the reviewer's remark (requested: the purpose); a remark copied to the next reviewer is shown once, where it was written
    at: string|null,
    round: int|null                     // the review round (rework cycles), null outside the review
  }],
  remarks: [{stage, role, by, text, at}] // the review remarks in order, each text once
}
```

Steps by case: normal method → `requested`, `hr_review` (HR's decision), `final`; automation → `requested`, `rounding` (Salary Advance), then each review decision oldest first — the earlier rework rounds from `SettlementBatchItem.trail`, then HR's proposal (`hr_review`), the management's decision (`md_review`), HR's final settlement (`hr_final`, only when it changed the management's decision or carries a remark), the auditor (`auditor_review`, only when the auditor approved / rejected / reduced / remarked) — and `final`. A decision kept in the trail AND still current (same moment) is listed once. **While waiting** only `requested` (+ `rounding`) is given: the review steps stay private until a decision (owner: "Under review" only). An older batch without rounding stored says so in `roundingNote`. Existing keys (`approvedBy` null and `history[].by` null for workflow decisions, `timeline`, …) are unchanged.

### 2. Casual Leave — `summary` (GET `/api/casual-leaves/my-eligibility`, GET `/api/casual-leaves/history`)

Read off the same `cl_balance.YearLedger` as `balance` (no second calculation), for the month the balance is shown for (`balance.asOf`: this month in the running year, December for a past year):

```
summary: {
  applicable: bool,                 // staff (Casual Leave is staff-only)
  year, tracked: bool, asOf: "YYYY-MM", monthLabel: "November 2026",
  startsOn: "YYYY-MM-DD"|null,      // the day the balance starts (cut-over / service complete)
  cutOver: "YYYY-MM-DD",
  mode: "monthly_carry"|"monthly"|"yearly", allocation: "monthly"|"yearly",
  perMonth: number|null, perYear: number|null, carryForward: bool, yearEnd: "carry"|"lapse", yearEndCap: number|null,
  halfDayAllowed: bool,
  policyText: string,               // the policy in one paragraph (same text as policy.rule)
  totalEligible,                    // the year's days: carried in + every month's days from the start (= yearlyEntitlement)
  allocatedSoFar,                   // given through the month shown (= balance.total)
  carriedFromLastYear,              // days moved in from last year (year-end carry)
  carriedForward,                   // unused days brought INTO the month shown from earlier months (0 without carry)
  allocatedThisMonth, usedThisMonth, pendingThisMonth,
  utilized,                         // approved days of the year that count (= balance.used)
  pending,                          // days held by waiting requests (= balance.pending)
  available,                        // days in hand in the month shown after approved + waiting (carry: carriedForward + allocatedThisMonth - used - pending of the month)
  maxUsableThisMonth,               // what may still be asked for with a date this month (= balance.remaining = remainingThisYear)
  remainingAfterApproved,           // the same were every waiting request rejected
  remainingAfterPending,            // = maxUsableThisMonth
  remainingForYear,                 // unused days of the whole year incl. months not given yet (carry: totalEligible - utilized - pending)
  lapsed,                           // days of past months that ended unused (no-carry policy only)
  leftAtYearEnd,                    // = balance.leftAtYearEnd
  personalText: string,             // "For 2026 you get 12 days of Casual Leave (1 day a month). You have used 3.5, 1 is waiting for approval. You can use up to 7.5 days in November."
  monthRows: [{month: "YYYY-MM", label, carriedIn, allocated, used, pending, balance, lapsed}]  // the start month to the month shown; balance = left at the month's end (with carry it moves on: next carriedIn = this balance)
}
```

Not tracked (before the policy / before the service): every number 0, `monthRows` [].

### 3. Salary slip — `casualLeave` (GET `/api/my/salary-slips/<id>/breakdown`; short form on every row of GET `/api/my/salary-slips`)

From the STORED slip only (`SalarySlip.breakdown_details`: `days`, `summary.effectivePaidDays / totalWorkingDays / holidayDays / paidLeaveDays`, `earnings.monthlySalary / dailyRate`, `gross_salary`) and the approved `CasualLeaveRequest`s of the slip's month (1 a full day, 0.5 a half, two halves on a date = 1). A Casual Leave date is paid on a stored present / half-shift day: min(shiftsCompleted, the portion) — the Salary Statement's rule. **Casual Leave pay is part of the earned salary, never added to it.**

```
casualLeave: {
  applicable: bool,            // false on a production / per-shift slip (then everything below is 0 / null)
  used: bool, daysUsed,        // approved Casual Leave days dated in the month
  paidDays,                    // of them, paid on this slip
  unpaidDays,                  // daysUsed - paidDays (approved after the slip was made, or not a working day)
  amountPaid,                  // paidDays x dailyRate (to the paisa)
  dailyRate,                   // the stored daily rate
  workedDays, workedPay,       // paid days actually worked; workedPay = earnedPay - amountPaid - holidayPay
  holidayDays, holidayPay,     // paid holidays + days HR marked as holiday
  earnedPay,                   // the stored earned salary (= earnedGross)
  paidDaysTotal,               // the stored paid days: workedDays + paidDays + holidayDays
  companyDays,                 // the days the salary is divided by
  lopDays, lopDeduction,       // companyDays - paidDaysTotal; monthlySalary - earnedPay (= absentLoss)
  monthlySalary,
  fromStoredSlip: bool,        // false: the slip does not store its days (older) - money / paid fields null
  dates: [{date, portion: "full"|"half", days, paidDays|null}],
  note: string
}
```

Invariants: `workedPay + amountPaid + holidayPay = earnedPay`; `earnedPay + lopDeduction = monthlySalary`; `workedDays + paidDays + holidayDays = paidDaysTotal`. A slip whose stored figures do not satisfy `monthlySalary / companyDays x paidDaysTotal = earnedPay` (to the paisa) gives the day counts with null money and a note. List rows: `casualLeave: {applicable, used, daysUsed, paidDays, amountPaid, fromStoredSlip}` (one query for the whole page).

## HOD Employee Monitor (2026-11-30)

Owner brief 2026-11-30, for the mobile app and the Employee Web App: a Department Head monitors the people who report to them. **Read-only** (nothing is decided here; the Approvals tab is unchanged), **no salary figures**, **no migration, no new permission key**. Code: `api/hod_monitor.py` (builders), `api/hod_monitor_views.py` (endpoints, access, audit), `api/urls_hod_monitor.py`; the employee's own calendar rows are built by `attendance_views.employee_history_days` (refactored out of `attendance_employee_history`, whose JSON is unchanged). Tests: `api/tests_hod_monitor.py`.

**Access.** The employee token of an ACTIVE `DepartmentManager` (`mobile_approvals_views._manager_for`); anyone else (an ordinary employee, a deactivated head, an HR token) gets `403 {error, code: "not_hod"}`. A head reaches exactly `hod_scope.managed_employee_ids(m)` (the one-HOD-per-employee rule with HR's carve-outs), never their own record, **whatever their `can_approve_*` switches say**; anything else (another head's employee, a carved-out / re-assigned employee, the head, an unknown id) is `404 {error: "Employee not found", code: "not_found"}` (`"Journey not found"` / `"Request not found"` on those routes). Every successful call writes an `AuditLog` row: module `hod_monitor`, action `view`, `record_id` = the employee (the journey on the journey route, null on the list), description `Department Head viewed ...`; a refusal writes none. Bad query values: `400 {error, code}` with `bad_month` / `bad_date` / `bad_status` / `bad_category`. `GET /api/manager/me` gains `canMonitor` (true for an active head, false otherwise).

Formats: dates `YYYY-MM-DD`; times `HH:MM` (punch times `HH:MM:SS`); `requestedAt` / `submittedAt` / trail `at` = ISO datetimes; `month` param `YYYY-MM` (default: this month, India time). Month block: `{key: "2026-11", label: "November 2026", prev: "2026-10", next: "2026-12" | null}` (`next` is null from the current month on).

| Method | Path (`/api/`) | Reply |
|---|---|---|
| GET | `manager/monitor/employees?q=` | `{manager: {id, name, employeeId}, total, headcount, employees: [EMPLOYEE]}` - the head's ACTIVE reports sorted by name; `q` = every word in name / code / designation / department; `total` = rows sent, `headcount` = every active report |
| GET | `manager/monitor/employees/<id>/attendance?month=` | `{employee: EMPLOYEE, month, summary: {present, halfDay, absent, onLeave, holidays, late, earlyOut, permissions, shifts, workingDays, inProgressDays}, days: [DAY_SUMMARY], breakdown}` |
| GET | `manager/monitor/employees/<id>/day?date=` | DAY (below); `date` defaults to today |
| GET | `manager/monitor/employees/<id>/on-duty?month=` | `{month, items: [ON_DUTY]}` - the On-Duty requests SENT in the month (India time), newest first |
| GET | `manager/monitor/journeys/<journeyId>` | exactly the JSON of `GET /api/tracking/journeys/<id>` (`geo_tracking.views.journey_payload`: track, summary, segments, events, path, pathSource, device, timeline, punches) for a journey of a report, regardless of the On-Duty switch (the existing route keeps its own rule, `tests_hod_journey_access`) |
| GET | `manager/monitor/employees/<id>/requests?month=&status=pending\|approved\|rejected\|all&category=` | `{month, status, category, counts: {pending, approved, rejected}, categories: [{key, label, count}], items: [REQUEST]}` |
| GET | `manager/monitor/employees/<id>/requests/<key>` | one REQUEST + `approval`, `requested`, `extra` (+ `onDuty`: the ON_DUTY of an On-Duty request) |

- **EMPLOYEE** `{id, code, name, designation, department, branch, employmentType, photoUrl (signed thumbnail link, employee_photo.py, or null - never base64), today: {status, label, firstPunch, lastPunch, inProgress, isLate}, pendingRequests}`. `today.status` (first match wins): `on_duty` (an approved On-Duty covers today), `casual_leave` (approved full-day CL), `on_leave`, then with punches `in_progress` (today's shift still running) / `present` / `half_shift` / `absent`, then `holiday`, `weekly_off`, `leave_applied` (a leave / CL request waiting), `not_punched`. Worked out by `attendance_views.report_log_day_records` (the Report Log's call). `pendingRequests` = waiting requests of the seven categories, any date, whoever they wait for.
- **DAY_SUMMARY** = the `records[]` row of `GET /api/attendance/employee/<pk>` for that date (same function), plus `hasOnDuty`, `hasLeave`, `hasCl`, `hasPermission`, `hasCompensation` (an approved or still waiting request of that kind is for the day, or the day's own flags say so). `breakdown` = `attendance_breakdown.working_days_breakdown` from the same day records (also a top-level key of `GET /api/attendance/employee/<pk>` since 2026-11-30).
- **DAY** `{date, dayKind, status, statusLabel, shiftsEarned, shift: {name, start, end, graceMinutes} | null, punches: [{time, type: in|out|ot, source, sourceLabel, location: {lat, lng, address, accuracyM?, approximate?} | null, kind, counted, date, nextDay?, note?, verification?}], late: {isLate, minutes, reason}, earlyOut: {isEarly, minutes, reason, penalty (shift taken off, 0 = none), isPenalty}, permissions: [{type, typeLabel, status, from, to, reason, id, statusLabel, capStatus, durationMinutes}], compensation: {kind, label, note, minutes} | null, leave: [{type, status, halfDay, slot, reason, id, from, to}], casualLeave: [{portion, status, reason, id, portionLabel}], onDuty: [ON_DUTY], notes: [string], inProgress, holidayName, firstPunch, lastPunch, arrivalZone, hrEdit, calendarDay (the DAY_SUMMARY row)}`. Punch locations: an On-Duty / On-Duty overtime punch has its captured GPS (+ the address of the recorded stop it was made at, when geocoded); an Office Geo Punch has the branch geofence centre (`approximate: true`, its own GPS is not stored); others null. A production day judged by the shift-table rules shows the group it was judged against as `shift`.
- **ON_DUTY** `{id, date, status (pending_hod|pending_hr|active|completed|rejected), statusLabel, requestedAt, purpose (always null: an On-Duty request stores one text, the destination), place (the destination), from (when it was sent: work may start then), to (Done / automatic end, null while running), durationMinutes, punches: [{time, type: in|out|ot, location: {lat, lng, address}, date, punchNumber, status, isMocked, accuracyM, hasPhoto}], places: [{name (stop address or null), lat, lng, arrivedAt, leftAt (HH:MM), label, durationMinutes, estimated}], journeyId | null, distanceKm | null, requestKey ("on_duty-<id>"), stage, branch, endedAt, completionReason, journeyStatus}`.
- **REQUEST** `{key ("<hub kind>-<id>": leave-12, permission-, casual_leave-, on_duty-, missing_punch-, attendance_correction-, holiday_work-, compensation_placement-, birthday_compensation-), category (leave|permission|compensation|casual_leave|on_duty|missing_punch|attendance_edit), categoryLabel, title, dates (one line), date, submittedAt, status (pending|approved|rejected), statusLabel, stage ("Department Head" / "HR" / "Department Head or HR" while pending, else null), reason, remarks (the latest decision comment), trail: [{role (employee|hr|hod), roleLabel, name, action (submitted|approved|rejected), at, comment, skipped?}], id, kind, summary, reasonLabel, details: [{label, value}], waitingFor, rawStatus}`. The detail route also accepts the category in the key (`attendance_edit-5`, `compensation-9`). Its `approval` block is `approval_workflow.progress` WITHOUT `canAct` / `canReject` / `hrTurn` / `hrPermitted`.
- "Of the month" = the Requests hub's day rule (`hr_requests_views._day_q`): a leave whose days touch the month, a permission / CL / missing punch / attendance edit by its date, a compensation claim by its work date, a Birthday Compensation day by its day, an On-Duty request by the day it was made. Compensation = every claim kind + the dates HR placed + Birthday Compensation. Attendance edits HR took back (or replaced) are not listed. `counts` follow the category filter, `categories` follow the status filter. Items: newest day first.

## Attendance calendar: On-Duty days + every request of a day (2026-12-02)

Owner brief 2026-12-02, for the employee's own Attendance calendar in the mobile app and the Employee Web App: On-Duty days get their own colour, and tapping a day shows its On-Duty details and every request tied to it. **Read-only, additive, no migration, no new permission key.** Code: `api/employee_day_detail.py` (the rules + JSON), `api/employee_day_detail_views.py` (the endpoint); the month keys are added in `attendance_views.employee_history_days` (so the HOD Employee Monitor's `days[]` / `calendarDay` carry them too). Tests: `api/tests_employee_day_detail.py`.

**Month rows (additive keys on every `records[]` row of `GET /api/attendance/employee/<pk>`):**
- `onDuty: {sessionId, status (pending_hod|pending_hr|active|completed), statusLabel ("Pending" | "Approved" | "Completed"), destination} | null` - the day's On-Duty session that is NOT rejected (a pending one counts: the employee may work from the moment they ask); several = the latest made. A day with only a rejected request has null (it shows in the day's request list only).
- `requestCount: int` - every request tied to the day, any status (0 when none); always equal to `counts.total` of the day endpoint for that date.
- Cost: one query per request source for the whole month (10), whatever the number of days or requests (`employee_day_detail.month_marks`).

**GET `/api/employee/attendance/day?date=YYYY-MM-DD`** - employee token only, own data only (an HR token: `403 {error, code: "employee_only"}`); `date` defaults to today (India); a date that cannot be read (or outside 2000-2100): `400 {error, code: "bad_date"}`. Reply:

```
{date, label: "Wed, 14 Oct 2026",
 onDuty: [ON_DUTY],          // every session made that day, newest first, rejected included
 requests: [REQUEST],        // every request tied to that day, any status, newest submitted first
 counts: {total, pending, approved (approved + applied), rejected}}   // withdrawn / cancelled / expired count in total only
```
- **ON_DUTY** `{sessionId, status (pending_hod|pending_hr|active|completed|rejected), statusLabel, stage ("Waiting for your Department Head" | "Waiting for HR" | "Waiting for your Department Head or HR" | null), purpose (always null: an On-Duty request stores one text, the destination), destination, timings: {requestedFrom, requestedTo (always null: a request asks for no times), startedAt (started_at, else when it was asked: work may start then), endedAt (Done / automatic end, or null), label ("10:00 - 16:00" | "Started 10:00" | "Not started"; "(next day)" when it ended after midnight)}, approval: {trail: [{role (employee|hod|hr|system), roleLabel, name, action (submitted|approved|rejected), at, comment}], decidedAt, remarks}, punches: [{time "HH:MM", type IN|OUT|OT, status (pending|approved|rejected), statusLabel ("Waiting for HR" for a held On-Duty punch, "Pending" for an OT punch whose request still waits), place (address of the recorded stop it was made at, or null), lat, lng, photo (bool), date, number (punch / OT sequence)}], journey: {id (the DutyTrack id: GET /api/tracking/journeys/<id>, the apps' /my-journeys/<id>; null without a track), available (a track exists), points (DutyTrack.points_count | null), distanceKm | null}, target: {kind: "on_duty", id: sessionId, date, role: "self", category: null, label: "View On-Duty journey"}}`.
- **REQUEST** `{key ("<kind>-<id>"; a Birthday Compensation day is "birthday_compensation-<id>"), kind, kindLabel, id, title, details: [{label, value}] (only the facts that exist), status (pending|approved|applied|rejected|withdrawn|cancelled|expired), statusLabel, stage (as above, only while pending), submittedAt, decidedAt | null, remarks | null (the latest decision comment), compDetail (compensation only: the compensation_detail.py block, else null), target ({kind, id, date, role: "self", category, label}: exactly what notification_targets.target_for gives a notification of that request, so the apps reuse their View routing), reason (additive: the request's own reason text)}`. Datetimes are ISO with +05:30.

| kind | rows (model) | tied to a day by | status words | target |
|---|---|---|---|---|
| `leave` | LeaveRequest | every day of start_date..end_date | pending / approved / rejected | leave, dated |
| `casual_leave` | CasualLeaveRequest | date | pending / approved / rejected | casual_leave, dated |
| `permission` | EmployeePermission | date | pending / approved / rejected | permission, dated |
| `missing_punch` | MissingPunchRequest | date | pending (pending_hod / pending_hr) / approved / rejected | missing_punch, dated |
| `on_duty` | OnDutySession | the India day it was made (an HR attendance edit's session is moved to its day) | pending / approved (statusLabel Approved or Completed) / rejected | on_duty |
| `compensation` | HolidayWorkClaim (every kind, HR placements included) | its work_date AND its use_date (the day it is placed on: "This day" detail says which) | from compDetail: pending / approved / rejected / expired (cancelled when its claim window ended) | compensation, dated |
| `compensation` | BirthdayCompensationUse | use_date | pending / approved / rejected / withdrawn | compensation (category birthday_compensation), dated |
| `attendance_edit` | AttendanceOverrideRequest | date | pending / applied / rejected / withdrawn ("Withdrawn by HR", reverted to automatic) / cancelled ("Replaced by a newer HR edit") | my_requests (category attendance), dated |
| `outpass` | OutpassRequest, source manual | the India day it was made | pending / approved / rejected | outpass |
| `resignation` | ResignationRequest | last_working_date | pending (pending / dept_approved) / approved / rejected | resignation |

Not listed: the gate pass an On-Duty raises by itself (part of that On-Duty, as in the Requests hub), On-Duty punches (inside `onDuty[].punches`), tea breaks (a gate QR scan, no approval), general requests and advances (not for a day). Withdrawn leave / permission / Casual Leave / compensation claims are deleted rows. Production employees get the same (whatever kinds they have).

Cost: a fixed number of queries whatever the number of requests: the employee, the approval pipelines (1), the request sources (9 + the day's On-Duty sessions), their punches (2) and journeys + stops (2) when the day has a session, and compensation_detail's own fixed batch when it has a compensation request.

## Contractor Employees (2026-12-01)

Owner brief 2026-12-01: register contractors and their workers, enrol the workers on the biometric devices and monitor HEADCOUNT and daily PRESENT / ABSENT only (no hours, late, shifts, OT, salary). HR page `/hr/Contracters-emp` (also `/hr/contractor-employees`), sidebar Employees -> Contractor Employees. **A contract worker is NOT an Employee**: own tables, no column points at `employees`, and nothing in payroll, the attendance engine, leave, compensation, reports, MD analytics, the apps or notifications reads them. Code: `api/models/contract_workforce.py`, `api/contract_workforce/` (`ingest.py` the punch hook, `service.py` rules, `views.py` + `urls.py` the HR API, `scheduler.py` the nightly job). Tests: `api/tests_contract_workforce.py`.

**Tables (migration 0206_contract_workforce, additive: 5 new tables + the unit link table, nothing existing altered).**
- `Contractor` (`contract_contractors`): `name` (unique case-insensitively, checked by the API), `firm_name`, `contact_person`, `phone`, `email`, `gstin` (15 chars, upper case), `address`, `units` (M2M Branch, table `contract_contractor_units`; none = not tied to a unit), `status` (`active` | `inactive`), `notes`, `created_by`, `updated_by`, timestamps.
- `ContractWorker` (`contract_workers`): `code` (unique, `CW-0001`..., given by the system), `device_user_id` (unique, the id enrolled on the devices, given by the system), `name`, `phone`, `gender` (`male` | `female` | `other` | ""), `contractor` (FK PROTECT), `unit` (FK Branch, SET_NULL), `work_type`, `joining_date`, `status` (`active` | `left`), `left_on` (the last working day), `id_proof_type`, `id_proof_number` (the full value; the API only ever returns it masked to the last 4 characters and the audit stores it masked), `notes`, `created_by`, `updated_by`, timestamps.
- `ContractWorkerDevice` (`contract_worker_devices`): `worker` (CASCADE), `device` (FK BiometricDevice, CASCADE; NULL = any device / a punch whose device the HRMS cannot name), `enrolled`, `enrolled_at`, `enrolled_by` ("First punch (automatic)" when a punch enrolled it), `first_punch_at`, `last_punch_at`, timestamps. Unique (worker, device) + one NULL-device row per worker (partial unique).
- `ContractPunch` (`contract_punches`): `worker` (CASCADE), `date`, `time`, `device_serial`, `device` (FK SET_NULL, additive to the brief), `source` (`adms` | `connector` | `fetch` | `sync` | `push` | `excel`), `created_at`. Unique (worker, date, time, device_serial); the writer also skips a punch already held for the same worker, day and time from ANY device or road, so a re-fetch or a punch that arrives by push and by a read never doubles.
- `ContractPresenceDay` (`contract_presence_days`): `worker` (CASCADE), `date`, `status` (`present` | `absent`), `first_punch`, `last_punch`, `punch_count`, `unit` + `contractor` (snapshots, SET_NULL), timestamps. Unique (worker, date).

**Device user ids.** `service.next_identifiers()` under a PostgreSQL advisory lock: the next number of the range `CONTRACT_WORKER_DEVICE_ID_START` (Django setting or env, default **900001**), above the highest contract id so far, skipping every value used as an `Employee.employee_code`, an `Employee.biometric_device_id`, a `BiometricDeviceUser.user_id` (read from a device) or an `UnmatchedPunch.device_user_id`. **Employee create / edit / bulk upload / onboarding refuse a code equal to a contract worker's device id** (`service.employee_code_conflict`, in `employee_views._create_employee_from_data`, the employee PATCH and `onboarding/records.code_problem`).

**Who counts on a day D** (`service.registered_q` / `state_on`): joined on or before D (no joining date = always; the API defaults it to the day of creation) and not left before D. PRESENT = at least one punch recorded that day; ABSENT = counts that day and no punch. Today's absent is live; the nightly job (`scheduler.py`, 00:20 IST + a catch-up 90 s after start, idempotent, the last 7 days) writes an absent row for every past day without one, with the unit / contractor of that moment. A late punch turns an absent row present. Headcount by unit / contractor uses the day's snapshot when the day has a row. Marking a worker left (or moving the joining date) removes their absent rows outside the new window (present rows are facts and stay).

**Biometric paths (every one checks the contract ids FIRST, before any employee and before "unmatched").** A contract id becomes a `ContractPunch` + a present `ContractPresenceDay` + the device link's first / last punch (the first punch from a device marks the worker enrolled on it), and NOTHING in `AttendanceLog`, `Attendance` or `UnmatchedPunch`, even if an Employee with that code exists. The write never raises (logged; the employee punches of the batch are unaffected).

| Path | Hook | source |
|---|---|---|
| ADMS push `/iclock/cdata?table=ATTLOG` | `adms_views._handle_attlog`: one look-up per push; the result log line adds `contract_workers=N (new M)` | `adms` (device from the SN) |
| Sync Biometric / Auto Sync / `sync_biometric` command | `biometric_sync._ingest_punches` (result gains `contract`) | `sync` (the device pulled) |
| Attendance -> Manual Import (`attendance/manual-import/upload`) | the same `_ingest_punches` | `excel` |
| Device Control -> Data Fetch (direct or via a connector job) | `device_fetch._process_device`: per device and in the run summary `contractPunches` (in range) and `contractRecorded` (newly written; 0 for a preview); a run limited to some employees takes none | `fetch` |
| Site Connector's own reads `POST /api/connector/punches` | `device_fetch.ingest_from_connector` (reply gains `contractPunches`, `contractRecorded`) | `connector` |
| JSON push `POST /api/biometric/punch` | `attendance_views.biometric_punch`: `201 {ok, contractWorker: true, recorded, punchTime, date}` | `push` |
| Punch View upload `POST /api/attendance/punches/import` | `punch_views.punch_import`: a row of a contract id (no Punch ID) is a contract punch; a Punch ID row moved onto a contract id is a row error. Reply gains `contractPunches`, `contractRecorded` (0 on preview) | `excel` |
| Skipped list | `device_health.record_unmatched_punch` refuses a contract id (backstop) | - |

Existing `UnmatchedPunch` rows of an id that later became a contract worker's are left alone (no automatic move); with the numbering above that cannot happen for system-given ids.

**HR API** (`/api/contract-workforce/...`, `@require_hr`, permission key `employees.contract` - GET needs View, every change Edit; branch scoped by unit: a unit login sees and changes only its unit's workers and the contractors supplying its unit or no unit; a new worker of a unit login gets that unit). camelCase; refusals `{error, code}` (`name_required`, `duplicate_name` 409, `invalid_gstin`, `invalid_phone`, `invalid_email`, `contractor_required`, `contractor_not_found` 404, `contractor_inactive`, `unit_required`, `unit_not_found` 404, `unit_out_of_scope` 403, `immutable`, `invalid_left_on`, `invalid_enrolled`, `device_not_found` 404, `future_date`, `invalid_date`, `invalid_month`, `not_found` 404 ...). Every change writes an `AuditLog` row, module `contract_workforce`.

| Method | Path | Body / reply |
|---|---|---|
| GET | `summary?date=&unitId=` | `{date, registered, present, absent, notEnrolled, enrolledNeverPunched, byContractor: [{id, name, registered, present, absent}], byUnit: [{id (null = no unit), name, registered, present, absent}], contractors (active ones), asOf}`; `byContractor` also lists active contractors with no worker that day (zeros) |
| GET | `lookups` | `{contractors: [{id, name, status}], units: [{id, name, code}], devices: [DEVICE], workTypes: [string], idProofTypes, genders, deviceIdStart}` |
| GET | `devices` | `{results: [DEVICE]}`, DEVICE = `{id, label, unit: null, isActive}` (devices carry no unit in this schema) |
| GET, POST | `contractors?q=&status=active\|inactive&unitId=` | list `{results: [CONTRACTOR], total, counts: {all, active, inactive}}`; create `{name*, firmName, contactPerson, phone, email, gstin, address, unitIds: [], status, notes}` -> 201 CONTRACTOR |
| GET, PATCH, DELETE | `contractors/<id>` | one; partial change (same keys); DELETE = deactivate (kept with its workers) -> CONTRACTOR |
| GET, POST | `workers?q=&contractorId=&unitId=&status=active\|left&enrolled=yes\|no\|never_punched&today=present\|absent\|not_joined\|left&page=&pageSize=` (50, max 200) | list `{results: [WORKER], total, page, pageSize, counts: {all, active, left}}`; create `{name*, contractorId*, unitId*, phone, gender, workType, joiningDate (default today), idProofType, idProofNumber, notes, enrolled?: bool, deviceId?}` -> 201 WORKER + `enrolMessage` ("Enrol this number on the device: 900012") |
| GET, PATCH | `workers/<id>` | WORKER (+ `recentPunches: [{date, time, source, device}]`, last 20); PATCH the create keys + `status: active` (rejoin, clears leftOn) / `status: left` + `leftOn`; `code` / `deviceUserId` cannot change |
| POST | `workers/<id>/leave` | `{leftOn}` (default today, not in the future, not before joining) -> WORKER |
| POST | `workers/<id>/enrol` | `{deviceId: id \| null (any device), enrolled: true \| false}` -> WORKER |
| GET | `workers/<id>/presence?month=YYYY-MM` | `{workerId, month, days: [{date, status: present\|absent\|not_joined\|left\|upcoming, firstPunch, lastPunch, punchCount}], totals: {present, absent}}` |
| GET | `presence?date=&unitId=&contractorId=&status=present\|absent&q=` | `{date, counts: {registered, present, absent}, results: [{id, workerId (= id), code, deviceUserId, name, workType, unit: {id, name}, contractor: {id, name}, status, firstPunch, lastPunch, punchCount, enrolled}]}` (counts before the status filter) |
| GET | `export?date=&...` | the same list as `contract-presence-YYYY-MM-DD.xlsx` |

- **CONTRACTOR** `{id, name, firmName, contactPerson, phone, email, gstin, address, units: [{id, name}], unitIds, status, notes, workerCount, activeCount, presentToday, createdBy, createdAt, updatedBy, updatedAt}` (counts within the caller's unit scope).
- **WORKER** `{id, code, deviceUserId, name, phone, gender, contractor: {id, name}, unit: {id, name} | null, workType, joiningDate, status, leftOn, idProofType, idProofMasked ("********9012"), notes, enrolled, enrolledDevices: [{id (null = any device), name, enrolled, enrolledAt, enrolledBy, firstPunchAt, lastPunchAt}], firstPunchAt, lastPunchAt, today: {status: present|absent|not_joined|left, firstPunch}, createdBy, createdAt, updatedBy, updatedAt}`. Times `HH:MM:SS`; datetimes ISO with +05:30.

**Permission keys** (permission_tree.py; unset = follow the Employees section): `employees.contract` (page, routes `/hr/Contracters-emp`, `/hr/contractor-employees`, API `contract-workforce`), tabs `employees.contract.overview` (`contract-workforce/summary`), `employees.contract.workers` (`contract-workforce/workers`), `employees.contract.contractors` (`contract-workforce/contractors`), `employees.contract.presence` (`contract-workforce/presence`, `contract-workforce/export`). `lookups` and `devices` belong to the page key.

**Endpoint Sharing.** Dataset `contract_headcount` (shared_datasets.CONTRACT_HEADCOUNT), worked out live on every call (`Dataset.compute`, served through `shared_datasets.fetch_page`, which the public call and the admin preview both use). Rows: the total first, then one per contractor, then one per unit: `{date, scope: total|contractor|unit, id, name, registered, present, absent, notEnrolled, enrolledNeverPunched}` (the last two on the total row only). Filters `date` (default today; a future day is a 400 `invalid_parameter`), `unitId`, `scope`. New key category **`contract`** (`KEY_CATEGORIES = staff, production, contract`; `SharedEndpointKey.category` is a varchar(12), no migration): the dataset declares `category_required="contract"`, so only a contract key reads it (a staff / production / older uncategorised key gets 0 rows), and a contract key reads 0 rows from every other dataset. Key create refuses a staff / production key on a `contract_headcount` endpoint and a contract key on any other endpoint (400). Catalog additions: each dataset's `categoryScope` may be `"contract"` and it carries `keyCategories`; the catalog has `categories: [{key, label ("Staff" | "Production" | "Contract workers"), datasets}]`. Messages changed: key category "Choose which data this key may read: Staff, Production or Contract workers.", preview "The preview category must be staff, production or contract."

## Forms — employee data collection (2026-12-01)

Owner brief 2026-12-01: HR builds forms that collect or verify employee master data; employees answer on a public link with no login; HR approves / rejects EACH answer and one **Apply to profile** writes only the approved ones. HR page `/hr/Forms-creation` (`/hr/forms` redirects; sidebar Payroll -> Forms, after Reports); the employee's page `/f/<token>`. Code: `api/models/forms.py`, `api/employee_fields.py` (the field catalog), `api/forms_module/` (`definitions.py` forms, `public.py` the link, `review.py` decisions + apply, `files.py` uploads, `views.py`, `urls.py`). Migration **0207_forms** (additive: six new tables, no data). Tests: `api/tests_forms.py`.

**Tables.** `form_definitions` (title, description, `token` unique = the link part, `kind` master_data|custom (one master form: partial unique constraint `forms_one_master_form`), `mode` missing_only|verify_existing|custom_fields, `status` draft|open|closed, `enabled`, `opens_at`, `closes_at`, `closed_message`, `audience_type` all|filters|selected, `audience_filters` JSON {employmentType, branchIds, departmentIds}, `audience_employee_ids` JSON, `allow_resubmit_while_pending`, `link_regenerated_at`, created/updated by/at) · `form_sections` (form, title, description, order) · `form_fields` (form, section, label, help, `type` text|textarea|number|date|dropdown|checkbox|multi_checkbox|file|phone|email, `options` JSON [string], required, order, `mapping` = a catalog key or null = custom, `validation` JSON {min, max, minLength, maxLength, regex, regexMessage, accept}) · `form_submissions` (form, employee, `status` pending|approved|rejected|partially_approved|correction_requested|applied|partially_applied, `version`, `previous` -> the replaced one, `superseded_at`, mode, ip, reviewed by/at, remark, correction remark / field ids / by / at, applied by/at, `history` JSON [{at, by, action, detail}]) · `form_submission_values` (submission, field (SET_NULL) + snapshots `field_label/type/mapping`, `section_title`, `existing_value` (the profile value when sent; **masked** for a sensitive field), `new_value` JSON, `change_kind` added|modified|same|custom, `file` (default storage = Postgres FileBlob, `form_uploads/`), file name / type / size, `decision` pending|approved|rejected, remark, decided by/at, applied by/at, **`applied_old_value`** = the exact value Apply replaced, unmasked) · `form_access_attempts` (form, employee_code as typed, employee, ip, success, `outcome` ok|wrong|locked|closed|not_in_audience, user agent, created_at; pruned after 30 days).

**The field catalog** (`employee_fields.py`; `GET /api/forms/field-catalog` -> `{sections: [{key, label}], fields: [{key, label, section, sectionLabel, type, choices, sensitive, employeeEditable, writable, readOnly, help, validation, requires?}]}`). Sections and keys: **personal** first_name, last_name, gender (Male/Female/Other, stored male/female/other), date_of_birth, blood_group, nationality, photo (file, jpg/png/webp -> Employee.photo_url, compressed) · **contact** phone (10-digit mobile), email · **address** address · **emergency** emergency_name, emergency_relation, emergency_phone (parts of Employee.emergency_contact, stored "Name (Relation) Phone") · **family** father_name, mother_name, spouse_name, spouse_date_of_birth, child1..3_name, child1..3_date_of_birth (FamilyDependent rows by relation and order) · **education** edu_<10th|12th|diploma|ug|pg>_<institution|course (not 10th)|board_university|year|score> (one EmployeeEducation row per level) · **experience** job1..2_<company|designation|from_date|to_date|reason_for_leaving> (EmployeeExperience rows in order; last salary is never asked) · **bank** bank_name, bank_account (sensitive), bank_ifsc · **government_ids** aadhaar_number, pan_number (both inside Employee.id_proof as "Aadhaar <12 digits> | PAN <PAN>", anything else there is kept), uan_number, esi_number, pf_number (all sensitive) · **employment** (HR only: shown read-only, never collected or written) employee_code, employment_type, department, designation, branch, join_date, reporting_manager, workstation, zone, staff_tier. **No salary field exists in the catalog.** Education / experience read like the Employee Profile does (its own rows once it keeps them, else the Staff Onboarding rows); a write first copies the onboarding rows over. `requires`: a spouse's / child's date of birth needs the name, child 2 needs child 1, a course / year / score needs the institution, job 2 needs job 1 (checked at submit and at apply). "Missing" = None, "", a placeholder (-, NA, N/A, nil, none, 0 ...) or an all-zero number. Masking = the last 4 characters (`••••••••1234`).

**Rules.** Identity on the link = employee code (case-insensitive) + date of birth as on the profile (YYYY-MM-DD, DD-MM-YYYY or DD/MM/YYYY). A wrong try answers `400 {error: "The employee code and date of birth do not match our records.", code: "no_match", attemptsLeft}` whether or not the code exists. **5 wrong tries for one code on one form, or 30 from one address (any form), lock it for 15 minutes** (`429 {code: "locked", retryAfterSeconds}`; the right date of birth is refused meanwhile). Every try is logged (FormAccessAttempt). After a match: a signed session (30 minutes, that employee + that form; a regenerated link ends it), sent back as the `X-Form-Session` header (allowed by CORS) or a `session` multipart field. Audience = ACTIVE employees only. Modes: **missing_only** = only the mapped fields empty on THIS profile (+ custom fields; nothing left -> `complete: true`, "Your details are complete, thank you."); **verify_existing** = every field with its current value (sensitive masked), Correct (`confirmed`) = a "same" answer, only changes count; **custom_fields** = every field, current values shown. A correction request shows only the asked fields (all when none named) with HR's remark and the earlier answer (non-sensitive). Status: any pending answer -> pending; else applied / partially_applied once something is applied; else rejected / approved / partially_approved; "same" answers need no decision (all same -> approved). A waiting submission blocks a re-send (`409 already_pending`) unless `allowResubmitWhilePending`; a re-send / correction is version n+1 (`previous`) and the old one is `superseded_at` (lists show the latest only); a correction carries over every answer HR did not ask about and every applied one. **Apply** writes only approved, not-yet-applied answers in one transaction (required fields first), never an empty value, keeps the replaced value in `applied_old_value`, records each profile section's change in the Employee Profile history (`employee_profile.record_change`: EmployeeProfileChange + an Activity Logs row, sensitive values masked) and stamps `applied_at/by`; custom answers are only marked accepted. Rejected answers never touch the profile. Files: PDF / JPG / PNG / WEBP, 5 MB each (25 MB a submission), checked by content.

**Access.** HR routes are `require_hr`; the middleware maps the `forms` prefix to the key **`reports.forms`** (follows Reports until set): GET = View, the rest = Edit. Decide / request-correction / apply also need the approval right **`forms_verify`** ("Verify form submissions", group Forms, on top of Edit; roles keep "edit = approve" until it is set). A branch login sees and acts on its own unit's employees only (other units: 404, not counted). Audit: module `forms` (create / update / delete / decisions / corrections / apply), plus the profile history above. Throttle: scope **`forms_public`** 120/min per address on the three public routes.

| Method | Path (`/api/`) | Body -> reply |
|---|---|---|
| GET | `forms` | `{items: [FORM without sections, with stats], total}`; creates the "Employee Master Data" form (draft, Missing data only, catalog fields grouped by section) the first time |
| POST | `forms` | FORM_INPUT -> `201 FORM` |
| GET / PATCH / DELETE | `forms/<id>` | FORM (with stats) / partial FORM_INPUT (+ `status`) -> FORM / `204`; DELETE refuses the master form (`409 default_form`) and a form with answers (`409 has_submissions`) |
| POST | `forms/<id>/status` | `{status or action: open\|close\|closed\|draft, enabled?}` -> FORM; opening a form with no question: `400 no_fields` |
| POST | `forms/<id>/regenerate-link` | -> `{id, token, publicPath, publicUrl, linkRegeneratedAt}` (the old link answers 404 at once) |
| GET | `forms/field-catalog` | the catalog (above) |
| GET | `forms/<id>/stats` | `{audience, submitted, pending, approved, rejected, partiallyApproved, correctionRequested, applied, partiallyApplied, notResponded}` (latest versions) |
| GET | `forms/<id>/not-responded?q=&page=&pageSize=` | `{items: [EMPLOYEE_REF], total, page, pageSize}` |
| GET | `forms/<id>/submissions?status=&q=&page=&pageSize=&includeSuperseded=` | `{items: [ROW], total, page, pageSize}` (`status` may be a comma list) |
| GET | `forms/submissions/<sid>` | DETAIL |
| POST | `forms/submissions/<sid>/decide` | `{fields: [{fieldId or valueId, decision: approved\|rejected\|pending, remark}], all?: approve\|reject, remark?}` -> DETAIL; a rejection needs a remark; applied / "same" answers refuse; `409 superseded / correction_requested` |
| POST | `forms/submissions/<sid>/request-correction` | `{remark (required), fieldIds?}` -> DETAIL (status correction_requested); `409 already_applied` when everything is applied |
| POST | `forms/submissions/<sid>/apply` | `{dryRun?}` -> `{dryRun, items: [{valueId, fieldId, label, mapping, sensitive, old, new, newFull?, custom?}], skipped: [{valueId, fieldId, label, reason}], applied, status, message}`; nothing to apply: `409 nothing_to_apply` |
| GET | `forms/submissions/<sid>/file/<fieldId>` | `{url, fileName, expiresInSeconds}` - a signed short link |
| GET | `forms/files/<valueId>?exp=&sig=` | the file (signed link, 15 min, no token) or with an HR token; `Content-Disposition: inline` |
| GET | `public/forms/<token>` | `{title, description, open, closedMessage, opensAt, closesAt, mode, company: {name, logoUrl, tagline}, sessionMinutes}` - nothing personal; unknown token 404 |
| POST | `public/forms/<token>/identify` | `{employeeCode, dateOfBirth}` -> IDENTIFY; `400 no_match`, `429 locked`, `403 form_closed / not_in_audience` |
| POST | `public/forms/<token>/submit` | multipart (`values` JSON {fieldId: value}, `confirmed` JSON [fieldId], files as `file_<fieldId>`, `session`) or JSON {values, confirmed}; header `X-Form-Session` -> `201 {submissionId, version, status, message}`; `400 {code: invalid, errors: {fieldId: sentence}}`, `401 session_required / session_expired`, `409 already_pending` |

- **FORM_INPUT** `{title, description, kind (POST only; master_data only when none exists), mode, opensAt, closesAt (a date alone = start / end of that day, India time), closedMessage, enabled, allowResubmitWhilePending, audience: {mode: all|filters|selected, employmentType: ""|staff|production, branchIds, departmentIds, employeeIds}, sections: [{id?, title, description, fields: [{id?, label, help, type, options, required, mapping, validation}]}]}`. `sections` replaces the structure (rows with a known id are kept). A mapped field takes the catalog's type and options; a catalog key at most once per form; HR-only keys are never required.
- **FORM** `{id, title, description, kind, mode, status, enabled, open, closedMessage, customClosedMessage, opensAt, closesAt, audience: {mode, type, employmentType, branchIds, departmentIds, employeeIds}, allowResubmitWhilePending, token, publicPath ("/f/<token>"), publicUrl, linkRegeneratedAt, sectionCount, fieldCount, stats, createdAt, updatedAt, createdBy, updatedBy, sections: [{id, title, description, order, fields: [{id, sectionId, label, help, type, options, required, order, mapping, validation, sensitive, readOnly}]}]}`.
- **EMPLOYEE_REF** `{id, name, code, department, designation, branch, employmentType, phone, photoUrl}`.
- **ROW** `{id, formId, formTitle, employee: EMPLOYEE_REF, status, version, submittedAt, reviewedAt, reviewedBy, appliedAt, appliedBy, remark, correctionRemark, superseded, changedCount, fieldCount, approvedCount, rejectedCount, pendingCount, appliedCount}`.
- **DETAIL** = ROW + `{formMode, values: [{id, valueId, fieldId, label, section, type, mapping, sensitive, existing (snapshot, masked if sensitive), current (the profile now, masked), new / newValue (masked if sensitive), newFull (sensitive only, only to an account with forms_verify), changeKind, decidable, decision, remark, decidedBy, decidedAt, fileUrl (signed link), fileName, fileSize, appliedAt, appliedBy}], history, correctionFieldIds, correctionRequestedBy, correctionRequestedAt, supersededAt, previousId, versions: [{id, version, status, submittedAt, superseded}], canDecide, canApply}`.
- **IDENTIFY** `{session, expiresAt, employee: EMPLOYEE_REF (photoUrl = signed link), mode, form: {id, title, description}, fields: [{id, label, help, type, options, required, validation, mapping, mapped, sensitive, readOnly, verify, existing (masked if sensitive), hasExisting, previousValue, section (title), sectionId, sectionDescription, correctionRemark}], sections: [{id, title, description}], previous: {id, status, version, submittedAt, remark, correctionRemark, correctionFieldIds, fieldRemarks: {fieldId: remark}, decisions: [{fieldId, label, decision, remark}]} | null, canSubmit, complete, message}`.

## Employee Profile + Documents (2026-12-01)

Owner brief 2026-12-01: the HRMS employee page `/hr/employees/:id` becomes one row of tabs (Overview, Personal, Contact & Emergency, Employment, Education & Experience, Family, Bank & IDs, Salary & Statutory, Documents, History), each section with its own Edit, every edit audited old -> new, and a Documents tab that gathers every document the HRMS keeps for the employee, with versions, a view log and time-limited share links. Code: `api/employee_profile.py` (sections, rights, masking, edits, audit, history), `api/employee_documents.py` (aggregation, files, upload / replace, share links), `api/employee_profile_views.py`, `api/urls_employee_profile.py`; models `api/models/employee_profile.py`, **migration 0208** (additive: seven new tables, nothing else changes). Tests: `api/tests_employee_profile.py`.

**The apps are untouched.** `GET /api/employees/<id>`, `/api/my/family` and `/api/my/documents` (mobile app, Employee Web App) keep their exact shapes and read the same columns / rows the profile edits, so they show a saved change at once; an upload here is an `EmployeeDocument` row, so it is in the employee's own Documents screen too.

### Rights (permission_tree.py; Account Management)

| Key | Section(s) | Unset it follows |
|---|---|---|
| `employees.profile.personal` (tab) | personal | the page `employees.profile` -> `employees` |
| `employees.profile.contact` (tab) | contact, emergency | the page |
| `employees.profile.employment` (tab) | employment, other | the page |
| `employees.profile.education` (tab) | education, experience | the page |
| `employees.profile.family` (tab) | family | the page |
| `employees.profile.bank` (existing) | bank | the page |
| `employees.profile.government_ids` (new, `inherits` bank) | governmentIds, statutory (PF / ESI / UAN, Co Emp / TDS) | `employees.profile.bank` (it covered "PF, ESI, PAN and Aadhaar" before) |
| `employees.profile.salary` (existing) | salary | the page |
| `employees.profile.documents` (existing) | documents | the page |

- **View** of a section = its key at View or Edit. Without it a sensitive section (bank, governmentIds, statutory, salary) comes back **masked** (`masked: true`; ID numbers as `XXXX XXXX 1234` via `onboarding/crypto.mask`, everything else null) and a plain one **hidden** (`hidden: true`, values null; lists `[]`). An experience row's `lastSalary` is null without salary access (`hr_automation.variables.salary_visible`).
- **Edit** of a section needs: the Employees section at Edit (the permission middleware's gate for every write under `/api/employees/`), View of the section, and then the section key at Edit **when the role sets it** (or the key it inherits: government_ids -> bank); **unset**, the old "Edit employee" right (`employees.edit`), which is what edited these fields before. So every existing role keeps exactly what it had: whoever used the Edit Employee form edits the same fields here; a role that set a section key to View / Hidden gets no Edit there. `other` is never editable.
- **Documents**: View = `employees.profile.documents`; while that key is unset, each item also needs the right its own module's endpoint needs (`employee-documents/<id>/file` -> Documents -> Extra documents, onboarding letters / uploads -> Staff Onboarding, exit files -> Resignations, generated letters -> Offer and experience letters), so nothing becomes visible to a role that could not open it before (`hiddenCount` says how many were left out). A salary letter also needs salary access. Edit (upload, replace, share, revoke) = the documents key at Edit when set, else `recruitment.documents.employee.extra` at Edit (who uploaded before).
- Branch logins see only their branch's employees (404 otherwise). Super Admin: everything. The Managing Director: what `effective_permissions` gives (Employees at Edit).

### Endpoints (HR token; errors are `{error, code?, errors?: {field: message}}`)

| Method | Path (`/api/`) | Reply |
|---|---|---|
| GET | `employees/<id>/profile` | `{employee: HEADER, sections: SECTIONS, completeness, permissions: {canView: {section: bool}, canEdit: {section: bool}}, editable: {section: [field]}, options, meta, recentActivity: [HISTORY_ROW] (5)}` |
| PATCH (PUT) | `employees/<id>/profile/<section>` | body = the section's fields (only changed ones need be sent), or `{items: [...]}` / a bare list for education, experience, family. `{ok, section, changes: [CHANGE], profile: (as GET)}`. `governmentIds` also as `government-ids` / `government_ids` |
| GET | `employees/<id>/profile/history?page=&pageSize=(<=100)&section=` | `{items: [HISTORY_ROW], total, page, pageSize}` newest first |
| GET | `employees/<id>/documents` | `{employeeId, categories: [{key, label, count, items: [DOC]}] (onboarding, employment, employee, exit), total, hiddenCount, permissions: {canView, canUpload, canShare}, uploadCategories: [{value, label}], limits: {maxBytes, extensions}, shareDays: {default: 7, min: 1, max: 30}}` |
| POST | `employees/<id>/documents` | multipart `file` + `category` (an EmployeeDocument category; `docType` accepted; default staff_letter / production_employee_documents by employment type). pdf, jpg, jpeg, png, webp, docx; 10 MB; the first bytes must match the extension. 201 DOC |
| GET | `employees/<id>/documents/<key>/file?download=1&version=N` | the file (`inline` / `attachment`, `Cache-Control: private, no-store`), logged as view / download |
| POST | `employees/<id>/documents/<key>/replace` | multipart `file` (+ `note`): EmployeeDocument only (409 `not_replaceable` for letters and onboarding / exit uploads). DOC with the new `version` |
| GET | `employees/<id>/documents/<key>/history` | `{key, title, fileName, versions: [{version, current, key, fileName, size, uploadedAt, by, replacedAt, replacedBy, fileUrl}], views: [EVENT], shares: [SHARE], events: [EVENT] (200 newest)}` |
| POST | `employees/<id>/documents/<key>/share` | `{days}` (1-30, default 7) -> 201 `{...SHARE, url, key}`; `url` = `<api origin>/api/shared-docs/<token>`. Generated letters, revoked letters: 409 `not_shareable` |
| DELETE | `employees/<id>/documents/<key>/shares/<shareId>` (also `employees/<id>/documents/shares/<shareId>`) | SHARE with `status: "revoked"` |
| GET | `shared-docs/<token>` | **public** (no login; on the permission tests' allowlist): the file inline (`?download=1` attachment), `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`; 404 unknown token, **410** expired / revoked / document gone, 429 over 60 opens a minute per address. Every open (and every refused one) is logged |

- **HEADER** `{id, employeeCode, name, firstName, lastName, photoUrl (the signed photo link, never base64), designationId, designationTitle, departmentId, departmentName, branchId, branchName, unitCode, employmentType, status, joinDate, isConfirmed, hod: PERSON | null (the effective Department Head, hod_scope), reportingManager: PERSON | null, isFactory}`; PERSON `{id, name, employeeCode, designationTitle}`.
- **SECTIONS** (editable fields in bold):
  - `personal` {**firstName**, **lastName**, fullName, **gender** (male/female/other), **dateOfBirth**, age, **bloodGroup** (A+ ... O-), **nationality**, **fatherName**, **motherName**, **photoUrl** (send a `data:image/...` to replace, null to remove; the signed link sent back changes nothing)}
  - `contact` {**phone**, **email**, **address**, branchAddress}; `emergency` {**emergencyContact**} (the free text the apps read)
  - `employment` {**employeeCode**, **employmentType**, **departmentId**, departmentName, **designationId**, designationTitle, **branchId**, branchName, unitCode, **role**, **joinDate**, **reportingManagerId**, reportingManager, hod, **workstation**, **zone**, **staffTier**, **probationEndDate**, **confirmationDate**, isConfirmed, **biometricDeviceId**, status (changed by the status switch, `employees.status`), isFactory, factoryLabel, productionPayCycle, currentShift {id, name, startTime, endTime, effectiveFrom, effectiveTo, saturdayOff}, shift (text), exitDate (an accepted resignation's last working day), promotions [{effectiveDate, fromDepartment, fromDesignation, toDepartment, toDesignation, notes, by}]}
  - `education` [{id, level (10th/12th/diploma/ug/pg/other), course, institution, boardUniversity, yearOfPassing, score}]; `experience` [{id, company, designation, fromDate, toDate, lastSalary, reasonForLeaving}]. Until HR first saves one, they are the Staff Onboarding candidate's rows (`meta.educationSource` / `experienceSource` = profile / onboarding / none); a save replaces the profile's rows and never touches the onboarding submission.
  - `family` [{id, name, relation (spouse/child/father/mother/sibling/other; a label is accepted), relationLabel, dateOfBirth, isInsuranceNominee, coveredUnderHealthScheme}]: a save keeps rows by `id`, adds rows without one, removes the missing ones (the same `family_dependents` rows `/api/my/family` reads).
  - `bank` {**bankName**, **bankAccount** (6-20 digits), **bankIfsc** (SBIN0001234)}
  - `governmentIds` {**aadhaarNumber** (12 digits), **panNumber** (ABCDE1234F), **voterId**, **passportNumber**, **drivingLicence**, **idProof** (the old free text)}. Aadhaar and PAN are stored Fernet-encrypted (`EmployeeProfileDetail`, the key of `onboarding/crypto.py`); until HR saves the section, Aadhaar / PAN are the onboarding candidate's (`meta.governmentIdsSource`), and the first save keeps them.
  - `statutory` {**pfNumber**, **esiNumber** (10 or 17 digits), **uanNumber** (12 digits), coEmpEnabled, tdsEnabled, tdsPercent, pfEsiCategory (co_emp/tds/none)} - Co Emp / TDS change only on Employees -> Co Emp.
  - `salary` {**salaryType** (monthly/weekly), **salaryAmount**, **salaryBreakup** (salary_split JSON keys), **salaryPerShift**, productionPayCycle, initialSalary, increments [{effectiveDate, previousSalary, newSalary, percent, notes, by}]}
  - `other` {hasPassword, passwordUpdatedAt, lastMobileLoginAt, locationTrackingEnabled, createdAt, updatedAt} (read only)
- **Saving a section.** A key of another section (or unknown) is refused (400 `unknown_fields`, nothing saved); read-only keys of the section are ignored. Format checks run only on a value that changed, so an older record always saves as it is (400 `invalid` + `errors`). Every field the Edit Employee form saves goes through `employee_views._employee_update_locked` (the PATCH `/api/employees/<id>` rule) with only the changed fields: branch scope and the "no branch" refusal, a new Unit Code on a branch move, employee-code uniqueness and the contract-worker clash, Staff / Production department and designation kinds, the 50% + 50% salary split (`salary_split.resolve`), photo compression, the production shift auto-assignment; its refusal is passed on as it is and nothing is saved. The fields that form never had (nationality, reporting manager, workstation, zone, staff tier, probation / confirmation dates, UAN, the government IDs) are checked here and written in the same transaction (the employee row locked).
- **Audit.** A save that changed something writes `EmployeeProfileChange` {section, summary, changes: [CHANGE], changed_by, hr_user_id, audit_log_id} and gives the Activity Logs row of the same save (`AuditLog` module `employees`, written by the old rule, else a new one) the same old / new values, so History lists it once. CHANGE `{field, label, old, new, masked}` with display values (names for ids, `₹43,000.00`, dates); Aadhaar / PAN are recorded masked, never in full. Lists record `"<Section> added"` / `"<Section> removed"` rows.
- **HISTORY_ROW** `{id ("chg-<id>" | "log-<id>"), kind (profile | document | activity), section, sectionLabel, summary, changes: [CHANGE], by, at}`: the profile's changes + document actions + the older Activity Logs rows about the employee (Edit Employee form, Add Employee ...). Values of a section the viewer may not see are masked.
- **completeness** `{percent, filled, total, missing: [{section, field, label}]}` over gender, date of birth, blood group, nationality, parents' names, photo, phone, email, address, emergency contact, department, designation, join date, reporting manager, bank name / account / IFSC, Aadhaar, PAN, education, family, salary (per shift for production) and, for Co Emp employees, PF / ESI / UAN - on the stored values.

### Documents

- Categories: **onboarding** (Staff Onboarding letters `IssuedLetter` module onboarding; the candidate's uploads the insert did not copy, `OnboardingDocument`; uploaded offer letters; the generated Offer Letter), **employment** (letters of any other module; uploaded staff letters), **employee** (identity proofs, certificates, bank passbook, production documents - `EmployeeDocument`, including the verified onboarding uploads copied there at the insert), **exit** (offboarding letters: acknowledgement, acceptance, LWD, no dues, relieving, experience / service certificates, F&F statement, farewell; the resignation evidence; clearance files; uploaded resignation letters; the generated Experience Letter). Promotions and increments store no letter.
- Keys: `emp-<id>`, `letter-<id>`, `onb-<id>`, `resignation-<id>`, `clearance-<id>`, `generated-offer`, `generated-experience`. Nothing is copied: each file is served from the row and stored file (FileBlob) that owns it.
- **DOC** `{key, source (employee_document|letter|onboarding_document|resignation_evidence|clearance_file|generated), sourceId, title, fileName, category, categoryLabel, docType, docTypeLabel, fileType, extension, size, uploadedAt, issuedAt, date, by, version, status (current|revoked|superseded|uploaded|verified|...), generated, salaryRelated, note, previewUrl, downloadUrl, canReplace, canShare, historyCount (older versions + log events), activeShares}`. Generated letters point at their own endpoints (`employees/<id>/offer-letter/pdf`, `.../experience-letter/pdf?lastWorkingDate=`), have no versions and cannot be shared.
- **Versions.** A replaced EmployeeDocument keeps its old file as an `EmployeeDocumentVersion` row pointing at the same stored file (no copy); the document row carries the new file, name, uploader and time (its id and key stay). A superseded letter is a version of the letter that superseded it; a replaced onboarding upload, of the current one.
- **SHARE** `{id, status (active|expired|revoked), days, createdBy, createdAt, expiresAt, revokedAt, revokedBy, openCount, lastOpenedAt}`; only the token's SHA-256 is stored (`DocumentShareLink.token_hash`), so a lost link cannot be shown again - make a new one. **EVENT** `{id, action (view|download|upload|replace|share|share_revoked|shared_open|shared_refused), by, actorType (hr|public), at, ip, detail, shareId}`.

### Tables (migration 0208)

| Table | Model | Columns |
|---|---|---|
| `employee_education` | EmployeeEducation | employee_id, level, course, institution, board_university, year_of_passing, score, sort, created_at, updated_at |
| `employee_experience` | EmployeeExperience | employee_id, company, designation, from_date, to_date, last_salary, reason_for_leaving, sort, created_at, updated_at |
| `employee_profile_details` | EmployeeProfileDetail | employee_id (1-1), aadhaar_number (encrypted), pan_number (encrypted), voter_id, passport_number, driving_licence, updated_at |
| `employee_profile_changes` | EmployeeProfileChange | employee_id, section, summary, changes (JSON), changed_by, hr_user_id, audit_log_id, created_at |
| `employee_document_versions` | EmployeeDocumentVersion | employee_id, document_id (SET NULL), doc_key, version, file (the old stored name), original_filename, uploaded_by, uploaded_at, replaced_by, replaced_at |
| `document_share_links` | DocumentShareLink | employee_id, doc_key, title, token_hash (unique), days, created_by, hr_user_id, created_at, expires_at, revoked_at, revoked_by, open_count, last_opened_at |
| `document_access_log` | DocumentAccessLog | employee_id, doc_key, action, share_id, actor_type, actor_name, hr_user_id, ip, user_agent, detail, created_at |

## Settings & Configuration

### PayrollSettings
**Table name:** `payroll_settings`

Singleton (pk=1) holding essentially all org-wide configurable business rules: company profile/branding, the PF / ESI rule lists of staff and production, production payroll period definition, attendance calculation mode (strict/simple), late-detection policy and deduction slabs (staff and production, plus a separate "without permission" pool), default new-shift timings, cross-midnight punch reattribution windows, production attendance window times, PF/EF salary-range rules, feature toggles, database backup directory, SMTP credentials, and portal theme.

**Key fields:**
- `staff_pf_rules`, `staff_esi_rules`, `prod_pf_rules`, `prod_esi_rules`: JSONField, default `list` (migration 0126): the PF and ESI rule lists, `[{ id, label, basis (basic | first_portion | total), minAmount, maxAmount (0 = no limit), ratePercent }]`; the only PF / ESI configuration there is; a branch can carry its own copy of all four in `BranchSettingsOverride.overrides`
- **Retired, never read or written any more** (kept because the schema is additive-only; migration 0127 converted what was enabled into the rule lists): `pf_rate`, `esi_rate`, `esi_applicable_below`, `prod_pf_rate`, `prod_esi_rate`, `prod_esi_applicable_below`, `prod_pf_ef_enabled`, `prod_pf_ef_rules`, `staff_payroll_rules_enabled`, `prod_payroll_rules_enabled`
- `prod_cycles` — JSONField, nullable; `{weekly|biweekly|monthly: {weekStart: monday|tuesday|…|sunday, anchorDate, lateFreeAllowance, lateSlabs}}` (`weekStart` is the weekday the cycle's 7-day weeks start on; the first release's `mon_sat` / `sun_sat` are still read, and saved, as `monday` / `sunday`), the period rule and late rules of each production pay cycle (Settings → Production Payroll → Weekly / BiWeekly / Monthly). A cycle with no late rules of its own uses the shared `prod_late_*` values. Validated by `production_cycles.merge_prod_cycles`; written through `PUT /api/payroll-settings` key `prodCycles` under the `settings.production_payroll` group, merged per cycle and key (a null late value hands the cycle back to the shared rules). Since 2026-12-03 each cycle may also hold `history: [{from, weekStart, firstStart, days}]` (server-written only: the dated period rules, production_schedule.py; the last entry follows the live keys), and the value may hold `autoGeneration: {enabled, updatedBy, updatedAt}` (the production cycles' switch of Automatic generation). The schedule keys are company-wide: a branch overlay keeps only its own `lateFreeAllowance` / `lateSlabs` per cycle
- `prod_period_frequency` — TextField, `choices=PERIOD_FREQ_CHOICES` (weekly/2weeks/3weeks/monthly); the five `prod_period_*` columns are the old single production schedule, no longer used by production payroll
- `prod_period_style` — TextField, `choices=PERIOD_STYLE_CHOICES` (calendar_month/weekday_anchored/custom_recurring)
- `prod_period_weekday_anchor` — TextField, `choices=WEEKDAY_ANCHOR_CHOICES` (mon_sat/sun_sat), nullable
- `prod_attendance_mode` — TextField, `choices=[("simple","Simple"),("strict","Strict")]`
- `attendance_mode` — TextField, default `"strict"` (strict | simple)
- `cl_balance_since` — DateField, default 2026-11-02 (migration `0139_cl_balance_since`): the day the Casual Leave policy (`casual_leave_policy`, Settings -> Casual Leave since 2026-11-21) starts counting; CL dated earlier keeps the one-per-month rule (`api/cl_balance.py`; `GET|PUT /api/casual-leaves/policy`). Since 2026-11-19 a CL dated on a new-rule birthday uses no balance (`cl_balance.new_rule_birthdays`, `Part.birthday`)
- `staff_next_morning_enabled` — BooleanField, default and `db_default` True; `staff_next_morning_cutoff` — TimeField, default and `db_default` 06:00; `staff_next_morning_from` — DateField, nullable (migration 0166; the data step sets it to the IST day 0166 ran on every existing row; NULL = every day). The staff next-morning cut-off (`shift_engine.staff_next_morning_applies`, `staff_next_morning_applies_on(day)`): a punch on D+1 before the cut-off (or before D+1's shift start − `first_punch_pre_shift_buffer_hours`, whichever is earlier, on a working day) belongs to an open day D; days before the from-date keep `last_punch_post_shift_grace_hours`. Company-wide (`user_settings.COMPANY_WIDE_FIELDS`); API keys `staffNextMorningEnabled`, `staffNextMorningCutoff`, `staffNextMorningFrom`
- `early_out_half_day_before` — TimeField, nullable, default and `db_default` 16:30 (migration `0203_early_out_half_day`, 2026-11-30): staff, company-wide; a last punch before it (and before the shift end) makes an otherwise Full Day a Half Day instead of a Penalty Early Out; NULL = off
- `late_deduction_slabs`, `without_permission_deduction_slabs`, `prod_late_deduction_slabs` — JSONField (threshold tables)
- `permission_pricing_enabled`: BooleanField, default `False`, `db_default=False` (migration 0128). Staff only, company-wide. OFF: an excess permission (approved beyond `permission_monthly_cap`) is one mark in the late pool. ON: excess permissions leave the pool and are priced by the two fields below
- `permission_free_allowance`: IntegerField, default 0, `db_default=0`: excess permissions a month that cost nothing (0-999)
- `permission_deduction_slabs`: JSONField, default `list`, `db_default=[]`: `[{"fromPermissions": N, "deductionShifts": D}]`, ascending, the highest row reached wins and the last row holds beyond itself (looked up by `payroll_views.permission_shift_deduction`, which feeds `late_shift_deduction`'s `slabs=` hook). All three are in `user_settings.COMPANY_WIDE_FIELDS`
- RETIRED 2026-12-04 (no longer read or written; see *Bonus Management*, `bonus_settings`): `bonus_percent` / `bonus_wage_ceiling` / `bonus_eligibility_ceiling` and `prod_bonus_percent`: DecimalField(5,2), default 8.33, `db_default` (migration 0128); `prod_bonus_wage_ceiling`: DecimalField(10,2), default 7000; `prod_bonus_eligibility_ceiling`: DecimalField(10,2), default 21000. The PRODUCTION twins of `bonus_percent` / `bonus_wage_ceiling` / `bonus_eligibility_ceiling` (which stay the staff values; `bonus_fy_start_month` stays one value for both classes and is not enforced company-wide: the bonus engine reads the employee's branch value, the reports and the MD portal the company row, so set it from the company login). Branch-overridable. Both sets are applied per payslip: the ceiling to each payslip's `basic` over the financial year, the eligibility limit to the latest payslip. Migration 0129 copied the then-current staff values into them (universal row and every branch override setting a bonus key), idempotently
- `theme_custom` — JSONField, default `dict`
- `smtp_password` — TextField (plaintext, per codebase convention)
- `hr_contact_name` / `_phone` / `_whatsapp` / `_email` / `_hours`, `support_contact_name` / `_phone` / `_whatsapp` / `_email` / `_hours`, `contact_note` — TextField (Settings → HR Contact; migration `0105_hr_contact_details`). Written through `PUT /api/payroll-settings` under the `settings.hr_contact` permission group and validated by `support_contact_views.clean_updates` (one phone number of 6-15 digits, a valid email, length limits of 80 / 30 / 120 / 120 / 500). **Company-wide only**: a branch login gets `403 company_wide_contact`, so no private branch copy can exist. Published through `GET /api/support-contact`.
- `updated_at` — DateTimeField
- Access pattern: `PayrollSettings.get()` classmethod (`get_or_create(pk=1)`)

### BranchSettingsOverride
**Table name:** `branch_settings_overrides`

One branch's overrides layered on top of the universal `PayrollSettings` row — stores only the fields that branch has actually changed, as a JSON map, so untouched settings continue tracking the universal default automatically.

**Key fields:**
- `branch` — OneToOneField → `Branch`, `on_delete=CASCADE`, related_name `settings_override`
- `overrides` — JSONField, default `dict` ({field_name: value})
- `updated_at` — DateTimeField

## Backup

### BackupSchedule
**Table name:** `backup_schedule`

Singleton (pk=1) controlling the automated full-application backup job: schedule, retention, and last-run status.

**Key fields:**
- `is_enabled` — BooleanField, default False
- `time` — TimeField, default 02:00
- `days_of_week` — TextField, default `"*"`
- `retention_count` — IntegerField, default 14
- `last_run_at`, `last_run_status`, `last_run_summary` — DateTimeField / TextField

### BackupDriveConfig
**Table name:** `backup_drive_config`

Singleton holding optional Google Drive offsite-copy configuration for backups (local storage remains primary).

**Key fields:**
- `is_enabled` — BooleanField, default False
- `folder_id` — TextField
- `service_account_json` — TextField (plaintext service-account key, per codebase convention)
- `last_upload_at`, `last_upload_status`, `last_upload_summary` — DateTimeField / TextField
</content>

## MD Portal Assistant (api/models/md_assistant.py)

None of this is company data: it is the assistant's own bookkeeping. The Gemini API key is **never** stored (environment only).

### MdAssistantSettings
**Table name:** `md_assistant_settings`

Singleton (pk=1), edited by the super admin in Account Management → MD profile.

**Key fields:**
- `enabled` — BooleanField, default True
- `model`, `fallback_models` — TextField (comma list); defaults `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite,gemini-3.8-flash`
- `thinking_level` — TextField, default `low`
- `privacy_mode` — BooleanField, default True (employee names become tokens before anything leaves the server)
- `max_tool_rounds` (5), `requests_per_minute` (8) — IntegerField
- `updated_at`, `updated_by`

### MdConversation
**Table name:** `md_conversations`

A conversation of the MD with the assistant. `user` → `HRUser` (CASCADE), `title`, `created_at`, `updated_at`; index on (`user`, `-updated_at`). Only the owner can read it.

### MdMessage
**Table name:** `md_messages`

One question or answer. `conversation` → `MdConversation` (CASCADE), `role` (`user`/`assistant`), `status` (`pending`/`running`/`done`/`error`), `content` (the text), `payload` (JSON: spoken summary, explanation, suggested pages, follow-ups, progress, confidence), `input_mode` (`text`/`voice`), `language`, `page_context` (JSON: what page and filters were on screen), `model_used`, `error`, `created_at`, `started_at`, `finished_at`.

### MdAssistantUsage
**Table name:** `md_assistant_usage`

Gemini requests per model per **Pacific** day (when Google resets the free quota). `day`, `model` (unique together), `requests`, `prompt_tokens`, `output_tokens`, `rate_limited`, `daily_limit_hit`.
