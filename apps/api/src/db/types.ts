import type { ColumnType, Generated, Insertable, Selectable, Updateable } from 'kysely';
import type { ReportBuilderDefinition } from '@peopleos/shared';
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
  personal_data_retention_years: Generated<number | null>;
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
  anonymised_at: Generated<Date | null>;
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
  approval_steps: ColumnType<LeaveApprovalStepConfig[], string | undefined, string>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type LeaveApprovalKind = 'MANAGER' | 'SKIP_LEVEL' | 'HR';
export interface LeaveApprovalStepConfig { kind: LeaveApprovalKind; minDays: number }
/** One step of a request's resolved chain. approverEmployeeId is set for MANAGER / SKIP_LEVEL. */
export interface LeaveChainStep { kind: LeaveApprovalKind; approverEmployeeId?: string | null; fallback?: boolean }

export interface ReportDefinitionsTable {
  id: Generated<string>;
  company_id: string;
  name: string;
  source: 'employees' | 'leave' | 'training';
  definition: ColumnType<ReportBuilderDefinition, string, string>;
  shared: Generated<boolean>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface LeaveApprovalsTable {
  id: Generated<string>;
  company_id: string;
  request_id: string;
  step: number;
  kind: LeaveApprovalKind;
  decision: 'APPROVED' | 'REJECTED';
  decided_by: string;
  note: string | null;
  created_at: Generated<Date>;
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
  approval_chain: ColumnType<LeaveChainStep[] | null, string | null | undefined, string | null>;
  current_step: Generated<number>;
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

// ---------------- Phase 4: compensation & payroll (money in integer paise) ----------------
type Paise = ColumnType<number, number | bigint, number | bigint>;
type Json<T> = ColumnType<T, string, string>;
type GeneratedPaise = ColumnType<number, number | bigint | undefined, number | bigint>;

export interface SalaryComponentsTable {
  id: Generated<string>;
  company_id: string;
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  is_pf_wage: Generated<boolean>;
  is_taxable: Generated<boolean>;
  prorate: Generated<boolean>;
  sort_order: Generated<number>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CompensationRevisionsTable {
  id: Generated<string>;
  company_id: string;
  employee_id: string;
  effective_from: DateCol;
  annual_ctc_paise: Paise;
  reason: string;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface CompensationLinesTable {
  id: Generated<string>;
  company_id: string;
  revision_id: string;
  component_id: string;
  monthly_paise: Paise;
}

export interface EmployeePaymentDetailsTable {
  employee_id: string;
  company_id: string;
  account_holder: string;
  account_number_enc: string;
  account_last4: string;
  ifsc: string;
  bank_name: string | null;
  updated_by: string | null;
  updated_at: Generated<Date>;
}

export interface StatutoryRulesTable {
  id: Generated<string>;
  company_id: string;
  kind: 'PF' | 'ESI' | 'PT';
  jurisdiction: string;
  effective_from: DateCol;
  effective_to: ColumnType<string | null, string | null | undefined, string | null>;
  params: Json<Record<string, unknown>>;
  source_reference: string | null;
  verification_status: Generated<'UNVERIFIED' | 'VERIFIED'>;
  verified_by: string | null;
  verified_at: NullableTimestamp;
  notes: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type PayrollRunStatus = 'DRAFT' | 'CALCULATED' | 'APPROVED' | 'LOCKED' | 'CANCELLED';
export interface PayrollRunsTable {
  id: Generated<string>;
  company_id: string;
  period: string;
  status: Generated<PayrollRunStatus>;
  lop_source: Generated<'ATTENDANCE' | 'LEAVE_ONLY'>;
  employee_count: Generated<number>;
  gross_paise: GeneratedPaise;
  deductions_paise: GeneratedPaise;
  net_paise: GeneratedPaise;
  employer_paise: GeneratedPaise;
  uses_unverified_rules: Generated<boolean>;
  warnings: ColumnType<string[], string | undefined, string>;
  created_by: string | null;
  calculated_by: string | null;
  calculated_at: NullableTimestamp;
  approved_by: string | null;
  approved_at: NullableTimestamp;
  locked_by: string | null;
  locked_at: NullableTimestamp;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PayrollAdjustmentsTable {
  id: Generated<string>;
  company_id: string;
  run_id: string;
  employee_id: string;
  kind: 'EARNING' | 'DEDUCTION';
  code: string;
  label: string;
  amount_paise: Paise;
  is_taxable: Generated<boolean>;
  note: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
}

export interface PayrollRunEmployeesTable {
  id: Generated<string>;
  company_id: string;
  run_id: string;
  employee_id: string;
  revision_id: string | null;
  days_in_period: number;
  employed_days: Numeric;
  lop_days: Numeric;
  payable_days: Numeric;
  gross_paise: Paise;
  deductions_paise: Paise;
  net_paise: Paise;
  employer_paise: Paise;
  warnings: ColumnType<string[], string | undefined, string>;
}

export interface PayrollLinesTable {
  id: Generated<string>;
  company_id: string;
  run_id: string;
  run_employee_id: string;
  seq: number;
  kind: 'EARNING' | 'DEDUCTION' | 'EMPLOYER';
  code: string;
  label: string;
  amount_paise: Paise;
  basis: Json<Record<string, unknown>>;
}


// ---------------------------------------------------------------- Phase 5
type TS = Generated<Date>;
type NullDate = ColumnType<string | null, string | null | undefined, string | null>;

export interface JobRequisitionsTable {
  id: Generated<string>; company_id: string; title: string; department_id: string | null; branch_id: string | null;
  designation_id: string | null; openings: number; employment_type: string; description: Generated<string>;
  status: Generated<'DRAFT' | 'PENDING_APPROVAL' | 'OPEN' | 'ON_HOLD' | 'CLOSED' | 'REJECTED'>;
  requested_by: string; decided_by: string | null; decided_at: Date | null; decision_note: string | null;
  created_at: TS; updated_at: TS;
}
export interface CandidatesTable {
  id: Generated<string>; company_id: string; requisition_id: string; full_name: string; email: string; phone: string | null;
  source: Generated<string>; current_company: string | null; experience_months: number | null;
  stage: Generated<'APPLIED' | 'SCREENING' | 'INTERVIEW' | 'OFFER' | 'HIRED' | 'REJECTED' | 'WITHDRAWN'>;
  rejection_reason: string | null; notes: string | null; hired_employee_id: string | null; created_by: string | null;
  created_at: TS; updated_at: TS;
}
export interface CandidateStageEventsTable {
  id: Generated<string>; company_id: string; candidate_id: string; from_stage: string | null; to_stage: string;
  note: string | null; created_by: string | null; created_at: TS;
}
export interface InterviewsTable {
  id: Generated<string>; company_id: string; candidate_id: string; round_name: string; scheduled_at: Date | string;
  duration_minutes: Generated<number>; mode: Generated<string>; interviewer_user_id: string;
  status: Generated<'SCHEDULED' | 'COMPLETED' | 'CANCELLED'>; rating: number | null;
  recommendation: 'STRONG_YES' | 'YES' | 'NO' | 'STRONG_NO' | null; feedback: string | null; feedback_at: Date | null;
  created_by: string | null; created_at: TS;
}
export interface OffersTable {
  id: Generated<string>; company_id: string; candidate_id: string; annual_ctc_paise: Paise; joining_date: DateCol;
  designation_id: string | null; notes: string | null;
  status: Generated<'DRAFT' | 'APPROVED' | 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN'>;
  created_by: string; approved_by: string | null; approved_at: Date | null; responded_at: Date | null;
  created_at: TS; updated_at: TS;
}
export interface ChecklistTemplatesTable {
  id: Generated<string>; company_id: string; kind: 'ONBOARDING' | 'OFFBOARDING'; name: string; is_active: Generated<boolean>;
  created_at: TS; updated_at: TS;
}
export interface ChecklistTemplateTasksTable {
  id: Generated<string>; company_id: string; template_id: string; title: string; assignee: 'HR' | 'MANAGER' | 'EMPLOYEE' | 'IT';
  due_offset_days: number; sort_order: number;
}
export interface ChecklistsTable {
  id: Generated<string>; company_id: string; employee_id: string; kind: 'ONBOARDING' | 'OFFBOARDING'; template_name: string;
  anchor_date: DateCol; status: Generated<'OPEN' | 'COMPLETED' | 'CANCELLED'>; started_by: string | null;
  completed_at: Date | null; created_at: TS;
}
export interface ChecklistTasksTable {
  id: Generated<string>; company_id: string; checklist_id: string; title: string; assignee: 'HR' | 'MANAGER' | 'EMPLOYEE' | 'IT';
  due_date: DateCol; sort_order: number; status: Generated<'PENDING' | 'DONE' | 'NOT_APPLICABLE'>; note: string | null;
  completed_by: string | null; completed_at: Date | null;
}
export interface ReviewCyclesTable {
  id: Generated<string>; company_id: string; name: string; period_start: DateCol; period_end: DateCol;
  self_review_due: DateCol; manager_review_due: DateCol; status: Generated<'DRAFT' | 'ACTIVE' | 'CLOSED'>;
  created_by: string | null; created_at: TS; updated_at: TS;
}
export interface GoalsTable {
  id: Generated<string>; company_id: string; employee_id: string; cycle_id: string | null; title: string;
  description: string | null; weight: number; progress: Generated<number>; status: Generated<'ACTIVE' | 'COMPLETED' | 'DROPPED'>;
  due_date: NullDate; created_by: string | null; created_at: TS; updated_at: TS;
}
export interface PerformanceReviewsTable {
  id: Generated<string>; company_id: string; cycle_id: string; employee_id: string; reviewer_employee_id: string | null;
  status: Generated<'SELF_REVIEW' | 'MANAGER_REVIEW' | 'COMPLETED'>; self_rating: number | null; self_comments: string | null;
  self_submitted_at: Date | null; manager_rating: number | null; manager_comments: string | null;
  manager_submitted_by: string | null; manager_submitted_at: Date | null; acknowledged_at: Date | null;
  created_at: TS; updated_at: TS;
}
export interface HelpdeskTicketsTable {
  id: Generated<string>; company_id: string; number: ColumnType<number, never, never>; raised_by: string;
  employee_id: string | null; category: string; subject: string; description: string;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  status: Generated<'OPEN' | 'IN_PROGRESS' | 'WAITING' | 'RESOLVED' | 'CLOSED'>; assignee_user_id: string | null;
  due_at: Date | string; first_response_at: Date | null; resolved_at: Date | null; created_at: TS; updated_at: TS;
}
export interface TicketCommentsTable {
  id: Generated<string>; company_id: string; ticket_id: string; author_user_id: string | null; body: string;
  is_internal: Generated<boolean>; created_at: TS;
}
export interface AnnouncementsTable {
  id: Generated<string>; company_id: string; title: string; body: string; department_id: string | null;
  pinned: Generated<boolean>; expires_on: NullDate; created_by: string | null; created_at: TS; archived_at: Date | null;
}
export interface PoliciesTable {
  id: Generated<string>; company_id: string; title: string; category: string; requires_ack: Generated<boolean>;
  status: Generated<'DRAFT' | 'PUBLISHED' | 'ARCHIVED'>; draft_body: Generated<string>; current_version: Generated<number>;
  created_by: string | null; created_at: TS; updated_at: TS;
}
export interface PolicyVersionsTable {
  id: Generated<string>; company_id: string; policy_id: string; version: number; body: string; change_note: string | null;
  effective_from: DateCol; published_by: string | null; published_at: TS;
}
export interface PolicyAcknowledgmentsTable {
  id: Generated<string>; company_id: string; policy_version_id: string; user_id: string; acknowledged_at: TS;
}

// ---------------- Phase 7: learning ----------------
export interface CoursesTable {
  id: Generated<string>; company_id: string; title: string; description: string | null; category: string; delivery: string;
  provider: string | null; url: string | null; duration_hours: ColumnType<string | null, string | number | null | undefined, string | number | null>;
  is_mandatory: Generated<boolean>; validity_months: number | null; status: Generated<'ACTIVE' | 'ARCHIVED'>;
  auto_recertify: Generated<boolean>; recert_lead_days: Generated<number>;
  created_by: string | null; created_at: TS; updated_at: TS;
}
export interface CourseEnrollmentsTable {
  id: Generated<string>; company_id: string; course_id: string; employee_id: string; source: 'ASSIGNED' | 'SELF';
  assigned_by: string | null; due_date: NullDate; status: Generated<'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'>;
  started_at: Date | null; completed_at: Date | null; completion_note: string | null; completed_by: string | null;
  confirmed_by: string | null; confirmed_at: Date | null; cancelled_by: string | null; cancel_note: string | null;
  created_at: TS; updated_at: TS;
  auto_reason: Generated<'RECERTIFICATION' | 'RULE' | null>; rule_id: Generated<string | null>;
}
export interface CourseAssignmentRulesTable {
  id: Generated<string>; company_id: string; course_id: string; applies_to: 'NEW_JOINERS' | 'EVERYONE'; effective_from: DateCol;
  department_id: string | null; branch_id: string | null; designation_id: string | null; employment_type: EmploymentType | null;
  due_days: number; is_active: Generated<boolean>; created_by: string | null; created_at: TS; updated_at: TS;
}
export interface LearningAutomationRunsTable {
  id: Generated<string>; company_id: string; run_date: DateCol; trigger: 'SCHEDULED' | 'MANUAL'; run_by: string | null;
  recertifications: number; rule_assignments: number; created_at: TS;
}
export interface CertificationsTable {
  id: Generated<string>; company_id: string; employee_id: string; name: string; issuer: string; credential_id: string | null;
  issued_on: DateCol; expires_on: NullDate; status: Generated<'PENDING' | 'VERIFIED' | 'REJECTED'>; review_note: string | null;
  verified_by: string | null; verified_at: Date | null; created_by: string | null; created_at: TS; updated_at: TS;
  file_id: Generated<string | null>;
  expiry_alert_stage: Generated<'SOON' | 'EXPIRED' | null>; expiry_alert_on: Generated<NullDate>;
}
export interface SkillsTable {
  id: Generated<string>; company_id: string; name: string; category: string | null; is_active: Generated<boolean>; created_at: TS;
}
export interface EmployeeSkillsTable {
  company_id: string; employee_id: string; skill_id: string; level: number; updated_at: Generated<Date>;
}

// ---------------- Income tax (TDS) worksheet ----------------
export interface IncomeTaxRuleSetsTable {
  id: Generated<string>; company_id: string; financial_year: string; regime: 'OLD' | 'NEW'; is_default: Generated<boolean>;
  params: Json<Record<string, unknown>>; source_reference: string | null; verification_status: Generated<'UNVERIFIED' | 'VERIFIED'>;
  verified_by: string | null; verified_at: Date | null; notes: string | null; created_by: string | null; created_at: TS; updated_at: TS;
}
export interface TaxDeclarationsTable {
  id: Generated<string>; company_id: string; employee_id: string; financial_year: string; regime: 'OLD' | 'NEW';
  deductions: Json<{ section: string; description: string | null; amount: number }[]>; other_income_paise: Generated<number>;
  previous_employer_income_paise: Generated<number>; previous_employer_tds_paise: Generated<number>;
  status: Generated<'SUBMITTED' | 'VERIFIED' | 'REJECTED'>; submitted_by: string | null; submitted_at: TS;
  reviewed_by: string | null; reviewed_at: Date | null; review_note: string | null; created_at: TS; updated_at: TS;
}

// ---------------- Full-and-final settlement ----------------
export type SettlementStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID' | 'CANCELLED';
export interface FinalSettlementsTable {
  id: Generated<string>; company_id: string; employee_id: string; last_working_day: DateCol; status: Generated<SettlementStatus>;
  inputs: Json<Record<string, unknown>>; earnings_paise: Generated<number>; deductions_paise: Generated<number>; net_paise: Generated<number>;
  warnings: Json<string[]>; notes: string | null; created_by: string | null; submitted_by: string | null; submitted_at: Date | null;
  approved_by: string | null; approved_at: Date | null; return_note: string | null; paid_by: string | null; paid_at: Date | null;
  payment_reference: string | null; cancelled_by: string | null; cancel_reason: string | null; created_at: TS; updated_at: TS;
}
export interface FinalSettlementLinesTable {
  id: Generated<string>; company_id: string; settlement_id: string; seq: number; kind: 'EARNING' | 'DEDUCTION'; code: string; label: string;
  amount_paise: Paise; source: 'COMPUTED' | 'MANUAL'; basis: Json<Record<string, unknown>>; created_by: string | null; created_at: TS;
}

// ---------------- Documents ----------------
export interface StoredFilesTable {
  id: Generated<string>; company_id: string; storage_key: string; original_name: string; content_type: string; size_bytes: number;
  sha256: string; uploaded_by: string | null; created_at: TS;
  scan_status: Generated<'CLEAN' | 'NOT_SCANNED'>; scanned_at: Date | null; removed_at: Generated<Date | null>;
}
export interface EmployeeDocumentsTable {
  id: Generated<string>; company_id: string; employee_id: string; file_id: string; category: string; title: string; expires_on: NullDate;
  status: Generated<'ACTIVE' | 'ARCHIVED'>; uploaded_by: string | null; archived_by: string | null; archived_at: Date | null;
  archive_reason: string | null; created_at: TS;
  expiry_alert_stage: Generated<'SOON' | 'EXPIRED' | null>; expiry_alert_on: Generated<NullDate>;
}
export interface AnonymisationRequestsTable {
  id: Generated<string>; company_id: string; employee_id: string; status: Generated<'REQUESTED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED'>;
  reason: string; requested_by: string; requested_at: TS; decided_by: string | null; decided_at: Date | null; decision_note: string | null;
  summary: ColumnType<Record<string, number> | null, string | null | undefined, string | null>;
}
export type EmailKind = 'INVITE' | 'PASSWORD_RESET';
export type EmailStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
export interface EmailOutboxTable {
  id: Generated<string>; company_id: string | null; kind: EmailKind; user_id: string | null; to_address: string; subject: string;
  body_enc: string | null; status: Generated<EmailStatus>; attempts: Generated<number>; next_attempt_at: Timestamp; claimed_at: NullableTimestamp;
  last_error: string | null; created_by: string | null; created_at: Timestamp; sent_at: NullableTimestamp;
}

export interface ScheduledJobRunsTable {
  company_id: string; job: 'LEARNING_AUTOMATION' | 'EXPIRY_ALERTS'; run_date: DateCol; status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  attempts: Generated<number>; summary: ColumnType<Record<string, number> | null, string | null | undefined, string | null>; error: string | null; started_at: TS; finished_at: Date | null;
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
  leave_approvals: LeaveApprovalsTable;
  report_definitions: ReportDefinitionsTable;
  course_assignment_rules: CourseAssignmentRulesTable;
  learning_automation_runs: LearningAutomationRunsTable;
  scheduled_job_runs: ScheduledJobRunsTable;
  email_outbox: EmailOutboxTable;
  anonymisation_requests: AnonymisationRequestsTable;
  shifts: ShiftsTable;
  attendance_records: AttendanceRecordsTable;
  attendance_regularizations: AttendanceRegularizationsTable;
  salary_components: SalaryComponentsTable;
  compensation_revisions: CompensationRevisionsTable;
  compensation_lines: CompensationLinesTable;
  employee_payment_details: EmployeePaymentDetailsTable;
  statutory_rules: StatutoryRulesTable;
  payroll_runs: PayrollRunsTable;
  payroll_adjustments: PayrollAdjustmentsTable;
  payroll_run_employees: PayrollRunEmployeesTable;
  payroll_lines: PayrollLinesTable;
  job_requisitions: JobRequisitionsTable;
  candidates: CandidatesTable;
  candidate_stage_events: CandidateStageEventsTable;
  interviews: InterviewsTable;
  offers: OffersTable;
  checklist_templates: ChecklistTemplatesTable;
  checklist_template_tasks: ChecklistTemplateTasksTable;
  checklists: ChecklistsTable;
  checklist_tasks: ChecklistTasksTable;
  review_cycles: ReviewCyclesTable;
  goals: GoalsTable;
  performance_reviews: PerformanceReviewsTable;
  helpdesk_tickets: HelpdeskTicketsTable;
  ticket_comments: TicketCommentsTable;
  announcements: AnnouncementsTable;
  policies: PoliciesTable;
  policy_versions: PolicyVersionsTable;
  policy_acknowledgments: PolicyAcknowledgmentsTable;
  courses: CoursesTable;
  course_enrollments: CourseEnrollmentsTable;
  certifications: CertificationsTable;
  skills: SkillsTable;
  employee_skills: EmployeeSkillsTable;
  income_tax_rule_sets: IncomeTaxRuleSetsTable;
  tax_declarations: TaxDeclarationsTable;
  final_settlements: FinalSettlementsTable;
  final_settlement_lines: FinalSettlementLinesTable;
  stored_files: StoredFilesTable;
  employee_documents: EmployeeDocumentsTable;
}

export type EmployeeRow = Selectable<EmployeesTable>;
export type NewEmployee = Insertable<EmployeesTable>;
export type EmployeeUpdate = Updateable<EmployeesTable>;
