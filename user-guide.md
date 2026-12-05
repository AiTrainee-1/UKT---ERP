# UK Textiles ERP — Complete Workflow & User Guide

> **A practical, non-technical guide for everyone who uses this system — HR, Admin, Department Heads, and Employees.**

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [User Roles & Who Does What](#2-user-roles--who-does-what)
3. [How to Log In & Navigate](#3-how-to-log-in--navigate)
4. [HR Module — Page-by-Page Guide](#4-hr-module--page-by-page-guide)
   - [4.1 HR Dashboard](#41-hr-dashboard)
   - [4.2 Employees](#42-employees)
   - [4.3 Attendance](#43-attendance)
   - [4.4 Geo Attendance & On-Duty Tracking](#44-geo-attendance--on-duty-tracking)
   - [4.5 Staff Payroll](#45-staff-payroll)
   - [4.6 Production Payroll](#46-production-payroll)
   - [4.7 Settlement (Advances & Loans)](#47-settlement-advances--loans)
   - [4.8 Recruitment Dashboard](#48-recruitment-dashboard)
   - [4.9 User Management (Department Approvers)](#49-user-management-department-approvers)
   - [4.10 Settings](#410-settings)
   - [4.11 Managing Director (MD) Portal & AI Assistant](#411-managing-director-md-portal--ai-assistant)
   - [4.12 SMS Control (Codes by SMS)](#412-sms-control-codes-by-sms)
   - [4.13 WhatsApp Control (how WhatsApp messages go out)](#413-whatsapp-control-how-whatsapp-messages-go-out)
   - [4.14 Gate Pass, Visitors and Tea Break](#414-gate-pass-visitors-and-tea-break)
   - [4.15 The Gate Monitor and the Reception Desk (screens for security and front-desk staff)](#415-the-gate-monitor-and-the-reception-desk-screens-for-security-and-front-desk-staff)
5. [Employee Self-Service Module](#5-employee-self-service-module)
   - [5.1 Employee Dashboard](#51-employee-dashboard)
   - [5.2 Leave Management](#52-leave-management)
   - [5.3 Salary Slips](#53-salary-slips)
   - [5.4 Profile](#54-profile)
   - [5.5 Notifications](#55-notifications)
   - [5.6 Compensation](#56-compensation)
   - [5.7 HOD Assignment](#57-hod-assignment)
   - [5.8 Signing In With a Code](#58-signing-in-with-a-code)
6. [End-to-End Workflow Diagrams](#6-end-to-end-workflow-diagrams)
   - [6.1 Monthly Payroll Workflow](#61-monthly-payroll-workflow)
   - [6.2 Attendance Sync Workflow](#62-attendance-sync-workflow)
   - [6.3 Leave Request Workflow](#63-leave-request-workflow)
   - [6.4 On-Duty (Field Visit) Workflow](#64-on-duty-field-visit-workflow)
   - [6.5 Advance / Loan Workflow](#65-advance--loan-workflow)
7. [Key Concepts Explained](#7-key-concepts-explained)
8. [Common Tasks — Step by Step](#8-common-tasks--step-by-step)
9. [What You Should and Should Not Do](#9-what-you-should-and-should-not-do)
10. [Onboarding Checklist for New Users](#10-onboarding-checklist-for-new-users)

---

## 1. System Overview

The **UK Textiles ERP** is an integrated Human Resources and Payroll management system built specifically for a garments manufacturing environment. It manages the **entire employee lifecycle** — from the moment someone is hired, through day-to-day attendance tracking, leave requests, salary generation, advances, and eventually separation.

### What Does This System Handle?

| Area | What it manages |
|------|----------------|
| **Employee Records** | All employee personal, professional, and document data |
| **Attendance** | Daily punch-in/punch-out from biometric devices; manual overrides; shift tracking |
| **Leave & Permissions** | Requests, approvals, and balances for all types of leave |
| **Payroll — Staff** | Monthly salary generation for office/admin staff with proper deductions |
| **Payroll — Production** | Shift-segment–based payroll for factory floor workers |
| **Advances & Loans** | General and term-loan cash advances with automatic EMI deduction from payroll |
| **Geo-Attendance** | GPS-based tracking for employees on field/client visits ("On-Duty") |
| **Recruitment** | Vacancy tracking, department headcount, new joinee monitoring |
| **Documents** | Auto-generation of Offer Letters, Appointment Letters, ID Cards, Salary Slips |
| **System Settings** | Company profile, payroll config, biometric devices, backup/restore |

### Two Types of Users

The system is split into two separate portal views:

- **HR Portal** — Full management view used by HR staff, admins, and management.
- **Employee Portal** — A simplified self-service view where individual employees check their own attendance, apply for leave, and download their salary slips.

---

## 2. User Roles & Who Does What

### Role Hierarchy

```
Super Admin
    │
    ├── Admin (Full HR access)
    │       │
    │       ├── HR Staff (access per assigned modules)
    │       │
    │       ├── Department Heads / Approvers (mobile app approval)
    │       │
    │       └── Employees (self-service portal only)
    │
    ├── HR Manager   (pages + approvals from its role; supervises HR Assistants)
    │
    └── HR Assistant (restricted; never approves missing punches or attendance edits)
```

### Role Descriptions

#### 🔑 Super Admin
- Has unrestricted access to every feature in the system.
- Is the only role that can perform **automated database restores** (restoring from a backup file).
- Manages all other user accounts and permission levels.
- Should be used sparingly — only for system-level operations.

#### 👤 Admin / HR Admin
- Full access to all HR modules: employees, attendance, payroll, settings.
- Creates new employee records and manages the full employee lifecycle.
- Runs payroll generation and issues salary slips.
- Approves or rejects advances/loans.
- Sets up biometric devices and attendance policies.
- Configures document templates (offer letters, ID cards, etc.).
- Manages backup and data integrity.

#### 👥 HR Staff (Restricted Access)
- Access to specific HR modules as assigned by the admin.
- Each module can be set to **Full Access**, **View Only**, or **Hidden** for each HR user.
- Examples: An HR staff member may have full access to Attendance but only view-only access to Payroll.
- Permissions are managed via **Account Management** (accessible to Admin).

##### Account Management (Admin only)
- **Summary:** cards at the top count the accounts (and how many are tied to one branch), the active and the disabled ones, and the roles. A yellow note lists accounts that have **no role**: they can't open any module until one is given (an administrator needs no role and is never counted).
- **Accounts tab:** search by username, name, email, role or branch (every word you type has to match), narrow by **Active / Disabled**, **role** or **branch** (including "Company-wide only"), and sort by any column heading. Each row shows who the person is, their role and branch, whether the login is active, and when they last signed in. Edit, disable/enable and delete sit at the end of the row; deleting asks for confirmation first. The administrator account can be edited but not disabled or deleted.
- **Roles & Permissions tab:** each role shows how many accounts use it (click to see them) and a bar of how much it opens up: *edit*, *view* only and *hidden* modules. Deleting a role that is in use tells you how many accounts will be left without one.
- **Role editor (since 11 November 2026: every page, tab, sub-tab and feature):** the list follows the sidebar: **Main, HR Operations, Payroll, Recruitment, Administration**, then each section or page, its tabs, their sub-tabs and the features on them (for example *Staff Payroll → Payroll - Issues*, *Compensation → OT Detection → Type 2 → Waiting for HR*, *Settings → Staff Payroll → Bonus*, *Dashboard → Salary cost*). Every line has a **Hidden / View / Edit** switch and a small label saying what it is (Page, Tab, Sub-tab, View, Feature) and what it is for. **A part with no setting of its own follows the one above it** (it says *follows Staff Payroll*): change a page and all its tabs change with it; set a tab yourself only where it should be different, and its ↺ button makes it follow again. A page whose parts were set differently shows **N custom · reset**. A few lines say *follows Attendance* or *follows ID Cards* although they sit elsewhere: they were part of that page before they had a setting of their own, so every existing role keeps exactly what it had. Each heading shows how much of it is open (**12 of 40 edit**) and has its own Hidden / View / Edit switch for everything under it. **Expand all / Collapse all** opens every level; the **search** finds tabs and sub-tabs by name and shows the path to them. **Set everything to...** and **Copy from another role** work as before (nothing is saved until you press **Save**); closing with unsaved changes asks first. Role names must be unique.
- **Screen only:** a line marked **Screen only** shares its data with its page (the same list, filtered). Hidden removes it from the portal and View locks its buttons, but someone who can open the page could still read that data through the page's own connection. Every other line is also refused by the server. Lines with a **lock** (Account Management, Activity Logs, Assistant Activity, Endpoint Sharing, signing a device out, the Administration and MD report groups) are listed so nothing is missing, but no role can be given them: they stay with the Super Admin (or the MD, or HR Managers by account type). The full list, with what each line controls, is `permission-inventory.md`.
- **Role editor → Made for:** *Any account*, *HR Managers only* or *HR Assistants only*. A role made for one category can only be given to accounts of that category.
- **Role editor → Approvals tab:** one switch for **every** kind of decision, listed under the page it is made on (27 switches): *Leave & Holiday* (Leave requests, Permission requests), *Casual Leave*, *Attendance* (Missing punch requests, Attendance edit requests), *Geo Attendance* (On-Duty requests, On-Duty punch verifications), *Outpass*, *Requests page - Other requests* (each request-form type on its own: **Leave Request, Salary Enquiry, Shift Correction, Advance Request, Permission Request, General Query**), *Recruitment* (Resignations, Interview results, Resume screening decisions), *Settlement* (**General advances**, **Term advances (loans)**), *Staff Payroll* (Hold / unhold a salary, Add a new joiner to the payroll, **Payroll Done**, **Mark the month as Paid**, **Release & pay**, Mark a salary as cleared), *Compensation* (OT shift compensation; Holiday / Sunday work claims are listed too, without a switch: only the Department Head decides them) and *Bonus* (approval and payment). The switches are **separate from the Hidden / View / Edit levels**: a role can edit a module without approving its requests, or approve them with View only. Decisions marked **Also needs Edit** (the payroll month, OT, bonus, interview and screening decisions) are an extra right on top of Edit, never instead of it; Payroll Done, Mark as Paid and Release & pay also still need a login for the whole company. Each heading has **All on / All off**. Every role made before November 2026 shows **"Approvals follow Edit (the original rule)"**: whoever can edit a module can approve its requests, exactly as before. Press **Set approvals separately** to switch to individual switches, or **Follow Edit again** to go back. A role that had the old single *Other requests* or *Advance* switch keeps it for every request type / both advance types until you change one of them (the line says *follows the old switch*); a decision that only ever needed Edit says *follows Edit until set*. In a role made for HR Assistants, *Missing punch requests* and *Attendance edit requests* are shown **locked** and stay off.
- **Activity Logs:** every account change (category, role, the person's own access changes, activation), every role change and every approval or rejection by HR is recorded, with the old and new values.

##### HR Manager and HR Assistant accounts (Super Admin only)

Account Management has five tabs: **Accounts, Roles & Permissions, MD profile, HR Manager, HR Assistant**. Only the Super Admin can open it; HR Managers and HR Assistants cannot create, edit or deactivate any account.

- **HR Manager:** works inside the pages, actions and approvals its role (plus any changes for that person) gives it, approves the requests HR Assistants may not (missing punches, attendance edits), and reviews the assistants' activity. It never sees Account Management or Activity Logs.
- **HR Assistant:** a restricted login for day-to-day work (permissions, leave, compensation, payroll and attendance editing, as the role allows). It **can never approve a missing-punch request or an attendance edit**, whatever its role says: the Approve buttons are not shown, and the server refuses a direct call. Its edits take effect at once, as anyone else's do; it can still propose attendance changes, which go to the Department Head and then to an HR Manager or the Super Admin.
- **Each tab** lists the accounts of that category with search and Active / Disabled pills: role, **Access** ("Follows role" or "N custom"), branch, status, last login, and buttons for the person's **activity**, **edit** and **deactivate / activate**. **Create HR Manager / Create HR Assistant** opens a form with the login details, the role (the starter role is picked for you), the branch, and **Access for this person**: *Pages & actions* (every module at the level this person gets; change one to make it **Custom** for them only, ↺ to follow the role again) and *Approvals* (the same switches as the role; locked items stay off for assistants). **Reset all to the role** removes every change for that person. The summary at the bottom says what the person can approve.
- **Starter roles** (editable like any other role; they are new, no existing role or account was changed):
  - **HR Manager - default:** Edit on the HR operations pages (Dashboard, Employees, Attendance, Manage Shift, Leave, Casual Leave, Missing Punch, Requests, Promotion, Increment, Bonus, ID Cards, Recruitment, Staff and Production Payroll, Compensation, Salary, Salary Slip, Settlement, Reports, Geo Attendance, Outpass / Visitors, Notifications, Chat), Manage Branch view only; **Hidden:** Settings, User Management, Login Devices, Mobile App Login, WhatsApp / SMS / Gmail Control. Approves every request type.
  - **HR Assistant - default:** Edit on Requests (permissions), Leave, Casual Leave, Compensation, Staff and Production Payroll, Attendance; View on Dashboard, Employees, Manage Shift, Missing Punch, Salary, Salary Slip; everything else hidden. Approves **Leave** and **Permission** only; Missing Punch and Attendance edits are locked off.
- **Branch:** an HR Manager limited to one branch only approves that branch's requests and only reviews that branch's assistants. Every HR decision is now also refused for a request of another branch (the lists never showed those).
- **Who is signed in:** an HR Manager or HR Assistant sees their name and a small **HR Manager / HR Assistant** badge in the sidebar.

##### HR Assistant activity (Super Admin and HR Managers)

Sidebar → **Administration → Assistant Activity** (also the activity buttons on the HR Manager / HR Assistant tabs). Every change, approval, rejection and sign-in by the HR Assistants, newest first: when, who, what (with old → new values where they were recorded), filtered by person, module, action, dates or a search, and **Download CSV** for the page on screen. An HR Manager sees the assistants of their own branch (all assistants for a company-wide manager), and only the modules they can open themselves. The Super Admin sees everyone and can switch to the **HR Managers'** activity too. What is sent is kept without passwords, codes, bank details, photos or files.
#### 🏗️ Department Head / Approver (HOD)
- Not a separate login type — these are **regular employees** who have been designated as approvers via **User Management**.
- They use the **mobile app** to approve or reject:
  - Leave requests
  - Permission/half-day requests
  - Attendance correction requests
  - Resignation requests
  - On-Duty (field visit) sessions
  - Compensation claims (Sunday / holiday work, overtime, birthday credit, using the balance) that the employee or HR raises
- They can be assigned to cover specific departments or individual employees.

#### 👷 Employee
- Has access only to the Employee Self-Service portal.
- Can view their own attendance, leave balances, and salary slips.
- Can apply for leave or permission through the mobile app.
- Cannot see any other employee's data.

---

## 3. How to Log In & Navigate

### Logging In
1. Open the application in a web browser.
2. Enter your **Employee Code** (or username) and **Password**.
3. The system automatically redirects you to the correct portal based on your role:
   - HR staff → HR Portal
   - Regular employees → Employee Portal

### HR Portal Navigation
The HR portal has a **sidebar** on the left with sections for each module. On mobile, tap the hamburger menu (☰) in the top-left to open it.

**Important:** If a module shows a banner reading *"View only — browse and inspect freely, changes can't be saved,"* it means your account only has read access for that section. You can still see all the data, but cannot make any changes.

### Session & Security
- Sessions expire after a period of inactivity; you will be redirected to the login page.
- Always **log out** when using a shared computer.

---

## 4. HR Module — Page-by-Page Guide

---

### 4.1 HR Dashboard

**What it's for:** The first page you see after logging in as HR. It gives a real-time overview of the most important numbers across the entire organization.

**What you see:**

| Card | What it shows |
|------|--------------|
| Total Employees | How many active employees are in the system |
| Present Today | How many employees are marked present today (from biometric sync) |
| On Leave | Employees on approved leave today |
| New Joiners (30 days) | Employees who joined in the last 30 days |
| Pending Leaves | Leave requests waiting for approval |
| Pending Approvals | All pending action items |
| Biometric Sync | Status of the last biometric device sync |

**Quick Actions:** The dashboard has shortcuts to common tasks:
- Sync Attendance (pull today's data from fingerprint machines)
- Go to Employee list
- Start Payroll generation

**When to use it:** Start here every day to check the overall pulse of the organization and spot urgent items.

#### Analytics: Staff Analytics and Production Analytics (month by month, 4 Dec 2026)

**Where:** the sidebar, right under Dashboard: **Analytics → Staff Analytics** (`/hr/analytics/staff`) and **Analytics →
Production Analytics** (`/hr/analytics/production`). Each is a page of its own with only its own checks (Staff: leave,
late, missing punches, On-Duty, permissions, attendance edits and the Department Heads; Production: days off, late,
night work, continuous leave, late details), its own filters and its own Excel / PDF export. Opening plain
`/hr/analytics`, or an old link with `?tab=production`, lands on the right page.

**Pick the month first.** The month sits at the top right: `‹ November 2026 ›`. The arrows step a month; tapping the
month's name opens the year with its twelve months, and under each month the number of employees who have records in
it (`none` when nobody has). A month after this one cannot be picked. The month is always in the address
(`?month=2026-11`), so a reload or a link you send opens the same month.

**Only employees with records in that month are shown.** "Records" means attendance that month: a day they worked
(punches, half a shift, production shifts) or a day of approved leave. Someone who joined after the month, left before
it, is inactive and had nothing then, or simply has no data that month does not appear anywhere on the page: not in the
figures, the lists, the employee picker or the exports. Someone who joined in the middle of the month and worked is
shown, and the days before they joined are never counted as days off. Someone who has left since is still shown for the
months they worked. (A person with no punches and no leave for the whole month is not listed for that month; the
Employees → Investigation page is where long absences are followed.)

**Narrow it further:** the "Days of the month" select (Whole month, one Monday-Sunday week of it, or a Custom range with
From / To), the department, one employee (only those with records are offered) and the search. **Clear** puts the
filters back and keeps the month. The figures at the top, the "Employees needing attention" list (its level select:
Needing attention, High, Attention, Watch, Everyone with an issue), the category cards and the drill-downs all follow
the same month and filters.

**Who can open them:** Account Management → a role's **Analytics** with its two pages, **Staff Analytics** and
**Production Analytics**. A role that never set them follows Analytics, which follows Attendance, so nobody lost or
gained access; hiding one page also stops the server from answering for that type.

---

### 4.2 Employees

**What it's for:** The complete employee directory. This is where all employee records live.

#### Employee List View
- Displays all employees with their photo (if uploaded), name, employee code, department, designation, and status.
- Use the **search bar** to find an employee by name, code, or department.
- Filter by **Active / Inactive / All**.
- Filter by **Department** or **Employment Type**.

#### Adding a New Employee
Click **Add Employee** (top right). Fill in:
- Personal details: Name, date of birth, gender, blood group, contact info
- Professional details: Employee code, department, designation, date of joining
- Salary details: Salary Amount and its 50% + 50% split (whether the employee pays PF / ESI is decided by the **Co Emp** switch, see below)
- Documents: Upload Aadhaar, PAN, photographs, etc.

> **Important:** The employee code is the system's unique identifier for an employee. It cannot be changed after it's used in any attendance or payroll record. Choose it carefully (e.g., format like `EMP001`).

##### Salary Split (50% + 50%)

For a salaried employee (Salary Type **Monthly** or **Weekly**) the salary is always divided into two equal halves:

| Portion | Share | Made up of |
|---|---|---|
| **First portion** | 50% of the salary | Basic + DA + Retaining Allowance |
| **Second portion** | 50% of the salary | Other Allowance + Petrol Allowance + HRA + Special Allowance + CA |

- **It fills itself in.** As soon as you type the Salary Amount, all eight amounts appear (each portion is shared equally between its components, and if the salary has an odd paisa it goes to the first portion). Type a different salary and they are worked out again.
- **You can change any amount.** For example, put most of the first portion into Basic. The two portions show a live total with a green tick when correct or how much is over / short in red.
- **The 50% + 50% rule is mandatory.** Save is blocked until each portion is exactly half of the salary (so the two halves add up to the salary). **Reset to automatic split** puts the equal split back.
- **Older employees** with no split on record get a suggested split on their Edit page; saving records it. Employees paid **per shift** (Production) have no monthly amount, so no split.
- **When the salary changes** (only through an approved Promotion & Increment request since 4 Dec 2026, see 4.16) the split is re-worked to the new salary, keeping the way each half was shared, unless the request gives its own split.
- **Bulk upload:** the last eight template columns (Basic … CA) hold the split. Leave them blank and it is done for you; if you fill them, blanks count as 0 and each half must be exactly 50%. A template downloaded before these columns existed still uploads. So does one downloaded before two column names were corrected (RHA is now **HRA**, Retention Allowance is now **Retaining Allowance**): the old headers are read as the new ones.
- **Nothing else changes.** The split is a record of how the salary is made up; payroll, attendance and salary slips still calculate from the Salary Amount exactly as before.

#### Employee Profile
Click any employee's name to open their full profile. The profile is split into tabs:

| Tab | Contents |
|-----|----------|
| **Overview** | Personal & professional details, contact info |
| **Attendance** | Monthly attendance summary for this employee |
| **Leave** | Leave history and remaining balances |
| **Payroll** | Salary history for this employee |
| **Documents** | Upload/download KYC documents, offer letters, etc. |
| **ID Card** | Preview and generate the employee's ID card |

#### Bulk Operations
On the employee list, select multiple employees using the checkboxes to:
- **Export** employee data to Excel
- **Bulk update** department or designation
- **Deactivate** employees who have left

#### Employee Bulk Upload (Employees → Bulk Upload)
Add many employees at once, or fix many existing ones, with Excel. **Staff and Production are separate**: pick one first, and everything below it is for that kind only.

- **Add new employees:** download the **Staff** or **Production** template (each has its own columns: Staff has Salary Type, Salary Amount and the 50%+50% split; Production has Salary Per Shift), fill it in and upload it. Rows starting with `SAMPLE` are examples and are always skipped. Only Employee Code and First Name are required. A Production sheet uploaded in the Staff section (or the other way round) is refused with a clear message.
- **Active employees / Inactive employees:** download the active (or inactive) employees of that kind, edit the cells you want to change, and upload the file back. Rows are matched by Employee Code, a blank cell never erases stored data, and a **Status** column (Active / Inactive) lets you retire someone or bring them back. A row from another list (for example a Production employee in the Staff file) is refused.
- **Departments and designations are created for you.** If a row names a department or a designation that does not exist yet (say "Quality Checker"), it is created and given to that employee: the designation under the employee's department, the department in the employee's branch. Spelling is matched ignoring capitals and extra spaces, and "-", "N/A" or "nil" mean *none*. The check lists what **will be created**, and after the upload what **was created**, so a typo shows up before it becomes a new designation.
- **Big files:** up to 5,000 employees and 10 MB per file. If a file is too big to process in one go the server tells you, **changes nothing**, and says how many rows to split it into; when you upload the parts, leave *employees not in the file* on **Keep**.
- **Every file is checked first.** Nothing is saved when you choose the file: you see every row and what would happen to it, then press **Import / Apply**. The result shows the tallies and, for every row, the Excel row number, the employee code and name, the outcome (Created, Updated, Unchanged, Duplicate, Invalid, Failed, Not found, Skipped) and the reason or the fields that changed. **Needs attention** lists only the rows that did not go through. **Report** downloads the same as an Excel file.
- **Employees missing from an update file:** if people of that kind are not in the file you uploaded, you are asked what to do with them: **leave them as they are** (the default), **make them Inactive**, or **delete them and all their data**. You can decide one by one, and deleting asks you to type DELETE. Nothing is ever removed on its own.

#### Co Emp and TDS (Employees → Co Emp tab)

**What it's for:** deciding **who pays PF and ESI** and **who has TDS** (tax deducted at source). Nothing else on this tab edits an employee: use the Employees list to edit, make inactive or delete.

- **Co Emp is the PF / ESI switch.** Only an employee whose **Co Emp** switch is **ON** can ever have PF or ESI deducted, and then only if a PF or ESI rule in **Settings → PF & ESI** fits their salary. Every other employee has no PF and no ESI, whatever the rules say. The same switch keeps the employee visible in the company portal (CoPortal), exactly as before.
- **Staff and Production are listed separately.** Each row shows the employee and the switch. Switching Co Emp on or off takes effect at the **next payroll generation**; payroll already generated is never changed.
- **TDS: Tax Deducted at Source.** The **TDS** button (next to Inactive, Bulk Upload and Add Employee) opens the TDS list for Staff and Production. **Add Employee** asks for the **employee code** and a **TDS percentage** (more than 0, up to 100, two decimals at most). If the employee was Co Emp they are **moved out of Co Emp** into TDS automatically (they now have TDS instead of PF and ESI); an employee who was not Co Emp is simply added. The pencil changes the percentage later; the bin removes the employee from TDS, after which they have **neither** PF/ESI nor TDS until you switch Co Emp on again. Switching Co Emp on for an employee who is in TDS asks you first and takes them out of TDS. An employee is in **one** of the two, never both. TDS employees stay visible in the company portal.
- **What TDS does in payroll.** TDS is the employee's TDS percentage of everything they **earned in the period** (the pay earned plus overtime for staff; the period's pay for production), rounded to paise, and it comes off the net pay. It shows as a **`TDS (10%)` line on that employee's salary slip**, in the payroll Details page, in a **TDS column** of the Salary Statement and the payroll reports, and in the **TDS Statement** report. Employees who are not on the TDS list never get a TDS line.
- **How many employees have PF / ESI, and how many do not.** The **PF / ESI coverage** box at the top of the tab counts the active employees of each kind: **total**, **Co Emp**, **with PF**, **with ESI**, **with both**, **Co Emp but no PF or ESI** (no rule fits their salary), **TDS** and **not Co Emp** (so no PF or ESI). A Production worker who is Co Emp but has no generated payroll yet shows as **not evaluated**, because production pay changes every period. **Download Excel** and **Download PDF** give the same numbers with one row per employee (one sheet or section for Staff and one for Production); the same report is in **Reports → Payroll & Salary → PF / ESI Coverage**. A branch login only sees its own branch.
- **Who can do it.** Anyone with the Employees permission can read the tab; switching Co Emp and changing TDS needs Edit. Every TDS change is written to the audit log.
- **When you start using this.** From now on PF and ESI depend on this switch. **Until you switch Co Emp on for them, employees who used to get PF / ESI get none on the next payroll generation.** Already generated payroll is not recomputed. The PF and ESI settings that existed before were carried over as rules, so after you switch the right people on, the percentages are what they were.

#### Separating an Employee (Making Inactive)
When an employee resigns or is terminated:
1. Go to their profile.
2. Change their status to **Inactive** and set the Last Working Day.
3. Their attendance will stop being synced from that date.
4. They will no longer appear in payroll generation.
5. Their employee portal login is also disabled.

#### What NOT to do in the Employee section
- ❌ Do not delete an employee record — mark them as Inactive instead, so historical records (attendance, payroll) are preserved.
- ❌ Do not change an employee's code after it has been used in attendance or payroll.
- ❌ Do not add duplicate employees (one person, two records).

---

#### Investigation: employees who keep not coming (23 Nov 2026)

On the Employees page, **Investigation** (next to **Inactive**) opens `/hr/employees/investigation`, for staff and production. Days are **calendar days** since the employee last attended (a punch, an On-Duty day or a day HR set as worked), up to yesterday; Sundays and holidays in between count. A day on which the employee's unit recorded almost no punches (fewer than 1 in 10 of its people: the device or its connection was down) is a **no-data day** and is not counted, so an outage never makes people look absent.

- **15 Days** (away 15-29 days) and **30 Days** (30 or more): each row shows the last day attended, the days away, the approved leave in that time, and the latest decision. **Leave details** shows the absence day by day (leave, holiday, Sunday, no data, absent), their leave and Casual Leave requests and the last punches. **Mark inactive** (with a reason) moves the employee to the Inactive list, like the Inactive switch. **Keep active** (with a reason, for example agreed long medical leave) tells the Auto Trigger to leave them alone until they attend again; a later absence starts fresh.
- **Auto Trigger**: every night at 01:00 the system marks inactive everyone away **more than 30 days** who is not kept active. It never inactivates someone whose every working day away is **approved leave**, or someone with **no attendance ever recorded** (they stay listed for HR to check). The tab shows the switch (on from the start; a login for all units can turn it off), the last run, **Tonight** (who the next run would inactivate, with Keep active) and the **history** of everyone it inactivated, with **Make active again** (with a reason; it also keeps them active for that absence).

### 4.3 Attendance

**What it's for:** Tracks daily attendance for all employees. This is the most critical page for payroll accuracy.

#### Understanding Attendance in this System

The system supports two distinct attendance modes, configured in **Settings → Attendance**:

| Mode | How it works |
|------|-------------|
| **Strict Mode** | Uses the biometric punch times to determine Present/Half-Day/Absent based on exact shift windows. An employee must punch IN within a configurable window around their shift start time, and must complete at least the first half of the shift to be marked Present. |
| **Simple Mode** | A cutoff-time–based approach: if the employee's first punch is before a configured time (e.g., 1:30 PM), they are marked for the first half. After that, second half only. |

#### The Biometric Sync Pipeline

This is a background process that automatically fetches raw punch records from the fingerprint devices and processes them into proper attendance records.

**Sync Status Indicators:**
- 🟢 **Synced** — Latest records fetched and processed
- 🟡 **Syncing** — Currently running
- 🔴 **Error** — Something went wrong; check the device connection

**When to sync:**
- The system syncs automatically at regular intervals.
- You can also trigger a manual sync from the Dashboard's quick action button or from the Attendance page.
- Always sync before generating payroll to ensure the data is current.

#### Biometric Device Status

**Biometric Connectors -> Biometric Device Status** (also the **Device Status** button on the Attendance page) is the one place to check whether every punching machine is connected to the server, and why one is not.

- **Summary cards:** devices configured, Connected, Disconnected, Errors, Unreachable, and punches received today. Click a card to list only those devices.
- **Each device** shows its name, IP address and serial number; a status (Connected, Disconnected, Error or Disabled); whether the server can reach it; when the server last heard from it; the last successful sync; and the connection delay in milliseconds, with slow connections marked.
- **Why isn't it connecting?** Open a device to see nine checks: Biometric device, Local network (LAN), Firewall, Port configuration, API connection, Railway deployment, Device IP configuration, Network timeout, and Authentication & configuration. Each is marked OK, Warning, Problem, Unknown or Not applicable, with the exact error message and what to do next. The most important finding is shown at the top of the card.
- **Run connection check** pings every enabled device, tests its port and reads its own settings. While it runs each device shows **Pinging...**. It needs permission to edit Attendance, and it never changes anything on a device.
- **Server & firewall setup** lists the address, port and settings each device must be given, with copy buttons.
- **Unknown senders** lists machines that are contacting the server but are not set up in Settings -> Devices.
- The page refreshes itself every 15 seconds; switch **Auto-refresh** off to stop that.

> From the cloud server, devices on the factory network (192.168.x.x) show **Unreachable**. That is expected, not a fault: what matters there is whether the device is **Connected**, meaning it is calling the server. To read a device's own settings, open the local app on a computer inside the factory and run the check there.

#### Device Control

**Biometric Connectors -> Device Control** is for the biometric machines themselves. It has three tabs.

**Overview** shows how many devices are configured, how many are **Connected** (this server can reach them right now) and how many are **Disconnected**, with the exact reason and what to do for each one. Every device card shows how full its memory is (users and attendance log, amber from 80%), its clock against the server's, when its users were last read, and shortcuts to Data Fetch and Data Push for that device.

**Data Fetch** pulls punches off the devices by hand and updates the HRMS. The HRMS already receives punches automatically; use this to be sure, or after a device was offline.
1. Tick the devices and choose the dates.
2. Press **Preview** to see how many punches the HRMS does not have yet (nothing is changed), then **Fetch and update HRMS** to add them. Punches the HRMS already has are never changed or deleted.
3. The result lists each device, the IDs on the devices that have no active employee (their punches are not recorded), and any day with six or more punches for one person. Earlier fetches stay in the history below.

**Data Push** shows everyone on every device and who they are in the HRMS.
- Click a device to see only the people on it, or use **Which device** to find who is on all of several devices, or who is *not* on a device. The cards above the list filter to *In the HRMS*, *Not in the HRMS* (on a device, no employee), *Not on a device* (in the HRMS, on none), *Inactive, still on one* and *On several devices*. You can also filter by role, staff or production, department, and "details differ between devices". The address always reflects the filters, so a view can be sent to someone.
- **Read all devices** refreshes the list from the machines; each device shows when it was last read. The search box waits for a pause in typing before it asks.
- The small coloured chips on each row are the devices. Click the chip of a device the person is on to change them as that device holds them (only that device is ticked to start with); click one they are not on to add them there.
- **Add user** puts a person on the devices you choose: pick an employee (or enter someone who is not in the HRMS), then the details the machine asks for: ID, name, role, card number, password, and a photo taken with the camera or uploaded (kept on the employee's HRMS profile). Tick the devices and press **Add**. The photo needs permission to edit employees, because it is saved on the employee's profile.
- **Edit** (pencil) changes what the devices hold; only the fields you change are sent. The ID is the Employee Code and cannot be changed here.
- **Add to more devices** (arrow) copies a person to other devices with the details the devices already hold; tick several rows to do it for many.
- **Delete** (bin) removes the person from the devices you tick. By default it also makes the employee **Inactive** in the HRMS; they are never deleted, so their record is there if they join again. The dialog says exactly what will happen first.

**Link / Unlink (same Employee Code on devices in different units).** The fourth tab, **Link / Unlink** (`/hr/Biometric-Connectors/DeviceControl/link-unlink`), decides which devices give an employee's punches.
- **Everything is linked by default.** Attendance is matched by Employee Code across every device, as it always was, and a device added later is linked to everybody automatically. Nothing is stored for an employee until you unlink a device.
- **Search** for an employee by Employee Code or name. The card lists every device with a switch: on = **Linked**, off = **Unlinked**. A switch saves at once. **Link all** puts every device back. "has this code" marks the devices that hold a user with that code.
- **Unlinked** means: from now on, a punch carrying this employee's code from that device is **ignored** (not recorded, and not shown as an unknown ID), so a different person with the same code in another unit cannot get punches written onto this employee. Punches from the other devices are recorded as usual.
- With no search, the tab lists the employees who have a device unlinked, so you can see what has been restricted. If you unlink every device the card warns that no punch will be recorded for that employee.
- It applies to punches that arrive from now on (device push, Sync Biometric, Data Fetch and the Site Connector, and the generic device push). **Punches already recorded are never changed or removed**, and punches that do not come from a device (Excel import, manual entry, geo / On-Duty punches) are never limited. A Data Fetch result says how many punches it ignored for this reason.
- Every change is in the audit log. It needs the Attendance **Edit** permission (View can look) and a branch-limited login sees its own branch only. It does not need a device connection: it is saved in the HRMS.

> These machines enrol faces on the device itself: a user added here has no face until the person enrols at the machine, and a photo taken here cannot be put on the machine. Device Control talks to the machines directly, so it needs the HRMS to be running where it can reach them (a computer in the factory); on the cloud server it says so instead of failing.

#### Site connectors

Some factories sit behind a network the cloud HRMS cannot reach, so Device Control shows their devices as Disconnected. A **site connector** fixes that: a small program installed once on a computer at the factory (on the same network as the devices). It reaches the devices from inside and reports to the HRMS over the internet, so **nothing has to be opened in the factory's firewall**. Everything on this page then works for those devices as for any other.

**Biometric Connectors -> Device Control -> Site connectors**
1. **Add a connector** and name it after the site. A **pairing code** (like `K7QM-4XWD`) is shown once; it works once and expires after a day.
2. Install the connector on a computer at the factory (the installer folder has the steps) and enter the HRMS address and the code. The connector's card turns **Online**.
3. In **Settings -> Devices**, choose the connector under **Connect via** for each device at that factory. Use the device's address on the factory network (192.168.x.x).

Each connector's card shows whether it is Online, Offline, switched off or waiting to be paired, when it was last heard from, which computer it is, each device it reaches (and why one does not answer), the last time it read the device's punches, and how many punches are waiting to be sent. **Settings** sets how often it reads punches (default every 15 minutes, last 2 days; the devices' own push of punches to the server carries on as before, this is the safety net behind it). **New pairing code** is for installing it again on another computer. **Disable connector** locks it out until you **Enable connector** again (you are asked to confirm: a change it is in the middle of is given up, and the page says the device may or may not have been changed); **Remove** sends its devices back to being connected directly. Someone whose role is limited to one branch can see that the connectors are there and how they are, but not the computers' names or addresses, and cannot add, change, re-pair or remove one (a connector serves every branch).

When you read users, add, change or delete users, or fetch punches for such a device, the request goes to the connector and the page waits for its answer (a few seconds). If the connector's computer is off or has no internet, the page says so at once and nothing is changed.

#### Staff Attendance and Production Attendance (redesigned November 2026)
**Attendance → Staff Attendance** and **Production Attendance** are the same page for the two kinds of employee (the Staff / Production switch under the title changes it). Pick the day with the date box (the arrows step a day back or forward, **Today** comes back to today). From top to bottom:

- **The roll call** -the day's date (with *Today*, a holiday's name or *Sunday*), how many are at work out of the whole list, yesterday's figures, a strip showing the whole list cut by status, and six **status cards**:
  - **Present** -punched in, or marked present by hand (the card says how many by hand, and for production how many were late or worked a half day);
  - **On Duty** -an On-Duty request HR approved covers the day (working off-site, punched or not yet);
  - **On Leave** -leave approved for the day (a half-day leave with punches counts as Present, with a *half day* note);
  - **CL** -Casual Leave approved for the day;
  - **Leave** -a leave or Casual Leave request for the day that is still **waiting for approval**;
  - **Absent** -no punch and no approved leave.
  Each person is on exactly one card, so the six add up to the list. Click a card to show only those people in the list below; click it again (or the chip beside the search box) to show everyone. The choice is kept in the page address.
- **Arrivals** -when people's first punch came, half hour by half hour, with how many were in by then (hover a bar), and the first, middle ("half in by") and last arrival.
- **Punch sources** -how the day's punches arrived: biometric device, geo punch from the phone, On-Duty, approved Missing Punch, HR entry, and the On-Duty punches still waiting for HR.
- **Everyone on the day** -search by name or code, pick a department, sort by name or by first punch. Each row shows the status, what else is true of the day (*Sick leave, waiting for approval*, *Casual leave*, *On-Duty: ...*, *Marked by hand*, compensation marks, and for production *Late*, *Early out* and the shifts earned) and **every punch** as a chip: the arrow says In or Out, the colour and the small icon say where it came from, **+1** marks a night shift's closing punch made after midnight (it belongs to the day the shift began; hover shows its real date). A dashed chip is a punch the day is not counted on: an On-Duty punch waiting for HR (or rejected), the morning punch that closes the *previous* night's shift, or a double tap on the device. Click a row or a name to open the person's month. On a phone the list becomes one card per person.
- **The month** -present and not-in for every day so far of the month chosen with the Month / Year boxes, the average, best and lowest day.
- **Employee Attendance Search** -one person's month, week by week, now with an **Every punch** column beside each day's verdict (the same chips, with the On-Duty punches waiting for HR), and a line saying how many punches the month has and from which sources. The pencil still opens the Attendance Edit page.

**Exports** (they only read; a View Only role can use them):
- **Export day → Excel / PDF** (above the list) -the list *as filtered* (the status card, department and search you have chosen; the file says which): code, name, department, designation, status, leave / CL / On-Duty, first in, last out, how many punches were counted, every punch with its time and source, late / early and shifts.
- **Monthly report → Excel / PDF** (on the month card) -one line per person for the chosen month up to today: working days, present, half day, absent, on leave, CL, on duty, late, early out and effective days (production: shifts), with a totals line. The figures are the attendance engine's own (the same ones payroll and the Report Log read), so it takes a few seconds for a big list. CL and On Duty days are also counted in Present when the day was paid as present.

Nothing on these pages changes how attendance is calculated: the statuses, late marks and shifts are the same as before; the page only shows more of what is already recorded.

#### Daily Attendance View
Select a **Month** and **Year** to see the attendance calendar for all employees. Each cell shows:
- ✅ Present
- ½ Half Day
- ❌ Absent
- 🏖️ On Leave (approved)
- 🔴 Late (present but arrived late)

#### Report Log (Attendance → Report Log)
Three tabs, remembered in the page address so a refresh keeps you where you were:
- **Monthly Report** -the colored attendance register for the month (Day / Week / Month), with the **Late-Penalty Breakdown** underneath.
- **Daily Leave Report** (this was called *Daily Report*) -pick a date; it lists the staff who were absent. Set **Informed** or **Not informed** for each, tick the people to put on the list, then download **Excel / PDF / Image** of the "STAFF LEAVE LIST" (blocks HO, U-1, U-2 ...).
- **Daily Late Report** -pick a date (today at first); it lists the staff who arrived late in a table: employee, code, department, the shift start time, the grace period, the actual punch-in time and **Total Minutes Late**. Total Minutes Late counts only the minutes *after the grace* (punch-in minus shift start plus grace), so someone on a 09:00 shift with 15 minutes of grace who punches in at 09:40 is 25 min late (40 min after the shift start, shown underneath). The chips are coloured by how late (1-10, 11-30, 31+ min); the report is made unit by unit (the head office first, then the other units in order, with a section row for each showing how many were late; the *Group by unit* switch turns the sections off), the longest delay first inside a unit, and a click on a column title (other than Total Minutes Late) shows one flat list sorted across all the units. Tick the boxes in the first column to put only some people on the list (the box in the header ticks everyone shown); **Excel**, **PDF** and **Image** (a PNG of the report) then download just the ticked people, or everyone shown when none is ticked, always unit by unit with a band for each unit (for example *HO   19 late*), and the line beside the buttons says which ("Exporting 2 selected" / "Exporting all 18"). Late means the same as on Staff Attendance; production workers are not part of it.

#### Compensation marks on attendance screens
When a staff member's day was shaped by a compensation, the attendance screens mark it, so HR can see that the employee used it. Each mark has its own symbol, a two-letter code and words (colour is never the only sign), and a legend lists the marks in view with how many days of each.

| Mark | Code | What it means |
|---|---|---|
| **OT allowance used** (with the minutes, for example *30 min*) | OT | Worked extra hours the day before and arrived inside the next-day late-in allowance, so no Late mark (from 19 Nov 2026 only once the Department Head approved the allowance's claim) |
| **Announced late-in** | LI | The company announced a late-in time for the day; arriving up to it is not Late |
| **Announced early-out** | EO | The company announced an early-out time for the day; leaving from it is not an Early Out |
| **Birthday leave** | BD | The employee's birthday, paid as compensation leave. From 19 Nov 2026 only when the employee was not at work that day (no punch, or on approved leave); before that date every birthday on a working day was paid whatever the attendance |
| **Relaxation (compensation day)** | RX | A compensation day off (an OT relaxation, a balance HR redeemed, or an approved request to use the balance) was applied to the day; no punches are needed for it |

- **Where you see them:** **Staff Attendance** (beside the day's status, and in an employee's day-by-day record with a sentence saying what happened), the **Employee Attendance Search** card, **Attendance Search** (a small symbol on the day in the month grid, and a chip on the day), **Report Log** (a symbol in the corner of the cell; hover for the sentence), an employee's attendance on **Manage Shift → Assignments**, and the day-by-day calendar on a payroll's **Details** page. Report Log's **Excel** export writes the code after the day's own (for example *P·OT*) with a cell note, and its PDF carries the legend.
- If more than one applies to a day, the most important is shown (birthday, then relaxation, announced late-in, announced early-out, OT allowance) and the sentence tells all of them. A day made paid only by a relaxation has no punches: it shows the Relaxation mark instead of *Half day*.
- Staff only: production days never carry a mark. The older purple **Comp Day** badge (Compensation Days announced before the overhaul) is unchanged.

#### Manual Attendance Override
If a biometric record is incorrect (machine malfunction, forgot to punch):
1. Click on the specific attendance cell for that employee and date.
2. Change the status (Absent → Present, etc.) and add a reason.
3. Save the change.

> **Note:** Overrides require a reason and are logged with the name of the HR user who made the change. Depending on configuration, these may require approval from a Department Head first.

#### Late Attendance Policy
Configured in **Settings → Late Detection**:
- A **free allowance** of N lates per month before any deduction begins.
- After that, **slabs** define how many days are deducted per additional late arrival (e.g., "after 3 lates, deduct 0.5 shifts per additional late").
- This is automatically calculated during payroll generation.

##### The arrival timeline (Settings → Attendance → Staff)

Where an employee's **first punch** falls decides what the morning costs — once, and only once. Everything is measured from **that employee's own shift start and grace** (Manage Shift), so nothing is a fixed clock time. Example for a 09:00 shift with 10 minutes' grace and the default numbers:

| First punch | What it is | What the day earns |
|---|---|---|
| up to 09:10 | On time | 1.00 |
| 09:11 – 10:10 | **Late** (the *Late window*, 60 min) | 1.00, and one Late in the monthly late pool |
| 10:11 – 11:10 | *Permission window* (60 min) | With an approved Morning Late-In permission: 1.00, no Late. Without one: **quarter shift**, 0.75 |
| 11:11 – 11:30 | *Extra minutes* (20 min) | **Quarter shift**, 0.75 (a permission does not cover these) |
| after 11:30 | The first half is missed | **Absent until a punch at/after Second Half Start** (2:30 PM by default), then a **Half Day** (0.50) |

- **Quarter shift:** the employee came to work, so only a quarter of a shift is deducted (Settings → *Quarter-shift deduction*, 0.25; set 0 to switch it off) instead of losing a whole Half Day. It is *not* also counted as Late. If they never make a second-half punch the day is simply a Half Day; it is not docked twice.
- **An approved Morning Late-In permission** (within the monthly cap) excuses an arrival up to the end of the permission window. An approved permission beyond the cap excuses nothing; it is one occurrence in the late pool, as before.
- **Today, while the shift is running:** someone who came in for the morning and has not punched out yet is shown as **Present** (with any Late or Quarter mark their arrival earned), not Half Day: the evening half cannot be judged before it is over. Once the shift's end plus its grace has passed with still no punch at/after Second Half Start, the day becomes a Half Day as usual. Leaving early (Early Out, Penalty Early Out) is also judged only then, so a lunch punch is never taken for leaving early; the background check below re-judges the day when the shift is over.
- **Penalty Early Out** (Settings → Attendance → Staff → *Penalty Early Out*, **off** until switched on): leaving **more than 75 minutes** before the shift end takes **0.25 shift** off that day (a Full Day becomes 0.75), on its own: the day is **not** also an Early Out mark in the monthly late pool. Leaving early by 75 minutes or less stays an ordinary Early Out mark (counted in the late pool while *Evening Early-Out* is on). Example, shift 09:00–20:00: leaving at 18:45 = ordinary Early Out; leaving at 18:44 or earlier = Penalty Early Out, 0.75 shift. The minutes, the deduction, whether minutes are counted from the shift end or from the Early-Out deadline (end minus grace), and whether a Penalty Early Out should *also* count in the late pool can all be changed there. An approved Evening Early-Out permission (within the monthly cap) or a company-announced early-out moves the end first. A Half Day (no punch after Second Half Start), a half-day leave or half-day CL, a birthday or a compensation day is never also a Penalty Early Out; a day with a quarter-shift arrival and a Penalty Early Out loses both (0.50). It shows as a red **Penalty Early Out** badge (with the minutes and the shift) in Attendance, in the payroll calendar and breakdown (which also give the month's days, shifts and amount, already inside the paid days, never deducted twice), and in the Report Center's **Penalty Early Out** report.
- **Punches that arrive late are counted:** when punches reach the HRMS after their day was already worked out (a device that was offline catches up, a Data Fetch from Device Control, Auto Sync, the site connector, an approved missing punch, a punch HR adds), the day is worked out again straight away, and a background check every 5 minutes re-checks every day from the 1st of last month, for staff and production. Every page and report shows the same result. A day HR set by hand is never changed, and no payroll changes until it is generated again.
- **The four numbers** — Late window, Permission window, Extra minutes, Quarter-shift deduction — are Settings, together with *Second Half Start*. The page shows a live table of the timeline for an example shift, so you can see the clock times behind the numbers. (The old fixed *First Half End Time* is retired: the limit for the first half is now each shift's start + grace + the three windows.)
- **What HR sees:** each day's *reason* says which zone it fell in and why (for example "Quarter-shift arrival: first punch 11:00 is after the Late window ended (10:10) … 0.25 shift deducted"). Payroll pays the day by the shifts earned, so a quarter-shift day is paid at 0.75.
- **WhatsApp:** the "Late Attendance" alert is sent only for the Late window. A quarter-shift or second-half arrival gets no Late alert.
- **Compensation:** a next-day late-in allowance (from 19 Nov 2026 only an approved one), a company-announced late-in time or birthday leave can move these limits later, or switch the detection off, for that one morning or day. The day then carries a Compensation mark (see *Compensation marks on attendance screens*). Staff only.
- **A punch after midnight:** which day a staff member's night punch belongs to is set by the *Next-morning cut-off* (Settings → Attendance → Staff, see *Attendance Settings* under 4.10): a punch before 06:00 can end the night before as its overtime instead of starting the new morning.

#### Without Permission (WP) Policy
Similarly configured — if an employee is absent without a prior leave approval, it's tracked separately and may carry a different deduction slab.

#### Bulk Export
Use the **Export** button to download the full monthly attendance register as an Excel file. This is useful for auditing and record-keeping.

#### What NOT to do in Attendance
- ❌ Do not override attendance without a legitimate reason — every override is auditable.
- ❌ Do not generate payroll before running a final sync for the period.
- ❌ Do not manually change attendance for future dates.

---

#### Manage Shifts (HR Operations → Manage Shift)

**What it's for:** Create the shifts (working hours) and choose who works each one. Attendance, late marks and payroll all follow the shift each person is on.

The page has three tabs and four numbers at the top (shifts, employees on a shift, employees **without** a shift, and shifts nobody is on).

- **Shifts:** one card per shift with its hours on a 24-hour bar, grace period, lunch break (staff), and how many people are on it. Filter by **Staff / Production**. Each card has **Assign people**, **Edit**, **Disable/Enable** and **Delete**.
- **Assignments:** who is on which shift, grouped by shift. Open a shift to see its people. Per person: view their attendance on the shift, **assign them to another shift**, **edit their own hours** (a custom start/end, Saturday off) or **remove them from the shift**. Tick several people to move or remove them together.
- **Unassigned:** active employees on no shift. Tick several and press **Assign selected**.

**Creating or editing a shift.** The form checks as you type: the name is required and unique within staff or production shifts (any capitalisation), the shift must be at least 1 hour long and **cannot end before it starts** (overnight shifts are not supported), the grace period is 0–60 minutes, and a staff lunch break must fall inside the shift. A shift that has people on it cannot change from Staff to Production, cannot be switched to Male/Female only while someone of the other gender is on it, and cannot be disabled or deleted until they are moved. A shift that anybody has ever been on cannot be deleted at all (attendance and payroll for those days depend on it); **Disable** it instead.

**Assigning a shift** (any **Assign people** or **Assign selected** button) opens one window:
1. **Shift and start date.** Pick the shift (when you came from a shift's card it is already chosen) and the day it starts. Days before it keep the old shift.
2. **Who gets it?** Add any number of **employees, departments and designations**, and mark each one **Include** or **Exclude**. A person is picked if they match **any** included item; anything **excluded is always left out**, even if an included department contains them. "Everyone on staff pay / production pay" starts from all of that type, then you exclude what you don't want. Employees already on a shift show a small "on …" tag.
3. **Read the preview** on the right before you press anything. It lists every person and why, with these totals:
   - **New to assign:** nobody covers them yet.
   - **Already assigned:** already on this shift (nothing to do), or on another shift (a conflict).
   - **Will be reassigned / Keeping current shift:** for people on another shift you choose **Keep** (nothing changes for them) or **Reassign** (move them to this shift). One choice covers everyone, and you can still decide person by person.
   - **Skipped:** left out by an exclusion, or the shift can't go to them (a staff shift for a production employee, a Male/Female-only shift for the other gender, a shift of another branch).
   - **Needs attention:** for example the start date is before a shift the person has already been on, or an invalid custom schedule.

Nothing is saved until you press the button, which names exactly what it will do ("Assign 9 and reassign 3"). Reassigning asks once more. The shift the person is on now **ends the day before** the new one starts, so no day belongs to two shifts and past attendance and payroll do not change. Pressing the button twice does nothing the second time. An optional **custom schedule** (start/end, Saturday off) and note apply to everyone in that assignment.

**Removing people from a shift** asks for the **last day on the shift** (today by default). They keep the shift up to and including that day, and have no shift after it until you assign one.

#### What NOT to do in Manage Shifts
- ❌ Don't backdate an assignment across a period you have already run payroll for unless you intend those days to be recalculated with the new shift (the preview warns you when the date is in the past).
- ❌ Don't create a second shift with a different name for the same hours; assign the one that exists.

#### Automatic attendance for the MD department
Employees **2671** and **1** of the **MD** department are marked present automatically. Every evening at **8:00 PM** the server gives each working day since **1 January 2026** that has no attendance yet one IN and one OUT punch at a random time inside the employee's own shift: IN up to 15 minutes before the shift starts and before the grace ends, OUT from the evening grace up to 10 minutes after the shift ends. The day therefore reads **Full-Day Present** (never Late, Early-Out or overtime), and payroll counts it like any other present day. Nobody has to do anything.

- The punches show as **Auto Attendance** (not Biometric or HR Entry), so they can always be told apart.
- A day that already has its own attendance is never touched: a real punch of any kind, an HR edit or Add Attendance, an approved leave, half-day leave or Casual Leave. Sundays, company holidays, Saturdays on a Saturday-off shift, days before joining and days still to come are skipped too.
- Today is filled once the shift is over (the 8 PM run fills today for a shift ending by 8 PM; a later shift gets today filled the next evening). Running again never adds a second pair of punches.
- Only those two employees, and only while they are active staff in the MD department; everybody else is untouched.
- The first run fills every month since 1 January 2026 at once; later runs only add the new day. A day before the employee's first shift assignment is timed by that first shift. Payroll already generated for those months does not change by itself: generate a month's payroll again for the pay to follow the filled attendance.

### 4.4 Geo Attendance & On-Duty Tracking

**What it's for:** Manages employees who need to visit clients, suppliers, or other locations outside the office ("On-Duty"). Provides GPS-based tracking and punch verification with selfie photos.

#### Where it is: a module of its own (six sections)

**Geo Attendance has its own entry in the sidebar**, right after **Attendance** and before **Outpass / Visitors** (it used to be a page inside the Attendance menu). Open it to see its six sections: **On-Duty Approvals, Punch Verifications, Live Map, Journey History, On-Duty Map, Tracking Settings**. The amber badge on the Geo Attendance entry counts the On-Duty requests and punches waiting for you; with the sidebar folded to icons, its flyout lists the six sections.

Each section has **its own address**, so it can be bookmarked or sent in a message: `/hr/geo-attendance/approvals`, `/verifications`, `/live-map`, `/journeys` (one journey: `/journeys/12`, its replay: `/journeys/12/simulate`), `/on-duty-map`, `/settings`. The old links (`/hr/geo-attendance?tab=map`, `?tab=journeys&journey=12` ...) in bookmarks and earlier messages still work: they open the same section at its new address. The Dashboard's Geo Attendance tiles open the section they count (pending requests -> Approvals, punches -> Verifications, employees on duty -> Live Map ...). The Managing Director's portal shows the same sections under `/md/geo-attendance/...`.

---

**The page itself:** the title row says how many employees are **on duty now** (click it to open the Live Map), then the sections in one strip (each with its icon; an amber badge counts what is waiting for you on *On-Duty Approvals* and *Punch Verifications*; on a phone the strip scrolls sideways). Every section uses the same look: a toolbar or filter card on top, then cards. While a section loads you see grey shapes of what is coming; when something cannot be loaded the page says what and why, with **Try again**; an empty list says what would appear there and how it gets there.

**Every decision is confirmed first.** Approving or rejecting an On-Duty request, approving or rejecting punches (one, or all of a request), stopping an employee's live tracking and switching geo-tracking off all open a small window that says what will happen (for example that rejecting a request voids the punches recorded under it) before anything is saved. An approval or a rejection can carry a **note for the employee** (it is saved as the review comment). **Cancel** changes nothing.

##### Tab 1: Live Map
**What it shows:** A real-time map with the last known GPS location of everybody being tracked: the employees on an open On-Duty request, and the employees who have Live Tracking switched on in Tracking Settings.

- **On-Duty tracks** (top of the left panel) come first, one row per On-Duty request being recorded (from the moment it was submitted, approved or not). Each row shows what the phone is doing: **Moving** (green), **Stationary** (amber), **Offline** (grey: nothing received for a while) or **Location off** (red: the employee switched GPS off); when it was last heard from, the battery and network, where the request stands (Awaiting Department Head / Awaiting HR / Approved / Rejected), since when it is being tracked, and an **Open journey** link to the full route. Rows that need a look (Location off, Offline) are at the top.
- **Narrow the list:** the counts above it (*2 moving, 1 stationary ...*) are buttons: click one to list only those employees, click it again for everyone. With more than four people on duty a **search box** finds a name, employee code, department or destination. The list and the map refresh every **20 seconds** (paused while the browser tab is in the background).
- **Employee list** (below it) shows all tracking-enabled employees, their department, and how recently their location was updated.
- **The map opens on Tiruppur** (about a 30 km window around the town), not on the whole of India. You can still pan and zoom freely. **Back to Tiruppur** returns to that view and **Fit all** frames everybody; when somebody (or a branch) is farther than 30 km, an amber chip says how many are outside the Tiruppur area, and clicking it shows them all.
- **Map** (right panel) shows color-coded pins:
  - 🟢 **Teal building pin** — Your company/branch location
  - 🔵 **Blue person pin** — Regular employee
  - 🟠 **Orange person pin** — Employee currently On-Duty (field visit)
  - 🔴 **Red person pin** — Employee using a **simulated/mocked location** (possible GPS spoofing — investigate)
- Click any employee to see their **movement trail** on the map (a line showing where they've been).
- A faint **geofence circle** around the company location shows the attendance boundary.

**When to use:** Monitor field staff in real-time. If an employee's pin shows "Simulated location," take note and verify manually.

---

##### Tab 2: Journey History
**What it's for:** The complete record of every On-Duty journey, kept after the duty is over: where the employee went, where they stopped and for how long, when the phone lost its location or its network, and how the journey ended. It is built by our own system from the position the employee's phone records while an On-Duty request is open; no other tracking service is used.

**When tracking starts and ends**
- Tracking **starts the moment the employee submits the On-Duty request**, before anybody approves it. Everything recorded is kept even if the request is approved or rejected later.
- It **ends only** when: the employee taps **Done**; the **4th On-Duty punch** is captured; the automatic close at the **day end time** (23:50 by default, set in Tracking Settings); or the request is **rejected**. Rejecting a request stops the tracking at once, and what was recorded until then stays here. After a journey ends, the employee can submit a new request.
- Before the first journey the employee reads and accepts a short **tracking notice** in the app. Tracking only runs while an On-Duty request is open.

**The list:** one row per journey, newest first. Filter by employee (type a name or code), by **From / To** date, by **Status** (Active = still being recorded, Ended) and by **How it ended** (marked done, 4th punch, closed at day end, request rejected, closed by an administrator). Above the list, an **On duty now** strip shows a card for every journey that is still being recorded (who, where to, how long out, the phone's state, when it was last heard from). Each row of the list shows the employee (with their initials), destination and the time it started and ended (and why), the duration and distance, the number of breaks and the time spent on them (with the longest break, any time with no location and the number of events), the approval state of the request, and a red **Simulated** flag if a fake-GPS location was reported. An active journey has a green **Live** badge. Click a row to open it.

**One journey (click a row):**
- **The top of the page:** who went, where to, the date, whether the journey is live or ended and how, then one band of figures: **distance**, **travel time**, **stationary time**, **gap time** and the **whole journey**, a bar that shows how the time was divided between the road, the breaks and the time with no location, and the smaller counts (stops, longest stop, positions received, events).
- **Journey timeline (the story of the journey):** to the right of the map, the journey is told as one chronological list that follows what was really recorded: **Journey started** (time and place), **Break taken** (where, from when to when, and for how long: *Break 1*, *Break 2 ...*, a **long** break from 15 minutes), **Journey resumed** (when the employee set off again), **Location not recorded** (a gap, with its cause), a notice for anything that matters (a fake location, network lost, a changed permission ...), and finally **On-duty completed** (the last position, the time and how it ended) or, while the journey is still recorded, **On duty now** with its state. The **travel between two items** is written on the line that joins them (for example *Travelled 12.26 km in 19 min, 38 km/h on average*). Above the story: the number of **breaks taken** (and how many were long), the **time on breaks**, the **time travelling**, how many times the employee **started travelling** and **resumed after a break**, and the **whole journey** time. Click an item to open its details (times, place, coordinates, positions recorded, cause) and to see it on the map; click a pin on the map and its item opens; **Expand all** opens every item.
- **Map:** the route as a solid line; a **gap** (no location) as a dashed grey line between where the signal was lost and where it came back; an **estimated** stretch dashed in lighter blue; **numbered pins** for the stops (click one for start, end, duration and the address, or the coordinates when no address is looked up); a green flag at the start and a person at the last known position; round pins for **events** (location off, network lost, phone shut down, permission changed, fake location ...). Anything simulated (fake GPS) is drawn in red.
- **Street map, satellite or satellite with names:** the layers button at the top right of every map in Geo Attendance (and of the branch location picker) switches between the **Street map** (OpenStreetMap: roads, lanes, bus stops, shops and locality names, written in English around Tiruppur), the **Street map (Esri)** (the same streets drawn more plainly, with road numbers such as SH-19 and road and colony names; fewer shops and landmarks), the **Satellite** view (rooftops, compounds and parking, so you can see whether a stop was inside a building or beside the road) and **Satellite + names** (the satellite view with road names and area names written on it). **Every map opens on the Street map.** A layer you had picked before November 2026 was set back to the Street map once; whatever you pick from now on is remembered in your browser for the next map.
- **The complete route:** the map draws a thin line through **every position the phone recorded** (blue while travelling; amber or purple for the positions recorded during a waiting / long stop) and a **dot for each position**, with the thicker travel line, the dashed gaps and the numbered stops on top. Under the map: *Show every recorded position* (turns the dots off), *Include N set aside* (shows the positions the system did not use for the route because the GPS was too inaccurate or jumped; they are grey) and the number of positions recorded. Where the phone recorded nothing (location off, no network), the dashed grey line is the only thing that can be drawn: nobody knows the way taken.
- **Several stops at one place:** when the employee stops at the very same spot more than once (the same gate before and after a visit elsewhere), the stops within **15 m** of each other share **one pin** on the map (a break 20 m or 65 m away is always a pin of its own, however near), labelled with every number (for example **1 · 3**), so a later stop never hides an earlier one. Click the pin to list its stops with their times; click a stop's name there (or its row in the timeline) to see its details, which also say *Same place as Stop 3 (14:25 - 14:35)*. The timeline still lists every stop on its own.
- **Colours of the pins:** the **start and the end** of the journey are one colour (**green**: a flag at the start, a person at the end or latest position). The stops and breaks in between keep their own colours: **amber** while waiting (under 15 minutes) and **purple** for a long stop (15 minutes or more). Travel is blue, a gap grey and dashed, a simulated location red.
- **Details of a place (right of the map):** click a **dot** (time, exact position, accuracy, speed, what the phone was doing, battery, network and source), a **stop pin** (start, end, how long, how many positions, address if looked up), a row of the timeline (travel: from and to; gap: the cause and the two ends; event: its last known place) and the panel shows it. Every place has **Open in Google Maps** (Google's website or app on those coordinates, with its local names, shops and landmarks), **Directions** and **Copy coordinates**. The timeline rows of stops and events carry the same Google Maps link. With nothing picked the panel shows where the journey ended (or where the employee is now).
- **Google Maps view:** *Show Google Maps view* in that panel puts Google's own map of the picked place beside ours (Google's names, shops and landmarks). It is Google's free embed: it shows **one place at a time** and cannot draw our route, numbered stops or clickable points, which is why the route stays on our map. It is switched off until you turn it on, because turning it on asks Google for a map of that place from your browser; your choice is remembered in your browser. Google's own full map with a drawn route would need a paid Google key.
- **What "positions within 78 m" means on a stop:** the pin is the middle of all the positions the phone recorded during the stop, and the number is how far the **farthest** of those positions was from the pin (GPS wanders, mostly when the phone arrives or leaves and indoors). It is not a limit that decides whether something is a stop: a stop is any time of **3 minutes or more** (*Stationary after* in Tracking Settings) in which the positions stay together, within the stop radius (50 m, wider when the GPS is poor).
- **Detailed log (under the map and the story):** the same journey as a table, every segment and event in order of time: **Travel**, **Stationary**, **Gap** and **Event** rows with the time range, the place or route, the duration, the distance and the cause of a gap. A stationary period shows how long it lasted and a small chip: **waiting** (under 15 minutes) or **long stop** (15 minutes or more). Click a row and the map moves to it and highlights it; click a pin on the map and its row is highlighted. The buttons above the table narrow it to stops, gaps, events or travel.
- **Phone and tracking health:** the phone model, Android version, app version, whether location permission is "Allow all the time" (needed to keep tracking with the app closed), whether location services are on, whether the phone's battery optimisation or battery saver may stop the app, and when the phone was last heard from.
- **Buttons:** **Refresh**; **Export (Excel)** (the summary, the stops/travel/gaps and the events of the journey, times in India time); **Export PDF** (the full On-Duty journey report of this one employee and this one request: a real map picture with the whole route, the START and END, and every stop numbered; the journey details; the route breakdown step by step; every stop with a close-up map, arrival, departure and time stayed; the employee, the request and who approved it, the geo-punches and the day's attendance; the tracking notices; and the location history with every recorded GPS fix and its time (up to 3,000 are listed, spread evenly, for a longer journey the Excel file has them all). The maps are drawn from OpenStreetMap, so the server needs internet; without it the route is drawn on a plain grid and the report says so. It takes a few seconds to make); **Rebuild** (works the stops, gaps and totals out again from the raw positions, for example after you changed the rules; nothing is deleted; needs edit permission on Geo Attendance). A journey that is still active updates itself every 30 seconds.

**Journey simulation (replay a journey on the map):**
- **Where:** at the top of Journey History, the **Journey simulation** card: type the employee's name or code, pick the **day**, pick one of that day's journeys (when there is only one it is already picked) and press **Simulate journey**. Every journey row also has a small **Replay** button, and a journey's page has **Simulate journey** next to its buttons.
- **What you see:** the recorded route drawn faintly from start to end (green flag at the start, green person at the last position, the numbered stop pins), and a round marker that travels along it in time order: a **two-wheeler** when the recorded speed is that of a vehicle, a **walking person** at walking pace, a **cup** while the employee is stopped, a crossed-out pin while no location was received. The route is drawn solid behind it as it goes. In the corner of the map: the **clock** (India time) and what the employee is doing (*On the move · 32 km/h*, *At stop 2*, *No location*).
- **The marker follows the real recorded positions only.** Between two positions it moves in a straight line at the pace their times give; nothing is guessed or snapped to a road. Where the phone recorded nothing for more than 5 minutes (location off, no network) the marker waits where the signal was lost, the page says why and for how long, and it then jumps to where the signal came back, drawn as a dashed grey line.
- **Controls:** **Play**, **Pause**, **Resume**, **Stop** (back to the start), **Replay** (from the start), **Previous / Next** (jump to the previous / next arrival, departure, loss or return of the signal), and **Speed**: the whole journey in 30 seconds / 1 minute / 2 minutes, or 1x (real time), 2x, 5x, 10x, 30x, 60x. The bar under the map shows where the **stops** (amber, purple from 15 minutes) and the **gaps** (grey) are; drag or click it to jump to any moment (the arrow keys move it too). **Follow** keeps the marker in view; **Fit route** shows the whole journey.
- **Beside the map:** *Now* (what the employee is doing, the distance so far out of the total, the time into the journey), *Journey* (start time and place, end or latest position, total distance and top speed, duration, stops with the longest, time without location) and *Stops* (each with its place, arrival, departure and how long it lasted; click one to jump to its arrival). The figures are the journey page's own, so they match it and the PDF.
- A journey **still being recorded** replays up to the latest position and grows as new positions arrive (every 30 seconds). A journey with **one position** shows it with nothing to play; one with **none** says so. If your device is set to **reduce motion**, the replay starts in step mode (Previous / Next) and **Play anyway** animates it on request.

**How stops and gaps are decided** (the numbers below are the defaults; they are set in **Tracking Settings -> Geo-tracking rules**):
- A **stationary period** (waiting, a break, a visit) is recorded when the employee stays at one place (within about 50 metres) for **3 minutes or more**. There are no fixed sites or lunch times: any place counts.
- A **gap** is a time of **more than 5 minutes** with no location at all. Its **cause** comes from what the phone reported: location services off, network lost, app closed, phone switched off, permission taken away, battery saver, or "no data received" when the phone simply went silent (**Offline** on the Live Map after 10 minutes). If the positions on both sides of a quiet stretch are within 75 metres of each other, it is part of a stop and not a gap.
- Positions with a poor accuracy (worse than 100 metres) and jumps that would need more than 200 km/h are set aside. A position that comes from a simulated location is kept, marked **Simulated** and drawn in red: treat that journey with suspicion.

**Privacy:** the route is recorded only while an On-Duty request is open and only after the employee accepted the notice. Every time HR opens a journey it is written to the activity log. An HR login that belongs to one branch sees only that branch's journeys. Raw positions are kept for **365 days** by default and then deleted (the stops, gaps and totals stay). Addresses are not looked up by default, so no coordinate leaves our server.

---

##### Tab 3: On-Duty Map
**What it shows:** the journeys of every employee who was On-Duty on a selected day (it opens on today, India time), on one map of Tiruppur.

- Every employee has **their own colour**: the route line, the numbered stop pins and the row in the list on the left are drawn in it, so several journeys can be told apart. A route is drawn as in Journey History: a line along the recorded path, a dashed grey line where no location was recorded, numbered pins for the stops (larger with a ring for 15 minutes or more), a flag at the start and a person at the end or latest position.
- The list on the left shows each employee with the request (destination, Approved / Active / Completed), the state of the phone, distance, stops and time, and the day's geo-punches. **Click a row** to focus on that employee (the map zooms to the journey and the others fade; click again to let go); the **eye** hides or shows one journey; **Show everyone** resets. Click a pin or a line for its details and **Open in Google Maps**. **Back to Tiruppur** and **Fit all** work as on the Live Map.
- An employee without a recorded journey (an old request) keeps the older plain line of pings.
- Switch between **All On-Duty** (all field staff for the selected day) and **Single Employee** (detailed route for one person).
- In "Single Employee" mode: select an employee and a date to see their complete travel path with direction arrows, start pin (green flag), and latest position (person pin).

**When to use:** Review where an On-Duty employee traveled. Useful for expense verification or dispute resolution.

---

##### Tab 4: On-Duty Approvals
**What it's for:** Approving or rejecting employee requests to go On-Duty (field visits).

**The Approval Process:**
1. An employee submits an On-Duty request through the mobile app, specifying their destination and purpose.
2. The request first goes to their **Department Head** (HOD) for review.
3. After HOD approval (or if no HOD is assigned), it comes to **HR** for final approval.
4. Tracking of the route starts as soon as the request is submitted. Once approved, the session becomes **Active**; if it is rejected, the tracking stops (what was recorded stays in Journey History).
5. The employee punches in/out up to 4 times during the visit (IN-OUT-IN-OUT).
6. When the 4th punch is approved, or the employee manually ends the session, it becomes **Completed**.

**Status Labels:**
| Status | Meaning |
|--------|---------|
| Awaiting Department Head | HOD hasn't reviewed it yet |
| Awaiting HR | HOD approved; waiting for HR |
| Active | Approved and employee is currently on field |
| Completed | Session ended |
| Rejected | Denied at any stage |

**How the tab looks:** a toolbar with **Pending / Active / Completed / Rejected** and the count of each, then one card per request: who, the status, the destination, when it was requested, the review trail and any warnings, with **Approve** and **Reject** on the card.

**Actions available:** For Pending sessions, you can click **Approve** or **Reject**; a confirmation says what the decision does (and how many punches a rejection voids) and takes an optional note for the employee. HR can approve even if the HOD hasn't acted yet (this finalizes it directly).

---

##### Tab 5: Punch Verifications
**What it's for:** Reviewing selfie photos and GPS coordinates submitted by the employee at each punch during an On-Duty session.

Each punch generates:
- One **selfie photo**, or **two** (Photo 1 and Photo 2) once the Tracking Settings rule is switched to two photos (taken in-app, cannot be uploaded from gallery)
- A **GPS coordinate** at the moment of the punch
- The **time** of the punch

The tab shows one card per On-Duty request with its punches as rows (type, status, time, the coordinates with **View on map**, **Photos**, **Approve**, **Reject**); a card has **Approve all** and **Reject all** for its pending punches.

For each pending punch verification:
1. Click **Photo** (or **Photos (2)**) to see the selfie(s). With two photos they are shown side by side, labelled Photo 1 and Photo 2; click one to enlarge it.
2. Check the GPS coordinates shown.
3. Click **Approve** or **Reject**.

> ⚠️ If a punch shows **"Simulated location"** in red, the GPS data was generated by an emulator or GPS spoofer. Reject this punch and investigate.

---

##### Tab 6: Tracking Settings
**What it's for:** The rules of On-Duty geo-tracking (the **Geo-tracking rules** card at the top), and which employees have Live GPS tracking switched on by hand.

**How the tab looks:** the rules card is divided into sections (stops and gaps, the phone, day end, keeping positions, photos, notice, addresses) with a collapsible *Advanced* part; the photo rule is two cards (1 photo / 2 photos). Below it, the employees with Live Tracking are listed with three figure tiles, a search/filter toolbar and the usual paging.

**Geo-tracking rules** (company-wide; needs edit permission on Settings -> Attendance; a login that belongs to one branch can read but not change them). Change a value, check the message under it if it is refused, then press **Save tracking rules**; only what you changed is saved, and new rules apply to journeys from then on (use **Rebuild** on an old journey to apply them to it).
- **Stops and gaps:** how long a stay counts as stationary (default 3 minutes) and how wide the place may be (50 metres); how long without a location is a gap (5 minutes) and when a silent phone is shown as Offline (10 minutes); the worst accuracy and the fastest speed that are still believed (100 metres, 200 km/h).
- **The employee's phone:** how often it records a position while moving (every 3 seconds) and while still (every minute, so every stop of 3 minutes or more has positions to be recognised by, and a departure is noticed quickly), and when it sends them (after 30 positions or every 60 seconds). Shorter times use more battery; the app on a phone that is not updated keeps working, it follows the numbers the server sends.
- **Day end:** open On-Duty sessions and their tracking close automatically at this time (India time, 23:50 by default).
- **Keep raw positions for** (365 days by default). Older raw positions and events are deleted; stops, gaps and totals stay.
- **On-Duty punch photos: 1 or 2.** Keep it at **1** until **everybody has the new app**. When it is set to 2, an employee whose app can take only one photo cannot punch (the app asks them to update), so the page asks you to confirm before it switches.
- **Tracking notice:** the text employees accept before their first tracked journey. Changing the text makes everybody accept the new version again (there is also a tick to ask again without changing it).
- **Look up addresses:** Off by default (stops show coordinates). If you switch it to OpenStreetMap Nominatim, the coordinates of each stop are sent to that public service to get an address: leave it off if coordinates must not leave our server.
- **Advanced:** how stops close in time are joined, and how a poor GPS widens a stop.
- **Switching geo-tracking off** (the master switch at the top) is confirmed first: the phones stop recording On-Duty journeys until it is switched on again; journeys already recorded are kept.

**Live tracking by hand**
- Enable or disable tracking for individual employees using the toggle switch. Switching someone **off** is confirmed first (they drop off the Live Map's tracking list; On-Duty journeys are still recorded); switching on happens at once.
- Use **Enable All / Disable All** for bulk changes.
- Only enable tracking for employees who routinely travel On-Duty — not for office staff who stay at the premises. (An On-Duty request is tracked automatically; this switch is for tracking outside a request.)

---

### 4.5 Staff Payroll

**What it's for:** Generate and manage monthly salary payments for all **Staff employees** (non-production, office/admin roles).

#### Staff Payroll pages (from 3 Dec 2026)

**Payroll** now has its own row of sub-pages under the Payroll / Excess / Payslip tabs. Each page has its own exports at the top.

| Page | Who is on it | What you do there |
|---|---|---|
| **This Month** | Everyone in the regular payroll of the month (the old *Records*) | Generate, check, **Confirm**, **Finalize**, **Mark as Paid**; Salary Statement (Excel / PDF), Payroll report (Excel), bank file. **Hold** a salary from its row. |
| **Hold** | Salaries on hold. A hold lasts **until you press Unhold**: every later month is held too | **Unhold** while the month is open; once it is finalized only **Move to Missed Payroll** (to release later months, unhold from the next month's Hold page) |
| **New Joiners** | Every new staff employee (whatever the joining month) who was not added to the payroll yet | Check the joining date and salary, then **Add to Payroll** while the month is open: they join This Month and stay in every later month; once it is finalized only **Move to Missed Payroll** (add them from the next month's New Joiners page) |
| **Skipped** | Employees in the payroll who got no salary this month for another reason (no salary set, nothing to pay ...), with the reason and the fix | Fix the reason and generate again; after Finalize, **Move to Missed Payroll** |
| **Not Included** | Every inactive staff employee; those who worked or had a payroll this month are marked | After Finalize, **Move to Missed Payroll** for anyone who is still owed |
| **Rules** | Every payroll rule with a link to its Settings page, and **Automatic Payroll Generation** | Switch it on, choose the daily time, see the last and next run and the run history |

**The month now has four steps:** **Generate** → **Confirm** (you checked the month: every record is marked Cleared and the month is frozen - no generating, holding, adding or Excess - until you press **Undo confirm** with a reason) → **Finalize** (the permanent lock, the old *Payroll Done*; it needs Confirm first) → **Paid** (*Mark as Paid*). **Unlock** (a finalized month nothing of which is paid) takes it back to Confirmed.

**Held salaries and new joiners are never in This Month's Salary Statement, bank file or reports.** Once the month is finalized, move anyone who is still owed to **Missed Payroll** (HR → Payroll → Missed Payroll): their salary is generated, confirmed, finalized, paid and exported there on its own, month by month, and never changes the finalized month. A person can be moved only once per month, so nobody is paid twice.

**Missed Payroll** (HR → Payroll → Missed Payroll) has a row of stage tabs under Staff and Production: **Pending → Generated → Confirmed → Finalized → Paid**. Each tab lists everyone who reached that stage or went further; only the people waiting at the tab's stage can be ticked, the others show their status and a **View in …** button, and a paid record can never be ticked. Each tab's Export gives the **Salary statement** (PDF / Excel) and the **Missed Payroll statement** (Excel) of the people at that stage. **Paying:** Mark as paid turns the ticked Finalized salaries into one **payment batch** (for example *MPB-S-2026-10-002*: when, by whom, how many, total). On the Paid tab pick a batch to see it and download its statements and its **bank file**; the bank file is made only per batch, so a later batch never pays anyone again. Downloading a batch's bank file again creates nothing new: it is only added to that batch's bank-file history.

**Automatic Payroll Generation** (Rules page, off until you switch it on) works out the draft payroll every day at the time you choose, for the current month and for the previous month until that one is confirmed. It follows every payroll rule (holds, new joiners, advances, loans, PF / ESI ...) and never touches a confirmed, finalized or paid month, and never confirms, finalizes or pays anything. **Generate Payroll** by hand still works.

The sections below describe the earlier workflow; where they differ (held salaries on the statement, new joiners by joining date, Payroll Done without Confirm, Release & pay), the rules above apply.

#### Key Concepts

**A payroll month** goes through these stages (since 10 Nov 2026):
1. **Not Generated** — Month not yet processed
2. **Generated** — Payroll worked out, open for review: generate again, adjust, **Mark as Cleared** each employee you verified, **Hold** a salary, **Add to payroll** a new joiner
3. **Payroll Done (finalized)** — the month is **locked for good**; the button shows **Payment Pending** with a live timer
4. **Paid** — HR confirmed the salaries were paid (**Mark as Paid**); every employee in the payroll is told on their phone and their app says **Paid**

**Cleared** and **Paid** are two different things: **Cleared** (the button *Mark as Cleared* on one employee) means HR checked that employee's salary; **Paid** (the button *Mark as Paid* for the whole month) means the money went out. The employee's app says *Paid* only after Mark as Paid; a salary that is only Cleared still says *Not paid yet*.

**What affects the salary calculation:**
- Basic salary + configured allowances (HRA, transport, etc.)
- Actual present days (calculated from attendance)
- LOP (Loss of Pay): absent days that reduce salary
- Late attendance deductions (per the Late Detection policy in Settings)
- Without-Permission (WP) deductions
- Approved advance repayments (EMI deductions)
- PF and ESI deductions (only for employees switched on as **Co Emp**, by the rules in Settings → PF & ESI)
- TDS (only for employees on the **TDS** list: their percentage of what they earned)

#### Generating Payroll (Step by Step)

1. **Verify Attendance First:** Go to Attendance page, sync all biometric data, and review for the pay period.
2. Go to **Staff Payroll**.
3. Click **Generate Payroll** and select the Month and Year.
4. The system processes all active staff employees and creates draft salary records.
5. **Review the draft:** Check each employee's computed salary. You can see present days, LOP days, deductions, and final net pay.
6. If any corrections are needed, go back to Attendance and fix them, then **Re-generate**.
7. Press **Mark as Cleared** on each employee you have checked (a record is either **Cleared** or **Pending**), **Hold** any salary that must not be paid yet, and **Add to payroll** the new joiners who should be paid this month (Skipped Employees).
8. When the month is right, press **Payroll Done** and answer **Yes**: the month is locked for good.
9. When the bank has paid the salaries, press **Payment Pending → Mark as Paid → Yes, mark as Paid**.
10. Later, pay a held employee or a new joiner on their own with **Release & pay** (Skipped Employees).

#### Hold, new joiners, Payroll Done and Mark as Paid (from 10 Nov 2026)

None of these changes any payroll figure: they only decide **which list** a salary is in, lock a finished month, and record that the salaries were paid.

| | Records, totals, **bank file** | **Salary Statement** of the month (screen, PDF, Excel) | **Skipped Employees** (list, its own statement and bank file) |
|---|---|---|---|
| In the payroll | yes | yes | no |
| **On hold** | **no** | yes, *HOLD* in Remarks | yes, *On hold*; its statement (*HOLD*) and bank file |
| **New joiner** not added | **no** | **no** | yes, *New joiners*; its statement (*NEW JOINER*) and bank file |
| On hold, released and paid after the lock | no (paid with a file of their own) | yes, *PAID SEPARATELY dd-mm-yyyy* in Remarks | yes, *Paid separately*; its statement, never its bank file again |
| New joiner released and paid after the lock | no (paid with a file of their own) | no | yes, *Paid separately*; its statement, never its bank file again |
| Not generated (no salary, no working days ...) | no | no | yes, *Not generated* (no figures, so in neither of its files) |

- **Hold / Unhold** is on the payroll's **Details** page, beside **Mark as Cleared**. A held salary stays on the Salary Statement (Remarks **HOLD**) and is listed under Skipped Employees, but it is **never in the bank file** and not paid. **Unhold** puts it back. A hold stays when the month is generated again.
- **New joiners.** Anyone whose **joining date falls inside the payroll month** is worked out exactly as usual but **kept aside**: not in the records, totals, bank file or Salary Statement, and listed under **Skipped Employees → New joiners** with an **Add to payroll** button. Once added they stay added, however often the month is generated again.
- **Skipped Employees** lists, in groups: **Not generated**, **On hold**, **New joiners** (and, once the month is locked, **Paid separately**). It has **its own two exports, the same as the main payroll's**: **Export → Salary Payroll Statement (Excel / PDF)** (exactly the same statement files: columns, unit pages, totals, signatures, PF/ESI/TDS section and rounding) and **Export bank file** (the same bank format), but they contain **only the skipped employees** - never anyone from the month's payroll. The statement lists everyone of the section who has a payroll: on hold (*HOLD*), new joiners not added (*NEW JOINER*) and those paid separately (*PAID SEPARATELY dd-mm-yyyy*). The bank file lists only those **not paid yet** (on hold and new joiners), so nobody can be paid twice; its name says *Skipped* (e.g. *Payroll_Staff_Skipped_October_2026.xlsx*). Paying from it does **not** mark anyone Paid: after Payroll Done use **Release & pay** for that. Employees under *Not generated* have no figures, so they are in neither file (a line under the buttons says how many). A held salary is the only person on both the month's statement and the Skipped statement. (In Reports → HR Reports → Salary Statement the same list is the **Employees: Skipped Employees only** filter.)
- **Payroll Done** (where *Legacy Session Config* used to be) asks: *"Are you sure you want to finalize this month's payroll? Once confirmed, payroll generation and recomputation will be permanently locked for this month."* with **Yes / Cancel**, and first tells you how many employees are still not Cleared, on hold or new joiners not added (it does not stop you). **Yes locks the month for good — there is no reopen**: it can no longer be generated or recomputed, no bonus or deduction can be changed, nobody can be Marked as Cleared, held, unheld or added. The button turns amber: **Payment Pending** with a **live timer** (days, hours, minutes) since finalizing.
- **Mark as Paid**: click **Payment Pending**, then **Mark as Paid** and confirm. The month turns green: **Paid** with the paid date and *N days after finalizing*. Every employee **in the payroll** (not on hold, not a new joiner kept aside) is marked **Paid** with the date and gets a **phone notification** *"Your salary for October 2026 has been paid."* (never the amount; at most once per employee and month; it can be switched off under **Mobile App Login → Mobile Messages → Salary paid**). Their mobile app and Employee Web App now say **Paid**.
- **The month's timeline** (a strip under the buttons, and in the Payment Pending / Paid popup): **Generated** (first generated, last computed), **Finalized** (when and by whom), **Paid** (when, by whom, how many days after finalizing).
- **Release & pay** — the one thing still allowed after Payroll Done: on Skipped Employees, an employee who was **on hold** or a **new joiner** can be released and paid **on their own** (confirm). They are marked Paid with their own date, get their own notification, move to *Paid separately*, and you get a **bank file of just them** (same format as the month's). Nothing else in the month changes.
- **Who can press what.** Payroll Done, Mark as Paid and Release & pay cover the whole company, so only a **whole-company login with Payroll edit rights** (an administrator, or a role with no unit) can press them. A **unit login** sees the status, the timer and the dates but cannot press them (it can still Hold / Unhold and Add to payroll its own unit's employees before Payroll Done). **View Only** can look at everything but change nothing.
- **Note:** payrolls generated before 10 Nov 2026 are not marked as new joiners until that month is generated again; all of them start as *Not paid* on the employee's side until their month is marked paid.

#### Salary Slips
- After finalizing, salary slips can be **downloaded** as PDF for each employee. An employee on the TDS list has a **`TDS (10%)`** line (their own percentage) in the deductions; nobody else has a TDS line.
- Use **Bulk Export** to download all slips for the month as a ZIP file.
- Alternatively, slips can be **emailed** to employees (requires SMTP to be configured in Settings), or sent via **WhatsApp** if WhatsApp is configured (see `backend.md`).
- Employees can also download their own slips from the Employee portal.

#### The Payroll Page (What You See and Where)

The page is about **one month** at a time. Use the arrows or the Month / Year boxes at the top right; the round arrow reloads every figure. The month, the tab, the view and every filter are kept in the page's address, so a reload, a shared link and the **Back** button from a payroll's Details page all return to exactly what you were looking at.

**Payroll tab**
- **Four views**, right under the top row: **Records**, **Issues**, **Skipped** and **Rules**, each with a live count. (The Staff Payroll page has no dashboard of the month any more; the Production Payroll pages still have theirs. Everything else on the Payroll tab - the table, the department tabs, the printed statement export - is the same on Staff and on the three Production pages since 6 Nov 2026.)
- **Records:** the records open as a **Table** (the Cards / Table switch is still there) and show **one department at a time**: a strip of department tabs, each with its number of employees, sits above the list; click a tab to see that department, and the line under the strip gives its employees and net payable. A card or row has the net pay, days, what payroll flagged and the rules that apply to that person (shift, late rules, PF / ESI), a Cards / Table switch, and filters for name or code, payment status (Cleared / Pending), issue type and severity ("only with issues"). **Details** opens the payroll on its own page; **Mark as Cleared** clears it.
- **Issues:** every detection of the month: absent days, late arrivals, early leaving, half days, quarter-day cuts, missing punches, no shift assigned, late deduction, excess permission, advance recovery, overtime pay, manual adjustments and missing bank / PF / ESI details. Each shows the **date it was detected** ("Detected on Mon, 16 Feb 2026"; an issue about the whole month says "Whole period" and when payroll flagged it), the specific detail with the real numbers, what it cost (days and ₹), the rule behind it with a link to the Settings page where that rule is changed, and **Open details**. Filter by text, severity, type, department and detection dates; group by date, employee or type; **Export** what is shown (Excel or CSV). An absence is "Needs a look"; **Critical** is kept for what stops a person being paid (for example an employee skipped at generation).
- **Skipped:** everyone who is not in the month's payroll, in groups (since 10 Nov 2026): **On hold**, **New joiners** (with **Add to payroll**), **Paid separately** (after the lock) and **Not generated**: the employees payroll skipped (no salary amount, no working days ...), the reason and how to fix it (a link to the profile or settings). The count on the view switch adds up Not generated, On hold and New joiners. **Re-check** asks again; looking never writes anything. The answer is kept for a while and worked out again as soon as a salary, a name or code, a joining date, a branch or a holiday of the month changes (otherwise at most every 10 minutes); **Re-check** always works it out again.
- **Rules:** the rules configured on the Settings page that payroll uses (attendance and late detection, half day and permissions, PF / ESI, how a day's pay is worked out ...), each with an **Edit in Settings** link, and **the rules assigned to each employee**.
- The top row has **Skipped Employees**, **Export** (**Salary Payroll Statement** as **Excel** or **PDF**: the printed statement of the month, every department with its sub total and a grand total, the same files as Reports -> HR Reports -> Salary Statement; they follow the Cleared / Pending filter. Their columns are: SNO, ID NO, Name, Designation; **Basic Salary** (50% of the monthly salary), **Other Allowance** (the other 50%), **Total Salary**; **Present** (days worked, a half day counts 0.5, without CL and holidays), **CL**, **HD** (the paid company holidays), **Total Days** (Present + CL + HD = the days paid), **LOP** (absent and on-leave days plus the missing half of each half day), **Company Days** (the company's days of the month that salary is paid by: every day but Sundays, holidays included, 27 in a 31-day month, 26 in a 30-day one; Total Days + LOP = Company Days); **Earned Salary** (the pay earned for the days paid, with overtime and bonus); **PF**, **ESI**, **TDS**, **Advance** (the General Advance plus the Term Advance / loan instalment recovered from this month's pay, 0.00 when none), **Others** (the Late Detection and Permission deductions), **Total Deduction** (PF + ESI + TDS + Advance + Others); **NET** (the pay for the month = Earned Salary - Total Deduction); Remarks. **ESI** and **NET** are always rounded **up** to the next whole rupee (₹89.11 → ₹90, ₹13,489.76 → ₹13,490), for every employee; **Total Deduction** adds up the rounded ESI (PF + ESI + TDS + Advance + Others exactly as printed), and sub totals, unit totals and the TOTAL add up those figures. No other column is rounded. Since 10 Nov 2026 **payroll itself** works ESI and NET out this way when it generates (and when a payroll is adjusted), so the payroll page, the payslip, this statement and the **bank file** show the same rupees; the bank file pays every NET rounded up to the whole rupee, also for a month generated earlier (generate such a month again to show the whole-rupee figures on the payroll page and payslips too). The same applies to Production Payroll. **Only active employees** appear anywhere on the Staff and Production Payroll pages (records, totals, Salary and Payslip tabs, issues, the statement and the bank file): a payroll generated before someone was deactivated stays saved, but is not listed or paid from there (pay leavers through Settlement). Only **active** employees are listed (inactive employees never appear, in the PDF or the Excel). Every unit starts on a **new page** (in Excel, a print page break before each unit). There are no summary figures above the table: after the title the report starts with the column headers. Every unit's pages end with **that unit's own totals block**, headed like *HO – Head Office Total*: large cards with the unit's **Total Employees**, **Basic Salary**, **Other Allowance**, **Total Salary**, **Earned Salary** and **NET** (highlighted), then **PF**, **ESI**, **TDS**, **Advance**, **Others** and **Total Deduction**, all worked out from that unit only, followed by the unit's own **Final Summary** (four large cards: **Total Salary**, **Earned Salary**, **Total Deduction**, **Net Pay** for that unit); the next unit then starts on a new page. With several units a last page lists every unit's total and the grand TOTAL with the same block for **all units** (*All units Total*) and the company's **Final Summary** (the same four large cards, totals across all units), then a signature block with room to sign above **Prepared By**, **Checked By**, **HRM**, **Auditor** and **MD** (in the PDF the cards and the signatures always stay on the same page); the PF, ESI & TDS details come last (the last PDF page, the last Excel sheet). The files print no explanatory notes; the on-screen report under Reports still shows them. Sub totals, unit totals and the TOTAL add up the money columns (not the days). The files are split **unit by unit**, the same way as the Late exports of the Report Log: the Head Office first, then the units in name order, staff with no unit last under *Other*. Each unit starts with a coloured band (for example *HO - Head Office   119 employees*), then its departments (heading, employees, Sub total) numbered from 1 in that unit, then the unit's own total; the grand **TOTAL** at the end adds up every unit. One blank row separates each department from the next (after its Sub total) and each unit from the next, in both files. When a unit runs onto the next PDF page, that page starts with the unit's band marked *(contd.)* (and the department that carries on). Logged in to one unit you get just that unit, with no unit total. In Excel the last column, **Unit**, is filled on every line of a unit: filter it to one unit to see that unit's statement on its own (filter, do not sort: Excel will not sort a range with merged band rows). The header row and the SNO / ID NO / Name columns stay in view while scrolling. The PDF stays A3 landscape with bigger type (as large as the columns allow, about 8.5 pt for a full month instead of 6 pt): amounts are printed without a rupee sign on every cell (the title says *Amounts in ₹*) and zeros are grey so the real deductions stand out. Departments with the same name inside one unit are listed under **one heading** (e.g. Head Office's own PRODUCTION and Unit1's PRODUCTION department with two Head Office staff appear together as *PRODUCTION* in the Head Office section), in employee-code order. Both files end with **PF, ESI & TDS details** (a second sheet named *PF ESI TDS* in Excel, the last page of the PDF): one line per employee in Co Emp or on the TDS list, with the PF / ESI wages, PF %, PF, ESI %, ESI, TDS %, the pay TDS was taken from, TDS, their total and how each was worked out, plus the totals. PF and ESI apply only to Co Emp employees (Employees -> Co Emp) and TDS only to employees on the TDS list, so everybody else shows 0 in those columns of the statement. The figures are the ones payroll saved: after changing Co Emp, the TDS list or the PF & ESI rules, generate the month again. It needs access to the Reports page as well as Payroll), **Export bank file** (the bank-transfer sheet: the bank's columns, with an **Employee Code** column right after Beneficiary Code) and **Generate Payroll**. Generating a month again keeps its advance and term-loan deductions (before 5 Nov 2026 a second run dropped them while the advance stayed *Completed* on the Settlement page; generate such a month again to put them back). Generate Payroll shows the rules the run will use, warns when payroll already exists for the month (a record marked **Cleared** stays Cleared when the month is generated again, however many times: Mark as Cleared records that you verified that employee, and only the figures are worked out again; employees not yet verified keep showing Mark as Cleared) and can check who would be skipped first.

**The Details page.** Click **Details** on a card (or an employee's name in the Salary tab, or **Open details** on an issue) to open that payroll on a page of its own. **Back to Payroll** (or the browser's Back button) returns to the same month, view and filters. The page is kept simple: the figures at the top (gross, **per day salary** (the monthly salary divided by the days of the month, company holidays included, which is what each paid day is worth; for production, the salary per shift), deductions, net payable, days worked, issues, and a gross-to-net bar), then three sections in this order: **Attendance** (first), **Issues** and **Pay & deductions** (late deduction, advances, overtime, bonus; and, for a Co Emp or TDS employee, how PF, ESI and TDS were worked out). The *Overview*, *Rules*, *Employee* and *History* sections are no longer on this page. **Choosing a day** in the Attendance calendar or table opens its panel: what the day was counted as, every flag, and under it **Punches on this day** (every punch of that day with its time, IN / OUT, source such as Biometric, Geo Punch, HR Entry, Missing Punch, Punch View, and the biometric device it came from) and an **Edit attendance** button that opens the same attendance types as the Attendance page's edit page (Present, Half Day, Full Day, 0.25 and 0.75 Shift, Compensation, Sunday Compensation, OT Compensation, Absent, On Leave, Holiday) as an inline form, with First In / Last Out, Late / Early Out and a required reason, plus **Permission**, **Late**, **Casual Leave** and **On-Duty** (see *5.10*). A day HR has edited carries a small **!** on its corner (amber = waiting for approval, green = applied, rose = rejected); click it to see what was changed, by whom, the reason and where the approval stands. **Send for approval** follows the same fixed pipeline: the Department Head first, then HR (Attendance → Edit requests), and the day is written only after both approve; a change already waiting is shown in the panel with where it stands. The payroll is not recalculated by an approval: generate it again. A login without Attendance access sees the panel as before, without the punches and the edit button; one with Attendance View but not Edit sees the punches only.

**Attendance** is a calendar of the month (or a table: date, day, status, first in, last out, shifts, flags, note). At the top-left of the card is **Sync attendance**: the card shows each day as the payroll counted it when it was generated; **Sync** reads the attendance records as they are now, so a change a Department Head or HR approved since then (an attendance edit, a Missing Punch, Casual Leave, an On-Duty punch) shows up, with how many days differ. Syncing never changes the payroll: the pay stays as generated until you generate it again. A View Only login can Sync too.

**Per day salary and holidays (company policy, from 4 Nov 2026).** A staff salary is divided by the days of the month: every day except Sundays (and Saturdays on a shift with Saturday off), with the declared holidays counted in: 27 in October 2026, 26 in a 30-day month with 4 Sundays, 25 in November 2026 (5 Sundays), 24 in February 2026. Declaring a holiday never changes the per day salary, and each holiday is paid at it (only from the employee's joining date). So for October 2026 (25 working days + 2 holidays) with a ₹27,000 salary: per day ₹1,000; full attendance = 25 worked + 2 holidays = 27 days = ₹27,000; 2 days absent = 23 + 2 = 25 days = ₹25,000. Late, permission and overtime amounts are priced at the same per day salary (one shift = ₹1,000 here, not ₹1,080 as when the salary was divided by the 25 working days). The payroll list shows the attendance out of these days (*24 / 27 days*, with *25 Working Days + 2 Holidays* under it); the Details page shows *Days worked 22 / 27*, *Gross: earned for 24 of 27 days (22 worked + 2 paid holidays)* and *Per day salary: ₹27,000 over 27 days, holidays included*. The rules panel lists *Days the salary is divided by*. **A payroll generated before 4 Nov 2026 keeps its old figures (divided by the working days, holidays not paid) until you generate that month again.**

Every kind of day has a colour of its own, and the key above the calendar (grouped: *Worked*, *Leave*, *Paid extras*, *Days off*, *Also marked*) is also a filter (click one to dim the other days; click again, or **Clear**, to lift it). A kind nothing in the month used is greyed out:
- **Present** green, **Late In** amber, **Early Out** magenta (Late In and Early Out are separate: a day can carry both), **Half day** split half red, half green (it was orange, too close to Late In; the sharp split keeps it apart from a holiday's soft pink-to-green), **Absent** red.
- **Casual Leave** sky blue (it used to look like an ordinary Present day), and the **other leaves** (unpaid leave, paid leave, other leave) purple.
- **On-Duty** teal, and **On-Duty not verified** (dashed teal) for a day an On-Duty request touches that does not count as worked yet (see On-Duty below).
- **Compensation** lime, **Sunday Compensation** pink, **OT Compensation** indigo.
- **Holiday** is always a pink-to-green gradient and carries its **name** (it used to be blank). **Sunday off** is a plain blank cell (the Sunday column header is tinted orange); when somebody **worked** a Sunday the cell shows the real attendance in an orange-to-green gradient (**Worked Sunday**), and a worked holiday shows it in the pink-to-green one (**Worked holiday**). A Late In or Early Out tag still shows on them. Sunday is the default weekly holiday, but **if an employee worked a Sunday (or a holiday) the cell shows what was actually worked** (punches, shifts, Late In / Early Out, its compensation) with a "Worked ..." note, in the gradient described above, not as a holiday.
- Other categories (**Permission**, **Excess permission**, **On-Duty**, **On-Duty punch**, **Missed punch**) show as a coloured tag on the day (a dot on a phone); a day with one of them is also filled in that colour with a solid edge on its left, the most pressing first (excess permission, then permission, missed punch, On-Duty punch, On-Duty). A day that was absent, on leave or cut to a half day keeps the colour of that status (it is what the pay follows).
Click a day to see what is on it in words (the holiday's name, Casual Leave, where an On-Duty request stands, the compensation, Late In / Early Out), to narrow the Issues list to it, and to edit it. **Previous / Next** move through the month's payrolls one department after another (departments by name, "No department" last), the employees of a department by name: Next walks a department to its last employee and then opens the first employee of the next department. The employee's **phone number** is shown beside their department and designation at the top; **Mark as paid**, **Payslip** (view / download), **Export** (workbook, issues as Excel or CSV, Print) and **Settings** are in the header.

**Pay & deductions** starts with the employee's **whole monthly salary and its split-up**: the full monthly salary, what was earned for the days paid, and the eight salary-split components (Basic, DA, Retaining Allowance | Other Allowance, Petrol Allowance, HRA, Special Allowance, CA) each with its full monthly amount and the part earned in this period. Both columns add up to their totals (the full amounts to the full salary, the earned amounts to the salary earned), so the split-up can never make the salary read short. An employee with no recorded split sees the automatic 50% + 50% one, and the page says so. Payroll itself always pays on the full salary; the split-up is only shown.

**Salary tab: the Salary Statement.** The month's salary in the format of the printed statement ("Salary Statement From 01-09-2026 To 30-09-2026"): grouped by department with a running serial number, a total per department and a grand total. Columns: SNO, ID NO, Name, Designation, Basic salary, Total, Present, CL, LOP, HD, Total Days, PTRL, Others Allow, E salary, Advance, ESI, PF, TDS, Others, Lop& PSAmt, Total Deduction, NET and Remarks (T.Advance was removed on 4 Nov 2026: an advance balance still owed is not part of the month's pay). **Scroll** shows it as a table; **Pages** shows the paper preview ("Page 1 of n"). Search and the department / status filters narrow it, and **Export** gives **Excel**, **PDF** or **Print** of the rows shown (the totals are worked out again for them). Each row opens its Details (click the name), can have its bonus and deductions adjusted (pencil) and be marked paid (**Pay**).
- How the columns are worked out: *Basic* is the first salary-split portion (Basic + DA + Retaining Allowance); *Total* is the monthly salary; *PTRL* is the Petrol allowance and *Others Allow* the rest of the second portion; *Present* is the days paid as worked or as a company holiday (a half day counts 0.5) without Casual Leave, *CL* the approved Casual Leave days, *LOP* the days of the month (holidays included) minus Total Days; *E salary* is the salary earned for the days paid plus overtime and bonus; *Advance* is what was recovered from this month's pay; *Others* is the late deduction plus anything HR added; *NET* is the saved net payable. *Lop& PSAmt* (the pay lost to LOP) is for information and is not part of Total Deduction. **TDS** is the tax deducted at source from an employee on the TDS list (their TDS percentage of the pay earned) and is 0 for everybody else; *Others* never includes it. *ESI* and *PF* are 0 for employees who are not Co Emp. The Notes printed under the statement say so.
- **The salary slip prints exactly these figures (4 Nov 2026).** The slip PDF (Payslip tab, the employee's own copy, the e-mailed slip and the two-per-page bulk PDF) takes its figures from this statement row: Earnings = Basic salary, PTRL and Others Allow (the salary split), less the Lop & PS amount, plus OT and Bonus = *E salary*; Deductions = Advance, ESI, PF, TDS and Others = *Total Deduction*; NET AMOUNT PAID = the statement's NET; and the days (Total Days paid of the month, Present, CL, LOP, HD) and the yearly Casual Leave balance. Only lines that apply are printed (no DA, CA, EA, T.Advance or LOP 0 lines; no PF / ESI outside Co Emp; no TDS outside the TDS list). A bonus or deduction HR adds on a payroll after generating it is on the slip too (before, the slip still showed the figures of the generation).
- The PDF uses a standard font: characters outside the Latin alphabet (for example Tamil) print as "?" and the rupee sign as "Rs".

**Payslip tab.** The month's salary slips with search, department and "Not yet emailed" filters; **View PDF**, **Download PDF**, **Email** and **WhatsApp** per employee, **Bulk Send**, **Bulk WhatsApp** and **Bulk Download All** for the whole month, and **Export** of the register.

**Who sees what.** The three tabs follow three permissions (Payroll, Salary, Salary Slip): a tab you may not see is hidden, and a View Only tab lets you browse, filter and export but not generate, adjust or mark paid. Payroll Done, Mark as Paid and Release & pay also need a whole-company login (see *Hold, new joiners, Payroll Done and Mark as Paid* above). Once a month is finalized the Salary tab's pencil and Mark as Cleared, the Details page's Mark as Cleared and Hold, and Generate Payroll for that month are switched off, each saying why.

#### Legacy Sessions
The *Legacy Session Config* button was removed from the Payroll tab on 10 Nov 2026 (its place is **Payroll Done**). The old session settings stay stored on the server; nothing reads them for staff payroll.

#### What NOT to do in Staff Payroll
- ❌ Do not press **Payroll Done** until attendance is synced and every salary looks right: the month can never be generated or changed again.
- ❌ Do not press **Mark as Paid** before the bank has actually paid: every employee is told on their phone at once.
- ❌ Do not pay a held employee or a new joiner kept aside from the month's bank file: release them (Unhold / Add to payroll before Payroll Done, **Release & pay** after) so they are recorded as paid.

#### The Compensation page
**Compensation** (sidebar, under **Payroll**) is where HR sees and gives compensation for extra work and for days the company treats differently. It has four tabs. The tab and its filters are kept in the page's address, so a reload or a shared link opens the same screen.

| Tab | What it is for |
|---|---|
| **CTC Breakdown** | Every employee's salary split and annual CTC (unchanged: described just below) |
| **OT Detection** | Staff who worked past their shift end: the **next-day late-in allowance** (Type 1) and the **shift credit** (Type 2), each claimable from 19 Nov 2026 |
| **Compensation Leave** | **A.** company-announced late-in / early-out days, **B.** the claim workflow: work on Sundays and company holidays, every claim, the compensation balance and its credits, **C.** birthdays |
| **History & Reports** | Who benefited from each kind of compensation, by Today / Week / Month, with Excel and CSV export |

- **Staff employees only.** OT Detection, Compensation Leave and History & Reports never list, detect or change anything for production employees. (CTC Breakdown still covers every active employee.)
- **Every rule is in Settings.** The times, minutes, shifts and the on/off switch of each feature are on **Settings → Compensation** (see *Compensation* under 4.10 Settings). A part of the page whose feature is switched off says so and links to the switch; what it already recorded stays readable.
- **Master switch.** **Settings → Payroll → OT / Compensation** switches all of this on or off at once. While it is off nothing is detected, allowed, announced or paid and the buttons that change something are paused, but the page stays in the sidebar and every record can still be read. Nothing is deleted.
- **Not retroactive.** A feature that changes how a day is judged works only from the date set for it in Settings, so opening an old month again does not change it, and payslips that are already generated are never rewritten.
- **Who can use it.** The page follows the **Compensation** permission and the Settings tab follows **Settings → Compensation** (both set in Account Management). With View Only you can browse, filter and export, but not assign, reject, announce, raise, redeem or save. Raising a claim for an employee from any part of the page (Raise, OT Detection, Birthdays) needs Edit on **Compensation Leave → B → Claims**; asking to use a balance needs Edit on **Balance**.

#### The compensation claim workflow (from 19 Nov 2026)
Compensation is no longer given automatically or only by HR. Every kind follows **one workflow**, and the same records are shown on every page (OT Detection, Claims, Balance, Credits, Birthdays, the employee apps and the Department Head's Approvals):

1. **Detected.** The system finds what was earned from attendance: overtime (a Type 1 allowance or a Type 2 shift credit), work on a Sunday or a company holiday, and work on a birthday.
2. **Claimed.** The employee claims it in the **mobile app** or the **Employee Web App** (see 5.6), or HR claims it for them on this page (**Claim for employee**, **Raise a claim**). A claim HR raises is shown to the employee as "HR claimed it for you", and the employee gets a phone notification.
3. **Approved by the Department Head.** Every claim goes to the employee's Department Head, who decides it in **Approvals** in the mobile app or the Employee Web App (see 4.9). HR cannot approve or reject a claim. A rejected claim gives nothing, and the same thing can be claimed again.
4. **Credited.** An approved credit (Type 2, Sunday / holiday work, birthday) is added to the employee's **compensation balance**, exactly once. An approved Type 1 allowance is not a credit: it is applied to the next working day after the overtime.
5. **Used on another day.** The employee (or HR for them) asks to **use the balance** on a working day, 0.25 to 1 shift. That request also goes to the Department Head; once approved the shifts come off the balance and that day is paid without punches (the Relaxation mark). HR's direct **Redeem** (in an employee's Balance drawer) still works as before, without the Department Head.

| Kind of claim | What it is for | What an approval does |
|---|---|---|
| **Sunday / holiday work** | A Sunday or declared holiday the employee worked | Adds the shifts claimed (0.25 to 1) to the balance |
| **OT late-in allowance** (Type 1) | A day with a little overtime | Applies the allowance (for example 30 minutes) to the first punch of the next working day |
| **OT shift credit** (Type 2) | A day with a lot of overtime | Adds the credit (quarters of a shift, at most 1) to the balance |
| **Birthday credit** | A birthday the employee worked (present or half day) | Adds 1 shift to the balance |
| **Use balance** | A day off taken from the balance | Takes the shifts off the balance and pays that day |

**Rules every claim follows**
- **Staff only**, active employees only. A production employee cannot claim and is never listed.
- **The last 45 days.** Something that happened more than 45 days ago can no longer be claimed. A day off from the balance can be up to 45 days back and 90 days ahead when HR asks for it; an employee asks only for a date in the request window (this month, and last month on the 1st to the 5th).
- **One claim at a time.** One waiting or approved claim per employee, per kind and per date (and per overtime record). A rejected claim can be raised again.
- **Switches.** A claim can be raised only while the **OT / Compensation** master switch, the kind's own switch in **Settings → Compensation** (Type 1, Type 2, Sunday / holiday work, Birthday) and the **Compensation claims** approval in Approval Workflow Control are all on. Using the balance needs only the master switch and the approval. A claim that is already waiting can still be decided while a switch is off.
- **A Department Head who can decide it.** The employee must have a Department Head (not themself) whose **Compensation** switch is on in HOD Assignment. Otherwise a claim from the apps, **Claim for employee** and **Use balance** are refused with a sentence that says what is missing; a Sunday / holiday claim raised from **Raise a claim** is still raised, with a warning that nobody can decide it yet.
- **Withdraw.** A claim that is still waiting can be withdrawn: by HR (any claim, on the Claims list) or by the employee (only one they raised themselves).
- **When the Department Head's approval is refused.** An approval that would change attendance is checked first: a Type 1 allowance is refused when no working day follows the overtime, when that day's payroll month is finalized (Payroll Done) or when HR set that day by hand; a day off from the balance is refused on a Sunday, holiday or off Saturday, on a day already paid in full, in a finalized month, or when the balance no longer covers it; a Type 2 credit is refused when HR already paid or assigned that overtime. The Department Head sees the reason and can reject instead.
- **No history rewrite.** The workflow applies from **19 Nov 2026**, the day the update was installed (Settings → Compensation shows it under *Claims apply from*). Overtime and birthdays before that date keep the old rules (Type 1 automatic, Type 2 assigned by HR, birthday paid automatically) even when their month is opened or worked out again. Payroll is never generated again by any of this: a payslip changes only when HR generates that month again.

#### Compensation page — CTC Breakdown
The **Compensation** page (sidebar) has a **CTC Breakdown** tab that lists every active employee's salary the way it was entered on Add / Edit Employee — the **50% + 50% salary split**:

| | Columns |
|---|---|
| **First portion · 50%** | Basic, DA, Retaining Allowance |
| **Second portion · 50%** | Other Allowance, Petrol Allowance, HRA, Special Allowance, CA |

followed by **Employer PF**, **Employer ESI**, **Gross Monthly** and **Annual CTC**.

- **Employer PF** = the percentage of the PF rule that fits the employee (Settings → PF & ESI) × the **first portion** (Basic + DA + Retaining Allowance). **Employer ESI** = the percentage of the ESI rule that fits × the same first portion. An employee who is not Co Emp (or is on the TDS list) has no employer PF or ESI. Annual CTC = (monthly salary + employer PF + employer ESI) × 12.
- An employee whose split was never saved (added before the split existed) shows the **automatic** 50% + 50% split with an amber **AUTO SPLIT** tag; the page says how many. Open their Edit Employee page and save to record it — the totals do not change.
- An employee with no monthly salary (paid per shift) shows dashes.
- **Export to Excel** includes the same columns plus the two portion totals and whether the split is *Recorded* or *Automatic*. (The Report Center's old *Employer Cost / CTC Statement* used the very same figures; it was retired from the Report Center on 19 Nov 2026.)
- Display only: payroll generation and salary slips are never affected. The old Basic % / HRA % boxes (Settings → Payroll → Compensation) are no longer used.

#### Compensation page — OT Detection
**What it's for:** staff who keep working after their own shift end earn compensation, in one of two ways. The page shows one month at a time (month, year, department and a search box at the top), under five tiles (*Type 1 earned*, *Type 1 used*, *Type 2 waiting*, *Given this month* (or *Assigned this month*), *Rejected*), with the two types in two separate lists. The overtime is found from the punches in the background (about every 15 minutes, whether or not anybody has this page open), so the lists and the employees' own Compensation page are always up to date. Nothing is listed for Sundays, company holidays (use **Compensation Leave → B** for those) or production employees.

**From 19 Nov 2026 both types are claimed** (see *The compensation claim workflow* above): each detected record shows whether it can be claimed, and the employee claims it in the app, or HR ticks it and presses **Claim for employee**. The claim goes to the employee's Department Head; nothing is given before they approve. The **Claim** column shows where each record's claim stands (waiting for the HOD, approved, rejected), who raised it, and opens it in the Claims list. A record nobody claims simply stays on the list as a record. Overtime before that date keeps the rules described under each type.

**A punch after midnight:** a staff member's punch the next morning **before 06:00** ends the night before (it is shown as *02:10 next day*), so the overtime is counted from the shift end to that punch, when the day before was left open. From 06:00 on, a punch starts the new day. The cut-off is a setting (see *Attendance Settings* under 4.10).

##### Type 1: next-day late-in allowance (never paid)
A staff member who works extra time after the shift end earns extra minutes for the **first punch of the next working day** (Sundays, company holidays and a Saturday off are skipped). If they arrive late **within** the allowance, that morning is **not** marked Late and is not cut by the quarter-shift rule: attendance marks it **Compensation** instead. If they arrive on time, the allowance is simply not used and nothing is marked.

- **From 19 Nov 2026: claimed, then applied.** The allowance is no longer automatic. A detected allowance is listed as **Claimable**; once its claim is approved it is applied to the next working day after the overtime (the page says *Approved, applies on 21 Nov*). If the approval comes after that day has already passed, that day's attendance is worked out again so the Late mark is corrected, unless HR set the day by hand or its payroll month is finalized (then the approval is refused with the reason). An allowance nobody claims stays in the list and gives nothing.
- **Before 19 Nov 2026: automatic.** Nobody claimed it; the list shows whether it was used.
- **The list:** employee, OT date, shift end, last punch, extra time, the allowance, **Status** and **Claim**. The status filter has *Claimable*, *Claim pending*, *Approved*, *Claim rejected*, *Used*, *Not used* and *Not claimed*. Tick claimable rows and press **Claim for employee** to claim them on the employees' behalf (records of several dates are sent one date at a time; a date the system refuses stays in the window with the reason).

The minutes come from a table in **Settings → Compensation**. The default:

| Extra work after the shift end | Allowance for the next morning |
|---|---|
| 1 hour | 30 minutes |
| 1 hour 30 minutes | 30 minutes |
| 2 hours | 60 minutes |
| 2 hours 30 minutes | 60 minutes |

- A day earns the allowance of the row with the most extra work it reaches (1 h 45 min earns the 1 h 30 min row: 30 minutes). Less than the smallest row earns nothing.
- Type 1 covers extra work **up to** where Type 2 starts. More than that is Type 2 and earns no allowance. From 19 Nov 2026 (with the quarters rule on) Type 2 starts at a quarter of the employee's own working shift (2 hours on an 8-hour shift); before that date, or with the quarters rule off, at 2 h 30 min by default.
- The allowance moves the Late limit of that one morning later: shift start + allowance + the shift's own grace. Example: a 09:00 shift with 10 minutes' grace and a 60-minute allowance is not Late until 10:10. An approved Morning Late-In permission is used first, so the allowance only helps when the arrival is still late after it; the same lateness is never excused twice.
- **How it is worked out** (the second section of Type 1) explains the claim workflow and unfolds the table now in force.

##### Type 2: shift credit (claimed, or paid by HR)
For staff who worked a lot of overtime. It is never automatic.

**From 19 Nov 2026: the quarters rule.** The credit is the overtime divided by the employee's own **working shift** (shift end minus start minus lunch, from their shift on that day), in **quarters, rounded down, at most 1 shift a day**. With a 9:00 to 18:00 shift and a 1-hour lunch (8 working hours): 2 hours of overtime = 0.25, 4 hours = 0.50, 6 hours = 0.75, 8 hours or more = 1. Less than a quarter (1 h 59 min here) earns no Type 2 credit, but may earn a Type 1 allowance. The overtime is measured from the shift end to the last punch, including a punch the next morning before the 06:00 cut-off. The **Credit** column shows it with the shift it was measured against.
- **Claim:** the employee claims the credit in the app, or HR ticks the rows and presses **Claim for employee** (the shifts start at the credit and can be lowered, never raised above it). Once the Department Head approves, the shifts go to the employee's **compensation balance** (to be used on another day) and the record shows as *Credited by claim* under **Assigned and rejected**.
- **Pay (HR):** while **Give as Payment** is on in Settings, HR may instead **Pay** a record (the button reads *Pay* for these records: Relaxation is not offered, because the credit is the claim). One overtime day is **either paid or credited, never both**: a record that has a waiting or approved claim cannot be ticked, paid, assigned or rejected, and a record HR already paid can no longer be claimed.
- **Reject:** HR can still reject a record nobody claimed.

**The ladder (before 19 Nov 2026, or with the quarters rule switched off):** a day is Type 2 when the last punch-out is **more than 2 hours 30 minutes** past the shift end, and the shifts are **suggested** (0.25, 0.50, 0.75 or 1 shift) from the time of the day's last punch-out. From 19 Nov 2026 with the quarters rule off, that suggestion is the credit the employee claims. The default table:

| Last punch-out | Suggested shifts |
|---|---|
| before 9:00 PM | 0.25 |
| 9:00 PM up to midnight | 0.50 |
| midnight up to 2:00 AM | 0.75 |
| 2:00 AM or later | 1 |

A punch-out exactly at 9:00 PM is already in the 0.50 row, and exactly at midnight in the 0.75 row.

**Overtime before 19 Nov 2026 is assigned by HR**, as it always was:

- **Assign:** tick the days and press **Assign**. The window asks:
  1. **How to give it:** **Relaxation** (an alternative day off) or **Payment**. Only the ones switched on in Settings are offered.
  2. **Shifts** for each record. It starts at the suggestion; HR may choose any of 0.25, 0.50, 0.75 or 1.
  3. **The date it is granted:** any date in the **same month** as the overtime, past or future. Required for Relaxation, optional for Payment.

  The window says what will happen before anything is sent. A record the system refuses stays in the window with the reason; the others are assigned. A record can be assigned only once, and every assignment is logged.
- **Relaxation:** the granted day is topped up by the shifts and marked **Compensation**, so the employee is paid for that day while taking time off. It can be an absent or half day, but not a Sunday, a company holiday or a weekly off, and a day never goes above 1 shift in all (the system refuses, and says how much the day can still take).
- **Payment:** that month's payroll adds **shifts × one day's pay** (the month's salary divided by its working days) as OT pay on top of the salary. A payslip already generated keeps its amount until that month's payroll is generated again. Payment is for Type 2 only.
- **Reject:** for a day that was authorised work, not real overtime. A rejected record gets no compensation, leaves the list and cannot be put back from this page.
- **Assigned and rejected** (the second section, filterable by *Assigned*, *Credited by claim* and *Rejected*) shows what was already decided: the shifts, how it was given (for example *Relaxation on 5 Mar 2026*, or added to the balance by an approved claim) and who decided it.

##### Earlier records (before the new OT rules)
Overtime recorded before the overhaul keeps its old meaning: *Pay* is one day's pay and *Relaxation* is one Alternative-Day credit (it counts as 1 shift in the balance, see B below). A still-waiting old record can be announced as Pay or Relaxation, or rejected. New overtime is never listed there.

#### Compensation page — Compensation Leave
Three parts, each with its own switch in **Settings → Compensation**. Choose the part with the three buttons at the top; the part is kept in the address, so a link can open the one you want (the **Requests** page links straight to B).

##### A. Announce late-in / early-out
For a day when the company lets staff arrive later or leave earlier (heavy rain, a transport strike, a festival).
1. Choose **Late-in** (staff may arrive up to a time) or **Early-out** (staff may leave from a time).
2. Enter the **Date** (any day of the current month, from the 1st to the last day, past days included; once the next month begins the previous one is closed, and a month whose payroll is finalized with Payroll Done is closed too), the time (*Latest arrival time* or *Earliest leaving time*) and a **Reason** (required; staff see it with the announcement).
3. Leave **Department** and **Branch** on *Any* to cover all staff, or pick one to narrow it.
4. Press **Add announcement**. A sentence under the form says exactly what it will do, and the list shows how many staff each announcement covers.

What it does, **on that date only:** the shift's own start (or end) and its grace do not apply, so arriving by the announced time is not Late (after it, the usual Late rules count from that time) and leaving at or after the announced time is not an Early Out. Staff who used it get the **Announced late-in / early-out** mark in attendance. It is a company announcement, not a leave: a day nobody attended is still absent. Production employees are never covered. An announcement for today or a past day updates that day's attendance at once for the staff it covers (a day HR edited by hand stays as it is), and the message after **Add announcement** says how many people were updated. A person has one late-in and one early-out per date. Older *Compensation Day* announcements keep their old meaning and stay in the list.

**The Announcements list** (the second section of A) shows **one month at a time**, the current month first (arrows step a month), with tiles for the month's late-in and early-out announcements, upcoming and past ones. Filter it by **kind** (late-in / early-out), **department**, **branch**, **today and upcoming** or **past**, and **search** the reason or the name of who announced it; long lists come a page at a time. The filters are kept in the page address.

**Deleting an announcement (any date).** Press **Delete** on its row. The question says what it covers and what will happen:
- For **today or a past day**, that day's attendance is checked again at once for every staff member it covered, so the Late or Early Out marks it lifted come back (a day HR edited by hand stays as it is). For a future day nothing needs to change.
- Every staff member it covered gets a phone notification that it was **cancelled** ("the normal shift times apply that day").
- It is refused, with the reason, when that day's payroll month is finalized (**Payroll Done**). A login limited to one branch can delete only its own branch's announcements. Every delete is logged.
- Payroll already generated is not changed: a month's payslips change only when HR generates that month again.

##### B. Sunday & holiday work: Raise, Claims, Balance and Credits
This part is where the whole claim workflow is followed (see *The compensation claim workflow* above). Its four sections read the same records, so a claim raised, approved or withdrawn anywhere (here, on OT Detection, on Birthdays, in an employee app or in a Department Head's Approvals) shows on all four at once. Links connect them: a claim opens the credit it made, a credit opens the claim behind it, and an employee's name opens their balance.

**1. Raise a claim (Sunday / holiday work).** Compensation for work on a Sunday or a company holiday, 0.25, 0.50, 0.75 or 1 shift.
- The month's Sundays and declared holidays are shown **week by week** (Week 1, Week 2 ...), each day with how many staff worked, how many can still be claimed and how many claims are waiting or approved. It opens on the **previous Sunday** (the last Sunday before today) with that day picked; the arrows step a month. Department, branch and a search narrow the people.
- **Click a day** to see who worked it, with their punches. Tick who worked, choose the **shifts** for each (one choice can be applied to everyone ticked), write a **Reason** (required: the Department Head reads it) and press **Submit … for HOD approval**. It is all or nothing: if one person cannot be claimed for (for example a claim for that day already exists, perhaps one the employee raised in the app), none is raised and the page says who. A day more than 45 days ago can no longer be claimed, and the strip says so.
- After raising, the Claims section opens on that month. The employees can also claim a worked Sunday or holiday themselves in the apps.

**2. Claims (every kind).** Every compensation claim, from the employees' apps and from HR: Sunday / holiday work, OT late-in allowance, OT shift credit, birthday credit and use of the balance.
- Tiles: *Waiting for HOD* (with the shifts), *Approved* (the shifts credited) and *Rejected*, and one tile per kind; a click on a tile filters by it.
- Filters: **month of the claim** (the claim's date: the work, the overtime, the birthday or the day off; or every month), **kind**, **status**, **raised by** (employee or HR), department, branch and a search by name or code. The filters are kept in the address, so a link (for example from the Requests page or the OT list) opens one employee's claim directly.
- Each row shows the employee, the kind, the date (with the overtime times or the day off), what was claimed (shifts, or minutes for an allowance) and where it stands in the Department Head's approval. A click opens the **claim drawer**: the claim, what it is based on (the overtime record, the work day), the approval trail, and the balance entry it made, with a link to it in Credits.
- **Withdraw** a claim that is still waiting (it leaves the Department Head's queue and can be raised again).

**3. Balance.** Every staff member with something on the compensation balance: **Earned** (approved credits: Sunday / holiday work, OT shift credits, birthday credits, and the earlier Alternative-Day credits), **Used** (days off taken), **Waiting for HOD** (asked to use, not decided yet) and **Available** (earned − used − waiting: what can still be asked for). Filters: department, branch, name or code, and *With a balance*. A row opens the employee's drawer with the same four figures, the requests still waiting and every entry behind the balance, each linked to its claim.
- **Use balance** (on the employee's behalf): pick the **day off**, the **shifts** (0.25 to 1, not more than available) and a **reason**. It goes to the employee's Department Head exactly like the employee's own request; once approved the day is paid (Relaxation mark) and the shifts come off the balance. The day must be a working day (not a Sunday, company holiday or off Saturday) and never goes above 1 shift in all.
- **Redeem** (HR, direct): takes the shifts at once without the Department Head, as before. It is logged. Employees cannot redeem for themselves; they ask with *Use my balance*.

**4. Credits.** Every shift added to or taken off a balance (the ledger), with the claim behind it: filters by month of the entry, **credit or debit**, **where it came from** (Sunday / holiday work, OT shift credit, birthday credit, used, earlier Alternative-Day credit), department, branch and name or code; tiles for the credits, the debits and the net. The same entries make up the Balance, so the two always agree. The **earlier Alternative-Day credits** (from overtime announced before the overhaul) are a section of it: each available one counts as 1 shift in the balance.

Sunday / holiday claims can be raised only while the **Sunday / holiday work** switch (Settings → Compensation), the master switch and the **Compensation claims** approval (User Management → Approval Workflow Control) are all on; the page says which one is off. Every claim, balance and credit stays readable while they are off.

##### C. Birthdays
From **19 Nov 2026** a birthday (from the date of birth on the employee record) is a **normal working day**, judged from the actual attendance. It is never given to everyone without checking it.

| On the birthday the employee was… | What they get |
|---|---|
| **Absent** (no punch at all), or **on approved leave** (including Casual Leave) | **Paid birthday leave**, automatically: Present, one full shift, the Birthday mark. No leave or Casual Leave balance is used: a Casual Leave dated on the birthday stays on record but takes no days from the yearly 12 (its balance history says "paid birthday leave, no balance used") |
| **Present**, or a **half day** | A normal working day, plus **one birthday credit** (1 shift) the employee can claim in the app (or HR for them). The Department Head approves it into the compensation balance, to be taken on another day |
| A **Sunday, company holiday or off Saturday** | Nothing (it is already a day off; working it is ordinary Sunday / holiday work) |

- **Today's birthday is decided once the day is over.** While the day runs, a birthday with no punch yet is *still to be decided*: if the employee comes in and punches, a credit can be claimed at once; if nobody punches, it becomes paid birthday leave after midnight (the background check works the day out again).
- A day HR set by hand stays as HR set it (an approved full-day Casual Leave or a paid day HR entered counts as paid birthday leave).
- Nothing is given before the employee joined, or without a date of birth on file. A 29 February birthday is on 28 February in other years.
- **Before 19 Nov 2026** a birthday on a working day was paid automatically whatever the attendance; those days are never changed.

**The list** (*Who has a birthday*): **Today**, **Week** or **Month** with arrows and a date box, department, branch, a search by name or code and an **outcome** filter, with tiles for the main outcomes (a click filters by one). Each row shows the punches of the day and the **outcome**: *Paid birthday leave*, *Worked: credit to claim*, *Credit claim pending*, *Credit approved*, *Credit claim rejected*, *Upcoming*, *Day off: nothing to give*, *Not eligible* or *Paid automatically (old rule)*. On a *Worked: credit to claim* row (or a rejected one, which can be claimed again) HR can press **Claim for employee**: the claim goes to the Department Head like the employee's own. **How it works** (the second section) explains the rules. The year of birth is never shown.

#### Compensation page — History & Reports
**What it's for:** who benefited from each kind of compensation. Choose **Today**, **Week** (Monday to Sunday) or **Month** and a date inside it (the arrows step one period; **Go to today**), and optionally narrow it to one **type**, a **department** or a **branch**. It can always be read, whatever the switches say.
- Three tiles show the period, the employees who benefited and the number of records. **Who benefited from each type** lists the seven types with their counts: click one to jump to its table.
- Each type has its own summary and a table with the columns that matter for it, filed under the date it belongs to:

| Type | Who is listed | Filed under |
|---|---|---|
| OT: next-day late-in allowance | Days that earned an allowance, and whether the employee used it | The overtime day |
| OT: shift compensation as relaxation | Type 2 days given as a day off: applied, or coming up | The day off granted |
| OT: shift compensation as pay | Type 2 days given as pay, with the amount (marked as an estimate until the month's payslip has the figure) | The granted date |
| Company late-in window, Company early-out window | Staff who actually used an announcement | The day |
| Holiday / Sunday work | Every Sunday / holiday work claim with its status and who raised and approved it, plus the balance redeemed as days off in the period (the other claim kinds are on the Claims list) | The work date |
| Birthday leave | Staff with a birthday in the period: the paid leave, and from 19 Nov 2026 the birthday credit's claim (approved, pending, rejected, or still to claim) | The birthday |

- **Export** gives **Excel (.xlsx)** (one workbook: a *Summary* sheet and a sheet for each type with all its columns) or **CSV** (every row on screen in one plain table).
- A type switched off in Settings says so; what it gave earlier stays listed. Overtime from before the overhaul is not in this report: it stays on OT Detection under *Earlier records*.

#### What NOT to do in Compensation
- ❌ Do not use the master switch to pause one feature: it stops all of them, and attendance pages re-judge the affected days. Use that feature's own switch on **Settings → Compensation**.
- ❌ Do not switch a feature on with an *applies from* date in the past unless you want those days judged with it when they are opened or their month is generated again. Leave the date at today.
- ❌ Do not assign Type 2 as **Payment** before checking the punches: it adds OT pay the next time that month's payroll is generated.
- ❌ Do not Reject a day you may still want to compensate: a rejected record cannot be put back from the page.
- ❌ Do not raise a Sunday / holiday work claim without a clear reason: the Department Head decides from what you write, and an approval puts shifts in the balance.
- ❌ Do not **Pay** a Type 2 record and also tell the employee to claim it: one overtime day is paid or credited, never both, and the first one wins.
- ❌ Do not use **Redeem** when the employee should ask with *Use my balance* (or HR's **Use balance**): Redeem skips the Department Head.
- ❌ Do not delete a past announcement lightly: every covered staff member is told it was cancelled and their day is judged by the normal shift again (Late and Early Out marks come back). To correct a time, announce the right one straight after deleting it.

---

### 4.6 Production Payroll

**What it's for:** Identical in purpose to Staff Payroll, but designed for **Production employees** (factory floor workers) who follow a different attendance and shift structure.

#### Key Difference: Shift Segments

Production attendance is broken into **named shift segments**:
- **First Half** (e.g., 8:30 AM – 12:30 PM)
- **Second Half** (e.g., 1:30 PM – 5:30 PM)
- **Extra/Overtime** (e.g., 5:50 PM – 8:00 PM)

Each segment is worth a specific pay proportion. If a production worker only attends one segment, they are paid only for that segment — not a full day.

> From the start date of the production shift rules (Settings → Production Shifts) a production day earns the shifts of the rules' own table (up to 3.00 a day with the default table) instead of these segments; earlier days keep the segments.

#### Pay Cycles: Weekly, BiWeekly, Monthly (Weekly payroll is the only place payroll is made, from 4 Dec 2026)

Production payroll is not paid by calendar month. Every production employee has **one pay category**: Weekly, BiWeekly or Monthly. Each category has its own page under **Production Payroll** in the sidebar, but **payroll is generated only on the Weekly page**, every week, for **every** production worker whatever their category:

| Page | What you do there | Who it pays |
|------|-------------------|-------------|
| **Weekly** | **Generate**, **Finalize** and **Mark as Paid**, one week at a time | the Weekly workers |
| **BiWeekly** | **Finalize** and **Mark as Paid** only, one window of **2 weeks** at a time | the BiWeekly workers |
| **Monthly** | **Finalize** and **Mark as Paid** only, one window of **4 weeks** at a time | the Monthly workers |

- **The Weekly page is the source of truth.** Each week's payroll row of a worker is marked with their pay category. The BiWeekly and Monthly pages never work pay out themselves: they add up the finalized weeks of their own workers.
- **Each page pays only its own workers.** Mark as Paid on the Weekly page pays the Weekly workers of that week; the BiWeekly and Monthly workers of the same week are paid later, with their window, on their own page. A week is never paid twice: once a page has paid a worker's week, no other page can.
- **A window can be finalized only when every week in it is finalized on the Weekly page.** Finalize first on the Weekly page, week by week, then finalize the window.
- **There is no Confirm step any more.** The steps are Generate → Finalize (Payroll Done) → Mark as Paid.
- **The same late rules for everyone.** Every production worker's late days are priced with the Weekly late rules (Settings → Production Payroll → Weekly). The separate BiWeekly and Monthly late settings are no longer used.

**Who is paid on which page** is decided on **Employees → Production Employees** (see below). A worker with **no pay category** is still generated on the Weekly page, but no page pays them, and a week that has them in it **cannot be finalized** until they get a category (or are held).

**Bonus management (from 4 Dec 2026): staff and production apart.** **Bonus Management** (sidebar, HR Operations) has three pages. **Overview** (`/hr/bonus`) shows a card for Staff and one for Production: the current and the two previous financial years (Not generated / In progress / All approved / All paid, how many employees, the total), the current year's live preview while it has no register, the rules the category follows, and links to its page and its settings. **Staff Bonus** (`/hr/bonus/staff`) and **Production Bonus** (`/hr/bonus/production`) each have their own financial-year picker, search, department and status filters, **Generate** (asks first; a row already **Paid** is never changed by Generate again), **Export** (Excel of that category only) and, on every row, **Approve**, **Mark as paid** or one step back (each change asks for an optional note and is kept in the row's **Status history**: who, when, from and to). Old links to `/hr/bonus?category=staff` or `?category=production` open the category's page.

The rules are on **Settings → Bonus**, two pages: **Staff bonus settings** and **Production bonus settings**. Each page has its own rate and the band the rate must stay in (8.33% to 20% by the Act; widen it only on purpose), wage ceiling (per payslip), eligibility limit, **minimum days worked** (30; shown on every row, and it leaves people out only when **Leave out employees below the minimum** is switched on, which is off at first), **bonus wage base** (staff: Basic, or gross earned; production: the whole period pay, or the Basic share of the worker's rate split), **include employees who left during the year** (off at first), the **financial year start month** and **rounding** (to the paisa at first; or to the nearest rupee, or up). Saving one category never changes the other, every save asks first with the changes listed, and the Activity Log keeps the old and new values. A unit's login saves values for its own unit only. When this was introduced both categories started from the values in use that day, so **no bonus changed**. Staff Payroll → Bonus and Production Payroll → Pay & Bonus now only point here; the company financial year on Staff Payroll → Payroll Rules is still used by the reports and the MD portal.

*Before 4 Dec 2026:* **The production Bonus has its own settings.** Staff and production employees no longer share one bonus rate: **Settings → Staff Payroll → Bonus** holds the *staff* bonus rate, wage ceiling and eligibility limit, and **Settings → Production Payroll → Pay & Bonus** holds the *production* ones. Each employee is calculated with the settings of their own kind (the bonus preview, the generated register and the reports all agree), and a unit can have its own production values like it can for staff. The financial-year start month is one value for staff and production (**Staff Payroll → Payroll Rules**). Set it from the company (administrator) login: the bonus calculation reads the value of the employee's own unit, while the reports and the MD portal read the company's, so a different value saved from a unit's login would make the same financial year mean different months in different places. When this was introduced the production values were set equal to what production was already paid under, so **no bonus changed** until you edit a production value.

**The production ceilings apply to each payslip, not to a month.** A production payslip holds the pay of one pay period (a week, two weeks or four weeks), so the bonus works like this: for every payslip of the financial year it takes the payslip's pay or the wage ceiling, whichever is lower, adds them up, and takes the bonus rate of that sum; the worker is eligible when the latest payslip of the year is at or below the eligibility limit. A year holds 52 Weekly payslips, 26 BiWeekly payslips or 13 Monthly payslips (a production month is four weeks), so one ceiling means very different things on the three cycles: choose the ceiling and the limit for the cycle the worker is paid on. Example with production rate 12%, wage ceiling 5,000 and eligibility limit 15,000:

- **Weekly (52 payslips).** Paid 2,000 a week: base 52 x 2,000 = 104,000, bonus 12,480. Paid 6,000 a week: each payslip counts only 5,000, base 52 x 5,000 = 260,000, bonus 31,200, and the worker is still eligible because 6,000 is under 15,000. Paid 16,000 in a week: not eligible.
- **BiWeekly (26 payslips).** Paid 4,000 each: base 104,000, bonus 12,480. Paid 7,000 each (about 15,000 a month): base 26 x 5,000 = 130,000, bonus 15,600, eligible. Paid 16,000 each: not eligible.
- **Monthly (13 payslips).** Paid 4,000 each: base 52,000, bonus 6,240. Paid 10,000 each: base 13 x 5,000 = 65,000, bonus 7,800. Paid 16,000 each: not eligible.

The same yearly pay of about 130,000 earns 15,600 on the Weekly and BiWeekly cycles and 7,800 on the Monthly cycle. The Bonus screen says **Applied per payslip** for this reason.

**Where the weeks and windows come from:** **Settings → Production Payroll → Weekly** sets the weekday a week starts on (any of the seven: a Monday week runs Monday to Sunday, a Wednesday week Wednesday to Tuesday, a Sunday week Sunday to Saturday), and the late days and late-deduction slabs every production worker is priced with. **Settings → Production Payroll → BiWeekly / Monthly** each set a **first week**: the week the first window starts with. From it the windows are counted in blocks of 2 weeks (BiWeekly) or 4 weeks (Monthly). The settings page shows the windows around today, and a first week you type is previewed before you save it. A first week must start after the last finalized window, so a finalized window never moves. Until a first week is set, the BiWeekly or Monthly page says so and links to the setting. Only the company (administrator) login can change it.

#### Production Employees (Employees → Production Employees)

Lists **only production employees**. Tabs: **All**, **Unassigned**, **Weekly**, **BiWeekly**, **Monthly** (each with its count). Pick employees (the box in the header selects everyone in the current list) and press **Assign to Weekly / BiWeekly / Monthly**, or use the **Assign** menu on one row. **Remove from cycle** takes someone off their cycle. Moving someone from one cycle to another asks first (and so does putting an unassigned employee who was paid before on a cycle). Payroll already generated keeps the cycle it was generated on; new production employees start **Unassigned**. From 4 Dec 2026 a worker's category decides **which page pays** their weeks: a week not finalized yet takes the new category when it is generated again on the Weekly page, and a finalized week keeps the category it was finalized with. An Unassigned worker is generated on the Weekly page but paid by nobody, and stops the week from being finalized, so give every worker a category. A production employee with no **Salary per shift** is flagged: payroll skips them until it is set.

#### Moving an employee to another cycle: no day is ever paid twice

When an employee moves between Weekly, BiWeekly and Monthly (any of the six ways), the system remembers which days their payroll has already paid and never pays those days again; it also never loses a day.

> From 4 Dec 2026 every week is generated on the Weekly page, so a move only changes which page pays the worker's next weeks (see *Pay Cycles* above). The rules below still protect the days that BiWeekly or Monthly payroll paid before that date: such a week shows as *already paid* for the worker and is not paid again.

- **The warning before the move.** The confirmation lists, for every selected employee who already has payroll, a sentence with the real cycles and dates, for example: *"This employee was previously assigned to Weekly Payroll, and payroll has already been generated for the previous period (2 Nov – 8 Nov 2026). If you change the payroll category to Monthly, the system will calculate salary only for the remaining unpaid days (9 Nov – 29 Nov 2026). Previously generated salary will not be calculated or paid again."* Employees who have never been paid get no warning. If the new cycle has no first period start yet (BiWeekly / Monthly), the warning says so.
- **Part of a period.** On the new cycle, the first payroll pays only the days nobody paid yet. The Employees tab of the cycle page says it plainly on the employee's row, e.g. *"Pays 9–29 Nov only · 2–8 Nov already paid on Weekly"*, and so do the Generate Payroll dialog and the payroll's Details page. Days already paid on a Staff Payroll month count too.
- **Catch-up days.** If the move leaves days that neither cycle pays (for example the Monthly period 2–29 Nov was never generated, the employee moved to Weekly on 18 Nov and Weekly's next period is 16–22 Nov), those days (2–15 Nov) are **added to the first payroll on the new cycle** and shown as *"+ catch-up 2–15 Nov from Monthly"*. Nothing is lost and nothing is paid twice. (Days after a payroll generated before the pay cycles existed are only reported, not added.)
- **A period that is already fully paid** (every day of it is in another payroll) cannot be generated for that employee; the reason names the payroll that paid it.
- **PF / ESI** on a part period (or one with catch-up days) is judged on the month-equivalent of the days actually paid (28 ÷ days paid), so a short period is not treated as a lower wage. An **advance instalment** is still taken once only.
- Old payroll is never changed by a move.

#### Shift Configuration

Multiple **named shifts** can be set up (e.g., Day Shift, Night Shift) with their own in/out times. Each production employee is assigned to a shift, and their attendance is evaluated against that shift's windows.

#### Generating Production Payroll (Weekly page only)

1. Sync attendance.
2. Open **Production Payroll → Weekly** and pick the **week** (the next one due is selected; an older one can be opened by typing a date inside it). A week can be generated once it has ended.
3. **Payroll** tab → **Generate Payroll** works out the week for **every production worker** who has no payroll for it yet, whatever their pay category. The dialog says how many there are of each category (for example *40 Weekly · 12 BiWeekly · 8 Monthly · 2 with no pay category*). **Skipped** shows who would be skipped and why (no salary per shift, or every day of the week is already paid on another payslip), without writing anything.
4. **Employees** tab → generate **one worker** (or a few selected ones) on their own; a payslip can be **generated again** after correcting attendance (this replaces the payslip: bonus / deduction adjustments on it are lost). A payslip marked **Cleared stays Cleared** when it is generated again: only its figures are worked out again. Each row shows the worker's pay category.
5. Check the week, then **Finalize** (Payroll Done). This locks the week for **every** category: nothing in it can be generated, recomputed, adjusted, cleared or held again. **Unlock** (with a reason) opens it again while nothing in it is paid and its BiWeekly / Monthly window is not finalized.
6. **Mark as Paid** on the Weekly page pays the **Weekly** workers of the week and makes one numbered payment batch with its bank file. The BiWeekly and Monthly workers of the week are paid with their window on their own page.

Generating is safe to repeat: workers who already have payroll for the week are left as they are (pending or Cleared) unless you press Generate again for them, and no working day is ever paid twice.

The BiWeekly and Monthly pages have **no Generate button**. If a window is waiting for a week, its page names the week and links to it on the Weekly page.

#### The Weekly page (from 4 Dec 2026)

- **This Period** shows the week's steps (Generated → Finalized → Paid) with one button for the next step, and four tiles: how many **Weekly**, **BiWeekly**, **Monthly** and **no pay category** workers the week has, their net, and which page pays them. Click a tile to list only that category. Every payroll row says which page pays it (for example *BiWeekly worker · Paid on the BiWeekly page*).
- **A red warning lists the workers with no pay category.** While any are in the week, **Finalize** is off and says why. The warning links to Production Employees: give them a category and press Generate Payroll again, or hold them from their row.
- **Mark as Paid, the payment batch, the bank file and the Salary Statement on this page cover the Weekly workers only.** The page says so above the list.
- Sub-pages under Payroll: **This Period**, **Hold**, **New Joiners**, **Skipped**, **Not Included**, **Moved out** and **Rules**, as before.

#### The BiWeekly and Monthly pages (from 4 Dec 2026)

Nothing is generated here. One row of sub-tabs:

- **This Window.** Pick a window (2 weeks for BiWeekly, 4 weeks for Monthly; the window due next opens first, and the arrows move one window back or forward). The page lists the window's **weeks** with where each stands on the Weekly page (*Finalized*, *Generated*, *Not generated yet*), each with a link to that week on the Weekly page. Then come the steps **Weeks finalized → Finalized → Paid** with one button:
  - **Finalize** is on only when every week of the window is finalized on the Weekly page. Otherwise it is off and names the weeks it is waiting for. If the server still refuses (a week was unlocked meanwhile), the dialog lists those weeks with links.
  - **Unlock** (with a reason) opens a finalized window again while nothing in it is paid.
  - **Mark as Paid** asks for the day the wages were paid (not in the future, not before the window ends), marks every worker of the window Paid and makes **one numbered payment batch**. Its bank file pays each worker **one line: the sum of their weeks**. Held workers are not paid.
  - Tiles show the window's **Workers**, **To be paid**, **Paid**, **On hold** and **With a week missing**; click one to filter the list.
  - **The list has one row per worker** with their weeks added up (weeks in the payroll, shifts and days, gross, deductions, net, payment). **Show the weeks** opens each week's own figures with a link to its payroll details, and the window total. Tick workers to **Hold** (until Unhold, with an optional reason) or **Unhold** them; this is possible only while the window is not finalized.
  - **Payment batches** appear once the window is paid, each with its bank file and download history.
  - **Export** gives the window's **Salary Statement** (PDF, or Excel with a *Weekly details* sheet) and the list as Excel / CSV.
- **Hold.** The held workers of the window, with **Unhold**.
- **Moved out.** Workers who moved to another pay category and what this page paid them.
- **History.** The old BiWeekly / Monthly pay periods from before 4 Dec 2026, **read only**, with their payment batches and bank files. An old period that was finalized but not paid can still be marked paid.

The old Employees, Excess, Payslip, New Joiners, Skipped, Not Included and Rules tabs are not on these pages: all of that is done per week on the Weekly page.

#### What the Weekly page's tabs show

The Weekly page is built like the Staff Payroll page, for **one week** at a time (chosen in the Pay period box, or by typing a date inside it). The tab, the week, the view and the filters are kept in the page's address, so a reload and Back from a Details page return to the same screen.
- **Payroll tab:** the same dashboard and the same four views as Staff Payroll: **Records**, **Issues** (every detection of the period with the day it was detected: absent days, late arrivals, missing punches, half shifts, **No attendance** for a worker with no shift at all in the period, late deductions, advance recovery, missing bank / PF / ESI details), **Skipped** (the employees on the cycle who cannot be paid: no salary per shift, or dates that overlap payroll already paid, with the reason) and **Rules** (the cycle's period and late rules from Settings → Production Payroll, and the rules each worker is paid under). Since 6 Nov 2026 the tab works like Staff Payroll's, on all three cycle pages alike: **Records** is a **table** by default (**Cards** is one click away and the choice is kept in the address), listed **one department at a time** with a strip of department tabs above the list (each tab shows how many employees it has; the line under it the department's net payable; the first department by name opens, the filter bar has no department box any more). The filters, the counts at the top, the dashboard, the exports and the bank file still cover every department. **Export** gives the **Production Salary Statement** as **Excel** or **PDF** (the old *Payroll register* Excel / CSV are gone): the printed statement of the cycle and pay period on the page, the same file as **Reports → HR Reports → Production Salary Statement**, in the same printed format as Staff's Salary Payroll Statement (see 4.5): unit by unit (Head Office first, units by name, no unit last; a unit login gets its own unit only), every unit on a new PDF page with *(contd.)* bands, same-name departments under one heading, a Sub total per department with one blank row before the next, each unit's own totals block (Total Employees and every money column) and Final Summary, the grand TOTAL, the company **Final Summary** (Total Employees, Gross Earned, **Detection Amount** = the late deduction, Total Deduction, Net Pay), the signature block (Prepared By, Checked By, HRM, Auditor, MD) and the **PF, ESI & TDS details** last. Its columns are SNO, ID NO, Name, Designation, **Rate / Shift**, **Days Paid** (the days this payslip pays: the whole period; after a move to another cycle only the days no other payroll paid, plus any catch-up days - Remarks then says *PART PERIOD 4 OF 7 DAYS* or *9 DAYS INCL. CATCH-UP*), **Days Worked**, **Absent**, **Shifts**, **Gross Earned** (shifts × rate, plus any bonus), **PF**, **ESI**, **TDS**, **Advance** (advance and term-loan repayments recovered from this period), **Others** (the late deduction), **Total Deduction**, **NET**, Remarks and Unit. As on the staff statement, **ESI** and **NET** are rounded **up** to the next rupee (Total Deduction adds the rounded ESI), only **active** employees are listed, and it follows the Cleared / Pending filter. The figures are the Salary tab's own (one builder). It needs access to the Reports page as well as Production Payroll. **Export bank file** gives the bank sheet (with the **Employee Code** column after Beneficiary Code) for every payslip the filters leave, all departments.
- **Employees tab:** the cycle's roster for the period, each worker marked Not generated / Generated - pending / Paid / Cannot be generated, with their rules and issues, **Generate** for one worker (or **Generate again** for a generated payslip, pending or Cleared) and **Details** for a generated one. A worker who changed cycle shows which days are paid (*"Pays 9–29 Nov only · 2–8 Nov already paid on Weekly"*, *"+ catch-up 2–15 Nov from Monthly"*).
- **Salary tab: the Production Salary Statement** for the period, grouped by department, with the columns SNO, ID NO, Name, Designation, Rate / shift, Days paid, Days worked, Absent, Late, Shifts, E salary, Advance, ESI / EF, PF, TDS, Others, Total Deduction, NET and Remarks (Scroll / Pages views, Excel / PDF / Print, adjust and Pay on each row). *E salary* is shifts earned × rate per shift plus HR bonus.
- **Payslip tab:** the cycle's salary slips only.
- **Details page:** the same page as for staff, with the production figures: shifts earned × rate per shift, the day-by-day shifts, the late deduction and its free days.


---

#### Missed Payroll (Payroll → Missed Payroll, 23 Nov 2026)

`/hr/missed-payroll`, right after Salary Slip in the sidebar. A page of its own for the employees the Staff Payroll or the Production Payroll **missed** for a month: you work their pay out here, check it, and only **Done** adds them to the month's payroll. The Staff and Production Payroll pages work exactly as before; there is no "generate one employee" on them.

- **Staff | Production** tabs and a month picker. Production needs the month to be over (pay is worked out once every shift of the month is complete).
- **Missed**: active employees by why they were missed. *Not generated* (salary set but no payroll for the month), *Salary not fixed* (no monthly salary / salary per shift on the profile: use **Set salary**, then generate), *On hold* (held on the Staff Payroll), *New joiners* (parked in Skipped → New joiners, or never worked out). Production lists only the days of the month **no payroll pays yet** ("1 Oct – 7 Oct · 7 days · worked 7"); if those days are simply in a cycle period that is not generated yet, generate that period on the Production Payroll instead.
- **Inactive**: inactive employees who worked in the month or have a payroll of it. They are never mixed into the Missed list.
- **Not cleared**: employees already IN the month's payroll but not marked Cleared. Listed only so you can check them (link to Payroll Details); they cannot be generated here, which would pay them twice.
- **Processed**: everyone with figures on this page, by status.

**The steps (tick one or many; the bar shows only what fits each person):**
1. **Generate**: works the pay out exactly as the Staff / Production Payroll would now (attendance, OT, Excess, PF / ESI / TDS, late deductions, advance instalments) and keeps it on this page. Nothing is written to the payroll. **Figures** shows the breakdown; generate again any time while it is only Generated. **Remove** drops it.
2. **Clear**: you checked the figures; they are frozen (**Undo clear** to change them).
3. **Done** (a login for all units): the figures become the employee's payroll and salary slip for the month, marked Cleared, in the month's Staff Payroll list, totals and Salary Statement with the remark **MISSED PAYROLL** (also after Payroll Done). A held salary or a parked new joiner is released into the month with the new figures; no second row is made. The month's advance instalment is taken now, once.
4. **Paid** (a login for all units): the day it was paid (today or earlier). Staff get the usual "salary paid" phone notification once; production gets none.

A payroll added here is managed **only here**: the Staff / Production Payroll never works it out again, Payroll Details cannot change it, and the month's bank file and Mark as Paid leave it out, so it is never paid twice. Pay it with this page's **Bank file** (only Done, not yet paid, with bank details; the page shows who is in and who is left out first). **Files**: Payroll report (Excel), Salary statement (PDF / Excel) and Bank file, for the ticked employees or the whole list.

**Attendance** on a row opens the employee's month calendar on the page itself; pick a day to see the punches and propose a change. As everywhere, the Department Head and then HR approve it; then press **Generate again** (while the figures are only Generated).

### 4.7 Settlement (Advances & Loans)

**What it's for:** Managing cash advances and term loans given to employees, with automatic monthly repayment through payroll deduction.

#### Two Types of Advances

| Type | Description |
|------|-------------|
| **General Advance** | A one-time salary advance. The full amount is deducted in the next payroll run (or as configured). No structured EMI schedule. |
| **Term Loan** | A structured loan with a fixed repayment period (e.g., ₹12,000 over 6 months = ₹2,000/month). An automatic EMI deduction schedule is generated on approval. |

#### Advance Lifecycle

1. **HR creates the advance record** — enter the employee code, amount, type, purpose, and (for term loans) the repayment schedule.
2. The advance appears in **Pending Approval**.
3. HR Admin **approves or rejects** the advance.
4. On approval, a **repayment schedule is generated** showing which month each installment will be deducted.
5. Each payroll run automatically includes the scheduled deduction for that month.
6. Once fully repaid, the advance is moved to **Completed**.

#### Summary Cards

At the top of the page (changes based on which tab is active):
- **Pending:** Number of requests awaiting approval and total amount
- **General (Active):** Total outstanding general advances
- **Term Loan (Active):** Total outstanding loans and combined monthly EMI
- **Completed:** Total amounts fully repaid
- **Rejected:** Advances that were denied

#### Repayment Detail

Click any advance to open its detail drawer, which shows:
- Employee info (name, department, contact)
- Loan details: total amount, amount repaid so far, outstanding balance, and a progress bar
- Month-by-month repayment schedule with status (pending/deducted)

#### What NOT to do in Settlement
- ❌ Do not approve a term loan without verifying the EMI fits within the employee's salary.
- ❌ Do not delete an advance that is in progress — mark it rejected or close it after full repayment.

---

### 4.8 Recruitment Dashboard

**What it's for:** A snapshot of staffing levels, vacancies, and recent HR activity. Primarily used by management and HR to monitor hiring needs.

#### KPI Cards (Click for Details)

| Card | Shows | Urgent if... |
|------|-------|-------------|
| **Total Staff** | Number of active staff employees | — |
| **Departments** | Number of departments | — |
| **Recent Leaves** | Employees on leave in the last 30 days | — |
| **New Joinees** | Employees who joined in the last 30 days | — |
| **Open Roles** | Job positions currently being recruited | — |
| **Pending Resignations** | Resignation requests not yet reviewed | > 0 (flashes red) |
| **Positions Needed** | Total vacant positions across all departments | > 0 (flashes red) |

#### Department Headcount Table

Shows for each department:
- **Current Count:** How many employees are active right now
- **Required Count:** How many are needed (set in department settings)
- **Vacancy:** The shortfall (Required − Current)
- **Status:** "Fully Staffed" ✅ or "Needs Hiring" 🔴

> If the Required count shows 0, it means no headcount target has been set for that department yet. Set it in **Settings → Company** or the department configuration.

#### Recent Joinees Section
Cards showing each employee who joined in the last 30 days — their name, department, and join date.

#### What to do when you see "Pending Resignations"
Click the Pending Resignations card — it will tell you to go to the **Resignations** section (accessible from the employee's profile) to review and approve or reject them.

---

### 4.9 User Management (Department Approvers)

**What it's for:** Two things, on two tabs:

- **HOD Assignment** — designating certain employees as **Department Approvers** who can action leave, permission, and other requests through the mobile app, without giving them full HR portal access. This is how the system enables a **Department Head workflow** without creating separate HR accounts for every manager.
- **Approval Workflow Control** — deciding **how every kind of request is approved**: who is responsible for each step (HR, the Department Head, or either), in what order, and whether the approval is switched on. See [Approval Workflow Control](#approval-workflow-control) below.

#### HOD Assignment — The Three-Step Setup

**Step 1: Create User**
- Click **Create User**. The **Add Department User** window has three parts: who, what they can approve, and an optional note.
- Search for and select the employee who should become an approver (anyone who already is an approver is not offered). Their name, designation and department are shown once chosen.
- Choose what they can approve. Each kind of request is a card you switch on or off (all eight are on by default), with **Enable all** / **Disable all** shortcuts and a count of how many are on:
  - Leave · Permissions & Outpass · Casual leave · Attendance edits · Missing punch · On-Duty (geo punch) · Resignations · Compensation
  - **Compensation** (called *Can approve compensation* in Approval Workflow Control) lets the Department Head decide the compensation claims of every kind that the employee or HR raises: see *Compensation claims: the Department Head's side* below. An employee whose head has it off cannot claim compensation.
  - Under each card you see **how that request is routed** (for example *Employee → HOD or HR*). If the Department Head has **no step** in that request's pipeline, or the approval is switched **off**, the card says so, because the switch would then change nothing. The routing itself is set in Approval Workflow Control.
- Press **Add User**, or **Add & choose departments** to go straight to the next step.

**Step 2: Assign Departments / Employees**
- Open the approver's page (click their card).
- The top of the page shows who they are, an **Active** switch (pause or resume their approvals) and four counts: departments, employees reporting to them, employees removed from their departments, and employees who report to another HOD.
- **Approval permissions** are the same cards as above. Each switch **saves as soon as you press it**.
- Under **Departments & employees**, choose a department and press **Add Department**. **Everyone in that department is listed automatically**, including people who join it later, so there is nothing to type or pick. Each department shows a summary such as *9 reporting · 2 removed* and can be searched and filtered (**Everyone / Reporting / Removed / Another HOD**).
- **To take someone out of a department, press Remove on their row** (or tick several people and press **Remove selected**). They stay in the department; they simply stop reporting to this approver, so their requests go to the next approver who holds the department, or to HR. A message offers **Undo**, and a removed person has a **Restore** button, so nothing is permanent. Anyone you have not removed keeps reporting to the approver.
- Removing a whole department (the **×** on its header) asks first: everyone in it stops reporting to the approver, and the people you had removed from it earlier are cleared too.
- An employee reports to **one** approver. If someone in the department already reports to another approver, they are shown as **Another HOD** (with that approver's name) and an **Assign here** button moves them across. When you add a department whose people already have an approver, you are asked what to do with them first.
- Under **Individual employees**, assign specific employees from other departments (cross-department assignments). An individual assignment wins over department coverage, and assigning someone individually also cancels an earlier "removed".

**Step 3: They Act via Mobile App**
- The assigned approver logs into the mobile app.
- They see an **Approvals** tab where all pending requests from their assigned teams appear.
- They can approve or reject with a single tap.

#### Managing Approvers

| Action | How |
|--------|-----|
| Temporarily disable | Switch **Active** off on the approver card (or on their page) |
| Restore | Switch **Active** on |
| Remove permanently | Click the 🗑️ trash icon and confirm; their departments and employees go back to HR |
| Change permissions | Open the approver's page and switch the permission cards |
| Take an employee out of a department | Open the approver's page, find them under the department and press **Remove** (Undo / Restore puts them back) |

#### What NOT to do in HOD Assignment
- ❌ Do not give someone Department Approver access if they haven't been briefed on the approval workflow — unapproved or incorrectly approved requests affect payroll.
- ❌ Do not forget to assign departments after creating the user — without a department or individual employee assignment, they won't see any requests.

#### Approval Workflow Control

**What it's for:** One place that says how each kind of request is approved. Whatever you set here is followed by the HR portal, the Employee Web App, the mobile app and the backend alike, so a request can never be approved one way on one screen and another way on another. **Nothing is assigned on this tab**: which Department Head an employee reports to is still set in HOD Assignment.

Open **User Management → Approval Workflow Control**. Every approval in the system is listed as a card, grouped as *Leave & attendance*, *Requests* and *Recruitment & payroll*:

| Approval | Built-in pipeline | Can it be changed? |
|----------|-------------------|--------------------|
| Leave, Permission, Casual Leave, Gate Outpass | Employee → HOD or HR (whoever acts first) | Yes |
| Missing Punch | Employee → HOD → HR | Yes |
| On-Duty (Geo Attendance) | Employee → HOD (optional) → HR | Yes |
| Resignation | Employee → HOD → HR (HR can always reject) | Yes |
| On-Duty punch verification | Employee → HR | No — only HR sees the punch photos; it follows On-Duty |
| Attendance correction | HR → HOD | No — HR asks for the change, the Department Head must approve it |
| Compensation claims (Sunday / holiday work, OT allowance and credit, birthday credit, using the balance) | Employee or HR → HOD | No — the employee or HR raises the claim, the Department Head must approve it; it can only be switched on or off |
| Other requests (tickets) | Employee → HR | No — there is no Department Head screen for them |
| Advance | HR → HR | No — advances are entered and approved by HR only |

Each card shows what the request is for, the **current approval pipeline**, an **ON/OFF switch** and warnings or hints (for example that a Department Head can only decide a request when the matching switch on their profile in HOD Assignment is on).

**To change a pipeline:** click **Edit pipeline** on the card, then

- pick the responsible role for each step: **HOD**, **HR**, or **HOD or HR** (whoever acts first — only when it is the only step);
- use the **↑ ↓** buttons to change the order (Employee → HOD → HR becomes Employee → HR → HOD), **Add step** to add the other role after the current one, or the bin icon to remove a step (a pipeline has one or two steps, and a role can appear only once);
- switch a step **Mandatory** or optional. A *mandatory* step cannot be skipped. An *optional* step is skipped when the next step's role decides first (for On-Duty, HR can approve straight away when the Department Head has not acted). The last step is always mandatory;
- press **Save pipeline**. **Back to the built-in pipeline** undoes every change to that approval.

**ON / OFF:** switching an approval **OFF** stops **new** requests of that kind (the employee, or HR, sees "…requests are switched off right now. Please contact HR."). Requests that are already waiting can still be approved or rejected. Switching it ON accepts new requests again. You are asked to confirm before anything is switched off.

**Requests that are already waiting:** if you save a change while requests are waiting, you are told how many. Nothing is approved or rejected by the change: each waiting request simply follows the new pipeline from where it is (a step already approved stays approved; a request the Department Head already approved does not go back to them).

**Where you will see the pipeline:**
- Each HR screen for a request kind (Leave & Holiday, Requests, Casual Leave, Missing Punch, Resignations, On-Duty approvals, Outpass) shows **Approval pipeline: Employee → HOD → HR** with a **Change** link back to this tab.
- A request that is waiting for someone else says so (*Waiting for HOD*), with a step trail in its details, and HR only gets **Approve / Reject** when it is HR's turn (HR can always reject a resignation). The sidebar badges count only what HR can decide.
- Employees see who their request is waiting for in the Employee Web App and the mobile app; a Department Head only sees requests they can decide now.

**Who can use it:** the role permission **User Management → Approval Workflow Control** (set under Account Management). A role can be given HOD Assignment without it, or the other way round; *View only* shows the pipelines but cannot change them.

#### What NOT to do in Approval Workflow Control
- ❌ Do not make a Department Head step **mandatory** if some employees have no Department Head (or are Department Heads themselves): their requests would wait until that changes. Make the step optional, or leave HR able to decide.
- ❌ Do not remove HR from a pipeline unless you mean it: HR then sees those requests but can no longer approve or reject them.
- ❌ Do not switch an approval OFF just to hide it: employees get an error when they try to submit.

#### Compensation claims: the Department Head's side
Every compensation claim (see *The compensation claim workflow* under 4.5) is decided by the employee's Department Head alone, whoever raised it: the employee in the mobile app or the Employee Web App, or HR on the Compensation page. Staff only: production employees have no such claims.
- **Where the Department Head sees it:** in **Approvals**, on the **Compensation** tab of the mobile app and the Employee Web App. Every kind is listed with its own label and details: **Sunday / holiday work** (the work date, Sunday or holiday, the shifts), **OT late-in allowance** (the OT date, the shift end, the last punch and the extra time, the allowance minutes), **OT shift credit** (the OT times and the shifts), **Birthday credit** (the birthday, 1 shift) and **Use balance** (the day off and the shifts). Each card says who raised it ("Raised by employee" or the HR user's name) and shows the reason. The tab appears only for a head whose **Compensation** switch is on (HOD Assignment), and every waiting claim counts in their pending total.
- **Deciding:** before approving, the sheet says what the approval will do. **Approve** does it once: the shifts are added to the employee's balance (Sunday / holiday work, OT shift credit, birthday credit), the allowance applies on the next working day (OT allowance), or the shifts are taken off the balance and the day off is paid (Use balance); the message after approving says exactly what happened ("0.75 shift added to Ravi's balance", "Late-in allowance of 30 min applies on 21 Nov"). **Reject** gives nothing and is final. A claim is decided only once, and a head cannot decide a claim about themself. The employee is told either way (phone notification, and WhatsApp where those alerts are on).
- **An approval can be refused** when it would change attendance that can no longer change (a finalized payroll month, a day HR set by hand), when the day off is not a working day or is already paid in full, when the balance no longer covers a use request, or when HR already paid that overtime. The head sees the reason and can reject instead.
- **HR cannot approve or reject it.** HR sees every kind on the **Requests** page under its own tab, **Compensation claims** (waiting for HOD, approved, rejected, with "Raised by" employee or HR); **Open** goes straight to that claim on the Compensation Claims list.
- **Switching it off:** the approval, **Compensation claims**, has an ON / OFF switch in Approval Workflow Control (its pipeline is fixed: Employee or HR → HOD). OFF stops new claims from the apps and from HR; claims already waiting can still be decided.
- If the employee has no Department Head, or is one themself, or the head's Compensation switch is off, claims from the apps and HR's *Claim for employee* / *Use balance* are refused with a sentence saying what to fix; a Sunday / holiday claim from **Raise a claim** is still raised, with a warning that nobody can decide it until a head is assigned.

---

### 4.10 Settings

**What it's for:** System-wide configuration. Changes here affect how attendance is calculated, how payroll is run, how documents look, and how the system is backed up.

> **Who should use this:** Only Admin and Super Admin should make changes in Settings. Most tabs are restricted by permission.

The Settings page is divided into the following tabs:

---

#### Company Profile
Configure the organization's identity, which appears on all generated documents:
- Company Name, Tagline, Address, Phone, Email, Website
- GSTIN, PAN, Registration Number
- Company Logo (uploaded here; used on salary slips, ID cards, letters)

---

#### HR Contact

**What it's for:** Tells employees who to contact when they need help. The details you enter here are shown in the **Employee Mobile App** and the **Employee Web App** (and on the portal's own server-down screens), so there is one place to keep them right. Company details and documents stay in the **Company** tab.

Two contacts are kept, because they answer different problems:

| Contact | Shown to employees when… |
|---|---|
| **HR Department** | They can't sign in (wrong password, code not arriving), they are not registered or their account is inactive, or there is any problem with the mobile app or web app itself. |
| **Software / IT Support** | The server is not working or can't be reached, the database is offline, or the app can't connect. Leave it blank and the HR contact is shown instead. |

For each you can enter a **name** (shown to employees), **phone number**, **WhatsApp number** (opens a WhatsApp chat; without a country code +91 is assumed), **email** and **available hours**. An optional **note** appears under the contacts, for example "HR office is on the first floor". Enter one number per box: `0421 430 0800`, `+91 98765 43210`. Boxes you leave empty are simply not shown (no button, no blank line). If nothing is filled in at all, employees see "Please contact your HR department."

A live **What employees will see** preview shows your entries before you save. The details take effect the next time an employee opens the app; the apps also remember the last details they received, so the contact is still there when the server is down.

> The contacts are company-wide. A login assigned to one branch can see them but not change them; ask an administrator. Access is controlled by the **HR Contact** entry under Settings in Account Management (a role with edit access to the whole Settings module has it too).

---

#### Auto-Reject Requests (24 Nov 2026)

**What it's for:** Requests nobody decided within a number of days (45 by default) of being **submitted** are rejected automatically every night at 01:30. It covers leave, permission, Casual Leave, missing punch, On-Duty requests and their punches, attendance corrections, compensation claims, outpasses, other requests and advances. **Resignations are never rejected automatically.**

- Each request is rejected the way its own page rejects it, with the remark *"Automatically rejected: no decision within 45 days of being submitted (submitted 3 Oct 2026)."* The employee gets the usual in-app notice and phone notification; **no WhatsApp message is sent** for an automatic rejection. A rejected On-Duty request also voids its waiting punches; a rejected Casual Leave marks that day as leave, except in a month whose payroll is already finalized (the day is left as it is).
- The tab shows the switch (on from the start), the number of days (7 to 365), **Due at the next run** (every request the next run would reject, with how long it has waited; typing another number of days shows the list for it before saving), **Run now** (asks first and says how many will be rejected; it uses the saved number of days) and **Rejected automatically**, the history of everything it rejected and by which run.
- The switch and the days are one company-wide rule: only a login for all units with the Settings edit right can change them. A unit login with the edit right can press Run now for its own unit's requests.

---

#### Themes (the look of the portal)

**What it's for:** Chooses how every page of the portal looks. **Default Theme** is the glass-and-soft-shadow look the portal has always had. **Clean Professional** is a plain, structured look: light grey pages, white cards with a thin border, one deep blue for buttons, links and tabs, a white menu, flat tables and clear forms, with no glass, shadows or gradients. It is also the theme to use on an older or washed-out monitor: its lines, icons and text are drawn stronger than the default look, so nothing disappears on a weak display. The other themes (Dark, Premium, Black & White ...) only change colours.

**Two ways to use a theme**

| You want | Do this | Who sees it |
|---|---|---|
| The theme for **everyone** | Open **Settings -> Themes**, switch the theme on (the **Everyone** switch on its card). It is saved at once. Use **Preview** first to look at it on your own screen without saving. | Every user of the portal, after their next page load. |
| A theme on **one device only** (for example, Clean Professional on a computer where the default look draws badly) | Press **Use only on this device** on the theme's card. | Only that computer's browser, including its sign-in page. Nothing is saved on the server and nobody else's screen changes. Another browser or computer, or a cleared browser, follows everyone again. |

**Reading the cards.** A card marked **Active for everyone** is the theme saved for all users. A card marked **Active on this device** is the one this browser uses on its own (it wins over the theme for everyone on this computer). **Showing** means it is on your screen right now (a preview counts). The summary under the cards ("Who sees what") names the theme for everyone, the one for this device and the one on your screen.

**Going back.** To drop a device's own choice press **Follow everyone's theme again** (or press the card's **On this device** button once more). To go back to the old look for everybody, switch **Default Theme** on. Nothing is lost by switching: the default look returns exactly as it was.

**Customize** (the six colours: primary, background, card, text, sidebar, accent) works on Clean Professional too, and applies to everyone; on this theme the page itself keeps its own light grey (it is set a step darker than the cards on purpose, so the cards stand out on any monitor), and the "Background" colour recolours only what is drawn in the background colour. The Managing Director's portal keeps its own look in every theme. The mobile apps, PDFs, ID cards and e-mails are not themed.

> A login assigned to one branch or a view-only role cannot change the theme for everyone, but can still preview a theme and use one on its own device.

---

#### Attendance Settings

**Sub-tab: Staff**
| Setting | What it does |
|---------|-------------|
| Attendance Mode | **Strict** (shift-window based) or **Simple** (cutoff-time based) |
| Punctuality Window | How many minutes before/after shift start counts as "on time" (Strict mode) |
| Half-Shift Reference Time | The time used to determine if an employee qualifies for half-day |
| Grace Minutes | Buffer after shift start before a punch counts as "late" |
| Lunch Duration | How long the lunch break is (affects half-day calculation) |

**Next-morning cut-off (staff overtime)** — Staff → section *Next-morning cut-off (staff overtime)*, added 19 Nov 2026. Staff who work through the night punch out the next morning. Like the production 06:00 rule, a staff punch on the next morning **before the cut-off** (default **06:00**) belongs to the day before, as the end of its overtime, **when the day before was left open** (an odd number of punches, for example in 08:30, out 13:00, in 14:00 and no exit). From the cut-off on, a punch is that morning's arrival. Each employee's own punches decide.

| Setting | Default | What it does |
|---|---|---|
| **Next-morning cut-off** (switch + time) | On, 06:00 | A punch before this time ends an open day before; the overtime is measured from that day's shift end to the punch (shown on OT Detection as *02:10 next day*). The time can be 00:01 to 12:00 |
| **Applies from** | The day the update was installed (19 Nov 2026) | The first day the rule is used. Days before it keep the *Forgotten Last-Out Grace* window, even when worked out again. The date **can only be moved later**, never earlier or cleared. Switching the rule off and on again restarts it from today, so the days while it was off are not changed |

- **A complete day keeps the punch as the new day's first.** If the day before had an exit punch (an even number), a 02:10 punch is the next day's arrival.
- **Early-arrival guard.** A punch inside the employee's own early-arrival window (their next shift's start minus *Next-Day Early-Arrival Protection*, 2 hours by default) is always the new day's arrival, so the cut-off moves earlier for an early shift: a 06:00 shift with 2 hours' protection gets 04:00 (a 05:15 punch is that morning's arrival), an 08:30 shift keeps 06:00. On a Sunday, holiday or off Saturday (no arrival expected) the plain cut-off applies.
- **What it changes:** Staff Attendance (the day before gets its last punch, so its Early Out and Full Day / Half Day can change), Compensation → OT Detection (the overtime of that day) and Staff Payroll (paid as the days are then judged, the next time it is generated). With the switch off, the *Forgotten Last-Out Grace* window decides, as before.
- **Company-wide:** a login limited to one branch can read it but only an administrator can change it. Every change is logged. A worked example on the page shows where 02:10 and 06:20 punches go with the time you enter.

**Sub-tab: Production**
Separate window times for each shift segment (First Half, Second Half, Extra time). Changes here determine how production attendance is counted in payroll.

> **Production attendance has its own tab now.** From the start date of the production shift rules a production day is worked out by **Settings → Production Shifts** (groups, ladders, breaks and grace), not by the segment windows above, which stay read-only for earlier days.

---

#### Late Detection Policy

Configures the automatic late penalty rules:
- **Free Allowance:** Number of late arrivals allowed per month before any deduction.
- **Late Slabs:** After the free allowance is used, each additional late arrival triggers a salary deduction. Example: "After 3 lates total, each additional late = 0.5 shift deduction."
- **Without-Permission (WP) Slabs:** Separate table for unplanned absences (no prior leave approval). Same structure as late slabs.

##### Permission Deduction Slabs (Settings → Late Detection → Staff)

**What it's for:** deciding what an *excess permission* costs. Each employee may have a number of approved permissions every month that protect the day (the **Permission monthly cap**, 3 by default). An approved permission **beyond** the cap protects nothing: it is an *excess permission*. Until now every excess permission was simply one more mark in the late pool, priced by the same free marks and late slabs as a late arrival. With **Permission Deduction Slabs** you can price them on their own, with a free allowance and a slab table of their own, written the same way as the late slabs. It is for **staff only** (production permissions are never charged) and applies to **everybody in the company**: it is not set per branch, and only an administrator can change it.

**It is OFF unless you turn it on, and OFF = nothing changes.** While the switch is off, every number on every payslip, report and employee screen is exactly what it was before this existed, whatever is typed in the free allowance and the table. The switch cannot be turned on while the table is empty (you are asked to add at least one slab first).

**The settings**
- **Switch:** turns the whole feature on or off.
- **Free excess permissions a month:** how many excess permissions cost nothing (0 to 999).
- **Slabs:** rows of *"from this many billable permissions"* and *"shifts to deduct"* (the first number is a whole number from 1 to 999, the shifts from 0 to 31 with up to two decimals, at most 50 rows). The **highest row the count reaches applies**, and the **last row keeps applying beyond itself**. Rows are kept in ascending order and a repeated number keeps only the last row you typed.

**What changes when it is ON**
1. The excess permissions **leave the late pool**: the late pool then counts only late arrivals and early departures, and the late free marks and late slabs no longer see permissions.
2. Excess permissions are counted by themselves: *billable permissions = excess permissions - free excess permissions* (never below 0). The deduction is the shifts of the highest slab row reached, times the employee's daily rate.
3. The payslip shows it as **its own line, "Permission deduction"**, next to the late deduction, and it is included in the total deductions and in the net salary.
4. **One incident is never charged twice.** If the day an excess permission was approved for was also a late arrival (or early departure) on the same side, that day stays **one late mark in the late pool** and the permission is *not* charged again.

**Worked example.** Cap 3, free excess permissions 2, slabs *from 1 = 0.25 shift, from 3 = 0.5 shift, from 6 = 1 shift*, daily rate 1,000. An employee with 8 approved permissions in the month has 5 excess permissions, 3 billable (5 - 2): the highest row reached is *from 3*, so 0.5 shift = **500** is deducted. With 4 approved permissions there is 1 excess permission, inside the 2 free ones: nothing is deducted. With 3 approved or fewer: nothing. (With the switch **off**, the same 5 excess permissions would simply be 5 more marks in the late pool, priced by the late slabs.)

**Where you see it:** the payslip and the payroll **Details** page (the *Permission deduction* line and its rule), the **Rules** tab and the Details page's rules (with *changed since this payroll was generated* when you edit them later), the **Late Detection** and **Permission** reports, and the employee's own My Shift screen. A payslip that was already generated is never changed by this setting: generate it again to apply a change.

---

#### Compensation

**What it's for:** the rules and the on/off switch of every compensation feature, **for staff employees only** (production employees are never affected). It works like the Late-In and Early-Out controls: each feature has its own switch, and every time, minute and shift amount can be edited. What the features do on the Compensation page is described under *The Compensation page* in 4.5.

The tab is **one form with one Save button** (**Save Compensation Settings**; it says who saved last and when). Every setting explains itself (what it does, what it changes and where, its default), and Type 1 and Type 2 each have a **Worked example** you can try with your own numbers without saving anything.

**The master switch.** The strip at the top shows whether the **OT and Compensation features** master switch is ON or OFF. It can be changed only in **Settings → Payroll → OT / Compensation** (turning it off asks first). A feature acts only while **its own switch and the master switch are both on**. While the master switch is off this tab can still be edited and saved, but nothing is detected, allowed, announced or paid, and attendance pages re-judge the affected days straight away, past ones included. Nothing is deleted, and payslips already generated are not rewritten.

| Setting | Default | What it does |
|---|---|---|
| **How compensation is claimed** (section at the top) | — | Explains the five steps every claim follows (detected, claimed, approved by the HOD, balance, used on another day) and links to the pages that show them |
| **Claims apply from** | The day the update was installed (19 Nov 2026) | Read-only. From this date Type 1 allowances, Type 2 credits and birthday credits are claimed and approved by the Department Head; earlier days keep the old automatic / HR-assigned rules, so nothing already judged changes |
| **Type 1: next-day late-in allowance** | Off | Extra work after the shift end earns extra minutes for the next working morning. Never paid. From the claims date it applies only after a claim the Department Head approves |
| **Type 1 applies from** | Today, whenever Type 1 is switched on | The first day the allowance is used |
| **Allowance table** | 1 h → 30 min · 1 h 30 → 30 min · 2 h → 60 min · 2 h 30 → 60 min | How much extra work earns how many minutes |
| **Type 2: shift-based compensation** | Off | Staff who work a lot past the shift end are listed on OT Detection with their credit, to be claimed (or paid by HR) |
| **Count the credit in quarters of the shift** | On | From the claims date: the credit is the overtime ÷ the employee's own working shift (end − start − lunch), in quarters, rounded down, at most 1 a day. Off: the clock-time table below decides, as before |
| **Type 2 starts after** | 150 minutes (2 h 30 min) | With the quarters rule off (or before the claims date): a day needs *more* than this past the shift end; exactly this much is still Type 1 |
| **Give as Relaxation** | On | HR may give a Type 2 day as an alternative day off (overtime before the claims date; from it the credit is the employee's claim) |
| **Give as Payment** | Off | HR may give a Type 2 day as pay: shifts × one day's pay. This changes pay. A claimed record is never paid as well |
| **Type 2 table** | before 9:00 PM 0.25 · before 12:00 AM (midnight) 0.50 · before 2:00 AM next day 0.75 · no limit 1.00 | The shifts for the day's last punch-out (used while the quarters rule is off, and before the claims date) |
| **A. Company-announced late-in / early-out** | Off | HR may announce late-in / early-out days (Compensation Leave A) |
| **B. Work on Sundays and company holidays** | Off | Employees and HR may claim Sunday / holiday work (Compensation Leave B). Who approves is set in Approval Workflow Control, not here |
| **C. Birthday** | Off | From the claims date: absent or on approved leave on the birthday = paid birthday leave; present = one 1-shift credit to claim (Compensation Leave C). Before it: a paid day whatever the attendance |
| **Birthday applies from** | Today, whenever it is switched on | The first birthday that is given |

- **The two tables are editable.** Each row has an **In use** switch (a row that is off stays in the table but is not used), a name, its amounts and a bin to remove it; **Add a rule** adds a row. In the Type 1 table you give the extra work (hours and minutes) and the allowance (0 to 240 minutes); rows are kept in order of extra work, and no two rows that are on may ask for the same amount. In the Type 2 table you write the last punch-out as a clock time (*9:00 PM*; after midnight *2:00 AM next day*) under **Last punch-out before**, so a punch-out exactly at a row's time belongs to the next row; the shifts are 0.25, 0.50, 0.75 or 1.00; and the last row that is on must have **No upper limit**, so every later punch-out still earns a shift. The page points out what is wrong before you save.
- **Relaxation or Payment.** While Type 2 is on, at least one of them must be on. Both can be on (HR chooses each time). Payment changes pay: a payslip already generated keeps its amount until that month's payroll is generated again. Type 1 is never paid, and a Relaxation adds no OT pay: it only makes the chosen day a paid one.
- **Dates: never retroactive.** Type 1 and birthday leave have an *applies from* date. Whenever you switch one of them on, it starts **today** (the **Use today** button, or pick a later date). Days before the date are never changed, even when their month is opened or generated again. A date in the past is allowed, but the page warns you: the days from then until today are judged with it when they are opened or generated again, and a month whose payroll is generated again will change. Payslips already generated are never rewritten by a save. Type 2 and B have no date of their own (a claim, or HR, decides each day), and an announcement (A) acts only on its own date. On top of these, the **claims date** (read-only) decides which days follow the claim workflow.
- **Warnings.** An allowance row that asks for more extra work than where Type 2 starts can never apply; the page and the server say so, and the save still goes through. A Type 2 row that waits for a punch the system does not attach to the working day (it counts punches on the shift's own date, and after midnight only up to *Forgotten Last-Out Grace* and *Next-Day Early-Arrival Protection* in Settings → Attendance) is flagged too. This advice is read from the active staff shift templates, not each employee's own times, so no warning is not a guarantee that every row can be earned; it is given only while the table (not the quarters rule) decides today's overtime and the next-morning cut-off is not in use. Switching the quarters rule on or off is also confirmed after saving: overtime detected from then on (and records still waiting for a claim, at the next detection pass) follows the new choice; overtime that already has a claim or a decision keeps what it has.
- **Who can change it.** The tab follows **Settings → Compensation** in Account Management. The rules apply to the whole company, so a login limited to one branch can read them but not save changes.

---

#### Production Shifts

**What it's for:** how a **production** worker's punches become **shifts earned** for the day. Production pay is *shifts earned x salary per shift*, so everything on this tab changes pay. **Staff are never affected.** The factory's own timings are already filled in (Day from 8:30 AM, Night from 9:00 PM, Sunday, the tea, lunch and dinner breaks and a 5-minute grace) and every part can be edited.

The tab is **one form with one Save button** (**Save Production Shift Rules**). It asks you to confirm first and lists what will change. Every block explains itself, and the search box at the top of Settings finds each setting.

**How a day is worked out (in plain words)**
1. The system looks at the **first punch** of the day and picks a **group**: Day, Night or Sunday.
2. Each group has a short list of rows: *"a worker who leaves at this time earned this many shifts."*
3. A worker who leaves **between two rows** earns a share of the difference between them, worked out by the minute. Each stretch between two rows has its own rate.
4. **Breaks are never paid** and **nobody needs to punch for a break**. The minutes inside a break earn nothing and cost nothing.
5. A worker who leaves **after the last row** earns the last row's shifts and no more.
6. A worker who punches in and out several times is paid for each in-out pair, never for the gaps between pairs (outside a break).
7. If the number of punches is odd, the **last punch is ignored**. One punch alone earns 0 shifts (the day shows as Half Shift, present but unpaid). Two taps less than 5 minutes apart count as one.
8. A day that earns less than the **full-day value** (1.00 shift) is a **Half Shift** day on the attendance pages; at or above it the worker is **Present**.

**Grace (default 5 minutes).**
- A first punch up to 5 minutes after the start (8:35 AM for the Day shift) is **on time** and loses nothing. At 8:36 AM the worker is **Late** and loses the shifts of the minutes missed, at the rate of that stretch.
- A punch **less than** 5 minutes before a row's time counts as that time: leaving at 5:42 PM earns what 5:45 PM earns (1.00). Leaving at 5:40 PM, a full 5 minutes early, is worked out by the minute instead.
- A worker who leaves earlier than the group's **standard departure** minus the grace (before 7:55 PM for the Day shift) is flagged **Early**.

**The default tables**

*Day shift:* Monday to Saturday, a day whose first punch is between 4:00 AM and 4:59 PM. Starts 8:30 AM. Standard departure 8:00 PM.

| A worker who leaves at | Earns |
|---|---|
| 10:30 AM (morning tea) | 0.25 |
| 12:45 PM (lunch) | 0.50 |
| 3:30 PM (afternoon tea) | 0.75 |
| 5:45 PM (one full shift) | 1.00 |
| 8:00 PM (1 shift + 0.5 OT) | 1.50 |
| 10:30 PM (1 shift + 1 OT) | 2.00 |
| 12:30 AM, next day (1 shift + 1.5 OT) | 2.50 |
| 5:30 AM, next day (1 shift + 2 OT) | 3.00 |

*Night shift:* every day, a day whose first punch is between 5:00 PM and 11:59 PM. Starts 9:00 PM. Standard departure 5:30 AM the next morning.

| A worker who leaves at | Earns |
|---|---|
| 12:00 AM (midnight), next day | 0.50 |
| 5:30 AM, next day | 1.50 |

*Sunday shift:* Sundays only, first punch between 4:00 AM and 4:59 PM. Starts 8:30 AM. Standard departure 5:00 PM.

| A worker who leaves at | Earns |
|---|---|
| 5:00 PM | 1.00 |

*Unpaid breaks* (the same for every group, every day):

| Break | From | To |
|---|---|---|
| Morning tea | 10:30 AM | 10:45 AM |
| Lunch | 12:45 PM | 1:30 PM |
| Afternoon tea | 3:30 PM | 3:45 PM |
| Evening tea | 5:45 PM | 6:00 PM |
| Night dinner | 8:00 PM | 9:00 PM |

**Examples (Day shift):** punches 8:30 AM, 12:45 PM, 1:30 PM, 8:00 PM earn **1.50**. The same day with the last punch at 10:30 PM earns **2.00**. Leaving at 7:00 PM earns **1.25**, halfway between the 5:45 PM row (1.00) and the 8:00 PM row (1.50), because the 15 minutes of evening tea are not counted. A full night (9:00 PM in, 5:30 AM out) earns **1.50**. A day of 8:30 AM to 8:00 PM followed by a full night (punches 8:30 AM, 12:45 PM, 1:30 PM, 8:00 PM, 9:00 PM, 5:30 AM) earns **3.00**.

**1. When the rules apply**

| Setting | Default | What it does |
|---|---|---|
| **Use the production shift rules** | On | The master switch. Off: every production day uses the old calculation |
| **Production rules apply from** | The day the rules were first set up | The first day the new rules are used. Every day before it keeps the old calculation |
| **Grace (minutes)** | 5 (0 to 30) | The tolerance described above |

**"Applies from" and the days before it.** The new rules judge only the days **from this date on**. Every earlier day keeps the **old calculation** exactly as it was (the old punch times, the 10-minute grace and the old segments), so a period that was already paid is never judged again. Those old values are shown read-only on this tab and are no longer edited anywhere.

> **Be careful with the date and the switch.** Moving **Applies from** earlier, moving it later, or switching the rules off makes the system **judge those days again** the next time they are opened or recalculated. A payslip that is already generated is **never rewritten**; to apply the change to a period, **regenerate that period's production payroll**. The page warns you when the date is in the past, when payroll already covers days the change touches, and when you switch off while payroll exists. Switching the rules on with no date starts them **today**.

**2. Shift groups and what each leaving time earns**

Each group is a card with: **In use**, **Used on** (Monday to Saturday, Sunday or every day), **Start time**, **First punch from / to** (the window that decides whether a day belongs to the group), **Standard departure** (only used for the Early flag) and the table of rows. If the first punch fits no group window, the group with the nearest start time is used (a 2:00 AM first punch goes to Night).
- **Add a row** adds a leaving time (with **Next morning** ticked for a time after midnight) and its shifts. A row has an **In use** switch and a bin to remove it. Times must go up from top to bottom and shifts can only stay the same or go up; two rows cannot share a time or sit on the same paid minute (12:45 PM and 1:30 PM are either side of the same lunch, so only one can have a row).
- **Add a group** adds a new kind of day (for example a different shift). Two groups that can apply on the same days cannot take the same first punches. A group that is in use needs at least one row in use.
- A row that falls **inside a break** counts as the start of that break, and the page says so.

**3. Breaks that are never paid.** **Add a break** gives a name, a start and an end (the same day; a break cannot cross midnight). Breaks that are in use cannot overlap. They apply to every group on every day.

**4. Advanced settings**

| Setting | Default | What it does |
|---|---|---|
| **Minimum shifts** | 0 (none) | A worker with at least one complete in-out pair earns at least this much for the day |
| **Rounding step and how** | quarters, to the nearest | A production day's shifts are always saved in quarters of a shift (0.25, 0.50, 0.75, 1.00 ... 3.00), so attendance and payroll never show figures like 2.72. "To the nearest quarter" turns 2.72 into 2.75; "Down to the quarter reached" turns it into 2.50. The step itself cannot be changed. The result is never more than the group's top row |
| **Full-day value** | 1.00 | A day below this is a Half Shift day, at or above it Present. It changes the label only; pay is shifts x salary per shift |
| **Night session length** | 24 hours | How long after an open "in" punch the next morning's punch can still close that night (see below). Now in **Night and early morning** |

**Night and early morning** (its own section, before Advanced; every rule has a switch and its minutes, and a worked example from your own shifts):

| Setting | Default | What it does |
|---|---|---|
| **Early arrival starts the new day** | On, 150 minutes | A day shift left open the evening before (the worker forgot to punch out) does not take the next morning's punch as its out-punch when that punch is from this long before the shift start: 6:00 AM for an 8:30 AM shift. A punch before that still ends the night |
| **A clock-in for the shift ends the night** | On, 15 minutes | A worker who did overtime through the night and leaves after the early-arrival time (out 6:18 AM) but clocks in again by the shift start plus these minutes (8:45 AM) keeps that overtime on the day it began |
| **Night shifts keep their morning exit** | On | A night shift's next-morning out-punch always ends its night, whatever the early-arrival rule says |
| **Next-morning cut-off** | On, 90 minutes | A morning punch later than the latest next-morning leaving time of the shift groups plus these minutes (8:00 AM with a 6:30 AM night-shift end) never ends the night before. Off: only the night session length limits it |
| **Double taps on the device** | On, 5 minutes | A second press within these minutes of the previous one is ignored. Off: every press counts |

Saving any of them asks first, like the other money settings: days are judged by the new rule the next time they are opened, and payroll changes when it is generated again.

**5. Check the rules on a day (Try a day).** Type the punches in the order they happened (a time not later than the one before it is the next morning), pick a date and read the answer: the group used, the shifts earned, Present or Half Shift, Late, Early and one sentence saying why. Five buttons fill in the owner's own examples (a regular day, works until 10:30 PM, day and full night, night only, Sunday). **Nothing is saved by trying.** It uses the **saved** rules, so save your changes first. The date matters: a date before **Applies from** is answered with the old calculation, and the answer says so.

**Two rows to check with the owner.** The Day row *12:30 AM next day = 2.50* and the Night row *12:00 AM next day = 0.50* follow the owner's handwritten table exactly as written, but the handwriting could mean 12:30 PM and 12:00 PM (noon). The page shows a blue **Check these 2 rows with HR** note on them. Ask the owner and change the time if it should be different (the note goes away once a row is changed). Also, **Sunday has no row after 5:00 PM**, so a Sunday worker who stays later is still paid 1.00 until you add a row for later Sunday work (the page shows a note under the Sunday ladder).

**What changes on the reports (Reports → HR Reports)**
- **Production Daily Punches** lists punches by **shift day** and has the columns **Shift** (the group, or "Legacy rules" before the date), **Shifts Earned**, **Late**, **Early** and **Rule applied** (one sentence on why the day came out that way). The figures come from the same calculation as payroll and are never saved by the report. A day HR entered by hand shows the value HR entered.
- **Production Shift Rules** prints the saved table (every group's rows, the breaks, the grace and the start date) so it can be shown or exported.
- Production attendance and payroll use the same calculation. **Manage Shifts → Production** no longer edits punch times: it shows a short read-only summary of these rules with an **Edit in Settings** link.

**The company's printed registers (Reports -> HR Reports)**
Seven reports look like the company's existing printouts but use the HRMS design, and you can view them on screen, download them as Excel or as PDF:
- **Time Card (Form 25 B)** - one card per employee for a period of up to 31 days (In, Lunch Out, Lunch In, Out, OT In / OT Out, Total Hrs, Total OT Hrs, Present, OT, with the totals and signature lines). The PDF prints one page per employee. Choose a department, designation or employees first: one run covers at most 200 employees. A day with no punches shows WO (weekly off), NH / FH / OH (holiday), the leave code, CL, CO, NA (not applicable) or NP (nobody has opened that day in Attendance yet). **License No** is left blank for writing by hand because the HRMS does not store it, and OT shows the announced overtime shifts, not "double wage".
- **Daily Movement Register** - every punch of the day in time order (Time1 to Time12, with -I / -O), grouped by department.
- **Punching Register (Employees Present List)** - who is present, with shift in-time, actual in-time and late hours. The **Nature of Emp** column (Hostel / Day scholar) shows a dash because the HRMS has no such field yet.
- **Strength Register (Attendance Abstract)** - on-roll and present strength by department and designation, male and female, with SUB TOTAL and GRAND TOTAL. The **Date** filter uses its *To* date. The switch *One line per designation and gender* is on to match the printout.
- **Attendance Register (Summary)** - Present, OT, Total and Leave Days per employee for a period, with department sub totals.
- **Salary Statement** - the printed salary statement for a month (staff), with department sub totals. It needs the Payroll permission and shows Cleared / Pending.
- **Production Salary Statement** - the same printed statement for production workers, for one pay period of one cycle (6 Nov 2026): pick the **Pay cycle** (Weekly, BiWeekly, Monthly) and **any day of the pay period** (From = To is enough; left empty, the latest period generated for the cycle is shown; dates that touch two periods are refused with the periods named). Columns Rate / Shift, Days Paid, Days Worked, Absent, Shifts, Gross Earned, PF, ESI, TDS, Advance, Others, Total Deduction, NET. It needs the Production Payroll permission; the Production Payroll pages' Export menu downloads exactly this file.
These reports only read what Attendance and Payroll have already saved; open the days in Attendance (or generate the payroll) first if a report says a day is *not processed*. Names in Tamil print as "?" in the PDF files (the PDF font has no Tamil letters); on screen and in Excel they show correctly.

**Things HR should know**
- **A night worker's 5:30 AM punch counts with the day the shift began.** Attendance pages, reports and payroll show it on the evening before (marked as next day) and do not count it again on the next date. It closes the night only when the evening's punches have an unmatched "in", the punch is at or before the **Next-morning cut-off** (the latest next-day leaving time in the tables plus 90 minutes), it is within **Night session length** of the "in", neither day was entered by hand, and it is not a day-shift worker's **early arrival** (from 6:00 AM, unless they clock in again by 8:45 AM). A normal 8:30 AM arrival after a forgotten out-punch is **never** taken as a closing punch. All of these are set in **Night and early morning**.
- **A night day can change when the next morning's punch arrives.** Until the closing punch is received the evening shows only the part that is complete; it is worked out again when the punch comes in.
- **Payroll generated for a period that ends today can miss that night's closing punch** (it is made tomorrow). Generate the period after the next morning's punches are in, or regenerate it.
- **Production late deductions use the new rules too.** For days from **Applies from** on, a day is Late when the first punch is after the group's start plus the grace (8:35 AM for Day with the 5-minute grace), and with Strict production attendance (Settings → Production Payroll) leaving before the standard departure minus the grace also counts. Days before the date keep the old check (the production shift assigned in Manage Shifts). The deduction amounts are still set in Settings → Production Payroll.
- A day HR corrected by hand in Monthly attendance can be worth up to the table's top value (3.00 with the default table), not only 1.50.

**Who can change it.** The tab follows the **Attendance** permission of Settings in Account Management. A view-only role can read the tab and use Try a day but cannot save. The rules apply to the whole company, so a login limited to one branch can read and try them but not save. If two people edit at once, the second save is refused with "someone else saved": press **Reload the saved rules** and make the change again.

---

#### Biometric Devices

List of all fingerprint machines connected to the system:
- **Add a Device:** Enter the device's IP address, port, and a label name. Also enter its **serial number** (shown on the device under System Info) so the Biometric Device Status page can match what the device sends to the right row.
- **Enable/Disable:** Toggle specific devices on or off.
- **Delete:** Remove a device that is no longer used.
- The attendance sync pipeline fetches data from all enabled devices.

> A device is synced by the server (it must then be on the same network as the server) or it pushes its own attendance to the cloud server. Biometric Connectors -> Biometric Device Status shows which devices are connected and why one is not. See `biometric-integration.md` for the technical detail.

---

#### ID Cards

Customize the visual design of employee ID cards:
- Background color, text color, font style
- Logo override (if a different logo from the Company Logo is needed for ID cards)
- Preview button to see a sample card before saving

---

#### Documents

Customize the visual theme for each type of generated document:
- **Offer Letter:** Colors, font style (Serif / Sans), footer tagline, logo
- **Appointment Letter:** Same options
- **Salary Slip:** Same options, plus watermark toggle

Changes here apply to all **newly generated** documents. Previously generated documents are not affected.

---

#### PF & ESI (Super Admin only to change)

**What it's for:** the rules that decide **how much PF and ESI each Co Emp employee pays**. They apply **only to employees switched on in Employees → Co Emp** (see above); everybody else pays no PF and no ESI, and employees on the TDS list pay TDS instead. The old flat PF / ESI rates, the ESI ceiling, the production salary bands and the "payroll rules" switches no longer exist: this tab replaces all of them.

**Who can change it.** Only the **Super Admin**. Every other login sees the same page **read-only**, showing the rules their own unit's employees are paid under.

**The two pages.** **Staff** and **Production** each have a list of **PF rules** and a list of **ESI rules**. They are separate lists on purpose, so PF and ESI can have different limits (for example PF below 25,000 and ESI below 30,000). Each rule is one row:

| Column | Meaning |
|---|---|
| **Rule name** | A label for you (shown in payroll details, reports and the Rules view) |
| **Range based on** | What the From / To limits are measured on: **Basic salary**, **Basic + DA + Retaining Allowance**, or **Full monthly salary** |
| **From (₹)** and **To (₹)** | The limits, both included. **To = 0 means no upper limit** |
| **Percentage (%)** | The PF or ESI percentage for employees who fit the range |

You can **add**, **edit** and **delete** rules. The **first rule that fits** an employee applies, and an employee who fits no rule pays none of that kind. Ranges inside one list must not overlap (the page names the two rules that do). One **Save PF & ESI Rules** button saves all four lists; if somebody else saved first you are asked to reload and apply your change again.

**What the percentage is taken from.** The percentage is applied to **Basic + DA + Retaining Allowance**, the first 50% of the salary (see *Salary Split*), reduced for days not paid in the same way as the rest of the pay. ESI is taken from the same amount as PF. The **range** decides who is eligible: it is measured on the employee's **full monthly** figure of the basis you chose (never on a part month), so a short month cannot move someone into or out of a rule. **Staff** use the recorded salary split; **Production** workers are tested on their **monthly estimate** (the period's pay × 4 for Weekly, × 2 for BiWeekly, × 1 for Monthly) and the percentage is taken from the first 50% of the period's pay.

> **Careful with "Basic".** If no split is recorded for an employee, the automatic split gives **Basic only one sixth of the salary** (the first half is shared by Basic, DA and Retaining Allowance). So a rule "**Basic** below 25,000" covers salaries **up to 150,000** unless HR records a split. For "**salary** below 25,000", choose **Full monthly salary** as *Range based on*.

**Worked examples.**
- Staff, salary 20,000, Co Emp, PF rule "up to 25,000 Basic, 12%" and ESI rule "up to 30,000 Basic, 0.75%": the automatic split gives Basic 3,333.33 and a first portion of 10,000, so the employee fits both. For a full month PF = 12% of 10,000 = **1,200** and ESI = 0.75% of 10,000 = **75**. If 22 of the month's 24 working days are paid, the first portion earned is 9,166.67: PF **1,100.00**, ESI **68.75**.
- Staff, salary 30,000, on **TDS at 10%**: TDS = 10% of 30,000 = **3,000** for a full month, no PF and no ESI, net pay 27,000.
- Production, Weekly pay of 5 shifts × 500 = 2,500, Co Emp, PF rule "Full monthly salary up to 20,000, 12%": the monthly estimate is 2,500 × 4 = 10,000, which fits; PF = 12% of the first 50% of the period's pay (1,250) = **150**.

**All units or one unit.** The scope picker at the top (Super Admin only) chooses whose rules you are looking at. **All units (global)** are the rules every unit follows. You can also pick a **unit** (a branch) and give it a rule set **of its own**: it replaces the global rules for that unit's employees and shows, read-only, in that unit's logins. A unit with no rule set of its own follows the global rules; **Reset to global** gives a unit back to them. Rules are judged by the **employee's** unit when payroll is generated.

**When you change a rule.** It applies to payroll generated **after** the change. Payroll already generated keeps the figures it was generated with, and is never recomputed by changing a rule or a Co Emp switch. The Details page of a payroll shows the rule it was priced with and warns when the rules have changed since.

**Rollout.** Until HR switches **Co Emp** on for the employees who should pay PF / ESI, **employees who used to get PF / ESI get none on the next generation**. The old PF / ESI settings were converted into rules automatically, so the percentages and limits you had are already in the lists.

#### What NOT to do in PF & ESI
- ❌ Do not expect a rule to charge anyone who is not switched on as Co Emp: it never will.
- ❌ Do not use **Basic** for a "salary below X" limit unless splits are recorded: choose **Full monthly salary**.
- ❌ Do not change rules between generating a month and paying it and expect the generated slips to change: regenerate deliberately if that is what you want.

---

#### Payroll (Staff)

| Setting | What it controls |
|---------|-----------------|
| Pay Cycle | The start and end dates of the monthly pay period for staff |
| PF and ESI | Moved to the **PF & ESI** tab (rules by salary range, only for Co Emp employees) |
| Payable Components | Which allowances are active (HRA, transport, medical, etc.) |

---

#### Production Payroll

| Setting | What it controls |
|---------|-----------------|
| Weekly | The day a week starts, and the free late days and late-deduction slabs used for **every** production worker (from 4 Dec 2026) |
| BiWeekly / Monthly (4 weeks) | The **first week** the windows are counted from (2 weeks for BiWeekly, 4 for Monthly), with a preview of the windows; their own late settings are no longer used |
| Late Detection | The switch for production late deductions and what counts as late (Strict / Simple) |
| Attendance & Shift | Read-only overview of how a production payslip is worked out; shift windows live in Manage Shifts |

---

#### Bonus (from 4 Dec 2026)

| Setting | What it controls |
|---------|-----------------|
| Staff bonus settings | The staff statutory bonus: rate and allowed band, wage ceiling, eligibility limit, minimum days (and whether it is enforced), wage base (Basic or gross), leavers, financial year start month, rounding |
| Production bonus settings | The same rules for production workers, kept apart (wage base: whole period pay or the Basic share of the rate split) |

---

#### Salary Slip

- Customize what appears on the salary slip PDF
- Toggle visibility of specific components or deductions
- Set the document color theme

---

#### SMTP (Email)

Configure the outgoing email server so the system can automatically send:
- Salary slips to employees
- Notifications and alerts

Required fields: SMTP host, port, username/email, password, TLS/SSL setting.

---

#### WhatsApp

Shows whether WhatsApp (the official Meta WhatsApp Cloud API) is set up on the server (the keys live only in the server's `.env`, never here; see `whatsapp-meta-cloud-integration.md`) and links to the places on **WhatsApp Control** (section 4.13) where everything about WhatsApp is managed: the message templates, the switches, the limits, the usage and the cost.


**Every WhatsApp message is also a phone notification.** Each message the system sends to an employee on WhatsApp (the attendance alerts and punch reminders, every approval and rejection of a leave, permission, casual leave, missing punch, outpass, attendance change, holiday-work claim, resignation, advance or other request, the Geo Attendance / On-Duty approvals and rejections, gate OUT and IN, a visitor arriving, and every document HR sends: salary slip, ID card, offer / experience / resignation letter, other documents) is ALSO delivered to the employee's phone as a push notification (it appears on the lock screen like a message, with the headline of the WhatsApp message and its text) and saved in the **Notifications** page of the mobile app and the Employee Web App, with a headline. It is the same wording HR edits on the WhatsApp Control page. **Never sent this way:** the login, password-reset and activation codes (they are secrets). The push does not need WhatsApp to be connected and is not stopped by the WhatsApp switches (those only control the WhatsApp channel); the attendance alerts still depend on the WhatsApp alert switches because that job decides when an alert is due. A leave or other request that only moves to the next approver (Department Head approved, now waiting for HR) keeps its short notice as before; the final approval or rejection is the WhatsApp message, once. Only phones that have the new app and allowed notifications receive the push; the in-app record is always saved.

**Mobile Messages (the control panel).** On **Mobile App Login** the **Mobile Messages** tab is the control panel for these phone notifications (like WhatsApp Control, but for the phone). *Overview*: how many employees have a phone registered and how many do not, what was pushed today / in 7 / in 30 days (sent to a phone, no phone registered, switched off, failed), the share of notifications opened, a 14-day chart and the busiest kinds of message. *Controls*: a master **Phone notifications** switch and a switch for every kind of message (each attendance alert and reminder, approved / rejected, each approval workflow such as Leave or Permission, the Geo / On-Duty messages, gate, visitor, each document); OFF stops only the push to phones: the record on the Notifications page of the apps is still saved, and login / password codes are not in the list because they are never notifications. Changes apply at once and are written to the activity log. *Messages*: every notification sent with who got it, the headline and text, what happened to its push (**Sent** = handed to the push service, **Delivered to the phone** = Google confirmed it about a minute later, **Push failed** with the reason in words, for example that the app build has no Firebase key), and the Overview warns when no phone has registered at all, and whether it was opened; filter by words, push result, kind, read or not and dates. *Phones*: which employees have a phone registered (and which have none yet). *Send a message*: one message from HR to one employee (title + text up to 500 characters), saved in their Notifications page and pushed to their phone; it is not sent on WhatsApp (use it to test a phone). The tab needs the same permission as Mobile App Login.
---

#### Endpoint Sharing (Super Admin only)

**What it is.** Endpoint Sharing lets your other computer programs read some of the HR data, safely. For example, your intranet can show the list of departments, or a dashboard can read today's attendance. Each shared "endpoint" is one web address. The program that calls it gets only the fields you choose. It can only read. It can never change anything.

**Who can see it.** Only the Super Admin. The tab does not appear for anyone else, not even an HR user with every permission, and the server refuses everyone else as well.

**Where to find it.** Settings → **Endpoint Sharing** (in the group "Messages & data"). It has three parts: **Endpoints**, **Integration guide** and **Activity**.

**Nothing is shared by default.** A new endpoint shares nothing until you choose its fields **and** create a key.

**How to create an endpoint**
1. Open Settings → Endpoint Sharing → **Endpoints** and press **New endpoint**.
2. **Basics.** Give it a name (for you), choose its address (small letters, digits and hyphens, for example `departments-for-intranet`) and add a description. The address can never be changed later, because other programs will have it written into their code.
3. **Data.** Choose the dataset: Employees, Departments, Branches, Designations, Attendance (daily verdicts), Attendance (raw punches), Leave requests, Holidays or Payroll summary.
4. **Choose the fields.** Tick only what the other program really needs. Fields are grouped by how sensitive they are:
   - **Basic:** names, departments, dates, attendance marks.
   - **Personal:** phone, email, gender, date of birth, address, leave reasons.
   - **Financial:** salary and payroll amounts.
   When you save a new Personal or Financial field, the system asks you to confirm, and the change is recorded in Activity Logs.
5. **Locked filters (optional).** Fix a rule the other program can never change, for example "only active employees".
6. **Live preview.** It shows the first rows exactly as the other program will receive them. Check it before you save.
7. Press **Save**.

**Allow the websites that may call it.** In the **Access** section, add each website as `https://app.example.com` (no path, no star). You only need this when a web page in a visitor's browser will call the endpoint. If a program on your own server calls it, leave **Calls from your own servers** on and add nothing.

**Create a key.** In **Access → API keys**, press **New key** and choose three things:
1. **A label**: the name of the program that will use it.
2. **Which data it may read: Production or Staff.** This is required. A **Production** key can only read Production employees' data. A **Staff** key can only read Staff employees' data. The two are never mixed: whatever the other program asks for, a Staff key never receives a Production employee's row (and the other way round), and the totals it sees count only its own category. If a program needs both, give it one key of each category. Two details: the lists of **Departments, Branches and Designations** show only the ones that have at least one employee of that category, and the **Holidays** calendar is shared with both, because it is not employee data.
3. **When it stops working: Expires on a date and time, or Permanent.** An expiring key stops working at the date and time you set (a date alone means the end of that day, factory time; at most 10 years ahead). A **Permanent** key never expires: it works until you revoke it. Use Permanent only for a program you trust and keep running for a long time; otherwise prefer an expiry date.

The whole key is shown **once**. Copy it at once and give it to the developer. You cannot see it again; if it is lost, make a new one. Make one key for each program. An endpoint can have up to 10 live keys. If the endpoint has a locked filter on one kind of employee (for example "only Production employees"), you can only make a key of that same kind.

**Older keys.** Keys made before this feature show **All data (older key)**. They keep working exactly as before and can read both Production and Staff data. They cannot be changed: to limit one, **revoke** it and make a new key with a category.

**Revoke a key.** Press **Revoke** next to it. The key stops working immediately, and this cannot be undone. Make a new key if the program still needs access.

**Switch an endpoint off, or delete it.** Switch off with the Enabled switch in Basics: the address then answers "not found" at once. Deleting removes the endpoint with its keys. The activity history is kept.

**Read the activity log.** The **Activity** part lists every call: when, the result, which key, which website and which address it came from. It is kept for 90 days. What the results mean:
- **200** answered.
- **401** the key was refused (wrong, revoked or expired). A Staff key asking for Production data does not get a 401: it gets an empty list.
- **403** the website is not on the allowed list.
- **404** the address does not exist, or the endpoint is switched off.
- **429** too many calls in a minute (the limit is 60 a minute for each key unless you change it).
- **400** the other program sent a wrong parameter.
Many 401 or 403 results you do not recognise mean someone is trying to get in. Revoke the key and check.

**Never shared, whatever you tick.** Passwords, login tokens and one-time codes; Aadhaar and PAN numbers; bank details; PF, ESI and UAN numbers; photographs; biometric and device ids; HR accounts, roles and sessions; and anything that is not on the list of fields.

**The honest security notes**
- **A key is like a password.** Anyone who has it can read that endpoint's data. Keep it on a server, in a secret setting. Never put it in a web page, a mobile app, an email or a chat.
- **The list of allowed websites protects browsers only. It is not a password.** A program that is not a browser can pretend to be any website. The key is what protects the data.
- Share the fewest fields you can. Prefer calls from your own servers. Choose the category (Production or Staff) the program really needs. Set an expiry date on keys unless a Permanent key is truly needed. Revoke keys you no longer use.
- **Integration guide.** A developer can read how to call an endpoint (address, key, parameters, answers, errors and example code in six languages) in the **Integration guide** part, and in each endpoint's **Guide** section.

---

#### Backup & Restore

**Manual Backup:** Click **Run Backup Now** to immediately create a full backup of all database data and uploaded files. The backup is saved as a `.zip` file on the server.

**Scheduled Backup:**
- Enable automatic backups.
- Set the time of day (e.g., 2:00 AM).
- Choose days (every day, or specific weekdays).
- Set how many backups to keep (old ones are auto-deleted after the limit).

**Google Drive (Optional):**
- Connect a Google Drive Shared Drive folder using a Service Account.
- Once enabled, every backup is also uploaded to Drive as an offsite copy.
- Full setup instructions are shown within the settings panel (click "Show Complete Instructions").

**Restore Backup:**
This is a **destructive, irreversible operation** — only Super Admins can perform automated restores.

There are two restore paths:
1. **Guided (Script):** Download a `.bat` script and run it manually after stopping the server. This is the safer, always-available method.
2. **Automated (Super Admin only):** The system restores the database while briefly taking the application offline. It automatically saves a safety backup of the current state before restoring.

> ⚠️ Before restoring, understand that any data created **after** the backup date will be lost from the live system. If the backup you're about to restore is older than the current live data, the system shows a warning telling you exactly what will be discarded before you confirm. The system also creates a pre-restore safety backup automatically, but you should only restore when absolutely necessary.

### 4.11 Managing Director (MD) Portal & AI Assistant

The MD portal is a separate, **read-only** view for the Managing Director: the company at a glance, with exceptions first, trends second and detail on request. Nobody else sees it, and nothing the MD does there can change company data, with one exception: approving or rejecting a request on **HOD Approvals** (below).

**Giving someone MD access (Super Admin only).** Account Management → open the account (or **MD profile → Create MD account**) → switch on **Managing Director**. Only one account can be MD at a time (switching it on for another account asks you to confirm moving it), the account must not be a Super Admin and must not be limited to one unit. The MD signs in on the usual HR login page and lands on the MD portal. If the same account also has an HR role, a link in the MD sidebar switches between the two portals.

**The pages.**

| Page | What the MD learns |
|---|---|
| **Dashboard** | Under the welcome card (greeting, what is waiting, the Ask bar): **Employee Overview** (total, staff, production, and both per unit, as a ring, bars and a table), **Attendance Overview** (today's **Present**, **Absent** (people on approved leave included) and **CL**, for everyone / staff / production, a ring for today, the last 14 days and today by unit; today is still running, so Absent also means not in yet), **Monthly Payroll Overview** (this month so far beside last month with the change, gross or net, and six months of staff and production side by side with the people paid), then **Explore** (a tile for every page). Refreshes itself every minute. |
| **Attendance** | Attendance, absenteeism, lateness and overtime for any period; weakest departments and units; weekday pattern; people who need a conversation |
| **HOD Approvals** | The requests sent to the Department Heads who work in the MD department, one tab per head (see below) |
| **Employees** | Headcount, joiners, leavers, attrition, tenure, planned vs actual staff, why people leave, anniversaries and a people directory (no salary or contact details) |
| **Outpass & Visitors** | Visits, outpasses, time out of the factory, approvals waiting, repeat users, what the gate refused |
| **Tea Break** | Overruns and minutes lost, by department and shift, and whether it is getting better or worse |
| **Payroll** | What the workforce costs, what changed since last month and why (a cost bridge), cost by department and unit, what the money is made of, advances outstanding, payroll exceptions |
| **Reports** | One-page executive reports (daily brief, weekly workforce, monthly payroll, attrition and hiring, attendance exceptions, department scorecard, gate discipline) plus the whole Report Center, to view, print or export |
| **Recruitment** | Open positions and how long they have been open, the hiring funnel, resignations waiting for a decision, hiring against attrition |
| **Activity Logs** | What people did in the system, sensitive actions, activity at odd hours, sign-ins and new devices |

On every page: the period and unit/department filters at the top; **Needs your attention** lists what stands out, worst first, each with an **Explain** button; the small **i** button on a card shows exactly how its figure is calculated; **Ask AI** on a card opens the assistant with a ready-made question about that card. Today's figures are provisional until the day ends, and the page says so.

**HOD Approvals** (`/md/approvals`, sidebar → Workforce, since 14 Nov 2026). A Department Head whose own department is **MD** (or *Managing Director*) gets a tab here, "HOD – name", and an entry under HOD Approvals in the sidebar with the number of requests waiting for them (a grey 0 when none). Like the HR portal's groups, clicking **HOD Approvals** in the sidebar opens or closes that list (the small arrow turns down when open; the row shows the total waiting). It opens by itself on the HOD Approvals page and the last choice is remembered. To add one: put the employee in the MD department and make them a Department Head in HR → **User Management**; switching the head off or moving them out of the MD department removes the tab. Each tab shows everything sent to that head (leave, casual leave, permission, outpass, missing punch, On-Duty, attendance change, holiday work, resignation) as **Pending** (what the head can decide now), **Approved**, **Rejected** or **All**, filtered by Leave / Permission / Other, 10 requests a page (**Previous**, the page numbers, **Next**).
- **Approve / Reject** decide the request at the Department Head's step, exactly as the head's own app would: the same approval pipeline (when HR decides after the head, the request moves on to HR), the same message to the employee. It is recorded as "*MD name* (MD, for *head's name*)" and written to the Activity Log under the MD's account. An optional comment goes to the employee.
- A kind of request the head's switch is off for in User Management (for example *approve missing punch*) cannot be decided here either; the tab says which ones.
- Approving a resignation at the last step makes the employee inactive straight away; the page warns before it.

**MD insights folded away** (since 14 Nov 2026). On every MD copy of an HR page (Employees, Attendance, Leave, Requests, Geo Attendance, Report Log ...) the *MD insights* strip (its figures and what stands out) starts folded into a small card. Press **Show insights** to open it; the arrow / **Hide insights** in its header folds it again. Everything in it works as before (Ask AI, Explain). It is folded again whenever you open a page.

**On a phone** (since 14 Nov 2026) every MD page fits the screen without sideways scrolling: figures, small charts and cards sit two (or three) to a row, charts are shorter, toolbars and filters start on the left and wrap, tab rows that do not fit scroll inside themselves, and long tables either scroll inside their own box or become a list. The menu is the button at the top left. The floating radio is not shown on a phone; the sparkle button at the top right opens the same AI assistant.

**The AI assistant.** Press **Ask the AI assistant** (or `Ctrl+J`) on any MD page. It is not available anywhere else.
- **Ask in your own words**, by typing or by speaking (press the microphone; English, Tamil and Hindi). A spoken question gets a spoken answer; *Reading aloud* in the panel reads every answer, and every answer has a **Listen** button.
- **It only reads.** It cannot approve, edit, delete or send anything; if asked, it points to the page where a person can do it.
- **Just the answer** (since 13 Nov 2026): the answer, **Listen**, **Copy** and a confidence chip. There are no related-page suggestions, no "How I got this" panel and no suggested follow-up questions. While it works, one line beside its face says what it is doing ("Looking at employee attendance") and fades as it goes.
- **Ask about one person** by name or employee code: "What is the attendance status of Surya M today?", "How many leaves has 30020 taken this month?", "Show the salary details of employee code 30020". Ask for the people of a day too: "Who reported late today in Stitching?", "Who is absent today in Unit 2?". When several people share a name it lists them (name, code, department) and asks which one; it never guesses.
- **Names.** It works with employee names, codes and departments, which are sent to Google's Gemini service with the question (the header says *Read-only · uses names*). Phone numbers, addresses, bank and government ids are never sent. To hide names again: Account Management -> MD profile -> *Hide employee names from Gemini* (then it cannot match people by code).
- **Limits.** The free Gemini plan allows only a handful of questions a minute and a few hundred a day; when it runs out the panel says when it resets. Voice needs the portal opened over HTTPS (or on the server itself).

**Setting it up (Super Admin).** Put the Gemini key in `backend/.env` as `GEMINI_API_KEY` and restart the backend (the key is never typed into the portal). Account Management → **MD profile** shows the assistant's settings (model, privacy mode, limits, today's usage) and **Test connection**. On Google's free plan, what is sent may be used by Google to improve its products, so enable billing on the Google project before relying on it with real company data.

---

### 4.12 SMS Control (Codes by SMS)

**What it's for:** Employees get a one-time code (4 digits when it comes by SMS, 6 digits on WhatsApp) when they sign in with a code, when they forgot their password and when they set their first password. SMS Control switches **SMS codes** on or off, shows whether they work, what they cost and how much credit is left. **SMS is used for these codes only**: nothing else is ever sent by SMS.

**SMS and WhatsApp codes are separate.** WhatsApp codes have their own switch on **WhatsApp Control → OTP**. Either one alone is enough. With both on, the app asks the employee how to get the code ("Send code by WhatsApp" / "Send code by SMS"), remembers the choice, and after sending offers the other way ("Didn't get it? Send by SMS instead"). With only one on, the app uses it without asking. With neither on, employees sign in with their password. The apps check these switches every time a sign-in screen opens or the app comes back to the front, so a change here shows at once.

**Where to find it:** sidebar → Administration → **SMS Control**. An HR user needs the **SMS Control** permission: View to look, Edit to change. A branch login can look at its own branch's messages but cannot change settings or send a test.

**The six tabs**
- **Overview.** Whether SMS codes are on, whether 2Factor is set up, whether this server may send, and whether sending is paused; the 2Factor **credit balance**; this month's codes sent, failed, blocked and used, with the delivery and used rates; the **cost so far** against your monthly budget, with the projected cost for the month; today against the hourly and daily limits; and a list of what needs attention.
- **Usage & Cost.** Any month: a day-by-day chart, the codes by purpose (sign-in, password reset, first password, tests) and the cost.
- **Settings.** **OTP Switches** (SMS codes on or off, and what they may be used for: sign in, forgot password, first password), **Limits** (how long a code works, how often it can be asked for, the company limits) and **Cost** (the price of one SMS, ₹0.20 unless you change it, and a monthly budget). Each setting explains what it does.
- **Messages.** Every SMS the system sent or held back, newest first: when, who, the last four digits of the number, what for, and the result. A failed or blocked message says why. A code is never shown.
- **Test.** Sends one real test code (always `1234`, through the approved template) to an employee's registered number or to a number you type, so you can see that it works.
- **Setup.** What must be done once for SMS to work, by name, and a note about codes that arrive as a phone call.

**Before you can use SMS (done once).** An account with the SMS company (2Factor) with some credit, and the approved message template (name `UKT_HRMS_OTP`, sender `UKTHRM`). The developer then puts the 2Factor API key on the server. The full step-by-step guide is in `twofactor-sms-otp-integration.md`. The system will not let you switch SMS codes on until the server has the 2Factor details.

**Switching SMS codes on, step by step**
1. Open **Overview**. It should say **2Factor set up: Yes** and **This server sends: Allowed**.
2. Open **Test**, send one code to **yourself**. It should arrive within a minute and read exactly like the approved text.
3. Open **Settings → OTP Switches**, switch **SMS codes** on, press **Save switches** and confirm.
4. Watch **Messages** for the first day.
5. Keep **password sign-in** switched on (WhatsApp Control → OTP). It is the fallback.

**The limits that protect you** (you can change them in Settings → Limits):
- A code works for 5 minutes, and only once.
- An employee waits 60 seconds before asking again, and can ask for 5 codes an hour.
- A code is cancelled after 5 wrong tries (SMS codes have only 4 digits, so this limit cannot be raised above 5).
- One phone number receives at most 5 SMS an hour.
- The company sends at most 300 SMS an hour and 1,500 a day.
- After 3 failed sends in 10 minutes, SMS pauses for 10 minutes by itself.
When a limit stops a code, **Messages** shows it as **Blocked** with the reason, and the employee is told to use their password (or WhatsApp, if WhatsApp codes are on).

**What it costs.** Each SMS is paid to 2Factor. The page estimates the cost from the price you set in Settings → Cost; check the real price in your 2Factor account. A message that fails after 2Factor accepted it may still be charged, and so is every test. For about 250 employees, using codes only for first-time passwords and password resets costs a few hundred rupees a year. Signing in with a code every day costs far more, so it is better to leave daily sign-in on passwords.

**If something goes wrong.** Employees can always sign in with their password. Open **Messages** and read the reason on the failed row. The usual causes are no credit left (top up in the 2Factor panel), a wrong API key or template name on the server, or a message text that does not match the approved one. Ask the developer to check the setup. To stop SMS codes, switch them off in Settings → OTP Switches and save.

**New app versions.** The mobile app needs a new version (APK or update) and the Employee Web App its own deploy before they offer the WhatsApp / SMS choice. Older versions keep working: they use the first way that works.

#### What NOT to do in SMS Control
- Do not share the 2Factor API key with anyone, and never type it into the portal (it is not asked for there).
- Do not change the message wording on your own: it must match the text approved with the telecom operators exactly.
- Do not switch off password sign-in until you have seen the codes work for every kind of employee.
- Do not raise the company limits far above what you need: they protect your credit.

### 4.13 WhatsApp Control (how WhatsApp messages go out)

**What it's for:** every WhatsApp message the system sends (sign-in codes, documents, attendance alerts, approval decisions, Geo / On-Duty decisions, visitor arrivals, gate OUT / IN, the Department Head reminders, Attendance Notify) goes through the **official Meta WhatsApp Cloud API** and is managed here: what is switched on, the message templates, the history, the usage and the cost.

**Where to find it:** sidebar → Administration → **WhatsApp Control** (permission **WhatsApp Control**: View to look, Edit to change; each tab can be given separately).

**Templates, not free text.** Meta delivers a business message only as a **template it has approved**: fixed wording with blanks (the employee's name, the date ...) that the system fills in. Every message type has its own template (named `hrms_...`); the sign-in, password reset and first-password codes share one (`hrms_otp`, Meta's own wording with a "Copy code" button). A message whose template is missing or not yet approved is **not sent** (the Messages tab says why) until you create it and Meta approves it, which usually takes minutes and at most a day. WhatsApp **groups** and the visitor **contact card** cannot be sent this way any more.

**Why messages wait in a queue.** Apart from sign-in codes, no message is sent at the moment it is created. It waits in a queue and leaves one at a time:
- at least **30 seconds** between two messages;
- at most **60 messages an hour** and **200 a day**;
- at most **3 automatic messages** (alerts, gate, visitor, reminders) **per employee per day**; decisions on their own requests and documents are not counted in this one;
- **nothing between 9 PM and 7 AM** (quiet hours). A message created during quiet hours is not sent, not even the next morning;
- **only today's messages are sent.** A message that is no longer useful or that was not sent by midnight is dropped ("Expired") and never sent later;
- the same message to the same employee twice within 24 hours is sent once ("Duplicate");
- if Meta refuses the account itself (an expired token, a spam limit, a payment problem), sending pauses at once and the Overview says why. A message refused for one employee only (for example a number that is not on WhatsApp) is marked **Failed** and does not stop the others.

You can change these numbers and the quiet hours on **Message Controls**.

**Sign-in codes** always go at once, also at night, and only while **WhatsApp OTP** is on (the **OTP** tab) and the `hrms_otp` template is approved. SMS codes are separate (section 4.12): either one is enough.

**The tabs**
- **Overview.** The WhatsApp number as Meta sees it (verified name, quality, how many people it may message a day, status, when Meta's delivery reports last arrived), this month's messages (sent, delivered, read, failed), the **cost so far** against your monthly budget with the projected cost, the templates (approved, waiting, rejected, missing) and a list of what needs attention.
- **Usage & Cost.** Any month: a day-by-day chart by Meta's price category, the messages and cost of each message type, the cost with and without 18% GST, the projection for the month, Meta's own figures when Meta gives them, and the prices used.
- **Message Controls.** The **WhatsApp sending** master switch, a switch for every module and for **every single message type** (with its template, whether Meta approved it, this month's count, and **Create template** when it is missing), the timings, the queue limits, the quiet hours and the queue (**Clear queue** throws away everything still waiting). **Punch reminders are OFF** (owner decision, 6 Nov 2026).
- **Templates.** Every template at Meta with its status, category, quality and the message types that use it. **Sync now** reads them from Meta; **Create** starts from the system's own wording of a message type (ready to edit, with a preview of how it will look on the phone) or from a blank one; **Create all missing** submits one for every switched-on type that has none; **Delete** removes one at Meta (after asking). A rejected template shows Meta's reason.
- **OTP.** WhatsApp codes on or off, and what for (sign in, password reset, first password); how long a code works; whether `hrms_otp` is approved; this month's codes; and password sign-in.
- **Messages.** Every message with its result and WhatsApp's ticks: **Queued**, **Sending**, **Sent** (one tick), **Delivered** (two), **Read** (two blue), **Failed** (with the reason), **Expired**, **Skipped** (with the reason), plus the template it went as and how Meta charges it. Codes are always hidden.
- **Employees.** Each employee's messages, and the **opt-out** switch: an opted-out employee gets no WhatsApp notifications or documents (they still get the sign-in codes they ask for). An employee who replies **STOP** is opted out automatically.
- **Send a test.** Sends one message of any type to an employee as its template: first a preview (the template, the filled-in blanks and the text), then the real send with Meta's answer.
- **Settings.** What the server needs (each key shown only as set or missing, never its value), the **webhook address** to give Meta, the prices per category and the monthly budget.

**Sending documents.** A salary slip, ID card or letter sent from its page is queued and usually leaves within a minute; the file travels with the message. **Bulk WhatsApp** of salary slips queues one message per employee; with the default limits about 200 can go in a day, and nothing at night.

#### What NOT to do in WhatsApp Control
- Do not raise the limits or switch quiet hours off to "catch up": a burst lowers the number's quality, and Meta then limits it.
- Do not delete a template that message types still use unless you create the new one first: those messages are not sent meanwhile.
- Do not switch the punch reminders back on for everyone at once.
- Do not use WhatsApp for announcements to all staff: use the phone notifications (Mobile Messages) instead.

### 4.14 Gate Pass, Visitors and Tea Break

**What it's for:** everything that happens at the factory gates and the front desk. **Gate Pass** shows the gate passes employees ask for, who went out and came back, and the gates that scan them. **Visitors** shows who is on the premises, whom they came to see and when they left. **Tea Break** shows each employee's tea breaks against the allowed time. None of this changes attendance or payroll.

**Where to find it:** sidebar → **Outpass / Visitors** → **Gate Pass**, **Visitors** or **Tea Break**. Each page, tab and button follows the role's permissions (View to look, Edit to change). An HR login that belongs to one branch only ever sees that branch's gates, desks, visitors, passes and tea breaks.

**What changed on 18 Nov 2026**
- The **Outpass** page is now called **Gate Pass**, and it has a new tab, **Manage Gates**, for the gate logins (they used to be in a small dialog). The reception desk logins moved to a new tab, **Visitors → Manage Reception**.
- **One address for every gate:** `<your HRMS address>/gatemonitor`. The username and password HR gives a gate decide which gate the screen becomes. **One address for every reception desk:** `<your HRMS address>/reception-login`. The old per-gate links (`/gate-scanner/<code>`) now open `/gatemonitor`, and the old per-desk links (`/reception-login/<code>`) open the shared desk sign-in with the desk's name as a reminder. Bookmarks keep working.
- **Every gate and desk screen must sign in once after the update** (sign-ins from before it are no longer accepted). After that a screen stays signed in.
- HR can now **see a gate's or desk's password** (only roles given that right) and **sign a gate or desk out everywhere**. Passwords set before 18 Nov 2026 cannot be shown: set a new one if you need to see it.
- Visitors now have a **check-in and a check-out**, HR and the desk can **register** visitors, and every page has filters and **Excel / PDF** files.

#### Gate Pass

Four tabs: **Overview**, **Requests**, **In/Out** and **Manage Gates**.

**Overview.** Five figures (Passes, Waiting, Approved, Rejected, Gate QR submissions) for **Today**, **This Week** or **This Month**; click a figure to filter the list below. Under them, **Passes** (the passes that go through approval) and **Gate QR submissions** (exits logged through the branch's gate QR form). The **Gate QR** button shows the branch's printable gate QR, and **Manage Gates** takes you to the gates (when your role may open them).

**Requests.** The gate passes employees asked for in the Mobile App or Employee Web App that wait for a decision. **Approve** and **Reject** appear only when the approval pipeline gives the decision to HR (User Management → Approval Workflow Control).

**In/Out: who went out and who came back.** One row per pass that went out through a gate.
- **Figures:** Went out, Came back, Still out, Overdue, Not returned, Average time out. Click one to show only those passes.
- **Filters:** dates (Today, This week, This month, or your own From / To; the date is the day of the exit scan), **Gate** (the gate they left or came back through), **Department**, **Branch** (logins not tied to a branch), **Status**, **Employee** (roles that can see Employees), and a search box (name, code, destination or reason). **Clear filters** puts everything back. The filters stay in the address, so you can bookmark or share a filtered view.
- **Status:** **Back** (scanned back in), **Still out** (out today, within the expected return time), **Overdue** (still out after the expected return time), **Not returned** (went out on an earlier day and never scanned back), **Left for the day** (an early-dismissal pass, not expected back).
- **Click a row** for the pass: where and why, when it went out and came back, through which gates, how long they were out and by how much they passed the expected return time, who approved it and when, and **every scan at the gate**, refused ones included (for example a scan after the pass expired).
- **Export** → Excel or PDF of exactly the rows the filters show, with the figures on top.

**Manage Gates: every gate login in one place.**
- **At the top:** the **gate monitor address** (`<your HRMS address>/gatemonitor`) with **Copy**, **Export gates** (a list of the gates, never their passwords), **Add gate**, and four figures: gates, signed in now, records today, denied today.
- **On the left:** **All gates**, then a card for each gate (name, branch, on or off, username, last activity, records today). Search and the On / Off filter narrow the list.
- **On the right, the gate you picked:** its switch (on / off), **Edit**, **Reset password**, **Sign out everywhere** and **Delete**; the **Gate login** box (username with **Copy**; the password as dots with **View** and **Copy**); **What this gate scans**; the screens it is **signed in on**; its numbers since it was added (exits, returns, tea breaks, denied, last sign-in, created by); and its **records**. On a phone the list comes first, then the gate.

**Adding a gate, step by step**
1. Press **Add gate**.
2. Type the **Gate name** (for example "Main Gate"), pick the **Branch** (a branch login always adds to its own branch) and, if you like, a **Location** ("Spinning side, near the canteen").
3. Type a **Username**: at least 3 characters, no spaces, not used by another gate (letter case does not matter: "Main.Gate" and "main.gate" are the same).
4. Type a **Password** of at least 6 characters, or press **Suggest** for an easy-to-read one; **Show** lets you check it.
5. Leave **Takes gate passes** and **Takes tea breaks** on, or switch off what this gate should not scan. Save.
6. Give the security guard three things: the address `/gatemonitor`, the username and the password. They sign in once on the gate's computer or tablet.

**Seeing a password (View).** Press **View** in the Gate login box; the password shows for 30 seconds, then turns back into dots (**Hide** hides it at once, **Copy** copies it).
- Only roles that were **given "See gate passwords" on their own** can do this. It is off for every role until someone gives it in Account Management → Roles & Permissions; having Edit on Gate Pass is not enough. The Super Admin can always see them; the MD cannot.
- **Every view is recorded** in Activity Logs (who looked, at which gate, when). The password itself is never written anywhere.
- A gate whose password was set **before 18 Nov 2026** says "Not stored for gates created before 18 Nov 2026: set a new password to see it." Use **Reset password** to set a new one.

**Reset password.** Type a new password (or **Suggest** one) and save. The new password is shown **once** with **Copy**, so you can give it to the gate. Every screen signed in as this gate is signed out at once (within about 20 seconds an open gate screen shows the sign-in page again) and must sign in with the new password. A reset also unlocks a gate that was locked after too many wrong tries.

**Sign out everywhere.** Signs out every screen showing this gate (they go back to the sign-in page). Use it when a gate computer was replaced, lost, or someone signed in where they should not have. The password does not change.

**Edit.** Change the name, branch, location, notes, username or what the gate scans. A **new username** signs the gate out everywhere (a change of capital letters only does not).

**Switch off or Delete?**
- **Switch off** (the switch in the gate's header): the gate is signed out at once and cannot sign in or scan until you switch it on again. Its records stay. Use this when a gate is closed for a while or its computer is being repaired.
- **Delete**: cannot be undone. Its login stops working; its records stay but show "Removed gate" instead of its name. The Delete window offers **Switch off instead** while the gate is on. Delete only a gate that will never be used again.

**What each gate scans.** Under **What this gate scans**: **Gate passes** (passes going out and coming back) and **Tea breaks** (tea-break codes, out and in). Switch one off and the gate monitor refuses that kind of code: "This gate does not take gate passes." / "This gate does not take tea-break scans." The refusal is still recorded as a **denied** record of this gate (a refused tea-break scan shows as a denied tea-break attempt, never as an exit).

**Records from a gate, and from all gates.** Pick a gate (or **All gates**) to see what happened there: every exit and return scan, every tea break out and in, and every refused scan with the reason (Already scanned, Pass expired, Not approved, QR not recognised, Not gone out yet, Not allowed at this gate). Filters: dates (this month to start with), **Type** (Exit, Return, Tea break out, Tea break in), **Result** (Allowed, Denied), **Gate** (under All gates) and a search box (employee name, code or destination). Click a row for the details. **Export** gives Excel or PDF of the filtered records; with one gate chosen, the file is titled with its name.

#### Visitors

Two tabs: **Visitors** and **Manage Reception**.

**The Visitors tab.**
- **At the top:** **Visits** | **People** (two ways to look), **Visitor QR** (the branch's printable QR for visitors to check themselves in on their phone), **Manage Reception** (the desk logins) and **Register visitor** (roles with Edit).
- **Figures:** Inside now, Visits today, Checked out today, Inside over 2 h, Repeat visitors. Click **Inside now** or **Checked out today** to show only those.
- **Filters (Visits):** dates (today to start with, or this week, this month, your own From / To), **Status**, **Meeting** (the employee they came to see), **Department** (of that employee), **Checked in by** (QR self check-in, Registered by HR, Reception desk), **Branch** (logins not tied to a branch), and a search box (name, phone, company, host, purpose, vehicle or badge number).
- **The list:** visitor, phone (partly hidden), whom they are meeting, purpose, in, out, time inside, status, and whether the host was told (email / WhatsApp). A **Check out** button sits on every visitor still inside.
- **Click a row** for the whole visit: the full phone number, company, people, vehicle, ID proof, badge, notes, who checked them in and out, and their **visit history** (last 20 visits), with **Check out** while they are inside.
- **People:** everyone who has visited, most recent first: phone (partly hidden), number of visits, last visit, whom they met last and whether they are inside now. Click a person to open their last visit and history.

**What the statuses mean**
- **Inside**: checked in today and not checked out yet.
- **Checked out**: HR or a reception desk recorded the check-out.
- **Left without check-out**: from an earlier day, never checked out. Visitors who check themselves in with the QR form have no check-out unless HR or the desk records one.

**Registering a visitor (HR), step by step**
1. Press **Register visitor**. A login not tied to a branch picks the **Branch** first.
2. Type the visitor's **phone number** first. A visitor who came before is recognised and their name is filled in; someone who is **still inside** is pointed to their open visit instead (check them out before registering a new visit).
3. Fill in the **name** (for a new visitor), and as needed **company**, **people** (how many came, 1-50), **vehicle number**, **ID proof**, **badge number** and **Aadhaar number** (12 digits, optional; shown hidden on screen and only as XXXX XXXX 1234 in files).
4. **Is the visitor meeting a specific employee?** Yes: type the employee's phone number to look them up (the employee must work at this branch); that person is told by email and WhatsApp that the visitor has arrived. No: type whom they are meeting.
5. Type the **purpose** of the visit, add **notes** if you like, and save. The visitor is checked in now.

**Checking a visitor out.** Press **Check out** on the row (or in the visit's window), add a note if you like, and confirm. It cannot be undone, and a visit is checked out only once. A visitor still inside after midnight (for example a night delivery) can still be checked out, up to **24 hours after they checked in**.

**Export.** Excel or PDF of exactly the visits the filters show: check-in and check-out times, visitor, phone, Aadhaar (only the last four digits), company, people, vehicle, host, department, purpose, status, time inside, who checked them in, branch; the totals on top.

**Manage Reception: every reception desk login in one place.** It works like Manage Gates.
- **At the top:** the **desk sign-in address** (`<your HRMS address>/reception-login`) with **Copy**, **Export desks**, **Add desk**, and four figures: desks, signed in now, check-ins today, check-outs today.
- **Adding a desk:** **Add desk** → **Desk name**, **Branch**, **Location** (optional), **Username** (at least 3 characters, no spaces), **Password** (at least 6 characters, **Suggest** helps), **Notes** (optional). Give the front-desk staff the address `/reception-login`, the username and the password.
- **A desk's page:** its switch, **Edit**, **Reset password** (the new password shown once), **Sign out everywhere**, **Delete** (with **Switch off instead**); the login box with **View** password (only roles given **"See desk passwords"** on their own; every view is recorded; desks set up before 18 Nov 2026 need a new password first); the screens it is signed in on; its numbers (check-ins, check-outs, today, all records, last sign-in, created).
- **Records:** the visitors each desk checked in and checked out, with dates, **Type** (check-ins, check-outs), **Desk** (under All desks) and a search box (visitor, company, host or purpose). **Export** gives Excel or PDF (never phone or Aadhaar numbers).

#### Tea Break

Two tabs: **Records** and **Rule**. The page heading says how many minutes a break may take.

**How a break is recorded.** Each employee has a permanent tea-break QR in the Mobile App and the Employee Web App. They show it at a gate that takes tea breaks: the first scan starts the break (**out**), the next one ends it (**in**). No approval is needed.

**Records.**
- **Breaks** | **By employee**: one row per break, or one row per employee.
- **Figures:** Breaks, On break now, Over the allowed time (with the minutes over), Not returned, Average break, Employees. Click **On break now**, **Over ...** or **Not returned** to show only those breaks.
- **Filters:** dates (today to start with), **Branch** (logins not tied to a branch), **Department**, **Employee**, **Status**, **Gate** (where the break started or ended) and a search box (employee name or code).
- **Status:** **On break** (out, not back yet), **On time** (back within the allowed time), **Overtime** (back, but longer than allowed), **Not returned** (not scanned back within an hour). A break can also be marked **Long break** or **Left open**.
- **Breaks view:** employee, department, out, back, the duration as a bar against the allowance, how many minutes over, status. **By employee:** breaks, total time, average, longest, overtime count, minutes over the allowance, not returned, on break now; click a column heading to sort, and a row to see that employee's breaks.
- **Click a break** for the gate scans (out and back, through which gates), the time against the rule, that employee's numbers for the month and their recent breaks.
- **Export** → Excel or PDF of the view you are looking at (breaks, or by employee), with the filters you set.

**Rule.** How many minutes a tea break may take: one number for every branch. Saving it updates every list and figure on the page at once (on time and overtime are worked out from the rule as it stands). A role with View only sees the number.

#### What NOT to do in Gate Pass, Visitors and Tea Break
- Do not give **See gate passwords** or **See desk passwords** to every role. Give it only to the people who set up the gates and desks; every view is recorded.
- Do not send gate or desk passwords in group chats. If a password may have leaked, **Reset password**: that also signs out every screen using the old one.
- Do not delete a gate or desk to stop it for a while: **switch it off**. Delete only one that will never be used again.
- Do not sign in to a gate or desk with an HR login, and do not use a gate or desk screen for HR work: each keeps its own sign-in.

### 4.15 The Gate Monitor and the Reception Desk (screens for security and front-desk staff)

These two screens run on a computer or tablet at a gate or at the front desk. They have their own sign-in (the username and password HR made on Manage Gates or Manage Reception), never an HR login, and they never lead to the HR pages.

#### The Gate Monitor (security staff)

**Signing in.**
1. Open `<your HRMS address>/gatemonitor` on the gate's computer or tablet (an old gate scanner bookmark leads here too).
2. Type the gate's **Username** and **Password** (**Show** shows what you typed) and press **Sign in**. Capital letters in the username do not matter.
3. The screen stays signed in on this device until you sign out, renewing itself while it is in use (a screen left unused for 30 days has to sign in again).

If it does not work, the screen says why:
- **"Wrong username or password."** Check both, or ask HR (HR can look up the password or set a new one on Manage Gates).
- **"This gate is switched off. Ask HR to switch it on."**
- **"Too many wrong tries. Wait 15 minutes or ask HR to reset the password."** After 5 wrong passwords in 15 minutes the username is locked for 15 minutes; a password reset by HR unlocks it at once.

**Scanning.** The screen shows **Scan a pass** with what this gate takes (for example "Gate passes and tea breaks"). Hold the QR code under the scanner: a USB or Bluetooth scanner scans from anywhere on the page (**Pair scanner** in the top bar connects one if needed). Without a scanner, type the code under **Or type the pass code** and press **Check**. The whole screen answers in a colour, with a short animation, so the operator can tell the result from a distance without reading: a glow round the screen, the big scanner card and the result card with the employee's photo, name, code and department. The screen also says it aloud (**Voice** on / off in the top bar). After a few seconds the screen goes back to Ready; the result card stays until the next scan.
- **Green: "Allowed - exit recorded"**, **"Welcome back - return recorded"** or **"Tea break started"**.
- **Blue: "Back from tea break - 12 min"** (an employee returning from a tea break has a colour of their own); an orange line adds **"Over the allowed 15 min by 3 min"** when the break ran over.
- **Orange:** pass already used, pass expired, has not gone out yet, or **"Already scanned - please wait"**: the same employee scanned their tea-break code again within 5 minutes of their last scan. Nothing is recorded; the card shows when they were scanned and counts down until they may scan again (the 5 minutes are set on Tea Break -> Rule, "Repeat-scan cooldown"; 0 switches it off).
- **Red:** code not recognised, not approved, or **not taken at this gate** (HR switched that kind of scan off for this gate).
- **Grey:** "No connection" (check the network and scan again).

Every scan is recorded, refused ones too, except a repeat tea-break scan inside the 5 minutes (it creates nothing, so it can never make a second break).

**Today at this gate.** Exits, returns, tea breaks and refused scans of today, who is still out, **Export today** (Excel or PDF), and **Latest scans** with **See all records**. The screen only ever shows **this gate's** records.

**Gate records.** Press **Gate records** for any dates, type (exit, return, tea break out / in), result (allowed / denied) and a search box (employee name, code or destination). **Export** gives Excel or PDF of this gate's records only.

**Signing out.** Press **Sign out** in the top bar and confirm. Only this screen is signed out (other screens of the same gate stay signed in) and it goes back to the sign-in page. Signing in again needs the username and password.

**When HR changes something.** The screen goes back to the sign-in page by itself, with a message:
- HR **reset the password**, **changed the username** or pressed **Sign out everywhere**: "This gate was signed out. Sign in again with the gate's username and password." (after a reset, use the new password).
- HR **switched the gate off** (or deleted it): "This gate was switched off by HR. Ask HR to switch it on, then sign in again."
- The sign-in ran out (unused for a long time): "This gate's sign-in ran out. Sign in again..."

#### The Reception Desk (front-desk staff)

**Signing in.** Open `<your HRMS address>/reception-login` (an old per-desk link leads here too and shows the desk's name), type the desk's **Username** and **Password** and press **Sign in**. The same messages as the gate monitor appear for a wrong password, a switched-off desk ("This desk is switched off. Ask HR to switch it on.") or too many wrong tries. The desk stays signed in while it is used.

**The desk screen.**
- **Figures:** Inside now, Today, Checked out today, This month (this desk's branch only).
- **Visits:** today's visitors (or this week's, this month's): who, whom they are meeting, purpose, in and out, status, and whether the host was told. Every visitor still inside has a **Check out** button.
- **Register visitor** (a walk-in): the same form HR uses, without the branch (always the desk's own). Type the phone number first: a returning visitor of this branch is recognised. Look up the employee they are meeting by phone so that person is told; the visitor is checked in now.
- **Check out:** press **Check out**, add a note if you like, confirm. Up to 24 hours after check-in.
- **Records:** any dates, status and a search box; **Export** gives Excel or PDF.
- The desk only ever sees **its own branch's** visitors.

**Signing out, and when HR changes something:** exactly as the gate monitor: **Sign out** signs out only this screen and returns to `/reception-login`; a password reset, a new username or **Sign out everywhere** brings the screen back to the sign-in page ("This desk was signed out..."), and switching the desk off says so.

### 4.16 Promotion & Increment (salary changes)

From 4 Dec 2026 an employee's salary is **fixed when they are created**. After that it can only change through an approved
request on **HR -> Promotion & Increment** (Staff or Production). Edit Employee, the Employee Profile, Bulk Upload and
Factory Employees show the salary read-only and refuse a change; an empty salary can still be filled in once. The
**Salary Type** (Monthly / Weekly) is fixed the same way when the employee is created: Edit Employee and the Employee
Profile show it read-only, and Bulk Upload refuses a row that changes it. Production pay follows approved rate changes:
each week is paid at the rate in force for that week (a change dated inside a week pays the whole week).

1. **Raise a request**: pick the employee, choose **Increment** (a raise), **Promotion** (a new designation or department
   with a new salary) or **Salary correction** (fix a wrong figure or split), enter the new salary (staff: monthly, with its
   50% + 50% split; production: the rate per shift, with Basic and optional other parts adding up to the rate), the
   effective date and the reason. Save it as a draft or send it at once. One request per employee can be open at a time.
2. **Who approves**: a staff employee's **Department Head**; a production worker's **Factory Manager** (set in User
   Management -> Approval Workflow Control -> Factory Manager). If there is none, the request cannot be sent: assign one
   first.
3. **The approver gets a secure link** by email and WhatsApp. It opens a page with the employee, the current and new
   salary, the effective period and the reason, with **Approve** and **Reject** (a reject needs a reason). The link works
   once and for 7 days; HR can **Resend** it (the old link stops working) or **Cancel** the request. HR sees who approved
   and when.
4. **When it takes effect**: from the payroll period that holds the effective date: staff from that whole **month**,
   production from that whole **week**, and every later one. A date inside a month or week that is already finalized or
   paid is refused, with the first date you can use. A future date is written on the profile on that day automatically;
   payroll for that period already uses the new salary. If payroll for that period was already generated (and not
   finalized), generate it again.

A promotion **without** a salary change is still done on the Promotion page and needs no approval.

---

## 5. Employee Self-Service Module

Employees access a simplified portal showing only their own data. They cannot see any other employee's records.

---

### 5.1 Employee Dashboard

**What it shows:**
- A welcome greeting with today's date.
- Four summary cards:
  - **Working Days:** Total working days in the current period
  - **Present Days:** How many days they were present
  - **Pending Leaves:** Leave requests awaiting approval
  - **Approved Leaves:** Leave requests that were approved

- **Attendance Activity Graph:** A GitHub-style heat map showing the last 52 weeks of attendance. Green cells = present days, red cells = absent days.
- **Recent Salary:** Last few months' salary amounts and payment status.

---

### 5.2 Leave Management

**What it shows:** The employee's full leave history and pending requests.

**Applying for Leave (via Mobile App):**
Employees submit leave requests through the mobile app, not the web portal. The request specifies:
- Leave type (Earned Leave, Sick Leave, Casual Leave, etc.)
- Start and end dates
- Reason

**Leave Approval Flow:**
1. Employee submits request via mobile app.
2. Their assigned Department Approver sees it in the mobile app's Approvals tab.
3. Approver approves or rejects.
4. If approved, the attendance record for those dates is automatically marked as Leave.

**Leave Balances:** The portal shows the current balance for each leave type.

#### Which dates can an employee request?

This applies to every request that asks for a date: **Leave** (a single day, several days or a half-day), **Casual Leave**, **Permission** (Late-In, Early-Out and the middle one-hour permission) and **Missing Punch**.

- **Only the current month.** An employee can pick any day from the 1st to the last day of **this month**. Last month's days and next month's days are not accepted. A leave of several days must start *and* end inside the month; one that runs past the month end has to be split into two requests, the second one made next month.
- **A little grace at the start of the month.** From the **1st to the 5th** of a month, last month is still open, so the employee can still request (or correct) a day from last month. From the **6th** it is closed (until 2 Nov 2026 this was the 1st and 2nd only).
- **Missing Punch can never be in the future.** A punch cannot be missed tomorrow, so the latest date is today.
- **Casual Leave is a yearly balance of 12 days (from 2 Nov 2026).** Any number of CL in a month, full days or half-days (a half counts 0.5), while the balance lasts; the window above still decides which dates can be asked for. See *5.10* for the full rule. CL dated before 2 Nov 2026 keeps the old one-per-calendar-month rule.
- **The app tells the employee** which days are open, and if a day outside them is entered it shows a message such as *"You can only request dates in October 2026."* The system (not the phone) decides using India's date, so changing the phone's clock does not help.
- **HR is not limited by the window, but the HR portal has an entry form for only two of the four requests.** The server accepts any date from HR, and these two can be added by HR for an employee:
  - **Permission:** **Leave & Holiday → Permissions** tab → **Add Permission**.
  - **Casual Leave:** **Casual Leave → Eligibility Board** tab → **Apply CL** beside the employee → pick the CL Date → **Submit Request**. The employee must still be eligible for Casual Leave (the Casual Leave rules above are not waived), and the request starts as *Pending*.
- **There is no "Add Leave" screen and no "Add Missing Punch" screen** (the **Attendance → Missing Punch** page only lists the requests employees made, for HR to approve or reject). When a Leave day, or a missed punch, can no longer be requested by the employee, HR corrects the attendance itself:
  1. Open **Attendance → Staff Attendance** (or **Production Attendance**) and scroll to the **Employee Attendance Search** card (the separate *Attendance Search* menu item only looks up punches and has no edit).
  2. Enter the employee code and choose the month, then click the pencil on the day. The employee, month and the page's date and filters stay in the address, so coming back from the next page (the arrow, the browser's Back, Cancel or after sending) shows the same employee and month without searching again.
  3. The pencil opens the **Attendance Edit** page. It shows the employee, the day as it is now, and every attendance type: **Present, Half Day, Full Day, 0.25 Shift, 0.75 Shift, Compensation, Sunday Compensation, OT Compensation, Absent, On Leave, Holiday**. A worked type also takes First In, Last Out and the Late / Early Out marks; the three compensation types let you choose what the day is worth (0.25, 0.50, 0.75 or 1.00 shift). Below them are four more options (**Permission**, **Late**, **Casual Leave**, **On-Duty**; see *5.10*). Write the **Reason** and press **Send for approval**.
  4. **Every change needs two approvals, in this order, for every type, with no exception:** first the employee's **Department Head** (the head needs the **Attendance edits** switch on in HOD Assignment), then **HR**. HR does the second approval on the **Requests** page, in the **Attendance correction** tab (`/hr/requests?kind=attendance_correction`): every edit shows with what the day was and what is proposed, who has approved it, and **Approve** / **Reject** buttons once it is HR's turn (an edit still waiting for the Department Head shows who it is with, and HR cannot decide it yet). The old Attendance > Edit requests address opens the same tab. **Until both have approved, the day stays exactly as it was: it is never marked Present early.** A rejection by either ends the request and changes nothing. The pipeline is fixed: it cannot be edited or switched off in Approval Workflow Control. A change cannot be sent for an employee who has no Department Head (or who is the head): assign one in User Management first. A newer change for the same day replaces one still waiting; a day that has not come yet cannot be changed.
  - The compensation types mark the day as compensated; they do not add to or take from the compensation balance (do that on the Compensation page). When HR gives the second approval the day is written (as a day set by hand, which automatic recalculation never overwrites) and the change is also listed in the Punch View History. The ↩ button on a day set by hand still hands it back to what the punches say.
  5. It corrects the attendance only: it does not create a Leave or Missing Punch request, and it does not use up any leave balance.
- **Not affected:** a resignation's last working day, Outpass, On-Duty and Geo punch (no date is picked), general requests, and the From/To filters on the leave list.

---

### 5.3 Salary Slips

**What it shows:** A list of all processed salary months with:
- Month and Year
- Payroll type (staff / production)
- Net pay amount
- Status (Draft / Paid)

**Downloading a Slip:**
- Click on any month to download the salary slip as a PDF.
- The PDF is generated with the company branding configured in Settings.
- If tax is deducted at source from you (you are on the TDS list), your slip has a **TDS** line with your percentage; otherwise it has none.

---

### 5.4 Profile

**What it shows:** The employee's own HR record — the same data HR manages, but read-only for the employee.

Sections visible:
- Personal information (name, DOB, gender, blood group)
- Contact details (phone, email, address)
- Professional details (employee code, department, designation, join date)
- Emergency contact
- Bank details (for salary credit — view only)

If any details need to be updated, the employee must request HR to change it.

---

### 5.5 Notifications

**What it shows:** System notifications relevant to the employee, such as:
- Leave approval/rejection
- Payroll processed
- Any HR announcements

Notifications are shown with a timestamp. Read notifications appear dimmer than unread ones.

---

### 5.6 Compensation

**Employee Web App and Mobile App; staff employees only.** Production employees do not get this page (the apps tell them it is for staff employees).

**What it shows:** everything compensation-related for the signed-in staff employee: what the system **detected**, what the employee or HR **claimed**, what the Department Head decided and what HR **gave**. **From 19 Nov 2026 the employee claims compensation themselves** in the app (the mobile app needs its new build; see *The compensation claim workflow* under 4.5); every claim goes to their Department Head.

- **My Compensation**
  - **Compensation balance:** the shifts the Department Head approved for extra work (Sunday / holiday work, OT shift credits, birthday credits, and earlier credits HR gave), less the time off already taken from it.
  - **Use my balance:** how much can still be used (the balance less what waiting requests already ask for) and a button to **take time off from the balance**. Choose a **working day** in the request window (this month; last month too on the 1st to the 5th), **how much** (0.25, 0.50, 0.75 or 1 shift, never more than is free to use) and a **reason**. The request goes to the Department Head; once approved the shifts come off the balance and that day is paid without punches. A Sunday, holiday or off Saturday, a day already paid in full, or a month whose payroll is done is refused with the reason.
  - **Can be claimed:** the items the employee can claim now, newest first (a few, then *Show all*): a **Sunday or company holiday** they worked, an **OT late-in allowance**, an **OT shift credit** (the extra hours, with the shifts they earn in quarters of the shift) and a **birthday** they worked. Each has a **Claim** button: the sheet shows what is claimed, the shifts where the employee may choose (an OT credit never above what the overtime earns; a birthday is always 1 shift) and a reason (required: the Department Head reads it). Claims are possible for 45 days. A refusal (for example "You have no Department Head assigned") is shown in the sheet as the server words it.
  - **Late-in allowance** for today and the next working day, when an **approved** one applies: *You may arrive until 10:15 without being marked late* (shift start + allowance + the shift's grace). An allowance that is not claimed or not approved yet does not apply.
  - The employee's items for the year, grouped by month (mobile app) or kind, each with a status: *Ready to claim*, *Claimed: waiting for your Department Head*, *Approved*, *Not approved*, and the older statuses (a claim HR raised says "HR claimed it for you"). Filters by source (detected, given by HR, announced for everyone).
  - **Birthday:** a birthday is a normal working day. Not at work that day (absent or on approved leave) = *Birthday leave (paid)*, no leave balance used; at work = *Birthday credit: 1.00 shift* to claim. Today's birthday says what will happen if they come in or not.
  - If HR has switched the compensation features (or the claims approval) off, a note says so and the Claim buttons are hidden; the records stay readable.
- **My Claims** (mobile app tab; *My claims* on the Employee Web App's Compensation page): every claim the employee sent and the ones HR raised for them, newest first, with the kind, the date, what was claimed, who raised it, the reason, the status and the Department Head's decision and comment. A claim the employee raised can be **Withdrawn** while it still waits (after a question); a claim HR raised can be withdrawn only by HR. The HR contact (from **Settings → HR Contact**) is below it, for a question about a claim or something worked that is missing.
- **With an older server** (no claims yet) the apps keep the earlier read-only page and the **Ask Request for Compensation** tab: the employee asks HR.

**On the attendance calendar:** a day that used a compensation is drawn in its own colour with its own symbol (late-in allowance used, company late-in time, company early-out time, birthday leave, relaxation day), and a legend under the calendar lists them. Opening the day says what happened, in the system's own words. A birthday leave or relaxation day has no punches, so it shows as that compensation and not as *Absent*.

**Notifications:** when a Department Head decides a claim of any kind, the employee gets a notification (and a WhatsApp message where WhatsApp alerts are on); when HR raises a claim for them, a phone notification says so. **View** opens the Compensation page on that claim.

A Department Head decides these claims in the app's **Approvals** (see *Compensation claims: the Department Head's side* under 4.9).

---

### 5.7 HOD Assignment

**Employee Web App and Mobile App; every employee.**

**What it shows:** who the employee's Department Head is, how to reach them and what that head can approve.
- A card with the head's **photo, name, designation, department, branch, phone** (tap to call, or copy it) and **email**.
- **What your Department Head can approve:** one row for each kind of request (Leave, Permission, Casual Leave, Missing Punch, On-Duty, Attendance Correction, Resignation, Outpass, Compensation claims), marked **Can approve** or **Cannot approve**. When it is *Cannot approve*, the reason is given (*Switched off by HR*, *HR decides this one*, *Not enabled for your Department Head*) together with the route a request takes (compensation claims: Employee or HR → HOD). The list reads Approval Workflow Control and the head's switches in HOD Assignment, so it always shows what really applies. Production employees do not see Casual Leave or Compensation claims.
- *For any question about approvals, contact HR*, with the HR contact card.
- An employee with no Department Head sees *No Department Head assigned yet*; a Department Head sees that HR decides their own requests.

---

### 5.8 Signing In With a Code

**Employee Web App and Mobile App; every employee.**

Employees can sign in, reset a forgotten password or set a first password with a one-time code. HR chooses whether the code comes by **SMS** or on **WhatsApp** (see 4.12), and the screens say which.

**How it works**
1. Type your **Employee Code**. You never type a phone number: the code goes to the mobile number HR has registered for you, and the screen shows only its last four digits.
2. Press **Send code**. The code (4 digits by SMS, 6 on WhatsApp) arrives in a few seconds.
3. Type the code. It works **once** and only for a few minutes (the screen tells you how long).
4. For a forgotten or first password, you then choose a new password of at least 8 characters.

**Good to know**
- Wait about a minute before asking for another code. The screen counts down.
- Only the newest code works.
- After a few wrong tries the code is cancelled. Ask for a new one.
- If you see *No mobile number is registered*, or the number is wrong, ask HR to correct it on your employee record.
- If codes are not available (for example SMS is paused), the screen says so. Your password still works.

### 5.9 Mobile App Pages (October 2026 round)

These changes are in the mobile app build made after 31 Oct 2026. Login, Home, Attendance, Shift and Profile are unchanged.

**Waiting / This month / Approved / Rejected.** Leave, Casual Leave, Missing Punch, Outpass, Permission and On-Duty records all open with four count cards. *Waiting* = still with an approver; *Approved* / *Rejected* = decided. *This month* means "taken this month" (approved, by the day it is for) on Leave, Outpass and Permission, and "sent this month" (any status) on Missing Punch and On-Duty. A screen opens on Waiting when something is waiting.

**Leave.** A Casual Leave card at the top shows this month's state and opens the Casual Leave screen. The leave form no longer offers Casual Leave; the employee picks a reason: **Sick Leave, Emergency, Personal or Other Reasons**. The reason is only a label for HR (it shows on the Leave page, its export and the Requests hub); it changes no leave type and no balance.

**Casual Leave (half-days).** (For CL dated from 2 Nov 2026 the one-per-month limit below is replaced by the yearly balance of 12 days, see *5.10*; half-days work the same way.) The month's one CL is either **one full day** or **two half-days** (first half / second half of the shift) on any dates of that month; both halves may be on the same date. A full day blocks halves in that month and the reverse; a rejected request frees its place. All other CL rules (staff only, 6 months of service, approval, request window) are unchanged. Pay: a full CL day is a paid Present day as before. A half-day CL pays its half; the other half counts by the punches (worked = Present 1.00, not worked = Half Shift 0.50), and the covered half is never marked Late-In (first half) or Early-Out (second half). Approving or rejecting a half re-works out that day automatically (a day HR set by hand is left alone). The Casual Leave screen shows the year as 12 month dials (left half = first half-day, right half = second, full = whole day; amber = waiting), a calendar per month and all CL requests. On the HR **Casual Leave** page a half-day shows "Half day (first half)", the apply-for-employee dialog has a *Day part* choice, the export has a *Day part* column and the eligible list says "One half-day left". The Salary Statement CL column counts a half as 0.5.

**Missing Punch.** The time is picked with one-tap buttons for the shift times (shift start, lunch out/back, shift end, Now), a large hour and minute grid with AM/PM and −5/−1/+1/+5 minute buttons; a "Your day" bar shows the time against the shift and the punches already recorded. A time later today cannot be sent from the app.

**Outpass.** The open gate pass (out and not back, or approved and ready) is pinned at the top with a live timer: time out and time left to return (red when late). A return time earlier than the current time means tomorrow.

**On-Duty.** Two choices at the top: **Apply On-Duty** (the existing flow) and **View Records** (all On-Duty requests with places, the 4 punches, approvals and a link to the route).

**Salary.** A yearly comparison of the salary the company allocated and the salary earned by attendance, with the amount lost each month and why. A slip shows step by step: monthly salary − pay for days not worked = salary earned + overtime − late deduction − permission deduction − PF / ESI / TDS / advance = final payable. Every figure is the one payroll stored; nothing is recalculated. Production employees (paid per shift) have no fixed salary to compare, and the screen says so. A "Changed by HR after this slip" card appears only when HR added a bonus or deduction after the slip.

**Compensation.** The whole year (not only 90 days), each item marked *Given by HR*, *Automatic* or *Announced by HR for everyone*, including HR-announced compensation days, extra balance credits and alternative days, plus OT pay per month.

**Advances & Loans (Settlement).** Employees apply themselves from the **20th to the end of the month** (India date):
- **Salary Advance**: up to **60 % of the monthly salary** on the employee record (staff only; production employees cannot take one), whole rupees, deducted in full from **that month's** salary. One per month (an application that was not rejected blocks another).
- **Term Loan**: any amount from ₹1,000, **1 to 12 monthly EMIs** starting **next month**; the EMI is rounded up to whole rupees and the last one is smaller. No new Term Loan while one is still waiting for HR.
HR decides on the **Settlement** page: the approve dialog lets HR approve a **smaller amount** and change the first deduction month, with a live schedule. The list marks "Applied by employee" and shows "asked ₹X" when less was approved; the export has *Requested by employee* and *Applied by*. Switching the *advance* approval workflow off stops new applications. Employees cannot withdraw an application yet.

**HOD Assignment → My Requests.** The employee's own requests that are still waiting, with who must act now ("Waiting for your Department Head (name)" / "Waiting for HR") and a **Remind** button, allowed **once a day per request**. A Department Head gets a phone notification and in-app notice ("Sir, please review this request and provide your approval.") that opens their Approvals tab; when a step can be approved by the head *or* HR, the head is reminded. HR has no inbox: on the HR **Requests** page the request shows "Employee reminded HR on …". HR can switch these pushes off in Mobile Messages (*Approval reminder*).

**My Requests also shows HR's attendance edits.** Attendance changes HR proposed for the employee appear there while they wait, with a "Raised by HR" chip, the change in plain words ("8 Oct: Absent → Present, 09:00 to 18:00") and HR's reason; the employee may remind the approver about them too. A section "Attendance changes by HR" lists those approved or rejected in the last 30 days.

**Missing Punch reminder.** When the chosen date and punch already has a request (waiting or approved), the form says so above the Send button and lists the other punches already asked for that day. It never blocks: 2-3 different punches of one day can be requested.

**Home.** A "Needs your attention" card (gate pass out with a live return timer, On-Duty running, requests waiting for an answer, advance/loan applications open, Casual Leave not used yet in the last week of the month) and a "Last salary" card (amounts hidden until the eye button is tapped). The clock no longer redraws the whole screen.

**On-Duty with two photos.** Set **Geo Attendance → Settings → On-Duty punch photos** to **2**; the app then asks for two photos on every On-Duty punch and the server refuses a punch with one.

**No sign-out when offline.** The app signs an employee out only when the server says the sign-in is invalid or expired. Without internet the app opens with the saved sign-in and shows "No internet connection. Please turn on your internet."; when the internet returns it shows "Reconnecting...", checks the sign-in, reloads the screen and shows "Connected". "Can't reach the server" still appears when the internet works but the server does not answer.

**Live Tracking is view-only.** The page no longer has an off switch (it only ever stopped the 45-second live sharing HR turns on for some employees, never the On-Duty route). It answers "Monitored right now?" and "Shared right now?", shows today's On-Duty, last location recorded and sent, locations waiting on the phone, phone checks with fix buttons (which only help tracking work), and explains when tracking runs (from submitting an On-Duty request until it ends: Done, 4th punch, rejected or end of day; also with the app closed) and when it does not (days without On-Duty; an office geo punch reads the location once). Note: signing out during an active On-Duty day still stops recording on that phone (HR sees a gap).

**HOD Approvals.** Each category (Leave, Permission, Casual Leave, Attendance, Missing Punch, Outpass, Compensation, Resignation) has Pending / Approved / Rejected lists with counts and search by name or code. Pending = waiting for this head now (same as the tab badge). Approved = finally approved, or approved by the head and now with HR ("With HR"). Rejected = rejected by anyone. Each card says who decided ("You approved · Rejected by HR (Meena)"). A request HR handles before or instead of the head appears only once it reaches the head or is decided. **On-Duty** is a category too (when the head may approve On-Duty): the sheet shows the destination, date, every punch with time, map link, a fake-location flag and the selfies; the tab badge counts On-Duty. Every decided card has a coloured band naming who decided, e.g. "Approved by HR (Meena) · 31 Oct, 10:05 AM". The employee's own screens (Leave, Casual Leave, Permission, Missing Punch, Outpass, On-Duty, Advances & Loans) show the same "Approved by … / Rejected by …" band on every decided request.

**Notifications: Read and View (mobile app and Employee Web App, 2 Nov 2026).** Every notification has **Read** (marks it read) and **View** (opens the page it is about and highlights that exact request with its current status: the leave, casual leave, permission, missing punch, outpass, On-Duty record, advance, salary slip, compensation claim or HR attendance change; late/absent/missed-punch alerts open Attendance on that day; Department Heads open Approvals in the right category). Tapping a phone notification opens the Notifications page with that notification highlighted. HR's typed messages and visitor arrivals have no View (nothing to open). Notices that only say "a request is waiting for your approval" open the Approvals category without highlighting one request.

**About UK Textiles (redesigned 2 Nov 2026, mobile and web).** No photos: a dark indigo page with an outlined UK TEXTILES wordmark, count-up facts (since 1993, about 4,00,000 pieces a month, 3 segments, 20-head Tajima embroidery, 3 group companies, 5 certificates), the 7 departments from sampling to logistics, products, quality and certificates, the welfare facilities for our people, the vision, clients and head-office contact; content from uktextiles.in. The web page has a "Pause motion" button.

**Company, Chat, Documents, ID Card (new look).** Chat keeps your place while you read older messages ("new messages" button), shows day separators, marks HR messages, lets you reply or react by pressing and holding, and loads older messages. Documents open again without errors, photos zoom, PDFs open in the phone's viewer, *Save* lets you choose a folder, and opened copies are removed from the phone when you leave the page or sign out. The ID card shows an error with *Try again* instead of loading forever, flips in 3D, and shows a red "NOT ACTIVE" stamp for an employee who is no longer active.


**Payroll edit keeps overtime (fixed 31 Oct 2026).** Editing a payroll's bonus or deductions, or marking it paid, now keeps the overtime pay: Net = gross earned + overtime + bonus − deductions (the Adjust dialog shows the same sum). Payrolls edited before the fix are not corrected automatically.

**Image compression (all uploads).** Every uploaded image is made smaller before it is stored, and only the small copy is kept, so every page, PDF and app uses it: employee and Device Control photos and On-Duty selfies at most 800 px (JPEG quality 70), photographed documents at most 1600 px (quality 75, readable), logos and signatures at most 600 px (transparent logos stay PNG). Phone rotation is applied and location/phone details inside photos are removed. PDFs and Word files are never changed; an image is only replaced when the result is at least 10 % smaller. A PNG document that becomes a JPEG downloads with a .jpg name. Images stored before this change stay as they are until IT runs `python manage.py compress_stored_images` (a dry run that only reports the saving) and, after the owner approves, `--apply` (irreversible).

### 5.10 HR Attendance Edits and the Yearly Casual Leave Balance (November 2026 round)

**New attendance edit options.** Besides the 11 attendance types, both edit screens (the **Attendance Edit** page opened from Employee Attendance Search, and the Edit attendance panel on the payroll Details page) offer:

| Option | Choices | What happens once the Department Head and HR have both approved |
|---|---|---|
| **Permission** | Morning Late-In, Evening Early-Out, Middle One-Hour (60 minutes each) | Written as an approved permission: it uses the month's permission allowance and follows the same deduction rules as one the employee asked for (inside the allowance it excuses the lateness; beyond it, it is excess). Staff only. |
| **Late** | Mark as Late, Unmark Late | The day is set by hand with Late-In set or cleared ("Marked Late by HR"). |
| **Casual Leave** | Full day, First half, Second half | Written as an approved Casual Leave and uses the yearly balance (refused when the balance is 0, or when that half of the date is already taken). Full day = paid Present 1.00; a half pays its half and the other half counts by the punches. Staff only. |
| **On-Duty** | Optional "Where was the employee?" | The day becomes Present 1.00 (no late, no early out) with source On-Duty; the payroll calendar shows "On-Duty marked by HR (attendance edit)". |

The pipeline is unchanged: Department Head first, then HR; nothing changes until both approve. A choice that cannot apply to that day is greyed out with the reason (for example "already marked Late", or no Casual Leave left). After sending, the day shows its **!** straight away.

**The "!" mark: who changed what.** Every day with an HR attendance edit (waiting, applied or rejected; the latest one of that day) carries a **!**: on the HR payroll Details calendar and table, in the mobile app's Attendance calendar and in the Employee Web App's calendar. Clicking or tapping it shows: what HR changed, the change ("Absent (0 shifts) → Casual Leave · Full day (1 shift)"), the reason, who raised it and when, where it stands ("Waiting for Department Head (Suresh Raj)", "Applied - approved by … on 02 Nov 2026", "Rejected by … : comment"), who decided and the comment. In the employee apps an **applied** edit also colours the whole day **indigo** (outline and tint; legend "Edited by HR"); a waiting edit has an amber !, a rejected one a rose !, and those days keep their own colour. A "Revert to automatic" on the day removes the mark.

**Settings → Casual Leave: the Casual Leave policy (21 Nov 2026).** Nothing about Casual Leave is fixed in the program any more: HR sets it on **Settings → Casual Leave** (`/hr/settings?tab=casual_leave`, its own permission *Settings → Casual Leave*; a unit login can read it but only a login for all units can change it). The tab shows the whole policy as one sentence at the top and a **"How a year works out"** strip that works an example employee's year out month by month from the values on screen, before saving.
- **Service before Casual Leave:** a number of **months** or of **days** after joining (default 6 months; 0 = from the day they join). The balance starts on the day the service is complete; asking is judged on the day of asking, as before. The examples show the day someone who joined on a given date may start.
- **How the days are given:** **Earned every month** (the default: each month adds its days, e.g. 1, 1.5 or 2, from the month the service is complete; a month's days cannot be used before that month) or **The whole year at once** (e.g. 12 days, the rule from 2 Nov to 21 Nov 2026).
- **Carry forward unused days** (monthly only, default on): a month's unused days stay for later months of the year **with no monthly limit** (someone who used nothing from January to May may take all of it in June). Off: each month's days end with the month. A Casual Leave already asked for in a later month keeps its days, so an earlier month cannot use them.
- **Half days** (default on): off = the apps offer Full day only and a half-day request is refused (requests already made stay as they are).
- **31 December:** unused days **lapse** (default) or **move into the next year**, optionally at most N days. Moving needs carry forward on.
- **Policy starts on** (2 Nov 2026): Casual Leave dated earlier is never counted (it kept the one-per-month rule).
- Saving applies at once to every balance (the HR Casual Leave page, the employee apps, Attendance Edit's Casual Leave and Carry Forward), because balances are worked out from the policy each time. Approved Casual Leave stays approved and paid; someone who has already used more than a new rule gives has nothing left until later months add days. Every save is in the activity log with each change ("Days a month 1 -> 2").
- The HR Casual Leave page's heading says the policy ("1 day a month (a half day counts 0.5) · eligible after 6 months of service · **Policy**", the link opens the tab); a balance history now also lists each month's days as they are added, a month's unused days ending (carry forward off) and days moved into the next year.

**Casual Leave: 12 days a year (2 Nov to 21 Nov 2026; now the "whole year at once" choice of the policy above).**
- Every staff employee who is eligible (6 months of service, as before) has **12 CL days for the calendar year**. A half-day counts 0.5. Approved and waiting CL both count; a rejected one gives the days back. A CL that HR gives through an attendance edit counts too (it holds its days while waiting).
- The balance started fresh at **12 for everyone on 2 Nov 2026** (nothing taken earlier counts). Unused days **lapse on 31 December**; a fresh 12 starts on 1 January. Nothing is carried into the next year.
- Any number of CL in a month while the balance lasts. The same half of the same date cannot be taken twice. Production employees still have no CL; the request window, the approval route and the Casual Leave workflow switch are unchanged.
- **Employees** (mobile and web) see "11 of 12 CL left in 2026 · resets on 1 Jan", the year as 12 month dials and a **Balance history** ("12 → 11 on 05 Nov: Casual Leave approved (Full day, 05 Nov 2026)"). CL given by HR is tagged "by HR". Home reminds them of unused days in the last week of December.
- **HR**: the Casual Leave page's board has a **CL balance** column ("11 of 12 left", with used and waiting under it); clicking it opens that employee's balance history for the year. "No CL left" is a reason and a filter on the Not eligible tab, and the board export has a "CL left this year" column.
- The Report Center's *Leave Report* and *Individual Employee Overall Leave Report* (Reports → Attendance since 19 Nov 2026; they replace the retired *Casual Leave Eligibility & Usage* report) follow the same rule for November 2026 onwards: Casual Leave counts against the year's balance (a half day is 0.5). A Casual Leave before November 2026 is still judged by the old one-per-month rule.

**Casual Leave → Carry Forward (4 Nov 2026).** A fifth tab on the HR Casual Leave page (`/hr/casual-leave?tab=carry-forward`; HR portal only, nothing changed in the mobile app). The Casual Leave balance is the policy's (Settings → Casual Leave): no days can be added here. Since 21 Nov 2026 the picked days must fit what is left **now** (this month's balance); with carry forward off, each picked date's month must still hold its own days (a date before the employee's start counts in the start's month).
- **Balances** lists every staff member with *A year* (12), *Used*, *Waiting* and **Left now** ("10 of 12" with a bar). Search, branch and department filters, the pills *All staff / CL left / None left*, and an Excel export. The clock icon opens the employee's balance history. Staff under 6 months show "Under 6 months". Tick several employees to do them in one go (**Assign CL for them**).
- **Assign CL** opens **Deduct days**, which turns the days an employee was marked **Absent**, **On Leave** or **Half Day** into Casual Leave, a **full day or a half day** each:
  1. **How many days at most?** Enter a number (or use − / +); half days are allowed (e.g. 2.5) and a half day counts 0.5. It is only the **most** that may be picked, never a deduction by itself, and it cannot be more than the employee has left. The bar at the top shows the 12 days (used, waiting, picked now, left) and "12 → 9.5 of 12 left" as dates are picked.
  2. **Detect and pick the dates.** Once the number is in, the system detects the month with a short animation ("Detecting attendance…": reading every day, finding the Absent, On Leave and Half Day days). It then shows how many days were Absent, On Leave and Half Day, and the days picked so far ("2.5/3"). The dates are listed under **"These are the dates on which <name> was marked Absent"**, **"… marked On Leave"** (with the leave, e.g. *Sick Leave*) and **"… marked Half Day"** (with the half worked and the punch times, e.g. *worked the morning (09:00-12:30)*), each a date to tick. Then **"Please select the dates you want to convert into Casual Leave (up to N days), then choose Full day or Half day for each"**, a **Leave type for each date** list, and the month as a calendar (absent rose, leave violet, half day amber, picked blue with a tick; a picked half day is half filled, left = first half, right = second half). Tick dates in the lists or the calendar. Each picked date appears in **Leave type for each date** with **Full day / First half / Second half** (with the clock time of each half on that day's shift) and an × to untick it.
     - A ticked date starts on the sensible choice: a full day for an Absent or On Leave day, and for a Half Day the half that was **not** worked (worked the morning → Second half). Giving the missed half of a Half Day makes it a full paid day.
     - A Half Day never offers the half that was worked (Casual Leave there would pay nothing); it offers the other half or a full day.
     - A day HR set by hand on the attendance pages offers a full day only.
     - Picking stops at the number: when only half a day is left, the next date is ticked as a half; a choice that would go past the number is greyed out; lowering the number drops the extra picks. The arrows move to another month of this year (one month at a time). A month with nothing to convert says so. A day that already has Casual Leave is never offered.
  3. **Reason** (required; kept with the change and shown in the history).
  **Assign CL to N dates** (with the days when halves are picked, e.g. "Assign CL to 3 dates (2.5 days)") saves. Only the picked dates become approved Casual Leave, as an approved Casual Leave always works: a full day is a paid Present day (1 shift); a half pays its half and the other half counts by the punches (worked = a full paid day, not worked = a paid half day). The balance goes down by the days picked. With several employees ticked, one number fills everyone (each can be changed) and each employee has a section to pick their own dates and leave types. Saving is all or nothing: if one employee's line cannot be saved, nothing is saved and that line says why.
- Dates before 2 Nov 2026 (for example October) can be picked: Casual Leave HR gives this way always uses the year's balance, whatever its date. On an **On Leave** day the original leave request is not changed; only the day's attendance and the Casual Leave balance are.
- **Change log** lists every round of the year, newest first: when, the employee, the dates given as Casual Leave (a half shows "1st half" / "2nd half"), the balance before and after, the reason and who did it, with a summary and an Excel export. A round is put right by deleting or rejecting that Casual Leave on the *Taken this month* / *Requests* tabs and correcting the day's attendance.
- The employee's balance and Casual Leave list in the mobile app and the Employee Web App include these days.
- **Payroll is not recalculated.** A month whose payroll was already generated (for example October) shows the new Casual Leave days only after HR generates that payroll again.
- Only this year's dates, up to today, can be given. A View Only login sees the balances and the log but cannot give Casual Leave.

### 5.11 Requests → HoD's and Notify (November 2026)

The **Requests** page (`/hr/requests`) has three tabs beside its title: **Requests** (the list as before), **HoD's** and **Notify** (`?tab=hods`, `?tab=notify`).

**HoD's** shows every active Department Head (made in User Management) with what is waiting for *their own* decision right now, counted exactly as their phone's Approvals tab counts it: four figures (HoDs, HoDs with pending, total pending, the oldest waiting), then one row per head with the **Total** and a column per kind of request (Leave, Permission, Casual Leave, Attendance, Missing Punch, On-Duty, Outpass, Compensation, Resignation; "—" where that head does not approve that kind). Search (a head, a department or an employee waiting on one), branch and department filters and *Only HoDs with pending*. Click a head to see every request waiting with them, grouped by kind, oldest first, with how long it has waited and **Open** (opens the request on the Requests tab). **Export** gives a PDF, an Excel file or a PNG image sheet of the board; **Share** opens the phone or computer's share sheet with the file (or downloads it and offers *Copy summary* for WhatsApp).

**Notify** sends every head with something pending their own reminder, automatically:
- **On / off**, one or more **times of day** (India time, up to 6) and the **days** (Monday to Saturday by default). A time is sent at most once a day, even after a server restart, and only if the server reaches it within 10 minutes. The next reminder and the last run are shown at the top.
- **Channels:** WhatsApp, Email and Mobile push, each with its own switch and a line saying whether it can work (for example "Email (SMTP) is not set up in Settings"). The WhatsApp wording can also be switched off on WhatsApp Control (*approvals*), the email on Gmail Control, the push on Mobile Messages.
- **Message:** the default is *"Dear {{name}}, You currently have some pending requests awaiting your approval in the UK Textiles HRMS application. Pending requests: {{pendingList}} Kindly review and approve the pending requests at the earliest. Regards, HR Team – UKT"*. `{{pendingList}}` becomes one line per kind with something pending ("• Leave Requests: 3"); `{{total}}` and `{{date}}` can be used too. The **Preview** shows each head's own message.
- **Send now** shows who will get what on which channel before anything goes, then follows the round until it is done. **Run history** lists every round (scheduled or sent now) and, head by head, what went out on each channel or why it was skipped (no phone number, no email address, no phone registered for notifications, a channel switched off).
- A head with nothing pending gets nothing. Changing the schedule or sending needs Edit on Requests and a login for all branches (the schedule is company-wide); a branch login sees its own branch's heads only.

The page needs migration `0140_hod_reminders`.

---

## 6. End-to-End Workflow Diagrams

---

### 6.1 Monthly Payroll Workflow

```mermaid
flowchart TD
    A([Month End Approaches]) --> B[HR syncs biometric attendance]
    B --> C{All attendance\ncorrect?}
    C -- No --> D[HR/Approver corrects\nmanual overrides]
    D --> B
    C -- Yes --> E[HR clicks Generate Payroll]
    E --> F{System calculates\nfor each employee}
    F --> G[Present Days]
    F --> H[LOP / Late Deductions]
    F --> I[Advance EMI Deductions]
    F --> J[PF / ESI / TDS]
    G & H & I & J --> K[Draft Payroll Created]
    K --> L[HR reviews each employee's pay]
    L --> M{All correct?}
    M -- No --> N[Fix attendance\nor advance records]
    N --> E
    M -- Yes --> O[HR Finalizes / Publishes Payroll]
    O --> P[Salary Slips generated as PDF]
    P --> Q{Distribution method}
    Q -- Email --> R[Slips emailed to employees]
    Q -- Download --> S[HR exports ZIP of all slips]
    Q -- Portal --> T[Employees download own slips]
    R & S & T --> U[Accounts makes bank transfer]
    U --> V[HR marks Payroll as Paid]
    V --> W([Cycle Complete])
```

---

### 6.2 Attendance Sync Workflow

```mermaid
flowchart TD
    A([Biometric Device]) -->|Employee punches finger| B[Raw punch record stored\nin device memory]
    B --> C{Sync triggered\nauto or manual}
    C -->|Manual| D[HR clicks Sync button]
    C -->|Auto| E[Scheduled sync runs]
    D & E --> F[System connects to device via\nconfigured IP/Port]
    F --> G[Pulls all new raw punches]
    G --> H[Processes punches per\nAttendance Mode]
    H -->|Strict Mode| I[Evaluate each day against\nshift window timings]
    H -->|Simple Mode| J[Compare first punch to\nhalf-shift cutoff time]
    I & J --> K[Mark each day:\nPresent / Half-Day / Absent / Late]
    K --> L[Late count updated]
    L --> M{Late free\nallowance exceeded?}
    M -- Yes --> N[Flag for salary deduction]
    M -- No --> O[No deduction yet]
    N & O --> P[Attendance register updated]
    P --> Q([Ready for payroll])
```

---

### 6.3 Leave Request Workflow

```mermaid
flowchart TD
    A([Employee]) -->|Opens mobile app| B[Submit leave request]
    B --> C[Specify: Type, Dates, Reason]
    C --> D{Department Approver\nassigned?}
    D -- Yes --> E[Notification sent to HOD's\nmobile app]
    E --> F{HOD decision}
    F -- Approve --> G[Status: Approved]
    F -- Reject --> H[Status: Rejected]
    F -- No action --> I[HR can override-approve\nfrom HR portal]
    D -- No --> I
    G --> J[Attendance auto-marked as 'On Leave'\nfor approved dates]
    H --> K[Employee notified of rejection]
    J --> L[Reflected in payroll\nas Leave Not LOP]
    K --> M([Employee can resubmit\nor accept decision])
```

> **Which dates can be requested?** An employee can only request dates in the current month (plus last month on the 1st to the 5th); a Missing Punch can never be in the future. The window does not apply to HR, but the HR portal can only add a Permission (*Leave & Holiday → Permissions → Add Permission*) or a Casual Leave (*Casual Leave → Eligibility Board → Apply CL*) for an employee; there is no Add Leave or Add Missing Punch screen, so a missed Leave day or punch is corrected as an attendance edit (*Attendance → Staff / Production Attendance → Employee Attendance Search*), which the Department Head must approve. See *5.2 Leave Management*.

---

### 6.4 On-Duty (Field Visit) Workflow

```mermaid
flowchart TD
    A([Employee]) -->|Mobile App| B[Submit On-Duty request\nwith destination\nroute tracking starts]
    B --> C[Status: Awaiting Department Head]
    C --> D{HOD reviews\nin mobile app}
    D -- Approve --> E[Status: Awaiting HR]
    D -- Reject --> F[Session Rejected\ntracking stops]
    D -- No action --> G{HR can\ndirectly approve}
    E --> H{HR reviews\nin Geo Attendance page}
    G --> H
    H -- Approve --> I[Status: Active]
    H -- Reject --> F
    I --> J[Employee punches IN via mobile\nwith selfie + GPS]
    J --> K[Punch Verification created]
    K --> L[HR reviews selfie + GPS\nin Punch Verifications tab]
    L -- Approve --> M[Punch verified]
    L -- Reject --> N[Punch rejected]
    M --> O{4th punch\napproved?}
    O -- Yes --> P[Session auto-completes]
    O -- No --> Q[Employee continues\nIN-OUT punches]
    Q --> J
    P --> R([Session: Completed])
```

**An On-Duty day counts as worked only when all three are true:** the employee submitted the On-Duty request, **HR approved it** (the Department Head's approval alone never completes it: a pipeline in Approval Workflow Control that lets the Department Head, or an "HOD or HR" step, finish an On-Duty request is refused, and one saved earlier falls back to the default), and the **punches are there and HR approved them**. Until then the payroll calendar does not show the day as Present: it shows *On-Duty request awaiting approval*, *On-Duty request rejected*, *On-Duty approved; no punches yet* or *On-Duty approved; punches await HR* (dashed teal, "On-Duty not verified"), and only *On-Duty approved and punched* is counted as worked.


---

### 6.5 Advance / Loan Workflow

```mermaid
flowchart TD
    A[HR creates advance record] --> B{Advance Type}
    B -- General Advance --> C[Single lump-sum amount]
    B -- Term Loan --> D[Loan with EMI schedule]
    C & D --> E[Status: Pending Approval]
    E --> F{HR Admin decision}
    F -- Reject --> G[Status: Rejected\nNo further action]
    F -- Approve --> H[Status: Approved / Active]
    H --> I{Advance Type}
    I -- General --> J[Deducted in\nnext payroll run]
    I -- Term Loan --> K[Repayment schedule\nauto-generated]
    K --> L[Each month's payroll\nauto-includes EMI deduction]
    J --> M{Fully repaid?}
    L --> M
    M -- No --> N[Next payroll cycle\nprocesses next installment]
    N --> L
    M -- Yes --> O[Status: Completed]
    O --> P([Advance record archived\nin Completed tab])
```

---

## 7. Key Concepts Explained

### What is LOP (Loss of Pay)?
LOP means a day is deducted from the employee's salary because they were absent without an approved leave. If an employee takes 2 days off without prior leave approval, those 2 days are LOP days and their salary is reduced proportionally (e.g., Basic ÷ 30 × 2 LOP days = deduction amount).

### What is the Difference Between Leave and WP (Without Permission)?
- **Leave:** Employee submitted a formal request, it was approved. No salary penalty (unless leave balance is exhausted).
- **WP (Without Permission):** Employee was absent with no prior approval. Treated more strictly — may have a separate deduction slab that kicks in faster.

### What is a Payroll Session?
One complete pay cycle for one month. It progresses through: Not Generated → Generated (Draft) → Published (Finalized) → Paid.

### What is Biometric Sync?
The automatic process of pulling punch-in/punch-out records from fingerprint devices over the network and converting them into attendance records. Must be done before payroll generation.

### What is a Shift Segment (Production)?
For production/factory workers, the workday is divided into segments (First Half, Second Half, Extra). Workers are paid per segment attended, not per full day. This allows precise, fair payment even if a worker only attends part of a shift.

### What is On-Duty?
When an employee leaves the office to visit a client, supplier, or another site for work purposes, they submit an "On-Duty" request. This differs from Leave — the employee is working but not at the office. Their attendance is still marked as Present, and GPS tracking verifies their location.

### What is a Department Approver (HOD)?
An employee — usually a team leader or department head — designated to approve leave/permission requests from their team via the mobile app. They do not have HR portal login access; they only act through the mobile app Approvals tab.

### What is a View-Only Permission?
When an HR user's permission for a specific module is set to "View Only," they can see all the data in that module but all action buttons (Add, Edit, Delete, Generate, etc.) are disabled. A yellow banner at the top of the page indicates this.

---

## 8. Common Tasks — Step by Step

### Task: Adding a New Employee
1. Go to **HR Portal → Employees**.
2. Click **Add Employee** (top right).
3. Fill in all required fields (marked with red asterisk *): Name, Employee Code, Department, Date of Joining, Basic Salary.
4. Upload documents (Aadhaar, PAN, Photo).
5. Click **Save**.
6. Go back to the employee list and verify the new record appears.
7. If this employee will use biometric attendance, ensure their fingerprint is enrolled in the device.

---

### Task: Correcting an Incorrect Attendance Record
1. Go to **HR Portal → Attendance**.
2. Select the correct Month and Year.
3. Find the employee in the list.
4. Click the specific date cell that shows incorrect data.
5. Change the status (e.g., from Absent to Present).
6. Enter a reason for the override.
7. Click **Save**.
8. The payroll calculation for that month will now use the corrected value.

---

### Task: Processing Monthly Payroll (Staff)
1. Confirm the month's attendance is complete and synced.
2. Go to **Staff Payroll**.
3. Click **Generate Payroll**, select the Month and Year, and confirm.
4. Wait for the generation to complete (this may take a few seconds).
5. Review each employee's row — check the Present Days, LOP, Deductions, and Net Pay.
6. If any row looks wrong, fix the underlying attendance and regenerate.
7. Click **Finalize / Publish** to lock the payroll.
8. Use **Bulk Export Slips** to download all PDF salary slips.
9. After payment, click **Mark as Paid**.

---

### Task: Approving an Advance Request
1. Go to **HR Portal → Settlement**.
2. The **Pending Approval** tab shows all new advance requests.
3. Click on a request card to open the detail drawer.
4. Review the employee info, advance type, amount, and purpose.
5. Click **Approve** to approve (this auto-generates the repayment schedule if it's a term loan).
6. Click **Reject** to decline.

---

### Task: Setting Up a New Department Approver
1. Go to **HR Portal → User Management**.
2. Click **Create User**.
3. Search for the employee's name or code.
4. Check which approval types they should handle.
5. Click **Add User**.
6. In the user list, click on the newly created user.
7. In the detail dialog, click **Add department** and select the departments they cover.
8. Tell the employee to log into the mobile app — they will now see an Approvals tab.

---

### Task: Running a Manual Backup
1. Go to **HR Portal → Settings → Backup**.
2. Click **Run Backup Now**.
3. A backup file will be created on the server.
4. If Google Drive is configured and enabled, it will also upload a copy there.
5. Verify the backup appears in the "Recent Backups" list with the current date.

---

## 9. What You Should and Should Not Do

### ✅ DO

| Section | Best Practice |
|---------|--------------|
| **Attendance** | Sync biometric data daily. Don't let it fall behind more than a few days. |
| **Payroll** | Always review the draft payroll before finalizing. Spot-check a few employees manually. |
| **Employees** | Keep employee records updated whenever personal or professional details change. |
| **Advances** | Always set a realistic repayment schedule — one that fits within the employee's monthly net salary. |
| **Settings** | Test document templates with the **Preview** button before saving changes. |
| **Backup** | Enable scheduled backups. Keep at least 7–14 days of backup history. |
| **User Management** | Assign departments to approvers immediately after creating them. |
| **Geo Attendance** | Investigate any "Simulated Location" alerts before approving that punch. |

### ❌ DO NOT

| Section | Avoid This |
|---------|-----------|
| **Attendance** | Do not change attendance records without a documented reason. Every override is logged. |
| **Attendance** | Do not generate payroll before syncing the last day's biometric data. |
| **Employees** | Do not delete employee records — always mark them Inactive. |
| **Employees** | Do not assign the same Employee Code to two different people, ever. |
| **Payroll** | Do not generate payroll twice for the same month — always check if it's already been generated. |
| **Payroll** | Do not finalize payroll if you're unsure about any record. Re-check first. |
| **Advances** | Do not approve advances where the EMI exceeds what the employee can afford. |
| **Settings** | Do not change payroll settings (PF & ESI rules, pay components) mid-month if payroll is not yet generated. |
| **Backup** | Do not restore from a backup unless it is truly necessary — it will erase all data created after the backup date. |
| **User Management** | Do not give Department Approver access to employees who haven't been briefed. |

---

## 10. Onboarding Checklist for New Users

### For a New HR Staff Member (First Day)
- [ ] Get your login credentials from the Admin/Super Admin.
- [ ] Log in and note which modules you have access to (some may be View Only — that's fine).
- [ ] Go to **Employees** and familiarize yourself with how employee records are structured.
- [ ] Go to **Attendance** and observe how the monthly grid looks.
- [ ] Ask your Admin which day of the month payroll is generated and what your role is in that process.
- [ ] Read through the **Late Detection** policy in Settings so you understand how deductions work.
- [ ] Ask which biometric devices are in use and how to check the sync status.

### For a New Department Approver (First Day on Mobile App)
- [ ] Get the mobile app installed on your phone.
- [ ] Log in using your regular employee credentials.
- [ ] Go to the **Approvals** tab — you should see requests from your assigned department.
- [ ] Understand that your approvals affect payroll — only approve genuine requests.
- [ ] Respond to requests promptly — pending requests block HR from closing the monthly process.
- [ ] If you see requests from employees NOT in your department, contact HR — your assignments may need adjustment.

### For a New Employee (First Day — Self-Service Portal)
- [ ] Get your login credentials from HR.
- [ ] Log in at the company web address and confirm you see the Employee Dashboard.
- [ ] Verify your attendance activity graph shows your attendance correctly.
- [ ] Download the mobile app (if provided by HR) for submitting leave requests.
- [ ] Locate your most recent salary slip in the **Salary** section.
- [ ] Review your **Profile** for any errors and report them to HR.

---

### System at a Glance — Quick Reference Card

| I want to... | Go to... |
|-------------|---------|
| See today's overall attendance | HR Dashboard |
| Add a new employee | Employees → Add Employee |
| Fix an attendance record | Attendance → select month → click cell |
| Run payroll for this month | Staff Payroll → Generate; Production Payroll → **Weekly** → Generate (BiWeekly / Monthly only finalize and pay) |
| Download all salary slips | Staff Payroll → Bulk Export |
| Approve an advance request | Settlement → Pending Approval tab |
| Check who is on field duty today | Geo Attendance (sidebar) → Live Map |
| Approve an On-Duty request | Geo Attendance (sidebar) → On-Duty Approvals |
| Replay where an employee went | Geo Attendance → Journey History → Journey simulation |
| See which departments are understaffed | Recruitment Dashboard |
| Give a team leader approval powers | User Management → Create User |
| Change how late attendance is penalized | Settings → Late Detection |
| Give staff compensation for extra hours or Sunday / holiday work | Compensation → OT Detection / Compensation Leave |
| See who benefited from compensation this week or month | Compensation → History & Reports |
| Change a compensation rule, or switch a compensation feature on or off | Settings → Compensation |
| Set up a new fingerprint device | Settings → Devices |
| Backup all data now | Settings → Backup → Run Backup Now |

---

*This document covers the functional workflow of the UK Textiles ERP system as of the current version. For technical setup and deployment, see `backend.md`, `frontend.md`, `deployment-guide.md`, and `clouddeployment.md`. For technical support or system configuration beyond what is described here, contact the system administrator.*
