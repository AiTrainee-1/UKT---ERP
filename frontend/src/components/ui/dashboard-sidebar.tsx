import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'wouter';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SidebarToggle } from '@/components/ui/sidebar-toggle';
import { useAuth, canView, canViewRoute, canApprove } from '@/contexts/AuthContext';
import { kindFor } from '@/lib/hr-access';
import { moduleForPath } from '@/lib/permission-modules';
import { hrCanAct } from '@/lib/approval-workflow';
import { COMPENSATION_BASE, COMPENSATION_PAGES, pagePath } from '@/pages/hr/compensation/routes';
import { GEO_BASE, GEO_SECTIONS, GEO_SECTION_LABEL, geoPath } from '@/pages/hr/geo-tracking/routes';
import { LOAN_ADVANCE_BASE, LOAN_ADVANCE_PAGES, LOAN_ADVANCE_TITLE } from '@/pages/hr/settlement/routes';
import { VEHICLES_BASE, VEHICLES_TITLE, VEHICLE_TABS, VEHICLE_TAB_LABEL, vehicleTabPath } from '@/pages/hr/vehicles/routes';
import { useQuery } from '@tanstack/react-query';
import { useListLeaveRequests, useListPermissions, useListResignations, useListAdvances } from '@/lib/api-client';
import { customFetch } from '@/lib/api-client/custom-fetch';
import { usePayrollSettings, useOnDutySessionsHR, useOnDutyPunchVerificationsHR, useListOutpassRequests, useEnquirySummary } from '@/lib/api-client/custom-hooks';
import { useToast } from '@/hooks/use-toast';
import {
  MessageCircleQuestion,
  LayoutDashboard, Users, Clock, Calendar, CheckCircle2, IndianRupee, Factory,
  Wallet, BarChart3, Shield, Activity, Settings, FileText, LogOut,
  ChevronRight, Search, X, Command, UserCheck, UserMinus,
  CalendarCheck, Bell, Award, TrendingUp, Gift, CreditCard,
  CalendarHeart, MessageCircle, UserCog, FolderOpen, MonitorSmartphone,
  Smartphone, Landmark, DoorOpen, Mail, Crown, Fingerprint, MessageSquareText, MapPinned, ClipboardList, Briefcase, BellRing, ReceiptText, CalendarX2,
  Car, ClipboardCheck,
} from 'lucide-react';

// ── Types ─────────────────────────────────────────────────────────────────

type NavChildItem = {
  path: string;
  label: string;
  badge?: number;
  /** The page has subtabs in its path (`/hr/compensation/ot-detection/type-1`): they all keep this child lit. Without it a
   *  child is lit only on its own exact path, since some children are a path prefix of a sibling (Employees). */
  matchSubpaths?: boolean;
};

type NavItemData = {
  path: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  badge?: number;
  children?: NavChildItem[];
  /** Pages that are not in `children` but belong to this group (a payroll's details page): they keep it open and active. */
  alsoActiveFor?: string[];
};

type NavGroupData = {
  heading?: string;
  items: NavItemData[];
};

// ── Nav Data ───────────────────────────────────────────────────────────────

export const navGroups: NavGroupData[] = [
  {
    items: [
      { path: '/hr/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      // Attendance patterns and recurring issues per employee (owner 2026-11-21): right under the dashboard. A page per
      // type since 2026-12-04, each month by month; the bare /hr/analytics redirects to the one the role can see.
      {
        path: '/hr/analytics',
        label: 'Analytics',
        icon: BarChart3,
        children: [
          { path: '/hr/analytics/staff', label: 'Staff Analytics' },
          { path: '/hr/analytics/production', label: 'Production Analytics' },
        ],
      },
      // The Managing Director's own portal: shown to that one account only (filtered below).
      { path: '/md/dashboard', label: 'MD Portal', icon: Crown },
      {
        path: '/hr/employees',
        label: 'Employees',
        icon: Users,
        children: [
          { path: '/hr/employees', label: 'All Employees' },
          { path: '/hr/employees/productionEmployee', label: 'Production Employees' },
          { path: '/hr/employees/factory-emp', label: 'Factory Employees' },
          // contract workers (2026-12-01): not employees; the address is the one the owner gave
          { path: '/hr/Contracters-emp', label: 'Contractor Employees' },
          { path: '/hr/departments', label: 'Departments' },
          { path: '/hr/designations', label: 'Designations' },
          { path: '/hr/branches', label: 'Manage Branch' },
        ],
      },
      {
        path: '/hr/attendance',
        label: 'Attendance',
        icon: UserCheck,
        children: [
          { path: '/hr/attendance/staff', label: 'Staff Attendance' },
          { path: '/hr/attendance/production', label: 'Production Attendance' },
          { path: '/hr/attendance/search', label: 'Attendance Search' },
          { path: '/hr/attendance/report-log', label: 'Report Log' },
          { path: '/hr/attendance/production-report-log', label: 'Production Report Log' },
          { path: '/hr/attendance/attendance-notify', label: 'Attendance Notify' },
          { path: '/hr/missing-punch', label: 'Missing Punch' },
        ],
      },
      {
        // Work away from the premises is a module of its own (it used to be a page under Attendance): one address per
        // section, a journey and its replay stay under Journey History. The pending On-Duty badge sits on this row.
        path: GEO_BASE,
        label: 'Geo Attendance',
        icon: MapPinned,
        children: GEO_SECTIONS.map((section) => ({
          path: geoPath(section),
          label: GEO_SECTION_LABEL[section],
          matchSubpaths: section === 'journeys',
        })),
      },
      {
        path: '/hr/outpass-visitors',
        label: 'Outpass / Visitors',
        icon: DoorOpen,
        children: [
          // all three have tabs in their path (/outpass/overview/passes, /visitors/desks): they keep their row lit
          { path: '/hr/outpass-visitors/outpass', label: 'Gate Pass', matchSubpaths: true },
          { path: '/hr/outpass-visitors/visitors', label: 'Visitors', matchSubpaths: true },
          { path: '/hr/outpass-visitors/tea-break', label: 'Tea Break', matchSubpaths: true },
        ],
      },
    ],
  },
  {
    heading: 'HR Operations',
    items: [
      { path: '/hr/shifts', label: 'Manage Shift', icon: Clock },
      { path: '/hr/leave', label: 'Leave & Holiday', icon: Calendar },
      { path: '/hr/casual-leave', label: 'Casual Leave', icon: CalendarHeart },
      { path: '/hr/requests', label: 'Requests', icon: CheckCircle2 },
      { path: '/hr/enquiries', label: 'Enquiries', icon: MessageCircleQuestion },
      { path: '/hr/promotion', label: 'Promotion', icon: Award },
      {
        // Promotion & Increment (2026-12-04): the hub and one page per kind; every salary change is approved first. The hub
        // is a path prefix of the other two, so it is lit on its own path only.
        path: '/hr/increment',
        label: 'Promotion & Increment',
        icon: TrendingUp,
        children: [
          { path: '/hr/increment', label: 'Overview' },
          { path: '/hr/increment/staff', label: 'Staff' },
          { path: '/hr/increment/production', label: 'Production' },
        ],
      },
      {
        // Bonus Management (2026-12-04, pages/hr/bonus/routes.ts): the hub and one page per category, each with its own
        // settings. The hub is a path prefix of the other two, so it is lit on its own path only.
        path: '/hr/bonus',
        label: 'Bonus Management',
        icon: Gift,
        children: [
          { path: '/hr/bonus', label: 'Overview' },
          { path: '/hr/bonus/staff', label: 'Staff Bonus' },
          { path: '/hr/bonus/production', label: 'Production Bonus' },
        ],
      },
      { path: '/hr/id-cards', label: 'ID Cards', icon: CreditCard },
      { path: '/hr/recruitment/documents', label: 'Documents', icon: FolderOpen },
    ],
  },
{
    heading: 'Payroll',
    items: [
      { path: '/hr/payroll', label: 'Staff Payroll', icon: IndianRupee },
      {
        path: '/hr/production-payroll',
        label: 'Production Payroll',
        icon: Factory,
        // one page per pay cycle: the employees on each cycle are set on Employees -> Production Employees
        children: [
          { path: '/hr/production-payroll/weekly', label: 'Weekly' },
          { path: '/hr/production-payroll/biweekly', label: 'BiWeekly' },
          { path: '/hr/production-payroll/monthly', label: 'Monthly' },
        ],
        // a payroll's details page is none of the three, but it is still Production Payroll
        alsoActiveFor: ['/hr/production-payroll/details'],
      },
      {
        path: COMPENSATION_BASE,
        label: 'Compensation',
        icon: Landmark,
        // one page per area, with its subtabs in the path (the bare /hr/compensation redirects to the first page)
        children: COMPENSATION_PAGES.map((page) => ({
          path: pagePath(page.key),
          label: page.label,
          matchSubpaths: true,
        })),
      },
      {
        // Loan & Advance (the Settlement page, renamed 2026-11-27): the Overview and one page per type, chosen here (the
        // pages have no tab row for the type). Overview is a path prefix of the other two, so it is lit on its own path only.
        path: LOAN_ADVANCE_BASE,
        label: LOAN_ADVANCE_TITLE,
        icon: Wallet,
        children: LOAN_ADVANCE_PAGES.map((page) => ({ path: page.path, label: page.label })),
      },
      // slips for any employee, independent of payroll (2026-11-20)
      { path: '/hr/salary-slip', label: 'Salary Slip', icon: ReceiptText },
      // employees the regular payroll missed for a month; Done adds them to its payroll (2026-11-23)
      { path: '/hr/missed-payroll', label: 'Missed Payroll', icon: CalendarX2 },
      { path: '/hr/reports', label: 'Reports', icon: BarChart3 },
      // collect and verify employee details through a link; HR approves each field before it reaches the profile (2026-12-01)
      { path: '/hr/Forms-creation', label: 'Forms', icon: ClipboardCheck },
    ],
  },

  {
    heading: 'Recruitment',
    items: [
      {
        path: '/hr/recruitment',
        label: 'Recruitment',
        icon: UserMinus,
        children: [
          { path: '/hr/recruitment/dashboard', label: 'Dashboard' },
          // a selected staff candidate from registration to "Insert into HRMS" (Phase 2, 2026-11-28)
          { path: '/hr/recruitment/onboarding', label: 'Staff Onboarding' },
          // Recruitment & Workforce (Phase 4, 2026-11-30): headcount planning, then requirement -> opening -> applicant ->
          // interview (each page's tabs and records under its path)
          { path: '/hr/recruitment/required-roles', label: 'Required Roles' },
          { path: '/hr/recruitment/requirements', label: 'Hiring Requirements', matchSubpaths: true },
          { path: '/hr/recruitment/openings', label: 'Job Openings', matchSubpaths: true },
          { path: '/hr/recruitment/applicants', label: 'Applicants', matchSubpaths: true },
          { path: '/hr/interviews', label: 'Interviews', matchSubpaths: true },
          { path: '/hr/recruitment/resume-screening', label: 'Resume Screening' },
          { path: '/hr/recruitment/new-joinees', label: 'New Joinees' },
          // Staff Offboarding (Phase 3, 2026-11-28): resignation to separation, tabs and one resignation's page under it
          { path: '/hr/resignation', label: 'Resignations', matchSubpaths: true },
          // letter / email templates, the automation settings and the email log (2026-11-28)
          { path: '/hr/recruitment/settings', label: 'Settings' },
        ],
      },
      {
        // Company Vehicle (2026-11-28): a module of its own beside Recruitment, one address per tab (as Geo Attendance);
        // a vehicle's profile (/hr/vehicles/fleet/12/...) keeps Vehicles lit
        path: VEHICLES_BASE,
        label: VEHICLES_TITLE,
        icon: Car,
        children: VEHICLE_TABS.map((tab) => ({
          path: vehicleTabPath(tab),
          label: VEHICLE_TAB_LABEL[tab],
          matchSubpaths: tab === 'fleet',
        })),
      },
    ],
  },
  
  {
    heading: 'Administration',
    items: [
      // Admin-only -filtered out for everyone else in HrSidebar below,
      // regardless of Role.permissions (it's not a gated module at all).
      { path: '/hr/account-management', label: 'Account Management', icon: UserCog },
      { path: '/hr/user-management', label: 'User Management', icon: Shield },
      { path: '/hr/activity-logs', label: 'Activity Logs', icon: Activity },
      // The Super Admin and HR Managers: what the HR Assistants did (filtered out for everyone else below).
      { path: '/hr/assistant-activity', label: 'Assistant Activity', icon: ClipboardList },
      { path: '/hr/chat', label: 'Chat', icon: MessageCircle },
      { path: '/hr/notifications', label: 'Notifications', icon: Bell },
      { path: '/hr/login-devices', label: 'Login Devices', icon: MonitorSmartphone },
      { path: '/hr/mobile-app-login', label: 'Mobile App Login', icon: Smartphone },
      { path: '/hr/whatsapp-control', label: 'WhatsApp Control', icon: MessageCircle },
      { path: '/hr/sms-control', label: 'SMS Control', icon: MessageSquareText },
      { path: '/hr/gmail-control', label: 'Gmail Control', icon: Mail },
      { path: '/hr/phone-notify-control', label: 'Phone Notify Control', icon: BellRing },
      {
        path: '/hr/Biometric-Connectors',
        label: 'Biometric Connectors',
        icon: Fingerprint,
        children: [
          { path: '/hr/Biometric-Connectors/device-status', label: 'Biometric Device Status' },
          { path: '/hr/Biometric-Connectors/DeviceControl', label: 'Device Control' },
        ],
      },
      { path: '/hr/settings', label: 'Settings', icon: Settings },
    ],
  },
];

// ── UKT Logo SVG ───────────────────────────────────────────────────────────

export function UKTLogo({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1536 1024"
      className={className}
      aria-label="UKTextiles Logo"
    >
      <defs>
        <mask id="ukt-sb-ring-gap">
          <rect x="0" y="0" width="1536" height="1024" fill="white" />
          <ellipse cx="793" cy="512" rx="595" ry="382" fill="black" />
        </mask>
      </defs>
      <ellipse cx="793" cy="512" rx="608" ry="391" fill="#4FB8F0" mask="url(#ukt-sb-ring-gap)" />
      <ellipse cx="793" cy="512" rx="585" ry="375" fill="#4FB8F0" />
      <path
        fill="#FFFFFF"
        d="M 447,215 L 448,642 L 452,674 L 461,710 L 476,744 L 493,768 L 510,784 L 524,793 L 556,805 L 582,809 L 616,809 L 642,804 L 668,793 L 691,774 L 708,750 L 727,707 L 836,804 L 923,805 L 771,669 L 824,494 L 905,267 L 974,266 L 975,805 L 1027,805 L 1027,267 L 1124,266 L 1124,216 L 875,216 L 777,487 L 733,629 L 732,216 L 681,216 L 681,638 L 677,673 L 667,710 L 658,727 L 641,745 L 618,755 L 586,756 L 559,749 L 539,736 L 519,711 L 507,682 L 499,633 L 499,215 Z"
      />
    </svg>
  );
}

// ── Search Modal ───────────────────────────────────────────────────────────

type SearchEntry = {
  path: string;
  label: string;
  group?: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
};

// Flatten every top-level page and child page into one searchable list
const searchIndex: SearchEntry[] = navGroups.flatMap((group) =>
  group.items.flatMap((item) => {
    const entries: SearchEntry[] = [
      { path: item.path, label: item.label, group: group.heading, icon: item.icon },
    ];
    if (item.children) {
      entries.push(
        ...item.children.map((c) => ({
          path: c.path,
          label: c.label,
          group: item.label,
          icon: item.icon,
        })),
      );
    }
    return entries;
  }),
);

function SearchModal({ onClose }: { onClose: () => void }) {
  const [, navigate] = useLocation();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const { user: searcher } = useAuth();

  // the MD portal entry is only searchable by the Managing Director
  const searchable = searchIndex.filter((e) => e.path !== '/md/dashboard' || !!searcher?.isMd);
  const results = query.trim()
    ? searchable.filter((e) =>
        e.label.toLowerCase().includes(query.toLowerCase()) ||
        (e.group ?? '').toLowerCase().includes(query.toLowerCase()),
      )
    : searchable;

  const goTo = (path: string) => {
    navigate(path);
    onClose();
  };

  // Portaled to <body>: the sidebar can be a 68px rail with overflow-hidden,
  // which would otherwise clip the palette to a sliver.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-start justify-center pt-[12vh] bg-[#006496]/10 backdrop-blur-sm px-4">
      <div className="absolute inset-0" onClick={onClose} />
      <div
        className="relative w-full max-w-sm rounded-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200"
        style={{
          background: '#ffffff',
          boxShadow: '12px 12px 24px rgba(0,100,150,0.15), -6px -6px 18px rgba(255,255,255,0.9), inset 3px 3px 6px rgba(255,255,255,0.6)',
        }}
      >
        <div
          className="flex items-center px-4 border-b"
          style={{ borderColor: 'rgba(0,100,150,0.08)' }}
        >
          <Search className="w-4 h-4 text-[#006496]/50 mr-3 shrink-0" strokeWidth={1.5} />
          <input
            autoFocus
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActiveIndex(0); }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(i + 1, results.length - 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter' && results[activeIndex]) {
                goTo(results[activeIndex].path);
              } else if (e.key === 'Escape') {
                onClose();
              }
            }}
            className="flex-1 bg-transparent py-3.5 outline-none text-[13px] text-[#1a3a4a] placeholder:text-[#006496]/30"
            placeholder="Search pages, settings…"
          />
          <button
            onClick={onClose}
            className="ml-2 p-1 rounded-lg text-[#006496]/30 hover:bg-[#006496]/05 hover:text-[#006496]/70 transition-colors"
          >
            <X className="w-[15px] h-[15px]" strokeWidth={1.5} />
          </button>
        </div>

        {results.length === 0 ? (
          <div className="p-4 py-7 flex flex-col items-center justify-center">
            <Command className="w-5 h-5 text-[#006496]/20 mb-2" strokeWidth={1.5} />
            <p className="text-[12px] text-[#006496]/40 font-medium">No pages match "{query}"</p>
          </div>
        ) : (
          <div className="max-h-[50vh] overflow-y-auto py-2">
            {results.map((entry, i) => (
              <button
                key={entry.path + entry.label}
                onClick={() => goTo(entry.path)}
                onMouseEnter={() => setActiveIndex(i)}
                className={`w-full flex items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                  i === activeIndex ? 'bg-[#006496]/[0.07]' : ''
                }`}
              >
                <entry.icon className="w-4 h-4 shrink-0 text-[#006496]/70" strokeWidth={1.8} />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-[#1a3a4a] truncate">{entry.label}</p>
                  {entry.group && (
                    <p className="text-[10px] text-[#006496]/40 truncate">{entry.group}</p>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ── Single Nav Row ─────────────────────────────────────────────────────────

/** True when a nav row is the page being viewed: a plain row by its own path, a group by any of its sub-pages (or the
 *  extra pages in `alsoActiveFor`). A page under a path counts as that path (`/hr/payroll/details/7` is Staff Payroll). */
export function navItemActive(
  item: Pick<NavItemData, 'path' | 'children' | 'alsoActiveFor'>,
  currentPath: string,
): boolean {
  const on = (path: string) => currentPath === path || currentPath.startsWith(path + '/');
  if (item.children) return item.children.some((c) => on(c.path)) || !!item.alsoActiveFor?.some(on);
  return on(item.path);
}

/** True when a child row is the page being viewed: its own path, or (for a page with subtabs) a path under it. */
export function navChildActive(child: NavChildItem, currentPath: string): boolean {
  return currentPath === child.path || (!!child.matchSubpaths && currentPath.startsWith(child.path + '/'));
}

function NavItem({
  item,
  currentPath,
  onClose,
  level = 0,
}: {
  item: NavItemData;
  currentPath: string;
  onClose: () => void;
  level?: number;
}) {
  const hasChildren = !!item.children;

  const isActive = !hasChildren && navItemActive(item, currentPath);

  const isParentActive = hasChildren && navItemActive(item, currentPath);

  const [isOpen, setIsOpen] = useState(isParentActive);

  const rowBase =
    'group flex items-center justify-between py-[8px] pr-3 rounded-xl cursor-pointer transition-all duration-200 select-none';

  const rowActive = 'clay-nav-active';
  const rowIdle =
    'text-[#1e4d6b] hover:text-[#006496] hover:bg-[#006496]/[0.05] hover:translate-x-1';

  const rowClasses = `${rowBase} ${isActive || isParentActive ? rowActive : rowIdle}`;
  const rowStyle = { paddingLeft: `${level * 12 + 10}px` };

  const rowInner = (
    <>
      <div className="flex items-center gap-2.5 min-w-0">
        <item.icon
          className={`w-4 h-4 shrink-0 transition-colors ${
            isActive || isParentActive
              ? 'text-white'
              : 'text-[#006496]/80 group-hover:text-[#006496]'
          }`}
          strokeWidth={1.8}
        />
        <span
          className={`text-[13px] font-medium truncate ${
            isActive || isParentActive ? 'text-white' : ''
          }`}
        >
          {item.label}
        </span>
      </div>
      <div className="flex items-center gap-2 shrink-0 ml-2">
        {item.badge != null && item.badge > 0 && (
          <span className="relative flex items-center justify-center">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-50" />
            <span
              className="relative flex items-center justify-center min-w-[18px] h-4 px-1 text-[10px] font-bold rounded-full text-white"
              style={{ background: 'linear-gradient(135deg, #f59e0b, #d97706)' }}
            >
              {item.badge}
            </span>
          </span>
        )}
        {hasChildren && (
          <ChevronRight
            className={`w-3.5 h-3.5 transition-transform duration-200 ${
              isActive || isParentActive ? 'text-white/70' : 'text-[#006496]/30'
            } ${isOpen ? 'rotate-90' : ''}`}
            strokeWidth={2.5}
          />
        )}
      </div>
    </>
  );

  return (
    <div className="flex flex-col w-full">
      {hasChildren ? (
        <div className={rowClasses} style={rowStyle} onClick={() => setIsOpen(!isOpen)}>
          {rowInner}
        </div>
      ) : (
        <Link href={item.path} onClick={onClose}>
          <div className={rowClasses} style={rowStyle}>
            {rowInner}
          </div>
        </Link>
      )}

      {hasChildren && (
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-300 ease-in-out ${
            isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          }`}
        >
          <div className="overflow-hidden min-h-0 relative flex flex-col gap-0.5 mt-1">
            <div
              className="absolute top-0 bottom-0 border-l-2"
              style={{
                left: `${level * 12 + 19}px`,
                borderColor: 'rgba(0,100,150,0.12)',
              }}
            />
            {item.children!.map((child) => {
              const childActive = navChildActive(child, currentPath);
              return (
                <Link key={child.path} href={child.path} onClick={onClose}>
                  <div
                    className={`flex items-center gap-2.5 py-[6px] pr-3 rounded-xl cursor-pointer text-[12.5px] transition-all select-none ${
                      childActive
                        ? 'font-semibold clay-nav-active'
                        : 'text-[#1e4d6b] hover:text-[#006496] hover:bg-[#006496]/05 hover:translate-x-1'
                    }`}
                    style={{ paddingLeft: `${(level + 1) * 12 + 10}px` }}
                  >
                    <div
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        childActive ? 'bg-white' : 'bg-[#006496]/25'
                      }`}
                    />
                    <span className={`flex-1 ${childActive ? 'text-white' : ''}`}>{child.label}</span>
                    {child.badge != null && child.badge > 0 && (
                      <span className="relative flex items-center justify-center ml-1">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-50" />
                        <span
                          className="relative flex items-center justify-center min-w-[16px] h-[16px] px-1 text-[9px] font-bold rounded-full text-white"
                          style={{ background: 'linear-gradient(135deg, #f59e0b, #d97706)' }}
                        >
                          {child.badge}
                        </span>
                      </span>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Collapsed (icon rail) Nav Row ──────────────────────────────────────────

const badgeBubbleStyle = { background: 'linear-gradient(135deg, #f59e0b, #d97706)' };

/** Icon-only row for the collapsed sidebar. A plain page shows its label in
 *  a tooltip; a parent with sub-pages opens them in a flyout instead, since
 *  there's no room to expand them inline. */
function RailItem({
  item,
  currentPath,
  onClose,
}: {
  item: NavItemData;
  currentPath: string;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  const children = item.children;

  const isActive = navItemActive(item, currentPath);

  const badgeCount = (item.badge ?? 0) + (children?.reduce((n, c) => n + (c.badge ?? 0), 0) ?? 0);

  const face = (
    <div
      className={`relative flex items-center justify-center w-12 h-11 rounded-xl cursor-pointer select-none transition-all duration-200 ${
        isActive
          ? 'clay-nav-active'
          : 'text-[#006496]/80 hover:text-[#006496] hover:bg-[#006496]/[0.08]'
      }`}
    >
      {isActive && (
        <span className="absolute -left-[10px] top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[#006496]" />
      )}
      <item.icon className="w-[18px] h-[18px]" strokeWidth={1.8} />
      {badgeCount > 0 && (
        <span
          className="absolute top-0.5 right-0.5 flex items-center justify-center min-w-[16px] h-4 px-1 text-[9px] font-bold rounded-full text-white ring-2 ring-[#f6fafe]"
          style={badgeBubbleStyle}
        >
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      )}
    </div>
  );

  const tipLabel = badgeCount > 0 ? `${item.label} · ${badgeCount} pending` : item.label;

  if (!children) {
    return (
      <Link href={item.path} onClick={onClose} aria-label={item.label}>
        <Tooltip>
          <TooltipTrigger asChild>{face}</TooltipTrigger>
          <TooltipContent side="right" sideOffset={10}>{tipLabel}</TooltipContent>
        </Tooltip>
      </Link>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip open={open ? false : undefined}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild aria-label={item.label}>{face}</PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={10}>{tipLabel}</TooltipContent>
      </Tooltip>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={12}
        className="w-56 p-1.5 rounded-2xl border-0"
        style={{
          background: '#ffffff',
          boxShadow: '10px 10px 24px rgba(0,100,150,0.16), -4px -4px 14px rgba(255,255,255,0.9)',
        }}
      >
        <p
          className="px-2.5 pt-1.5 pb-1.5 text-[9.5px] font-extrabold tracking-[0.2em] uppercase"
          style={{ color: 'rgba(0,60,100,0.5)' }}
        >
          {item.label}
        </p>
        <div className="flex flex-col gap-0.5">
          {children.map((child) => {
            const childActive = navChildActive(child, currentPath);
            return (
              <Link
                key={child.path}
                href={child.path}
                onClick={() => { setOpen(false); onClose(); }}
              >
                <div
                  className={`flex items-center gap-2.5 px-2.5 py-2 rounded-xl cursor-pointer text-[12.5px] transition-colors select-none ${
                    childActive
                      ? 'font-semibold clay-nav-active'
                      : 'text-[#1e4d6b] hover:text-[#006496] hover:bg-[#006496]/[0.07]'
                  }`}
                >
                  <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${childActive ? 'bg-white' : 'bg-[#006496]/25'}`} />
                  <span className={`flex-1 ${childActive ? 'text-white' : ''}`}>{child.label}</span>
                  {child.badge != null && child.badge > 0 && (
                    <span
                      className="flex items-center justify-center min-w-[16px] h-4 px-1 text-[9px] font-bold rounded-full text-white"
                      style={badgeBubbleStyle}
                    >
                      {child.badge}
                    </span>
                  )}
                </div>
              </Link>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ── Exported Sidebar ───────────────────────────────────────────────────────

// Every HR page renders its own <HrLayout>, so HrSidebar fully remounts on
// every route change (fresh DOM, scrollTop back to 0). This module-level
// variable is the sidebar's scroll memory across those remounts -unlike
// HrLayout's per-path scrollPositions Map for the main content area, the
// sidebar shows the same nav list on every page, so one remembered value is
// all it needs. Resets naturally on a real page load/refresh since the
// module re-executes from scratch.
let sidebarScrollTop = 0;

function HrSidebarView({
  onClose,
  collapsed = false,
  onToggleCollapse,
}: {
  onClose: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const [location] = useLocation();
  const { user, logout } = useAuth();
  const [isSearchOpen, setIsSearchOpen] = useState(false);

  // Gated on the nav item each badge actually attaches to -if "Requests" (or
  // "Recruitment > Resignations" / "Loan & Advance") is hidden for this role, the
  // badge never renders, so there's no reason to fetch the full record list
  // just to compute a count nobody sees (and these endpoints correctly 403
  // when hidden, since they're also the full-detail pages, not counts-only).
  const canSeeRequests = canView(user, 'requests');
  const canSeeResignations = canView(user, 'recruitment.resignations');
  const canSeeSettlement = canView(user, 'settlement');
  // Geo Attendance's two tabs that count what is waiting have keys of their own (they follow the page until set)
  const canSeeOnDuty = canView(user, 'geo_attendance.approvals');
  const canSeeVerifications = canView(user, 'geo_attendance.verifications');
  const canSeeNotifications = canView(user, 'notifications');
  const canSeeOutpass = canView(user, 'outpass_visitors');

  // Only the statuses a badge counts are fetched (the server filters): these polls run on every open HR page, and they
  // used to download every leave / permission / resignation / advance ever raised (up to 2,000 rows each, every 30 s)
  // just to count the handful still pending. The counting below is unchanged.
  const { data: leaveData }  = useListLeaveRequests({ status: 'pending' }, { query: { refetchInterval: 30_000, enabled: canSeeRequests } } as any);
  // Employee Enquiries (2026-11-24): the waiting count on the Enquiries row, and a toast when a new one arrives while HR
  // is in the portal (HR has no phone push: this badge + toast is how HR hears about a new enquiry).
  const { data: enquirySummary } = useEnquirySummary(canSeeRequests);
  const pendingEnquiryCount = enquirySummary?.pending ?? 0;
  const { toast: showEnquiryToast } = useToast();
  const lastEnquiryId = useRef<number | null>(null);
  React.useEffect(() => {
    const latest = enquirySummary?.latest;
    if (!latest) return;
    let seen: number | null = lastEnquiryId.current;
    if (seen === null) {
      try {
        seen = Number(sessionStorage.getItem('hr.lastEnquiryId') || 0);
      } catch {
        seen = 0;
      }
    }
    if (seen && latest.id > seen) {
      showEnquiryToast({ title: 'New enquiry', description: `${latest.employeeName}: ${latest.subject}` });
    }
    lastEnquiryId.current = Math.max(latest.id, seen ?? 0);
    try {
      sessionStorage.setItem('hr.lastEnquiryId', String(lastEnquiryId.current));
    } catch {
      /* private mode: the toast then only shows within this page */
    }
    // only when a newer enquiry arrives (the toast function is stable)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enquirySummary?.latest?.id]);
  const { data: permData }   = useListPermissions({ status: 'pending' }, { refetchInterval: 30_000, enabled: canSeeRequests } as any);
  const { data: resignData } = useListResignations('pending,dept_approved', { refetchInterval: 30_000, enabled: canSeeResignations } as any);
  const { data: advanceData } = useListAdvances({ status: 'pending' }, { refetchInterval: 30_000, enabled: canSeeSettlement } as any);
  const { data: onDutySessionData } = useOnDutySessionsHR('pending', canSeeOnDuty);
  const { data: onDutyPunchData } = useOnDutyPunchVerificationsHR('pending', canSeeVerifications);
  // Outpass requests also show up in the general Requests queue (see
  // ApprovedRequests.tsx's unified list) AND get their own badge on the
  // Outpass / Visitors nav item, exactly like Geo Attendance's On-Duty badge
  // below -fetched once, pending-filtered server-side, used for both.
  const { data: outpassData } = useListOutpassRequests('pending', { enabled: canSeeRequests || canSeeOutpass });
  // Live notification count -polls independently of the Notifications page
  // itself so the sidebar badge updates even while the user is elsewhere.
  // Just the number (countOnly): it used to fetch every unread message (up to 2,000) every 12 s to read its length.
  const { data: unreadNotifications } = useQuery<{ count: number }>({
    queryKey: ['/api/notifications', 'unreadCount'],
    queryFn: () => customFetch<{ count: number }>('/api/notifications?unreadOnly=true&countOnly=1'),
    refetchInterval: 30_000,
    enabled: canSeeNotifications,
  });
  const unreadNotificationCount = unreadNotifications?.count ?? 0;
  // A badge counts what HR can decide now under the approval pipelines (User Management -> Approval Workflow Control):
  // a request that is only waiting for a Department Head is not HR's to act on. An older backend sends no pipeline, and
  // then every pending request counts, as before.
  const hrActs = (x: any) => hrCanAct(x.approval, true);
  const pendingOutpassCount = (outpassData ?? []).filter(hrActs).length;
  const pendingCount =
    ((leaveData ?? []).filter((l: any) => l.status === 'pending' && hrActs(l)).length) +
    ((permData  ?? []).filter((p: any) => p.status === 'pending' && hrActs(p)).length) +
    pendingOutpassCount;
  // These three count by status, not by the pipeline: an account that may not approve the kind (an HR Manager / HR
  // Assistant whose role or own changes leave it off, lib/hr-access.ts) has nothing to act on, so no badge. Unchanged for
  // every account on the original rule (canApprove is always true there).
  const activeResignationsCount = canApprove(user, 'resignation')
    ? (resignData ?? []).filter((r: any) => r.status === 'pending' || r.status === 'dept_approved').length
    : 0;
  // Salary Advances and Term Loans are separate approvals: count the ones this account may decide
  const pendingAdvancesCount = canApprove(user, 'advance')
    ? (advanceData ?? []).filter(
        (a: any) => a.status === 'pending' && canApprove(user, kindFor('advance', { advanceType: a.advanceType })),
      ).length
    : 0;
  const pendingOnDutyCount =
    (canSeeOnDuty ? (onDutySessionData ?? []).filter(hrActs).length : 0) +
    (canSeeVerifications && canApprove(user, 'on_duty_punch') ? (onDutyPunchData ?? []).length : 0);

  const initials = (user?.name ?? 'H')
    .split(' ')
    .map((w: string) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const { data: settings } = usePayrollSettings();
  const companyName = settings?.companyName || 'UKTextiles';
  const companyLogo = settings?.companyLogo;

  const navRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const saved = sidebarScrollTop;

    // Nav item visibility depends on data that loads async (permissions,
    // settings-gated items, badge counts) -the list can grow after mount,
    // so a single scrollTop assignment can get clamped to a shorter list.
    // Keep re-applying until it sticks, the user scrolls, or time runs out.
    let restoring = saved > 0;
    let cancelled = false;
    if (restoring) {
      const tryRestore = () => {
        if (cancelled || !restoring) return;
        el.scrollTop = saved;
        if (Math.abs(el.scrollTop - saved) < 2) restoring = false;
      };
      tryRestore();
      const observer = new ResizeObserver(tryRestore);
      for (const child of Array.from(el.children)) observer.observe(child);
      const timer = setTimeout(() => { restoring = false; observer.disconnect(); }, 3000);
      const stop = () => { restoring = false; observer.disconnect(); clearTimeout(timer); };
      el.addEventListener('wheel', stop, { once: true, passive: true });
      el.addEventListener('touchmove', stop, { once: true, passive: true });
    }

    const onScroll = () => { if (!restoring) sidebarScrollTop = el.scrollTop; };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelled = true;
      el.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Badge counts are attached per item here so the expanded rows and the
  // collapsed rail render exactly the same numbers.
  const withBadges = (item: NavItemData): NavItemData =>
    item.path === '/hr/requests'
      ? { ...item, badge: pendingCount || undefined }
      : item.path === '/hr/enquiries'
      ? { ...item, badge: pendingEnquiryCount || undefined }
      : item.path === LOAN_ADVANCE_BASE
      ? { ...item, badge: pendingAdvancesCount || undefined }
      : item.path === '/hr/notifications'
      ? { ...item, badge: unreadNotificationCount || undefined }
      : item.path === '/hr/recruitment'
      ? {
          ...item,
          children: item.children?.map((c) =>
            c.path === '/hr/resignation'
              ? { ...c, badge: activeResignationsCount || undefined }
              : c
          ),
        }
      : item.path === GEO_BASE
      ? { ...item, badge: pendingOnDutyCount || undefined }
      : item.path === '/hr/outpass-visitors'
      ? {
          ...item,
          children: item.children?.map((c) =>
            c.path === '/hr/outpass-visitors/outpass'
              ? { ...c, badge: pendingOutpassCount || undefined }
              : c
          ),
        }
      : item;

  const railBtn =
    'flex items-center justify-center w-12 h-11 rounded-xl transition-all duration-200 shrink-0';
  let shownGroups = 0;

  return (
    <TooltipProvider delayDuration={120}>
    <div className="relative flex flex-col h-full" style={{ fontFamily: "'Hanken Grotesk', 'Inter', sans-serif" }}>

      {/* ── Header ──
          Expanded: brand on the left, compact toggle on the right edge.
          Collapsed: the toggle alone, centred in the rail (icon centre at
          34px, same as every rail icon below). */}
      <div
        className={`flex items-center py-3 ${collapsed ? 'px-[10px]' : 'pl-4 pr-3'}`}
        style={{ borderBottom: '1px solid rgba(0,100,150,0.08)' }}
      >
        {!collapsed && (
          <>
            <div className="flex items-center gap-3 min-w-0 flex-1">
              {companyLogo ? (
                <img src={companyLogo} alt={companyName} className="h-9 w-9 rounded-full object-contain shrink-0 bg-white" />
              ) : (
                <UKTLogo className="h-9 w-auto shrink-0" />
              )}
              <div className="min-w-0">
                <h1
                  className="text-[15px] font-black leading-none tracking-tight truncate"
                  style={{ color: '#006496' }}
                >
                  {companyName}
                </h1>
                <p className="text-[10px] font-semibold tracking-widest uppercase leading-none mt-0.5" style={{ color: '#006496', opacity: 0.45 }}>
                  HR Portal
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="lg:hidden p-1.5 rounded-lg transition-colors shrink-0"
              style={{ color: 'rgba(0,100,150,0.4)' }}
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </>
        )}
        {onToggleCollapse && (
          <Tooltip>
            <TooltipTrigger asChild>
              <SidebarToggle
                collapsed={collapsed}
                onToggle={onToggleCollapse}
                compact={!collapsed}
                className="hidden lg:flex"
              />
            </TooltipTrigger>
            <TooltipContent side={collapsed ? 'right' : 'bottom'} sideOffset={10}>
              {collapsed ? 'Expand sidebar' : 'Collapse sidebar'} <span className="opacity-60 ml-1">Ctrl+B</span>
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      {/* ── Search ── */}
      {collapsed ? (
        <div className="flex justify-center px-[10px] py-2.5" style={{ borderBottom: '1px solid rgba(0,100,150,0.06)' }}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={() => setIsSearchOpen(true)}
                aria-label="Search pages"
                className={`${railBtn} text-[#006496]/60 hover:text-[#006496] hover:bg-[#006496]/[0.08]`}
                style={{
                  background: '#f0f4f8',
                  boxShadow: 'inset 3px 3px 7px rgba(0,100,150,0.08), inset -3px -3px 7px rgba(255,255,255,0.9)',
                }}
              >
                <Search className="w-4 h-4" strokeWidth={2} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={10}>Search pages</TooltipContent>
          </Tooltip>
        </div>
      ) : (
      <div className="px-3 py-2.5" style={{ borderBottom: '1px solid rgba(0,100,150,0.06)' }}>
        <button
          onClick={() => setIsSearchOpen(true)}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl transition-all text-left"
          style={{
            background: '#f0f4f8',
            boxShadow: 'inset 3px 3px 7px rgba(0,100,150,0.08), inset -3px -3px 7px rgba(255,255,255,0.9)',
            color: 'rgba(0,100,150,0.4)',
          }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
          <span className="text-[12px] font-medium flex-1">Search pages…</span>
          <span
            className="text-[10px] font-bold px-1.5 py-0.5 rounded-md"
            style={{ background: 'rgba(0,100,150,0.08)', color: 'rgba(0,100,150,0.4)' }}
          >
            ⌘K
          </span>
        </button>
      </div>
      )}

      {/* ── Navigation ── */}
      <nav
        ref={navRef}
        className={`flex-1 overflow-y-auto py-3 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none] flex flex-col ${
          collapsed ? 'px-[10px] gap-3 items-center' : 'px-2.5 gap-4'
        }`}
      >
        {navGroups.map((group, idx) => {
          const visibleItems = group.items
            // Children can carry their own module key distinct from the
            // parent's (e.g. Departments/Designations/Manage Branch under
            // Employees) -trim each child individually first...
            .map((item) => {
              if (!item.children) return item;
              const visibleChildren = item.children.filter((c) => {
                const moduleKey = moduleForPath(c.path);
                return moduleKey ? canView(user, moduleKey) : true;
              });
              return { ...item, children: visibleChildren };
            })
            // ...then drop the parent row only if BOTH its own module and
            // every child are hidden (a parent with a visible child stays,
            // even if its own path's module happens to be hidden).
            .filter((item) => {
              // The Compensation page is mandatory: it is never hidden by the Settings -> Payroll switch (which
              // only turns the background OT / Compensation features off), only by the role's own permission below.
              // Account Management is admin-only, independent of Role.permissions.
              if (item.path === '/hr/account-management') return !!user?.isSuperAdmin;
              // The MD portal link is for the Managing Director alone, independent of Role.permissions.
              if (item.path === '/md/dashboard') return !!user?.isMd;
              // Admin-only, same as Account Management -no per-role grant.
              if (item.path === '/hr/activity-logs') return !!user?.isSuperAdmin;
              if (item.path === '/hr/assistant-activity') return !!user?.isSuperAdmin || user?.category === 'hr_manager';
              if (item.children) return item.children.length > 0;
              const moduleKey = moduleForPath(item.path);
              // canViewRoute (not canView): a flat single-route item like
              // Settings has no nav children but does have MODULE_TREE
              // children (its tabs) -reachable if any tab is visible even
              // when the bare "settings" key itself is unset (see
              // resolvePermissionOrChildren). Payroll is the same idea for
              // unrelated sibling keys instead of tree children (see
              // ROUTE_OR_MODULES) -reachable if Payroll/Salary/Payslip is.
              return canViewRoute(user, item.path, moduleKey);
            });

          if (visibleItems.length === 0) return null;

          // Collapsed: no room for group headings, so groups are separated
          // by a hairline instead (skipped above the first visible group).
          const isFirstShown = shownGroups++ === 0;

          return (
          <div
            key={idx}
            className={
              collapsed
                ? `flex flex-col items-center gap-1 w-full ${isFirstShown ? '' : 'pt-3 border-t'}`
                : 'flex flex-col gap-0.5'
            }
            style={collapsed && !isFirstShown ? { borderColor: 'rgba(0,100,150,0.1)' } : undefined}
          >
            {!collapsed && group.heading && (
              <span
                className="px-3 mb-1 text-[9.5px] font-extrabold tracking-[0.2em] uppercase"
                style={{ color: 'rgba(0,60,100,0.45)' }}
              >
                {group.heading}
              </span>
            )}
            {visibleItems.map((item) =>
              collapsed ? (
                <RailItem key={item.path} item={withBadges(item)} currentPath={location} onClose={onClose} />
              ) : (
                <NavItem key={item.path} item={withBadges(item)} currentPath={location} onClose={onClose} />
              )
            )}
          </div>
          );
        })}
      </nav>

      {/* ── Who is signed in, for an HR Manager / HR Assistant: their category, so a restricted login knows it is one ── */}
      {(user?.category === 'hr_manager' || user?.category === 'hr_assistant') && (
        collapsed ? (
          <div className="flex justify-center pt-3" data-testid="profile-category">
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  className="flex items-center justify-center w-9 h-9 rounded-full text-[11px] font-bold"
                  style={user.category === 'hr_manager'
                    ? { background: '#ccfbf1', color: '#115e59' }
                    : { background: '#ede9fe', color: '#5b21b6' }}
                >
                  {initials}
                </span>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={10}>{user.name} · {user.categoryLabel}</TooltipContent>
            </Tooltip>
          </div>
        ) : (
          <div className="px-3 pt-3" data-testid="profile-category">
            <div className="flex items-center gap-2.5 rounded-xl px-3 py-2" style={{ background: '#f0f4f8' }}>
              <span
                className="flex items-center justify-center w-8 h-8 shrink-0 rounded-full text-[11px] font-bold"
                style={user.category === 'hr_manager'
                  ? { background: '#ccfbf1', color: '#115e59' }
                  : { background: '#ede9fe', color: '#5b21b6' }}
              >
                {initials}
              </span>
              <div className="min-w-0">
                <p className="text-[12.5px] font-semibold truncate" style={{ color: '#003c64' }}>{user.name}</p>
                <span
                  className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-[1px] rounded-full text-[10px] font-bold"
                  style={user.category === 'hr_manager'
                    ? { background: '#ccfbf1', color: '#115e59' }
                    : { background: '#ede9fe', color: '#5b21b6' }}
                  data-testid="profile-category-badge"
                >
                  {user.category === 'hr_manager'
                    ? <Briefcase className="w-2.5 h-2.5" strokeWidth={2.2} />
                    : <ClipboardList className="w-2.5 h-2.5" strokeWidth={2.2} />}
                  {user.categoryLabel ?? (user.category === 'hr_manager' ? 'HR Manager' : 'HR Assistant')}
                </span>
              </div>
            </div>
          </div>
        )
      )}

      {/* ── Sign Out ── */}
      {collapsed ? (
        <div className="flex justify-center px-[10px] py-3" style={{ borderTop: '1px solid rgba(0,100,150,0.08)' }}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={logout}
                data-testid="button-logout"
                aria-label="Sign out"
                className={`${railBtn} text-[#006496]/55 hover:text-[#c0392b] hover:bg-[#c0392b]/[0.07]`}
              >
                <LogOut className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={10}>Sign out</TooltipContent>
          </Tooltip>
        </div>
      ) : (
      <div className="px-3 py-3" style={{ borderTop: '1px solid rgba(0,100,150,0.08)' }}>
        <button
          onClick={logout}
          data-testid="button-logout"
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl transition-all duration-200 text-[13px] font-medium hover:translate-x-1"
          style={{ color: 'rgba(0,100,150,0.55)' }}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLElement).style.color = '#c0392b';
            (e.currentTarget as HTMLElement).style.background = 'rgba(192,57,43,0.06)';
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLElement).style.color = 'rgba(0,100,150,0.55)';
            (e.currentTarget as HTMLElement).style.background = 'transparent';
          }}
        >
          <LogOut className="w-4 h-4 shrink-0" strokeWidth={1.8} />
          <span>Sign Out</span>
        </button>
      </div>
      )}

      {/* ── Search Modal ── */}
      {isSearchOpen && <SearchModal onClose={() => setIsSearchOpen(false)} />}
    </div>
    </TooltipProvider>
  );
}

// Memoized: every HR page renders its own HrLayout, so without this a state change at a page's root (each keystroke in
// a search box kept there) re-rendered all ~55 nav rows and their tooltips/popovers. HrLayout passes stable props, so the
// sidebar now re-renders only for its own reasons (route, sign-in, badge counts, settings, collapse).
export const HrSidebar = React.memo(HrSidebarView);

export default HrSidebar;
