import {
  BarChart3, Bot, BriefcaseBusiness, CalendarCheck, CalendarDays, ClipboardList, GraduationCap, LayoutDashboard,
  LifeBuoy, Network, ScrollText, ShieldCheck, Target, Users, Wallet, type LucideIcon,
} from 'lucide-react';
import type { Permission } from '@peopleos/shared';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  permission?: Permission;
  /** Module not built yet: routes to an honest "planned" page. */
  planned?: boolean;
}

export const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Workspace',
    items: [
      { label: 'Dashboard', to: '/', icon: LayoutDashboard, permission: 'dashboard.read' },
      { label: 'Employees', to: '/employees', icon: Users, permission: 'employee.read' },
      { label: 'Organization', to: '/organization', icon: Network, permission: 'org.read' },
      { label: 'Audit log', to: '/audit', icon: ScrollText, permission: 'audit.read' },
    ],
  },
  {
    title: 'Administration',
    items: [
      { label: 'Users & roles', to: '/users', icon: ShieldCheck, permission: 'user.manage' },
    ],
  },
  {
    title: 'Planned modules',
    items: [
      { label: 'Recruitment', to: '/modules/recruitment', icon: BriefcaseBusiness, planned: true },
      { label: 'Onboarding', to: '/modules/onboarding', icon: ClipboardList, planned: true },
      { label: 'Attendance', to: '/modules/attendance', icon: CalendarCheck, planned: true },
      { label: 'Leave', to: '/modules/leave', icon: CalendarDays, planned: true },
      { label: 'Payroll', to: '/modules/payroll', icon: Wallet, planned: true },
      { label: 'Performance', to: '/modules/performance', icon: Target, planned: true },
      { label: 'Learning', to: '/modules/learning', icon: GraduationCap, planned: true },
      { label: 'Helpdesk', to: '/modules/helpdesk', icon: LifeBuoy, planned: true },
      { label: 'Reports', to: '/modules/reports', icon: BarChart3, planned: true },
      { label: 'AI Assistant', to: '/modules/ai-assistant', icon: Bot, planned: true },
    ],
  },
];
