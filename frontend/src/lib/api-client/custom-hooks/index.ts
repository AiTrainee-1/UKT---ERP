// All hand-written API hooks, grouped by domain. Import from "@/lib/api-client/custom-hooks"
// (or the "@/lib/api-client" barrel) exactly as before -the split is organisational.
export * from "./shared";
export * from "./accounts";
export * from "./approval";
export * from "./attendance";
export * from "./biometric";
export * from "./device-status";
export * from "./device-control";
export * from "./chat";
export * from "./compensation";
export * from "./compensation-settings";
// OT Detection claims for an employee (the compensation claim workflow, 2026-11-19)
export * from "./compensation-ot-claims";
// Claims of every kind, the balance (earned / used / waiting / available), the ledger and the Raise month strip (2026-11-19)
export * from "./compensation-claims";
// Birthday Compensation on a chosen date (2026-11-25): a worked birthday's 1.00 day placed in the birthday month
export * from "./birthday-compensation";
// Compensation days on a date HR chooses (2026-11-28): Shift / OT / Sunday / Holiday work compensation or the balance
export * from "./compensation-placement";
// OT compensation on a chosen date (2026-11-30): Type 1 allowances and Type 2 shift values as one employee's balance items,
// assigned by HR on a date (applies at once)
export * from "./compensation-ot-balance";
export * from "./documents";
export * from "./gate";
// Gate Pass / Visitors / Tea Break rebuild (2026-11-18): one file per slice, the record row the gate pages share
export * from "./gate-records";
export * from "./gate-admin";
export * from "./gate-monitor";
export * from "./gate-inout";
export * from "./visitor-admin";
export * from "./reception-admin";
export * from "./tea-break-admin";
export * from "./geo";
export * from "./geo-tracking";
export * from "./geo-day-map";
export * from "./growth";
export * from "./organization";
export * from "./payroll";
export * from "./pf-esi";
export * from "./pf-esi-settings";
export * from "./production-cycles";
// The Production Payroll pages (2026-12-03): Confirm, Hold / New Joiners / Skipped / Not Included, payment batches
export * from "./production-payroll-pages";
// Weekly source of truth (2026-12-04): the Weekly page generates every category; BiWeekly / Monthly consolidate windows
export * from "./production-consolidation";
export * from "./production-tiffin";
export * from "./production-shift-rules";
export * from "./production-shifts";
export * from "./shared-endpoints";
export * from "./payroll-insights";
export * from "./payroll-month";
// The Staff Payroll pages (2026-12-03): Hold / New Joiners / Skipped / Not Included lists, bulk Hold / Add / Move
export * from "./staff-payroll-pages";
// Staff Payroll -> Payroll -> Rules: Automatic Payroll Generation (2026-12-03): settings, run history, Run now
export * from "./payroll-auto-generation";
// Staff Payroll's "Not included" view (2026-11-20): every employee not in the month's payroll, with the reason
export * from "./payroll-not-included";
// Staff Payroll's Payslip tab (2026-11-20): the month's payroll employees only, with the full payslip breakdown
export * from "./staff-payslips";
// The Excess tab of Staff Payroll (2026-11-20): amounts HR adds to / takes off the month's earned salary, with history
export * from "./payroll-excess";
// The standalone Salary Slip page (/hr/salary-slip, 2026-11-20): slips for any employee, statement, bank file, Hold
export * from "./salary-slip-center";
// The Missed Payroll page (/hr/missed-payroll, 2026-11-23): employees the regular payroll missed; Generate, Clear, Done, Paid
export * from "./missed-payroll";
// Loan & Advance -> Emergency Term Loan (2026-12-05): HR-only loans, 1-12 monthly EMIs, forwarding marks, payments, rules
export * from "./emergency-loans";
export * from "./recruitment";
export * from "./reports";
export * from "./requests";
export * from "./casual-leave-policy";
// Settings -> Auto-Reject Requests (2026-11-24): waiting requests rejected after N days, nightly and by Run now
export * from "./request-auto-reject";
export * from "./shifts";
export * from "./system";
export * from "./whatsapp";
export * from "./mobile-messages";
export * from "./gmail";
export * from "./sms-control";
export * from "./hod-reminders";
export * from "./attendance-notify";
export * from "./support";
export * from "./md";
export * from "./md-admin";
// Employees -> Factory Employees (2026-11-20): drivers, housekeeping, chefs, security; their labels and the list
export * from "./factory-employees";
// Employees -> Investigation (2026-11-23): employees away 15 / 30+ days in a row, Keep active / Mark inactive, Auto Trigger
export * from "./employee-investigation";
// Employee Enquiries (2026-11-24): the mobile app's questions to HR, handled as a to-do list
export * from "./enquiries";
// The Shared HR Automation Engine (Phase 1, 2026-11-28): logged emails (compose / preview / resend), the email queue,
// letter templates, issued letters, activity, its settings and the public portal's OTP gate
export * from "./hr-automation";
// Staff Onboarding Automation (Phase 2, 2026-11-28): candidates, verification, employment, letters, the final insert, its
// settings and the candidate portal's calls (built on the HR Automation engine above)
export * from "./onboarding";
// Staff Resignation & Offboarding Automation (Phase 3, 2026-11-28): resignations from submission to separation, notice,
// clearance, exit interview, full & final settlement, exit documents, its settings and the exit / clearance portals' calls
export * from "./offboarding";
// Company Vehicle (2026-11-28): the fleet, temporary trips and permanent assignments, service & maintenance, drivers,
// reports with Excel / PDF exports, categories and settings (/api/vehicles/)
export * from "./vehicles";
// Account Management -> Vehicle portal logins (2026-11-28): the Company Vehicle portal's own logins
export * from "./vehicle-portal-accounts";
// Recruitment & Workforce (Phase 4, 2026-11-30), part B: the public careers pages, Resume Screening's AI, Settings ->
// Recruitment and the MD's list of hiring requirements
export * from "./recruitment-careers";
// Recruitment & Workforce (Phase 4, 2026-11-30), part A: headcount (Required Roles), hiring requirements, job openings,
// applicants with their screening and interviews, the start of Staff Onboarding and the dashboard's new figures
export * from "./recruitment-workforce";
// Employees -> Contractor Employees (2026-12-01): contractors, their workers (not employees), biometric enrolment and the
// daily present / absent headcount (/api/contract-workforce/)
export * from "./contract-workforce";
