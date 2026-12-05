import { lazy, Suspense } from "react";
import { Switch, Route, Router as WouterRouter, useLocation, Redirect } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import ConnectivityOverlay from "@/components/ConnectivityOverlay";
import { AuthProvider, useAuth, canViewRoute } from "@/contexts/AuthContext";
import { moduleForPath } from "@/lib/permission-modules";
import { ApiError, ResponseParseError } from "@/lib/api-client/custom-fetch";
import { toast } from "@/hooks/use-toast";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { BiometricSyncProvider } from "@/contexts/BiometricSyncContext";
import GlobalSyncBanner from "@/components/GlobalSyncBanner";
import { PayrollGenerationProvider } from "@/contexts/PayrollGenerationContext";
import GlobalPayrollBanner from "@/components/GlobalPayrollBanner";
import { SalarySlipBulkProvider } from "@/contexts/SalarySlipBulkContext";
import GlobalSalarySlipBulkBanner from "@/components/GlobalSalarySlipBulkBanner";
import { WhatsAppBulkProvider } from "@/contexts/WhatsAppBulkContext";
import GlobalWhatsAppBulkBanner from "@/components/GlobalWhatsAppBulkBanner";
import { ResumeScreeningProvider } from "@/contexts/ResumeScreeningContext";
import GlobalResumeScreeningBanner from "@/components/GlobalResumeScreeningBanner";
import { CircleLoader } from "@/components/ui/CircleLoader";
import NotFound from "@/pages/not-found";
import ServerError from "@/pages/ServerError";
import ErrorBoundary from "@/components/status/ErrorBoundary";

// The MD's AI assistant (its panel, framer-motion, the mascot) is only ever shown to the Managing Director, so nobody
// else downloads it: it loads the first time an MD session is open (see AssistantGate below).
// It sits outside the ErrorBoundary, so a chunk that fails to download renders nothing instead of taking the app down.
const AssistantHost = lazy(() =>
  import("@/components/md/assistant/AssistantHost").catch(() => ({ default: () => null })),
);

// Public pages
import Landing from "@/pages/Landing";
import LoginSelect from "@/pages/LoginSelect";
// Its own chunk: the WebGL orb (ogl) and the gsap text effects are only needed on the HR sign-in screen.
const HrLogin = lazy(() => import("@/pages/HrLogin"));
import EmployeeLogin from "@/pages/EmployeeLogin";
const ErpLogin = lazy(() => import("@/pages/ErpLogin"));
const SetPassword = lazy(() => import("@/pages/SetPassword"));
const JobApply = lazy(() => import("@/pages/JobApply"));
const DatabaseOffline = lazy(() => import("@/pages/DatabaseOffline"));
const OutpassGate = lazy(() => import("@/pages/gate/OutpassGate"));
const VisitorGate = lazy(() => import("@/pages/gate/VisitorGate"));
const ReceptionLogin = lazy(() => import("@/pages/gate/ReceptionLogin"));
const ReceptionConsole = lazy(() => import("@/pages/gate/ReceptionConsole"));
const GateMonitorLogin = lazy(() => import("@/pages/gate/monitor/GateMonitorLogin"));
const GateMonitorConsole = lazy(() => import("@/pages/gate/monitor/GateMonitorConsole"));
const ReceptionSignIn = lazy(() => import("@/pages/gate/reception/ReceptionSignIn"));
// the Company Vehicle portal (2026-11-28): its own sign-in and the vehicle pages in a frame of their own
const VehicleLogin = lazy(() => import("@/pages/vehicle-portal/VehicleLogin"));
const VehiclePortal = lazy(() => import("@/pages/vehicle-portal/VehiclePortal"));

// Managing Director portal (executive analytics; only the account flagged MD gets in -see ProtectedRoute)
// The MD's copies of the HR pages (Dashboard, Employees, Attendance, ...) with their Insights: one app, see lib/md/embed.ts
const MdHrApp = lazy(() => import("@/components/md/MdHrApp"));
const MdPayroll = lazy(() => import("@/pages/md/MdPayroll"));
const MdReports = lazy(() => import("@/pages/md/MdReports"));
const MdRecruitment = lazy(() => import("@/pages/md/MdRecruitment"));
const MdActivity = lazy(() => import("@/pages/md/MdActivity"));
const MdApprovals = lazy(() => import("@/pages/md/MdApprovals"));
const MdResignations = lazy(() => import("@/pages/md/MdResignations"));
const MdRequisitions = lazy(() => import("@/pages/md/MdRequisitions"));
const MdSettlement = lazy(() => import("@/pages/md/MdSettlement"));
const MdCommunications = lazy(() => import("@/pages/md/MdCommunications"));

// HR pages
const HrDashboard = lazy(() => import("@/pages/hr/Dashboard"));
const HrAnalytics = lazy(() => import("@/pages/hr/Analytics"));
// Analytics, one page per type (2026-12-04); the bare /hr/analytics (and the old ?tab= links) redirects to one of them
const HrStaffAnalytics = lazy(() => import("@/pages/hr/analytics/StaffAnalytics"));
const HrProductionAnalytics = lazy(() => import("@/pages/hr/analytics/ProductionAnalytics"));
const Employees = lazy(() => import("@/pages/hr/Employees"));
const NewEmployee = lazy(() => import("@/pages/hr/NewEmployee"));
const BulkUploadEmployees = lazy(() => import("@/pages/hr/BulkUploadEmployees"));
const ManualPunchImport = lazy(() => import("@/pages/hr/ManualPunchImport"));
const PunchView = lazy(() => import("@/pages/hr/PunchView"));
const PunchViewHistory = lazy(() => import("@/pages/hr/PunchViewHistory"));
const AttendanceEdit = lazy(() => import("@/pages/hr/AttendanceEdit"));
const BiometricDeviceStatus = lazy(() => import("@/pages/hr/BiometricDeviceStatus"));
const DeviceControl = lazy(() => import("@/pages/hr/DeviceControl"));
const EmployeeDetail = lazy(() => import("@/pages/hr/EmployeeDetail"));
const EditEmployee = lazy(() => import("@/pages/hr/EditEmployee"));
const Leave = lazy(() => import("@/pages/hr/Leave"));
const StaffPayroll = lazy(() => import("@/pages/hr/StaffPayroll"));
const StaffPayrollDetails = lazy(() => import("@/pages/hr/payroll-details/StaffPayrollDetails"));
const ProductionPayrollDetails = lazy(() => import("@/pages/hr/payroll-details/ProductionPayrollDetails"));
const HrNotifications = lazy(() => import("@/pages/hr/Notifications"));
const Interviews = lazy(() => import("@/pages/hr/Interviews"));
const RecruitmentDashboard = lazy(() => import("@/pages/hr/recruitment/RecruitmentDashboard"));
const NewJoinees = lazy(() => import("@/pages/hr/recruitment/NewJoinees"));
const RequiredRoles = lazy(() => import("@/pages/hr/recruitment/RequiredRoles"));
const ResumeScreening = lazy(() => import("@/pages/hr/recruitment/ResumeScreening"));
const Documents = lazy(() => import("@/pages/hr/recruitment/Documents"));
// Recruitment -> Settings (2026-11-28): letter / email templates, the automation settings and the email log
const RecruitmentSettings = lazy(() => import("@/pages/hr/recruitment/settings/RecruitmentSettings"));
// Recruitment -> Staff Onboarding (Phase 2, 2026-11-28): the module's tabs and one candidate's page
const StaffOnboarding = lazy(() => import("@/pages/hr/recruitment/onboarding/OnboardingPage"));
// Staff Offboarding (Phase 3, 2026-11-28): /hr/resignation/<tab> and /requests/<id>/<tab> (the old Recruitment ->
// Resignations page now redirects there)
const StaffOffboarding = lazy(() => import("@/pages/hr/recruitment/offboarding/ResignationPage"));
// Recruitment & Workforce (Phase 4, 2026-11-30): hiring requirements, job openings and applicants (tabs in the path, one
// record's page under each)
const HiringRequirements = lazy(() => import("@/pages/hr/recruitment/workforce/requirements/RequirementsPage"));
const JobOpenings = lazy(() => import("@/pages/hr/recruitment/workforce/openings/OpeningsPage"));
const RecruitmentApplicants = lazy(() => import("@/pages/hr/recruitment/workforce/applicants/ApplicantsPage"));
// Company Vehicle (2026-11-28): /hr/vehicles/<tab> and one vehicle's profile /hr/vehicles/fleet/<id>/<tab>
const CompanyVehicles = lazy(() => import("@/pages/hr/vehicles/VehiclesPage"));
const Attendance = lazy(() => import("@/pages/hr/Attendance"));
const AttendanceReportLog = lazy(() => import("@/pages/hr/AttendanceReportLog"));
const ProductionReportLog = lazy(() => import("@/pages/hr/ProductionReportLog"));
const AttendanceNotify = lazy(() => import("@/pages/hr/AttendanceNotify"));
const OutpassVisitors = lazy(() => import("@/pages/hr/OutpassVisitors"));
const Departments = lazy(() => import("@/pages/hr/Departments"));
const Designations = lazy(() => import("@/pages/hr/Designations"));
const Branches = lazy(() => import("@/pages/hr/Branches"));
const ManageShift = lazy(() => import("@/pages/hr/ManageShift"));
const LeaveHoliday = lazy(() => import("@/pages/hr/LeaveHoliday"));
const ApprovedRequests = lazy(() => import("@/pages/hr/ApprovedRequests"));
const Enquiries = lazy(() => import("@/pages/hr/Enquiries"));
const ProductionPayrollWeekly = lazy(() => import("@/pages/hr/ProductionPayrollWeekly"));
const ProductionPayrollBiweekly = lazy(() => import("@/pages/hr/ProductionPayrollBiweekly"));
const ProductionPayrollMonthly = lazy(() => import("@/pages/hr/ProductionPayrollMonthly"));
const ProductionEmployees = lazy(() => import("@/pages/hr/ProductionEmployees"));
const FactoryEmployees = lazy(() => import("@/pages/hr/FactoryEmployees"));
// Employees -> Contractor Employees (2026-12-01): contractors, their workers, device enrolment, daily present / absent
const ContractorEmployees = lazy(() => import("@/pages/hr/ContractorEmployees"));
const EmployeeInvestigation = lazy(() => import("@/pages/hr/EmployeeInvestigation"));
const Settlement = lazy(() => import("@/pages/hr/Settlement"));
const SalarySlipCenter = lazy(() => import("@/pages/hr/SalarySlipCenter"));
const MissedPayroll = lazy(() => import("@/pages/hr/MissedPayroll"));
const Compensation = lazy(() => import("@/pages/hr/Compensation"));
const Reports = lazy(() => import("@/pages/hr/Reports"));
const CustomReportBuilder = lazy(() => import("@/pages/hr/report-center/customise/CustomReportBuilderPage"));
// Forms - employee data collection & verification (2026-12-01): the tabs, the builder and a submission's review
const FormsCreation = lazy(() => import("@/pages/hr/forms-creation/FormsCreationPage"));
const UserManagement = lazy(() => import("@/pages/hr/UserManagement"));
const ManagerDetail = lazy(() => import("@/pages/hr/ManagerDetail"));
const AccountManagement = lazy(() => import("@/pages/hr/AccountManagement"));
const AccountManagementMaster = lazy(() => import("@/pages/hr/AccountManagementMaster"));
const ActivityLogs = lazy(() => import("@/pages/hr/ActivityLogs"));
const AssistantActivity = lazy(() => import("@/pages/hr/AssistantActivity"));
const LoginDevices = lazy(() => import("@/pages/hr/LoginDevices"));
const MobileAppLogin = lazy(() => import("@/pages/hr/MobileAppLogin"));
const WhatsAppControl = lazy(() => import("@/pages/hr/WhatsAppControl"));
const GmailControl = lazy(() => import("@/pages/hr/GmailControl"));
const SmsControl = lazy(() => import("@/pages/hr/SmsControl"));
const PhoneNotifyControl = lazy(() => import("@/pages/hr/PhoneNotifyControl"));
const Settings = lazy(() => import("@/pages/hr/Settings"));
const Promotion = lazy(() => import("@/pages/hr/Promotion"));
const Increment = lazy(() => import("@/pages/hr/Increment"));
const StaffIncrementPage = lazy(() => import("@/pages/hr/increment/StaffPage"));
const ProductionIncrementPage = lazy(() => import("@/pages/hr/increment/ProductionPage"));
const SalaryApproval = lazy(() => import("@/pages/salary-approval/SalaryApproval"));
// Bonus Management (2026-12-04): the hub and one page per category (pages/hr/bonus/routes.ts)
const BonusHub = lazy(() => import("@/pages/hr/bonus/BonusHub"));
const BonusCategoryPage = lazy(() => import("@/pages/hr/bonus/BonusCategoryPage"));
const IdCards = lazy(() => import("@/pages/hr/IdCards"));
const CasualLeave = lazy(() => import("@/pages/hr/CasualLeave"));
const MissingPunch = lazy(() => import("@/pages/hr/MissingPunch"));
const GeoAttendance = lazy(() => import("@/pages/hr/GeoAttendance"));
const AttendancePunchSearch = lazy(() => import("@/pages/hr/AttendancePunchSearch"));
const HrChat = lazy(() => import("@/pages/hr/Chat"));
const VerifyEmployee = lazy(() => import("@/pages/VerifyEmployee"));
// Auditor Review Portal (2026-11-27): public, opened from the e-mailed review link (no HRMS login)
const AuditorReview = lazy(() => import("@/pages/auditor-review/AuditorReview"));
// the "test" portal link of the HR Automation Engine (2026-11-28): tries the one-time-code screens, no sign-in
const PortalTestPage = lazy(() => import("@/components/hr-automation/portal/PortalTestPage"));
// the candidate onboarding portal (Phase 2, 2026-11-28): the e-mailed token and an emailed code are the key, no sign-in
const OnboardingPortal = lazy(() => import("@/pages/onboarding-portal/OnboardingPortal"));
// the offboarding portals (Phase 3, 2026-11-28): the employee's exit portal (also after leaving), a department's
// clearance and an outside settlement reviewer; the e-mailed token and an emailed code are the key, no sign-in
const OffboardingPortal = lazy(() => import("@/pages/offboarding-portal/OffboardingPortal"));
const ExitClearancePortal = lazy(() => import("@/pages/offboarding-portal/ExitClearancePortal"));
const SettlementReviewPortal = lazy(() => import("@/pages/offboarding-portal/SettlementReviewPortal"));
// the public careers pages (Phase 4, 2026-11-30): published job openings and their apply form, no sign-in
const CareersPage = lazy(() => import("@/pages/careers/CareersPage"));
const CareerOpeningPage = lazy(() => import("@/pages/careers/CareerOpeningPage"));
// an employee's data form (2026-12-01): the link's token, then the employee code + date of birth, no sign-in
const PublicFormPage = lazy(() => import("@/pages/public-form/PublicFormPage"));

// Employee pages
const EmployeeDashboard = lazy(() => import("@/pages/employee/Dashboard"));
const EmployeeProfile = lazy(() => import("@/pages/employee/Profile"));
const EmployeeSalary = lazy(() => import("@/pages/employee/Salary"));
const EmployeeLeave = lazy(() => import("@/pages/employee/Leave"));
const EmployeeNotifications = lazy(() => import("@/pages/employee/Notifications"));

// ERP pages
import {
  ErpDashboard,
  ProductionPlanning,
  Merchandising,
  PurchaseManagement,
  InventoryManagement,
  FabricManagement,
  AccessoriesManagement,
  OrderManagement,
  Sampling,
  QualityControl,
  Cutting,
  Sewing,
  Finishing,
  Packing,
  ShipmentManagement,
  VendorManagement,
  CustomerManagement,
  Finance,
  ErpReports,
  ErpSettings,
} from "@/pages/erp/ErpPlaceholder";
// /md/settlement -> /md/loan-advance (tiny, so imported directly rather than lazily)
import LegacySettlementRedirect from "@/pages/md/settlement/LegacyRedirect";
// /hr/recruitment/resignations -> /hr/resignation/requests (pure address helpers, tiny)
import { legacyTarget as legacyResignationsTarget } from "@/pages/hr/recruitment/offboarding/routes";
// Loan & Advance's addresses and where the old Settlement ones go (no imports of its own, so not lazily)
import {
  LEGACY_SETTLEMENT_BASE,
  LOAN_ADVANCE_BASE,
  LOAN_ADVANCE_BASE_ENCODED,
  legacySettlementTarget,
} from "@/pages/hr/settlement/routes";

// Retry a failed query once, and only when the request never got an answer (offline, DNS, a dropped connection). An
// HTTP error is the server's answer: a 4xx fails the same way again, and a 5xx/504 means the single worker is already
// overloaded, so a retry would only double its load. A body that could not be read (ResponseParseError) is an answer too.
function retryNetworkFailureOnce(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1) return false;
  return !(error instanceof ApiError || error instanceof ResponseParseError);
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: retryNetworkFailureOnce,
      staleTime: 30_000,
    },
    mutations: {
      onError: (error) => {
        // Centralized so pages don't each need to special-case a view-only
        // role's blocked write -see backend/api/permission_middleware.py,
        // which is the actual enforcer this is just explaining.
        if (error instanceof ApiError && error.status === 403 && (error.data as any)?.error === "permission_denied") {
          toast({
            title: "View-only access",
            description: "You have view-only access to this section.",
            variant: "destructive",
          });
        }
      },
    },
  },
});

function ProtectedRoute({
  component: Component,
  allowedRoles,
}: {
  component: React.ComponentType;
  allowedRoles: ("hr" | "employee" | "erp")[];
}) {
  const { isAuthenticated, isLoading, user } = useAuth();
  const [location, navigate] = useLocation();

  if (isLoading) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ background: "linear-gradient(135deg, #f0f5fa 0%, #e8f2f8 50%, #eef4fc 100%)" }}
      >
        {/* The boot screen -what a full reload (F5) shows while the session
            is being restored. Same loader as the rest of the portal, with
            the mark, so a hard refresh looks like the app starting rather
            than like a different product. */}
        <CircleLoader logo texts={["UK Textiles", "HR Portal", "Loading"]} />
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    navigate("/");
    return null;
  }

  // Where an HR sign-in belongs when the page it asked for is not for it: the MD's own portal, else the dashboard.
  const hrHome = user.isMd ? "/md/dashboard" : "/hr/dashboard";

  if (!allowedRoles.includes(user.role as any)) {
    navigate(user.role === "hr" ? hrHome : "/employee/dashboard");
    return null;
  }

  // The executive portal belongs to the Managing Director alone (the API refuses anyone else; this just avoids a dead
  // page). Boundary-matched so a future "/mdx" can never be caught by accident.
  if ((location === "/md" || location.startsWith("/md/")) && !user.isMd) {
    navigate("/hr/dashboard");
    return null;
  }

  // Account Management is admin-only, independent of Role.permissions.
  if (location.startsWith("/hr/account-management") && !user.isSuperAdmin) {
    navigate(hrHome);
    return null;
  }

  // Activity Logs is the company-wide audit trail -admin-only, like
  // Account Management, and independent of Role.permissions. Branch users
  // do not review their own audit trail; that is an oversight tool.
  if (location.startsWith("/hr/activity-logs") && !user.isSuperAdmin) {
    navigate(hrHome);
    return null;
  }

  // HR Assistant activity: the Super Admin and HR Managers only (the API checks the same, from the database).
  if (location.startsWith("/hr/assistant-activity") && !user.isSuperAdmin && user.category !== "hr_manager") {
    navigate(hrHome);
    return null;
  }

  // ...and its Master page is narrower still: the single ADMIN_USERNAME
  // account, not every super admin. Hiding an account would be pointless if
  // any other admin could come here and unhide it. The API enforces the same
  // rule (auth.require_master_admin) -this only avoids a dead page.
  if (location.startsWith("/hr/account-management/master") && !user.isMasterAdmin) {
    navigate("/hr/account-management");
    return null;
  }

  // Defense in depth -the API is the authoritative 403 for a hidden module,
  // this just avoids flashing a broken page if a restricted user hits the
  // URL directly (e.g. from a stale bookmark after their access changed).
  const moduleKey = moduleForPath(location);
  if (!canViewRoute(user, location, moduleKey) && !opensFirstVisibleTab(user, location)) {
    navigate(hrHome);
    return null;
  }

  return <Component />;
}

// Gate Pass / Visitors / Tea Break keep their tabs in the address and send a hidden tab's address to the first tab the
// login may see (outpass-visitors/routes.ts resolveGatePath), like ?tab= pages do: so a hidden tab's address only goes to
// the dashboard when the page itself (/hr/outpass-visitors/<page>) is hidden too.
function opensFirstVisibleTab(user: Parameters<typeof canViewRoute>[0], location: string): boolean {
  const match = /^\/hr\/outpass-visitors\/[^/]+(?=\/)/.exec(location);
  return !!match && canViewRoute(user, match[0], moduleForPath(match[0]));
}

// A page that has moved: sends the old address to the new one (same sub-page, same ?query and #anchor), replacing the old
// entry in the browser history so Back does not bounce through it. `from` and `to` are the two prefixes.
function MovedTo({ from, to }: { from: string; to: string }) {
  const [location] = useLocation();
  const rest = location.slice(from.length);
  return <Redirect to={`${to}${rest}${window.location.search}${window.location.hash}`} replace />;
}

// Every page except the entry/login screens is its own chunk, so the first
// paint no longer downloads all ~70 pages (Settings alone is ~4k lines).
function PageLoader() {
  return (
    <div
      className="min-h-screen flex items-center justify-center"
      style={{ background: "linear-gradient(135deg, #f0f5fa 0%, #e8f2f8 50%, #eef4fc 100%)" }}
    >
      <CircleLoader logo texts={["UK Textiles", "HR Portal", "Loading"]} />
    </div>
  );
}

function Router() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Switch>
        {/* ── Public ────────────────────────────────────────────── */}
        <Route path="/" component={Landing} />
        <Route path="/login" component={LoginSelect} />
        <Route path="/hr-login" component={HrLogin} />
        <Route path="/employee-login" component={EmployeeLogin} />
        <Route path="/erp-login" component={ErpLogin} />
        <Route path="/set-password" component={SetPassword} />
        <Route path="/apply/job/:id" component={JobApply} />
        {/* the careers page (Settings -> Recruitment switches it on / off) and one opening with its apply form */}
        <Route path="/careers" component={CareersPage} />
        <Route path="/careers/:slug" component={CareerOpeningPage} />
        {/* an employee's data form (HR -> Forms): the token in the address, then employee code + date of birth */}
        <Route path="/f/:token" component={PublicFormPage} />
        <Route path="/verify/:code" component={VerifyEmployee} />
        {/* the auditor's review of a Loan & Advance settlement: the token in the address is the key, no sign-in */}
        <Route path="/auditor-review/:token" component={AuditorReview} />
        {/* a salary change for the approver (Department Head / Factory Manager): the token in the address, no sign-in */}
        <Route path="/salary-approval/:token" component={SalaryApproval} />
        {/* a "test" portal link (Recruitment settings -> Automation): the token and an emailed code are the key */}
        <Route path="/portal-test/:token" component={PortalTestPage} />
        {/* a selected candidate's onboarding portal (the invitation email's link): the token and an emailed code */}
        <Route path="/onboarding/:token" component={OnboardingPortal} />
        {/* a resigning / former employee's exit portal, a department's exit clearance, an outside settlement reviewer */}
        <Route path="/offboarding/:token" component={OffboardingPortal} />
        <Route path="/exit-clearance/:token" component={ExitClearancePortal} />
        <Route path="/settlement-review/:token" component={SettlementReviewPortal} />
        <Route path="/db-offline" component={DatabaseOffline} />
        <Route path="/server-error">{() => <ServerError />}</Route>
        <Route path="/gate/outpass/:token" component={OutpassGate} />
        <Route path="/gate/visitor/:token" component={VisitorGate} />
        {/* Gate Monitor: one shared sign-in for every gate (the username decides the gate) and its console. Outside
          ProtectedRoute on purpose: nothing here may lead to an HR page. */}
        <Route path="/gatemonitor/console" component={GateMonitorConsole} />
        <Route path="/gatemonitor" component={GateMonitorLogin} />
        {/* The old gate scanner addresses (bookmarked on the kiosks) lead to the gate monitor. The literal /console route
          must be registered before the :loginToken param route, or "console" would itself be matched as a login token. */}
        <Route path="/gate-scanner/console">{() => <Redirect to="/gatemonitor/console" replace />}</Route>
        <Route path="/gate-scanner/:loginToken">
          {(params) => <Redirect to={`/gatemonitor?gate=${encodeURIComponent(params.loginToken)}`} replace />}
        </Route>
        {/* Reception desk -same literal-before-param ordering as above: the shared sign-in, then the old per-desk link. */}
        <Route path="/reception/console" component={ReceptionConsole} />
        <Route path="/reception-login" component={ReceptionSignIn} />
        <Route path="/reception-login/:loginToken" component={ReceptionLogin} />
        {/* Company Vehicle portal (2026-11-28): one sign-in for every vehicle login, then the vehicle pages only. Outside
          ProtectedRoute on purpose: its own token (never the HR one), and nothing here leads to an HR page. */}
        <Route path="/vehicle-login" component={VehicleLogin} />
        <Route path="/vehicle-portal/*?" component={VehiclePortal} />

        {/* ── HR Routes ─────────────────────────────────────────── */}
        <Route path="/hr/dashboard">{() => <ProtectedRoute component={HrDashboard} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/analytics/staff">
          {() => <ProtectedRoute component={HrStaffAnalytics} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/analytics/production">
          {() => <ProtectedRoute component={HrProductionAnalytics} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/analytics">{() => <ProtectedRoute component={HrAnalytics} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/employees/new">{() => <ProtectedRoute component={NewEmployee} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/employees/bulk-upload">
          {() => <ProtectedRoute component={BulkUploadEmployees} allowedRoles={["hr"]} />}
        </Route>
        {/* a literal path, so it must come before the :id routes below */}
        <Route path="/hr/employees/productionEmployee">
          {() => <ProtectedRoute component={ProductionEmployees} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/employees/factory-emp">
          {() => <ProtectedRoute component={FactoryEmployees} allowedRoles={["hr"]} />}
        </Route>
        {/* Contractor Employees: the address the owner gave, and a plain one that redirects to it (with its ?tab=...) */}
        <Route path="/hr/Contracters-emp">
          {() => <ProtectedRoute component={ContractorEmployees} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/contractor-employees">
          {() => <Redirect to={`/hr/Contracters-emp${window.location.search}`} replace />}
        </Route>
        <Route path="/hr/employees/investigation">
          {() => <ProtectedRoute component={EmployeeInvestigation} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/employees/:id/edit">
          {() => <ProtectedRoute component={EditEmployee} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/employees/:id">
          {() => <ProtectedRoute component={EmployeeDetail} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/employees">{() => <ProtectedRoute component={Employees} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/departments">{() => <ProtectedRoute component={Departments} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/designations">{() => <ProtectedRoute component={Designations} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/branches">{() => <ProtectedRoute component={Branches} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/attendance/report-log">
          {() => <ProtectedRoute component={AttendanceReportLog} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/attendance/production-report-log">
          {() => <ProtectedRoute component={ProductionReportLog} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/attendance/attendance-notify">
          {() => <ProtectedRoute component={AttendanceNotify} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/outpass-visitors/outpass/*?">
          {() => <ProtectedRoute component={OutpassVisitors} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/outpass-visitors/visitors/*?">
          {() => <ProtectedRoute component={OutpassVisitors} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/outpass-visitors/tea-break/*?">
          {() => <ProtectedRoute component={OutpassVisitors} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/outpass-visitors">
          {() => <ProtectedRoute component={OutpassVisitors} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/attendance/search">
          {() => <ProtectedRoute component={AttendancePunchSearch} allowedRoles={["hr"]} />}
        </Route>
        {/* Route kept so the old page is reachable if inbound device access is
          ever set up -its header button is hidden, not removed. */}
        <Route path="/hr/attendance/manual-import">
          {() => <ProtectedRoute component={ManualPunchImport} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/attendance/punch-view">
          {() => <ProtectedRoute component={PunchView} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/attendance/punch-view/history">
          {() => <ProtectedRoute component={PunchViewHistory} allowedRoles={["hr"]} />}
        </Route>
        {/* attendance edit approvals now live in the Requests page (an old link or bookmark lands there) */}
        <Route path="/hr/attendance/edit-requests">
          {() => <Redirect to="/hr/requests?kind=attendance_correction" replace />}
        </Route>
        <Route path="/hr/attendance/edit/:employeeId/:date">
          {() => <ProtectedRoute component={AttendanceEdit} allowedRoles={["hr"]} />}
        </Route>
        {/* ── Biometric Connectors section (these two pages used to live under /hr/attendance) ── */}
        <Route path="/hr/Biometric-Connectors">
          {() => <Redirect to="/hr/Biometric-Connectors/device-status" replace />}
        </Route>
        <Route path="/hr/Biometric-Connectors/device-status">
          {() => <ProtectedRoute component={BiometricDeviceStatus} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/Biometric-Connectors/DeviceControl">
          {() => <ProtectedRoute component={DeviceControl} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/Biometric-Connectors/DeviceControl/fetch">
          {() => <ProtectedRoute component={DeviceControl} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/Biometric-Connectors/DeviceControl/push">
          {() => <ProtectedRoute component={DeviceControl} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/Biometric-Connectors/DeviceControl/link-unlink">
          {() => <ProtectedRoute component={DeviceControl} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/Biometric-Connectors/DeviceControl/connectors">
          {() => <ProtectedRoute component={DeviceControl} allowedRoles={["hr"]} />}
        </Route>
        {/* The old addresses (bookmarks, links) still work: they go to the same page in its new place, query kept. */}
        <Route path="/hr/attendance/device-status">
          {() => <MovedTo from="/hr/attendance/device-status" to="/hr/Biometric-Connectors/device-status" />}
        </Route>
        <Route path="/hr/attendance/DeviceControl/:tab?">
          {() => <MovedTo from="/hr/attendance/DeviceControl" to="/hr/Biometric-Connectors/DeviceControl" />}
        </Route>
        <Route path="/hr/attendance/staff">
          {() => <ProtectedRoute component={Attendance} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/attendance/production">
          {() => <ProtectedRoute component={Attendance} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/attendance">{() => <ProtectedRoute component={Attendance} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/promotion">{() => <ProtectedRoute component={Promotion} allowedRoles={["hr"]} />}</Route>
        {/* Promotion & Increment: the hub and one page per kind (every salary change is approved through a secure link) */}
        <Route path="/hr/increment/staff">
          {() => <ProtectedRoute component={StaffIncrementPage} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/increment/production">
          {() => <ProtectedRoute component={ProductionIncrementPage} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/increment">{() => <ProtectedRoute component={Increment} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/bonus/staff">{() => <ProtectedRoute component={BonusCategoryPage} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/bonus/production">{() => <ProtectedRoute component={BonusCategoryPage} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/bonus">{() => <ProtectedRoute component={BonusHub} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/id-cards">{() => <ProtectedRoute component={IdCards} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/casual-leave">{() => <ProtectedRoute component={CasualLeave} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/missing-punch">
          {() => <ProtectedRoute component={MissingPunch} allowedRoles={["hr"]} />}
        </Route>
        {/* Geo Attendance is a module with an address per section (/hr/geo-attendance/live-map, /journeys/12/simulate ...):
          the whole prefix is the one geo_attendance module, and the page sends the old ?tab= addresses to their sections. */}
        <Route path="/hr/geo-attendance/*?">
          {() => <ProtectedRoute component={GeoAttendance} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/chat">{() => <ProtectedRoute component={HrChat} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/shifts">{() => <ProtectedRoute component={ManageShift} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/leave">{() => <ProtectedRoute component={LeaveHoliday} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/requests">{() => <ProtectedRoute component={ApprovedRequests} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/enquiries">{() => <ProtectedRoute component={Enquiries} allowedRoles={["hr"]} />}</Route>
        {/* One payroll's details page (a page of its own, not a dialog): staff under /hr/payroll, production under
          /hr/production-payroll, each gated by its own permission module through the path prefix. Exact paths, so
          these never shadow the list pages below. */}
        <Route path="/hr/payroll/details/:id">
          {() => <ProtectedRoute component={StaffPayrollDetails} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/production-payroll/details/:id">
          {() => <ProtectedRoute component={ProductionPayrollDetails} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/payroll">{() => <ProtectedRoute component={StaffPayroll} allowedRoles={["hr"]} />}</Route>
        {/* Production Payroll is one page per pay cycle; the bare address (links, the dashboard) opens Weekly */}
        <Route path="/hr/production-payroll/weekly">
          {() => <ProtectedRoute component={ProductionPayrollWeekly} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/production-payroll/biweekly">
          {() => <ProtectedRoute component={ProductionPayrollBiweekly} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/production-payroll/monthly">
          {() => <ProtectedRoute component={ProductionPayrollMonthly} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/production-payroll">{() => <Redirect to="/hr/production-payroll/weekly" replace />}</Route>
        <Route path="/hr/salary">{() => <Redirect to="/hr/payroll" />}</Route>
        {/* Compensation is five pages (CTC Breakdown, OT Detection, Compensation Leave, History, Reports) under one prefix:
          the whole prefix is gated by the one `compensation` module, and the component routes between the pages and
          redirects the old /hr/compensation?tab=... addresses to their new paths. */}
        <Route path="/hr/compensation/*?">
          {() => <ProtectedRoute component={Compensation} allowedRoles={["hr"]} />}
        </Route>
        {/* Loan & Advance (the Settlement page, renamed 2026-11-27): the Overview and one page per type under one prefix,
          gated by the one `settlement` module; the component picks the page (and the method) from the path. The old
          /hr/settlement (?tab=advance -> Salary Advance, ?tab=loan -> Term Loan) and a percent-encoded "&" redirect. */}
        <Route path="/hr/Loan&Advance/*?">
          {() => <ProtectedRoute component={Settlement} allowedRoles={["hr"]} />}
        </Route>
        <Route path={`${LOAN_ADVANCE_BASE_ENCODED}/*?`}>
          {() => <MovedTo from={LOAN_ADVANCE_BASE_ENCODED} to={LOAN_ADVANCE_BASE} />}
        </Route>
        <Route path={`${LEGACY_SETTLEMENT_BASE}/*?`}>
          {() => <Redirect to={legacySettlementTarget(window.location.search, window.location.hash)} replace />}
        </Route>
        <Route path="/hr/reports">{() => <ProtectedRoute component={Reports} allowedRoles={["hr"]} />}</Route>
        {/* Report Center -> Customise: the report builder (a new report, or a saved one; running it stays /hr/reports) */}
        <Route path="/hr/reports/customise/new">
          {() => <ProtectedRoute component={CustomReportBuilder} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/reports/customise/:id/edit">
          {() => <ProtectedRoute component={CustomReportBuilder} allowedRoles={["hr"]} />}
        </Route>
        {/* Forms (2026-12-01, owner's exact address): ?tab= Forms | Submissions | Not responded, /new and /<id>/edit (the
          builder), /submissions/<id> (a review); gated by `reports.forms`; /hr/forms is the short address */}
        <Route path="/hr/Forms-creation/*?">
          {() => <ProtectedRoute component={FormsCreation} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/forms">{() => <Redirect to={`/hr/Forms-creation${window.location.search}`} replace />}</Route>
        <Route path="/hr/user-management">
          {() => <ProtectedRoute component={UserManagement} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/user-management/:id">
          {() => <ProtectedRoute component={ManagerDetail} allowedRoles={["hr"]} />}
        </Route>
        {/* ── Managing Director portal ─────────────────────────── */}
        <Route path="/md">{() => <Redirect to="/md/dashboard" />}</Route>
        {/* Payroll: employee-focused payroll analytics (month, department, employee; ?view= and ?employee= in the address) */}
        <Route path="/md/payroll">{() => <ProtectedRoute component={MdPayroll} allowedRoles={["hr"]} />}</Route>
        <Route path="/md/reports">{() => <ProtectedRoute component={MdReports} allowedRoles={["hr"]} />}</Route>
        <Route path="/md/recruitment">{() => <ProtectedRoute component={MdRecruitment} allowedRoles={["hr"]} />}</Route>
        <Route path="/md/activity">{() => <ProtectedRoute component={MdActivity} allowedRoles={["hr"]} />}</Route>
        <Route path="/md/communications">
          {() => <ProtectedRoute component={MdCommunications} allowedRoles={["hr"]} />}
        </Route>
        {/* HOD Approvals: one page per Department Head of the MD department (/md/approvals/<id>), picked in the sidebar */}
        {/* resignations waiting for management (Staff Offboarding): before the heads' /md/approvals/<id> */}
        <Route path="/md/approvals/resignations">
          {() => <ProtectedRoute component={MdResignations} allowedRoles={["hr"]} />}
        </Route>
        {/* hiring requirements waiting for management (Settings -> Recruitment): also before /md/approvals/<id> */}
        <Route path="/md/approvals/requisitions">
          {() => <ProtectedRoute component={MdRequisitions} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/md/approvals/*?">{() => <ProtectedRoute component={MdApprovals} allowedRoles={["hr"]} />}</Route>
        {/* Loan & Advance: the MD's step of the Settlement Automation Method (batches HR forwards; Confirm & Proceed).
            /md/settlement was its address until 2026-11-27: it goes there, query kept. */}
        <Route path="/md/loan-advance">{() => <ProtectedRoute component={MdSettlement} allowedRoles={["hr"]} />}</Route>
        <Route path="/md/settlement">{() => <LegacySettlementRedirect />}</Route>
        {/* The analytics pages that used to be separate now live inside the pages they analyse. */}
        <Route path="/md/visitors">{() => <Redirect to="/md/outpass-visitors/visitors" replace />}</Route>
        <Route path="/md/tea-break">{() => <Redirect to="/md/outpass-visitors/tea-break" replace />}</Route>
        {/* Everything else under /md is an MD copy of an HR page (Dashboard, Employees, Attendance, ...). */}
        <Route path="/md/*?">{() => <ProtectedRoute component={MdHrApp} allowedRoles={["hr"]} />}</Route>

        <Route path="/hr/account-management/master">
          {() => <ProtectedRoute component={AccountManagementMaster} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/account-management">
          {() => <ProtectedRoute component={AccountManagement} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/activity-logs">
          {() => <ProtectedRoute component={ActivityLogs} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/assistant-activity">
          {() => <ProtectedRoute component={AssistantActivity} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/login-devices">
          {() => <ProtectedRoute component={LoginDevices} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/mobile-app-login">
          {() => <ProtectedRoute component={MobileAppLogin} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/whatsapp-control">
          {() => <ProtectedRoute component={WhatsAppControl} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/gmail-control">
          {() => <ProtectedRoute component={GmailControl} allowedRoles={["hr"]} />}
        </Route>
        {/* SMS Control: one page with its tabs in the path (/hr/sms-control/settings/limits); the whole prefix is gated by the
          one `sms_control` module, and the component redirects the bare and unknown paths to Overview. */}
        <Route path="/hr/sms-control/*?">{() => <ProtectedRoute component={SmsControl} allowedRoles={["hr"]} />}</Route>
        {/* Phone Notify Control: tabs in the path like SMS Control (/hr/phone-notify-control/messages); each tab is gated by
          its own `phone_notify_control.<tab>` key, and the component sends the bare and unknown paths to the first tab. */}
        <Route path="/hr/phone-notify-control/*?">
          {() => <ProtectedRoute component={PhoneNotifyControl} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/settings">{() => <ProtectedRoute component={Settings} allowedRoles={["hr"]} />}</Route>
        <Route path="/hr/settings/:tab">{() => <ProtectedRoute component={Settings} allowedRoles={["hr"]} />}</Route>
        {/* Salary Slip (2026-11-20): slips for any employee, independent of payroll; gated by `salary_slip_center` */}
        <Route path="/hr/salary-slip">
          {() => <ProtectedRoute component={SalarySlipCenter} allowedRoles={["hr"]} />}
        </Route>
        {/* Missed Payroll (2026-11-23): employees the regular payroll missed; Done adds them to the month's payroll; gated
          by `missed_payroll` */}
        <Route path="/hr/missed-payroll">
          {() => <ProtectedRoute component={MissedPayroll} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/notifications">
          {() => <ProtectedRoute component={HrNotifications} allowedRoles={["hr"]} />}
        </Route>
        {/* Interviews (Phase 4, 2026-11-30): /hr/interviews/<tab>, Schedule | Job postings (the old page) */}
        <Route path="/hr/interviews/*?">
          {() => <ProtectedRoute component={Interviews} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/recruitment/dashboard">
          {() => <ProtectedRoute component={RecruitmentDashboard} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/recruitment/new-joinees">
          {() => <ProtectedRoute component={NewJoinees} allowedRoles={["hr"]} />}
        </Route>
        {/* the old Resignations page (2026-11-28): Staff Offboarding's Requests tab now (?id=12 opens that resignation) */}
        <Route path="/hr/recruitment/resignations">
          {() => <Redirect to={legacyResignationsTarget(window.location.search)} replace />}
        </Route>
        <Route path="/hr/recruitment/required-roles">
          {() => <ProtectedRoute component={RequiredRoles} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/recruitment/resume-screening">
          {() => <ProtectedRoute component={ResumeScreening} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/recruitment/documents">
          {() => <ProtectedRoute component={Documents} allowedRoles={["hr"]} />}
        </Route>
        {/* Recruitment settings (Phase 1 of the HR Automation Engine, 2026-11-28): gated by `recruitment.settings` */}
        <Route path="/hr/recruitment/settings">
          {() => <ProtectedRoute component={RecruitmentSettings} allowedRoles={["hr"]} />}
        </Route>
        {/* Staff Onboarding (Phase 2, 2026-11-28): /hr/recruitment/onboarding/<tab> and /candidates/<id>/<tab>, gated by
          `recruitment.onboarding` (its parts follow it until set); the component picks the page from the path */}
        <Route path="/hr/recruitment/onboarding/*?">
          {() => <ProtectedRoute component={StaffOnboarding} allowedRoles={["hr"]} />}
        </Route>
        {/* Recruitment & Workforce (Phase 4, 2026-11-30): /requirements/<tab> and /<id>/<tab>, /openings/<tab> and the
          editor, /applicants/<view> and /<id>/<tab>; gated by `recruitment` (its parts claim them once the tree has them) */}
        <Route path="/hr/recruitment/requirements/*?">
          {() => <ProtectedRoute component={HiringRequirements} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/recruitment/openings/*?">
          {() => <ProtectedRoute component={JobOpenings} allowedRoles={["hr"]} />}
        </Route>
        <Route path="/hr/recruitment/applicants/*?">
          {() => <ProtectedRoute component={RecruitmentApplicants} allowedRoles={["hr"]} />}
        </Route>
        {/* Staff Offboarding (Phase 3, 2026-11-28): /hr/resignation/<tab> and /requests/<id>/<tab>, gated by
          `recruitment.resignations` (its parts follow it until set); the component picks the page from the path */}
        <Route path="/hr/resignation/*?">
          {() => <ProtectedRoute component={StaffOffboarding} allowedRoles={["hr"]} />}
        </Route>
        {/* Company Vehicle (2026-11-28): /hr/vehicles/<tab> and /fleet/<id>/<tab>, gated by `vehicles` (its tabs follow
          it until set); the component picks the page from the path */}
        <Route path="/hr/vehicles/*?">
          {() => <ProtectedRoute component={CompanyVehicles} allowedRoles={["hr"]} />}
        </Route>

        {/* ── Employee Routes ───────────────────────────────────── */}
        <Route path="/employee/dashboard">
          {() => <ProtectedRoute component={EmployeeDashboard} allowedRoles={["employee"]} />}
        </Route>
        <Route path="/employee/profile">
          {() => <ProtectedRoute component={EmployeeProfile} allowedRoles={["employee"]} />}
        </Route>
        <Route path="/employee/salary">
          {() => <ProtectedRoute component={EmployeeSalary} allowedRoles={["employee"]} />}
        </Route>
        <Route path="/employee/leave">
          {() => <ProtectedRoute component={EmployeeLeave} allowedRoles={["employee"]} />}
        </Route>
        <Route path="/employee/notifications">
          {() => <ProtectedRoute component={EmployeeNotifications} allowedRoles={["employee"]} />}
        </Route>

        {/* ── ERP Routes ────────────────────────────────────────── */}
        <Route path="/erp/dashboard" component={ErpDashboard} />
        <Route path="/erp/production" component={ProductionPlanning} />
        <Route path="/erp/merchandising" component={Merchandising} />
        <Route path="/erp/purchase" component={PurchaseManagement} />
        <Route path="/erp/inventory" component={InventoryManagement} />
        <Route path="/erp/fabric" component={FabricManagement} />
        <Route path="/erp/accessories" component={AccessoriesManagement} />
        <Route path="/erp/orders" component={OrderManagement} />
        <Route path="/erp/sampling" component={Sampling} />
        <Route path="/erp/quality" component={QualityControl} />
        <Route path="/erp/cutting" component={Cutting} />
        <Route path="/erp/sewing" component={Sewing} />
        <Route path="/erp/finishing" component={Finishing} />
        <Route path="/erp/packing" component={Packing} />
        <Route path="/erp/shipment" component={ShipmentManagement} />
        <Route path="/erp/vendors" component={VendorManagement} />
        <Route path="/erp/customers" component={CustomerManagement} />
        <Route path="/erp/finance" component={Finance} />
        <Route path="/erp/reports" component={ErpReports} />
        <Route path="/erp/settings" component={ErpSettings} />

        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function AssistantGate() {
  const { user } = useAuth();
  // AssistantHost itself decides where it shows (only on /md pages) and closes the panel when the MD leaves them, so it
  // stays mounted for the whole MD session; for everyone else it is never loaded.
  if (!user?.isMd) return null;
  return (
    <Suspense fallback={null}>
      <AssistantHost />
    </Suspense>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          {/* Inside AuthProvider so its /api/theme-settings fetch is
              authenticated; the cached theme still paints immediately. */}
          <ThemeProvider>
            <BiometricSyncProvider>
              <PayrollGenerationProvider>
                <SalarySlipBulkProvider>
                  <WhatsAppBulkProvider>
                    <ResumeScreeningProvider>
                      <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
                        <ErrorBoundary>
                          <Router />
                        </ErrorBoundary>
                        {/* The MD's AI assistant lives here, not in a page: every page mounts its own layout, so a panel
                          inside it would reset on each navigation. It renders only for the MD, on /md/* pages. */}
                        <AssistantGate />
                      </WouterRouter>
                      <GlobalSyncBanner />
                      <GlobalPayrollBanner />
                      <GlobalSalarySlipBulkBanner />
                      <GlobalWhatsAppBulkBanner />
                      <GlobalResumeScreeningBanner />
                    </ResumeScreeningProvider>
                  </WhatsAppBulkProvider>
                </SalarySlipBulkProvider>
              </PayrollGenerationProvider>
            </BiometricSyncProvider>
          </ThemeProvider>
        </AuthProvider>
        <Toaster />
        <ConnectivityOverlay />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
