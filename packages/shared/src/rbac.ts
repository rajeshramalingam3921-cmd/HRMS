/**
 * Role and permission catalogue for NUVYENTRA PeopleOS.
 *
 * This file is shared so the UI can adapt navigation, but every check that
 * matters is enforced server-side (see apps/api/src/auth/authorize.ts).
 * Hiding a button in the UI is never the security control.
 */

export const ROLES = [
  'SUPER_ADMIN',
  'COMPANY_ADMIN',
  'HR_ADMIN',
  'HR_EXECUTIVE',
  'PAYROLL_MANAGER',
  'DEPARTMENT_MANAGER',
  'TEAM_LEADER',
  'EMPLOYEE',
  'RECRUITER',
  'AUDITOR',
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  SUPER_ADMIN: 'Super Administrator',
  COMPANY_ADMIN: 'Company Administrator',
  HR_ADMIN: 'HR Administrator',
  HR_EXECUTIVE: 'HR Executive',
  PAYROLL_MANAGER: 'Payroll Manager',
  DEPARTMENT_MANAGER: 'Department Manager',
  TEAM_LEADER: 'Team Leader',
  EMPLOYEE: 'Employee',
  RECRUITER: 'Recruiter',
  AUDITOR: 'Auditor (Read-only)',
};

export const PERMISSIONS = [
  'dashboard.read',
  'org.read',
  'org.manage',
  'employee.read', // scope decided by the role's data scope
  'employee.create',
  'employee.update',
  'employee.sensitive.read', // personal contact, DOB, address, emergency contacts
  'employee.sensitive.update',
  'audit.read',
  'user.manage',
  // Leave
  'leave.self', // apply for own leave, view own balances
  'leave.read', // view leave records within data scope (read-only)
  'leave.approve', // approve/reject requests within data scope
  'leave.manage', // configure leave types, holidays, adjust balances
  // Attendance
  'attendance.self',
  'attendance.read',
  'attendance.approve',
  'attendance.manage',
  // Compensation & payroll
  'compensation.read',
  'compensation.manage',
  'payroll.read',
  'payroll.run', // create and calculate payroll runs
  'payroll.approve', // approve and lock payroll runs (separate from payroll.run)
  'payslip.self',
  // Talent
  'recruitment.read',
  'recruitment.manage',
  'recruitment.interview',
  'lifecycle.manage', // onboarding and offboarding checklists
  'performance.self',
  'performance.review', // manager reviews within data scope
  'performance.manage',
  'learning.self', // own courses, certifications and skills
  'learning.read', // learning records of employees in data scope
  'learning.assign', // assign courses to employees in data scope
  'learning.manage', // course and skill catalog, company-wide assignment, certification verification
  // Service
  'helpdesk.raise',
  'helpdesk.manage',
  'announcement.manage',
  'policy.manage',
  'report.export',
  'ai.use',
  'privacy.manage', // export an employee's personal data on request; request anonymisation of long-exited employees
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABELS: Partial<Record<Permission, string>> = {
  'payroll.approve': 'Approve and lock payroll',
  'privacy.manage': 'Handle personal-data requests',
  'employee.sensitive.read': 'View personal details',
};

/**
 * Data scope for employee records.
 * - company: every employee in the active company
 * - department: employees in the user's own department
 * - team: the user's direct and indirect reports
 * - self: only the user's own employee record
 */
export type DataScope = 'company' | 'department' | 'team' | 'self';

export interface RoleDefinition {
  permissions: readonly Permission[];
  employeeScope: DataScope;
}

const ALL: readonly Permission[] = PERMISSIONS;
const SELF_SERVICE: Permission[] = ['org.read', 'employee.read', 'leave.self', 'attendance.self', 'payslip.self', 'performance.self', 'helpdesk.raise', 'ai.use', 'learning.self'];
const MANAGER: Permission[] = [...SELF_SERVICE, 'dashboard.read', 'leave.read', 'leave.approve', 'attendance.read', 'attendance.approve', 'performance.review', 'recruitment.interview', 'learning.read', 'learning.assign'];

export const ROLE_DEFINITIONS: Record<Role, RoleDefinition> = {
  SUPER_ADMIN: { permissions: ALL, employeeScope: 'company' },
  COMPANY_ADMIN: { permissions: ALL, employeeScope: 'company' },
  HR_ADMIN: {
    permissions: [
      ...SELF_SERVICE, 'dashboard.read', 'org.manage', 'employee.create', 'employee.update', 'employee.sensitive.read',
      'employee.sensitive.update', 'audit.read', 'leave.read', 'leave.approve', 'leave.manage', 'attendance.read',
      'attendance.approve', 'attendance.manage', 'compensation.read', 'payroll.read', 'recruitment.read',
      'recruitment.manage', 'recruitment.interview', 'lifecycle.manage', 'performance.review', 'performance.manage',
      'helpdesk.manage', 'announcement.manage', 'policy.manage', 'report.export', 'learning.read', 'learning.assign', 'learning.manage',
      'privacy.manage',
    ],
    employeeScope: 'company',
  },
  HR_EXECUTIVE: {
    permissions: [
      ...SELF_SERVICE, 'dashboard.read', 'employee.create', 'employee.update', 'employee.sensitive.read',
      'leave.read', 'leave.approve', 'leave.manage', 'attendance.read', 'attendance.approve', 'attendance.manage',
      'recruitment.read', 'recruitment.manage', 'recruitment.interview', 'lifecycle.manage', 'helpdesk.manage',
      'learning.read', 'learning.assign', 'learning.manage',
    ],
    employeeScope: 'company',
  },
  PAYROLL_MANAGER: {
    permissions: [
      ...SELF_SERVICE, 'dashboard.read', 'leave.read', 'attendance.read', 'compensation.read', 'compensation.manage',
      'payroll.read', 'payroll.run', 'report.export',
    ],
    employeeScope: 'company',
  },
  DEPARTMENT_MANAGER: { permissions: MANAGER, employeeScope: 'department' },
  TEAM_LEADER: { permissions: MANAGER, employeeScope: 'team' },
  EMPLOYEE: { permissions: SELF_SERVICE, employeeScope: 'self' },
  RECRUITER: {
    permissions: [...SELF_SERVICE, 'recruitment.read', 'recruitment.manage', 'recruitment.interview'],
    employeeScope: 'self',
  },
  AUDITOR: {
    permissions: [
      'dashboard.read', 'org.read', 'employee.read', 'audit.read', 'leave.read', 'attendance.read', 'payroll.read',
      'recruitment.read', 'report.export', 'learning.read',
    ],
    employeeScope: 'company',
  },
};

/** Roles a user with `user.manage` may assign. Super Administrator is platform-level and never assignable here. */
export const ASSIGNABLE_ROLES: Role[] = ROLES.filter((r) => r !== 'SUPER_ADMIN');

export function roleHas(role: Role, permission: Permission): boolean {
  return ROLE_DEFINITIONS[role].permissions.includes(permission);
}
