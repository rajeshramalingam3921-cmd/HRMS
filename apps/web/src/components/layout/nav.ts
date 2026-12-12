import {
  BarChart3, BookOpen, Bot, BriefcaseBusiness, CalendarCheck, CalendarDays, ClipboardList, GraduationCap, LayoutDashboard,
  LifeBuoy, LockKeyhole, Network, ReceiptText, ScrollText, ShieldCheck, Target, Users, Wallet, type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@peopleos/shared';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  permission?: Permission;
  /** Shown when the user has any of these permissions. */
  anyOf?: Permission[];
}

export const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Workspace',
    items: [
      { label: 'Dashboard', to: '/', icon: LayoutDashboard, permission: 'dashboard.read' },
      { label: 'Employees', to: '/employees', icon: Users, permission: 'employee.read' },
      { label: 'Leave', to: '/leave', icon: CalendarDays },
      { label: 'Attendance', to: '/attendance', icon: CalendarCheck },
      { label: 'Payslips', to: '/payslips', icon: ReceiptText, permission: 'payslip.self' },
      { label: 'Performance', to: '/performance', icon: Target, anyOf: ['performance.self', 'performance.review', 'performance.manage'] },
      { label: 'Helpdesk', to: '/helpdesk', icon: LifeBuoy, anyOf: ['helpdesk.raise', 'helpdesk.manage'] },
      { label: 'Policies', to: '/policies', icon: BookOpen },
      { label: 'Policy assistant', to: '/assistant', icon: Bot, permission: 'ai.use' },
      { label: 'Organization', to: '/organization', icon: Network, permission: 'org.read' },
      { label: 'Audit log', to: '/audit', icon: ScrollText, permission: 'audit.read' },
    ],
  },
  {
    title: 'Talent',
    items: [
      { label: 'Recruitment', to: '/recruitment', icon: BriefcaseBusiness, anyOf: ['recruitment.read', 'recruitment.interview'] },
      { label: 'Onboarding & exits', to: '/lifecycle', icon: ClipboardList, anyOf: ['lifecycle.manage', 'performance.self'] },
      { label: 'Learning', to: '/learning', icon: GraduationCap, anyOf: ['learning.self', 'learning.read', 'learning.manage'] },
    ],
  },
  {
    title: 'Administration',
    items: [
      { label: 'Payroll', to: '/payroll', icon: Wallet, permission: 'payroll.read' },
      { label: 'Reports', to: '/reports', icon: BarChart3, permission: 'report.export' },
      { label: 'Users & roles', to: '/users', icon: ShieldCheck, permission: 'user.manage' },
      { label: 'Privacy', to: '/privacy', icon: LockKeyhole, permission: 'privacy.manage' },
    ],
  },
];
