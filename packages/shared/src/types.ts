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
  today: {
    date: string;
    isWorkingDay: boolean;
    nonWorkingReason: string | null;
    present: number;
    late: number;
    onLeave: number;
    notCheckedIn: number;
  } | null;
  pendingApprovals: { leave: number; attendance: number };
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

export interface LeaveType {
  id: string;
  code: string;
  name: string;
  isPaid: boolean;
  annualEntitlement: number;
  accrual: 'ANNUAL' | 'MONTHLY' | 'NONE';
  carryForwardMax: number;
  allowHalfDay: boolean;
  allowNegative: boolean;
  isActive: boolean;
}

export interface LeaveBalance {
  leaveTypeId: string;
  code: string;
  name: string;
  isPaid: boolean;
  credited: number;
  used: number;
  pending: number;
  /** credited − used (ledger balance) − pending */
  available: number;
}

export interface LeaveRequestItem {
  id: string;
  employee: { id: string; fullName: string; employeeCode: string };
  leaveType: { id: string; code: string; name: string };
  startDate: string;
  endDate: string;
  halfDay: 'FIRST_HALF' | 'SECOND_HALF' | null;
  days: number;
  reason: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  canDecide: boolean;
  canCancel: boolean;
}

export interface LeaveLedgerEntry {
  id: string;
  kind: string;
  amount: number;
  period: string | null;
  note: string | null;
  createdAt: string;
  leaveTypeCode: string;
}

export interface Holiday {
  id: string;
  date: string;
  name: string;
  branchId: string | null;
  branchName: string | null;
  isOptional: boolean;
}

export interface LeavePreview {
  days: number;
  available: number | null;
  excludedDates: { date: string; reason: string }[];
}

export interface Shift {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  graceMinutes: number;
  halfDayMinutes: number;
  fullDayMinutes: number;
  isDefault: boolean;
}

export type DayStatus = 'PRESENT' | 'HALF_DAY' | 'ABSENT' | 'IN_PROGRESS' | 'LEAVE' | 'HALF_DAY_LEAVE' | 'HOLIDAY' | 'WEEKLY_OFF' | 'UPCOMING';

export interface AttendanceDay {
  date: string;
  status: DayStatus;
  checkIn: string | null;
  checkOut: string | null;
  workedMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeMinutes: number;
  note: string | null;
}

export interface AttendanceToday {
  date: string;
  timezone: string;
  shift: Shift | null;
  record: AttendanceDay | null;
  isWorkingDay: boolean;
  nonWorkingReason: string | null;
}

export interface AttendanceSummaryRow {
  employee: { id: string; fullName: string; employeeCode: string; departmentName: string | null };
  present: number;
  halfDay: number;
  absent: number;
  leave: number;
  late: number;
  workedMinutes: number;
}

export interface RegularizationItem {
  id: string;
  employee: { id: string; fullName: string; employeeCode: string };
  date: string;
  checkIn: string;
  checkOut: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  decisionNote: string | null;
  createdAt: string;
  canDecide: boolean;
}

export interface CalendarEntry {
  date: string;
  type: 'HOLIDAY' | 'LEAVE';
  label: string;
  employeeId?: string;
  halfDay?: boolean;
}
