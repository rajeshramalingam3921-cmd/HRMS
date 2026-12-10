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
] as const;
export type Permission = (typeof PERMISSIONS)[number];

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

export const ROLE_DEFINITIONS: Record<Role, RoleDefinition> = {
  SUPER_ADMIN: { permissions: ALL, employeeScope: 'company' },
  COMPANY_ADMIN: { permissions: ALL, employeeScope: 'company' },
  HR_ADMIN: {
    permissions: [
      'dashboard.read', 'org.read', 'org.manage', 'employee.read', 'employee.create',
      'employee.update', 'employee.sensitive.read', 'employee.sensitive.update', 'audit.read',
    ],
    employeeScope: 'company',
  },
  HR_EXECUTIVE: {
    permissions: [
      'dashboard.read', 'org.read', 'employee.read', 'employee.create', 'employee.update',
      'employee.sensitive.read',
    ],
    employeeScope: 'company',
  },
  PAYROLL_MANAGER: {
    permissions: ['dashboard.read', 'org.read', 'employee.read'],
    employeeScope: 'company',
  },
  DEPARTMENT_MANAGER: {
    permissions: ['dashboard.read', 'org.read', 'employee.read'],
    employeeScope: 'department',
  },
  TEAM_LEADER: {
    permissions: ['dashboard.read', 'org.read', 'employee.read'],
    employeeScope: 'team',
  },
  EMPLOYEE: {
    permissions: ['org.read', 'employee.read'],
    employeeScope: 'self',
  },
  RECRUITER: {
    permissions: ['org.read', 'employee.read'],
    employeeScope: 'self',
  },
  AUDITOR: {
    permissions: ['dashboard.read', 'org.read', 'employee.read', 'audit.read'],
    employeeScope: 'company',
  },
};

export function roleHas(role: Role, permission: Permission): boolean {
  return ROLE_DEFINITIONS[role].permissions.includes(permission);
}
