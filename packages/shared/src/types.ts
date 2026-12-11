import type { DataScope, Permission, Role } from './rbac.js';
import type { EmployeeStatus, EmploymentType } from './schemas.js';

export interface ApiErrorBody {
  error: { code: string; message: string; fields?: Record<string, string> };
}

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  isSuperAdmin: boolean;
  mfaEnabled: boolean;
}

export interface CompanyMembership {
  companyId: string;
  companyName: string;
  companyCode: string;
  role: Role;
  isDemo: boolean;
}

export interface MeResponse {
  user: SessionUser;
  activeCompany: CompanyMembership | null;
  memberships: CompanyMembership[];
  permissions: Permission[];
  employeeScope: DataScope | null;
  employeeId: string | null;
  csrfToken: string;
}

export interface Branch {
  id: string;
  name: string;
  code: string;
  city: string | null;
  state: string | null;
  countryCode: string;
  isActive: boolean;
  employeeCount: number;
}

export interface Department {
  id: string;
  name: string;
  code: string;
  parentId: string | null;
  isActive: boolean;
  employeeCount: number;
}

export interface Designation {
  id: string;
  title: string;
  level: number | null;
  isActive: boolean;
  employeeCount: number;
}

export interface EmployeeSummary {
  id: string;
  employeeCode: string;
  fullName: string;
  workEmail: string | null;
  departmentName: string | null;
  designationTitle: string | null;
  branchName: string | null;
  status: EmployeeStatus;
  employmentType: EmploymentType;
  dateOfJoining: string;
}

export interface EmergencyContact {
  name: string;
  relationship: string;
  phone: string;
}

export interface SensitiveEmployeeFields {
  personalEmail: string | null;
  personalPhone: string | null;
  dateOfBirth: string | null;
  gender: string | null;
  addressLine: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  emergencyContacts: EmergencyContact[];
}

export interface EmployeeDetail {
  id: string;
  version: number;
  employeeCode: string;
  firstName: string;
  lastName: string;
  fullName: string;
  workEmail: string | null;
  workPhone: string | null;
  branch: { id: string; name: string } | null;
  department: { id: string; name: string } | null;
  designation: { id: string; title: string } | null;
  manager: { id: string; fullName: string; employeeCode: string } | null;
  employmentType: EmploymentType;
  status: EmployeeStatus;
  dateOfJoining: string;
  probationEndDate: string | null;
  confirmationDate: string | null;
  exitDate: string | null;
  exitReason: string | null;
  createdAt: string;
  updatedAt: string;
  /** Present only when the caller may see sensitive fields (or is the employee). */
  sensitive: SensitiveEmployeeFields | null;
  canEdit: boolean;
}

export interface TimelineEvent {
  id: string;
  eventType: string;
  effectiveDate: string;
  summary: string;
  actorName: string | null;
  createdAt: string;
}

export interface DashboardSummary {
  asOf: string;
  scope: DataScope;
  headcount: {
    total: number;
    active: number;
    probation: number;
    noticePeriod: number;
    inactive: number;
    exited: number;
  };
  newHiresLast30Days: number;
  upcomingExits30Days: number;
  probationEnding30Days: number;
  byDepartment: { id: string | null; name: string; count: number }[];
  byBranch: { id: string | null; name: string; count: number }[];
  byEmploymentType: { type: EmploymentType; count: number }[];
  movement: { month: string; joiners: number; exits: number }[];
  /** Modules whose data does not exist yet. The UI shows these as not enabled rather than inventing numbers. */
  unavailableModules: string[];
}

export interface AuditLogEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorName: string | null;
  changedFields: string[];
  createdAt: string;
  ip: string | null;
}

export interface SearchResult {
  employees: { id: string; fullName: string; employeeCode: string; designationTitle: string | null }[];
  departments: { id: string; name: string }[];
}

export interface MfaChallengeResponse {
  mfaRequired: true;
  challengeToken: string;
}

export interface MfaSetupResponse {
  secret: string;
  otpauthUri: string;
}

export interface SessionInfo {
  id: string;
  current: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
}

export interface CompanyUser {
  userId: string;
  email: string;
  fullName: string;
  role: Role;
  membershipStatus: 'ACTIVE' | 'SUSPENDED';
  mfaEnabled: boolean;
  lastLoginAt: string | null;
  employee: { id: string; fullName: string; employeeCode: string } | null;
}

export interface OneTimeLink {
  url: string;
  expiresAt: string;
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}
