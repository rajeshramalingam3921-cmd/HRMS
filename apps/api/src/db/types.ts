import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';
import type { EmployeeStatus, EmploymentType, Role } from '@peopleos/shared';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
/** DATE columns are returned as 'YYYY-MM-DD' strings (type parser configured in db/index.ts). */
type DateCol = ColumnType<string, string, string>;
type NullableDate = ColumnType<string | null, string | null | undefined, string | null>;

export interface CompaniesTable {
  id: Generated<string>;
  name: string;
  legal_name: string | null;
  code: string;
  country_code: Generated<string>;
  timezone: Generated<string>;
  currency: Generated<string>;
  is_demo: Generated<boolean>;
  weekly_off_days: Generated<number[]>;
  status: Generated<'ACTIVE' | 'SUSPENDED'>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface BranchesTable {
  id: Generated<string>;
  company_id: string;
  name: string;
  code: string;
  city: string | null;
  state: string | null;
  country_code: Generated<string>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface DepartmentsTable {
  id: Generated<string>;
  company_id: string;
  name: string;
  code: string;
  parent_id: string | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface DesignationsTable {
  id: Generated<string>;
  company_id: string;
  title: string;
  level: number | null;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  full_name: string;
  is_super_admin: Generated<boolean>;
  status: Generated<'ACTIVE' | 'DISABLED'>;
  failed_login_count: Generated<number>;
  locked_until: NullableTimestamp;
  mfa_enabled: Generated<boolean>;
  mfa_secret_enc: string | null;
  mfa_pending_secret_enc: string | null;
  mfa_last_step: number | null;
  mfa_recovery_hashes: Generated<string[]>;
  last_login_at: NullableTimestamp;
  password_changed_at: Generated<Date>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CompanyMembershipsTable {
  id: Generated<string>;
  user_id: string;
  company_id: string;
  role: Role;
  status: Generated<'ACTIVE' | 'SUSPENDED'>;
  created_at: Generated<Date>;
}

export interface SessionsTable {
  id: Generated<string>;
  token_hash: string;
  csrf_token: string;
  user_id: string;
  active_company_id: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  expires_at: Timestamp;
  revoked_at: NullableTimestamp;
}

export interface EmployeesTable {
  id: Generated<string>;
  company_id: string;
  employee_code: string;
  user_id: string | null;
  first_name: string;
  last_name: Generated<string>;
  work_email: string | null;
  work_phone: string | null;
  branch_id: string | null;
  department_id: string | null;
  designation_id: string | null;
  manager_id: string | null;
  employment_type: EmploymentType;
  status: EmployeeStatus;
  date_of_joining: DateCol;
  probation_end_date: NullableDate;
  confirmation_date: NullableDate;
  exit_date: NullableDate;
  exit_reason: string | null;
  personal_email: string | null;
  personal_phone: string | null;
  date_of_birth: NullableDate;
  gender: string | null;
  address_line: string | null;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  shift_id: Generated<string | null>;
  version: Generated<number>;
  created_by: string | null;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface EmergencyContactsTable {
  id: Generated<string>;
  company_id: string;
  employee_id: string;
  name: string;
  relationship: string;
  phone: string;
  sort_order: Generated<number>;
}

export interface EmploymentEventsTable {
  id: Generated<string>;
  company_id: string;
  employee_id: string;
  event_type: string;
  effective_date: DateCol;
  details: ColumnType<Record<string, unknown>, string, string>;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface AuditLogsTable {
  id: Generated<string>;
  company_id: string | null;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  changed_fields: ColumnType<string[], string[], never>;
  metadata: ColumnType<Record<string, unknown>, string, never>;
  ip: string | null;
  user_agent: string | null;
  created_at: Generated<Date>;
}

export interface LoginChallengesTable {
  id: Generated<string>;
  token_hash: string;
  user_id: string;
  attempts: Generated<number>;
  expires_at: Timestamp;
  used_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export interface PasswordResetTokensTable {
  id: Generated<string>;
  token_hash: string;
  user_id: string;
  created_by: string | null;
  purpose: 'INVITE' | 'RESET';
  expires_at: Timestamp;
  used_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export interface NotificationsTable {
  id: Generated<string>;
  company_id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: NullableTimestamp;
  created_at: Generated<Date>;
}

/** NUMERIC columns arrive as strings from pg; convert explicitly where needed. */
type Numeric = ColumnType<string, string | number, string | number>;

export interface HolidaysTable {
  id: Generated<string>;
  company_id: string;
  branch_id: string | null;
  date: DateCol;
  name: string;
  is_optional: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface LeaveTypesTable {
  id: Generated<string>;
  company_id: string;
  code: string;
  name: string;
  is_paid: Generated<boolean>;
  annual_entitlement: Numeric;
  accrual: 'ANNUAL' | 'MONTHLY' | 'NONE';
  carry_forward_max: Numeric;
  allow_half_day: Generated<boolean>;
  allow_negative: Generated<boolean>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface LeaveRequestsTable {
  id: Generated<string>;
  company_id: string;
  employee_id: string;
  leave_type_id: string;
  start_date: DateCol;
  end_date: DateCol;
  half_day: 'FIRST_HALF' | 'SECOND_HALF' | null;
  days: Numeric;
  reason: string | null;
  status: Generated<LeaveStatus>;
  requested_by: string | null;
  decided_by: string | null;
  decided_at: NullableTimestamp;
  decision_note: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface LeaveLedgerTable {
  id: Generated<string>;
  company_id: string;
  employee_id: string;
  leave_type_id: string;
  year: number;
  kind: 'GRANT' | 'ACCRUAL' | 'CARRY_FORWARD' | 'LAPSE' | 'ADJUSTMENT' | 'APPLICATION' | 'CANCELLATION';
  period: string | null;
  amount: Numeric;
  request_id: string | null;
  note: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface ShiftsTable {
  id: Generated<string>;
  company_id: string;
  name: string;
  start_time: string;
  end_time: string;
  grace_minutes: Generated<number>;
  half_day_minutes: Generated<number>;
  full_day_minutes: Generated<number>;
  is_default: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AttendanceRecordsTable {
  id: Generated<string>;
  company_id: string;
  employee_id: string;
  date: DateCol;
  check_in: NullableTimestamp;
  check_out: NullableTimestamp;
  source: Generated<'WEB' | 'MANUAL' | 'DEVICE'>;
  check_in_ip: string | null;
  check_out_ip: string | null;
  worked_minutes: Generated<number>;
  late_minutes: Generated<number>;
  early_leave_minutes: Generated<number>;
  overtime_minutes: Generated<number>;
  status: Generated<'IN_PROGRESS' | 'PRESENT' | 'HALF_DAY' | 'ABSENT'>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AttendanceRegularizationsTable {
  id: Generated<string>;
  company_id: string;
  employee_id: string;
  date: DateCol;
  check_in: Timestamp;
  check_out: Timestamp;
  reason: string;
  status: Generated<LeaveStatus>;
  requested_by: string | null;
  decided_by: string | null;
  decided_at: NullableTimestamp;
  decision_note: string | null;
  created_at: Generated<Date>;
}

export interface Database {
  companies: CompaniesTable;
  branches: BranchesTable;
  departments: DepartmentsTable;
  designations: DesignationsTable;
  users: UsersTable;
  company_memberships: CompanyMembershipsTable;
  sessions: SessionsTable;
  employees: EmployeesTable;
  emergency_contacts: EmergencyContactsTable;
  employment_events: EmploymentEventsTable;
  audit_logs: AuditLogsTable;
  login_challenges: LoginChallengesTable;
  password_reset_tokens: PasswordResetTokensTable;
  notifications: NotificationsTable;
  holidays: HolidaysTable;
  leave_types: LeaveTypesTable;
  leave_requests: LeaveRequestsTable;
  leave_ledger: LeaveLedgerTable;
  shifts: ShiftsTable;
  attendance_records: AttendanceRecordsTable;
  attendance_regularizations: AttendanceRegularizationsTable;
}

export type EmployeeRow = Selectable<EmployeesTable>;
export type NewEmployee = Insertable<EmployeesTable>;
export type EmployeeUpdate = Updateable<EmployeesTable>;
