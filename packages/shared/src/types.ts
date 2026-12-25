import type { DataScope, Permission, Role } from './rbac.js';
import type { ReportBuilderDefinition, CandidateStage, EmployeeStatus, EmploymentType, RequisitionStatus, TicketPriority, TicketStatus } from './schemas.js';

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
  recruitment: { openRequisitions: number; openPositions: number; activeCandidates: number; awaitingApproval: number } | null;
  helpdesk: { open: number; overdue: number; unassigned: number } | null;
  learning: { overdueCourses: number; pendingVerifications: number; expiringCertifications: number } | null;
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

/**
 * An invitation or password-reset link. With email delivery on, the link is emailed and never shown
 * to the administrator (EMAIL). Otherwise, or when the address may not be emailed (for example a
 * demo domain), it is shown once to pass on (LINK), with the reason it was not emailed.
 */
export type OneTimeLink =
  | { delivery: 'LINK'; url: string; expiresAt: string; notEmailedReason: string | null }
  | { delivery: 'EMAIL'; email: string; expiresAt: string };

export type EmailStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
export interface EmailLogEntry {
  id: string;
  kind: 'INVITE' | 'PASSWORD_RESET';
  toAddress: string;
  status: EmailStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}
export interface EmailOverview { enabled: boolean; items: EmailLogEntry[] }

/** Public sign-in options, so the sign-in page can offer self-service reset only when it works. */
export interface AuthOptions { passwordResetByEmail: boolean }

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
  approvalSteps: { kind: 'MANAGER' | 'SKIP_LEVEL' | 'HR'; minDays: number }[];
}

export interface LeaveApprovalStepView {
  step: number;
  kind: 'MANAGER' | 'SKIP_LEVEL' | 'HR';
  /** Named approver for manager steps, when known. */
  approverName: string | null;
  /** True when a manager step was routed to HR because there was no manager. */
  fallback: boolean;
  state: 'APPROVED' | 'REJECTED' | 'WAITING' | 'UPCOMING' | 'SKIPPED';
  decidedBy: string | null;
  decidedAt: string | null;
  note: string | null;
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
  /** Empty for requests decided before approval chains existed. */
  approvals: LeaveApprovalStepView[];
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
  /** Who will be asked, in order. */
  approvers: string[];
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

// ---------------- Phase 4: compensation & payroll (all money in integer paise) ----------------
export interface SalaryComponent {
  id: string; code: string; name: string; kind: 'EARNING' | 'DEDUCTION';
  isPfWage: boolean; isTaxable: boolean; prorate: boolean; sortOrder: number; isActive: boolean;
}

export interface CompensationRevision {
  id: string;
  effectiveFrom: string;
  annualCtc: number;
  reason: string;
  createdBy: string | null;
  createdAt: string;
  lines: { componentId: string; code: string; name: string; kind: 'EARNING' | 'DEDUCTION'; monthly: number }[];
}

export interface PaymentDetails {
  accountHolder: string;
  accountMasked: string;
  ifsc: string;
  bankName: string | null;
  updatedAt: string;
}

export interface EmployeeCompensation {
  revisions: CompensationRevision[];
  current: CompensationRevision | null;
  paymentDetails: PaymentDetails | null;
  canManage: boolean;
}

export interface StatutoryRule {
  id: string;
  kind: 'PF' | 'ESI' | 'PT';
  jurisdiction: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** Stored form: rates in basis points, amounts in paise. */
  params: Record<string, unknown>;
  sourceReference: string | null;
  verificationStatus: 'UNVERIFIED' | 'VERIFIED';
  verifiedBy: string | null;
  verifiedAt: string | null;
  notes: string | null;
  createdBy: string | null;
}

export type PayrollRunStatus = 'DRAFT' | 'CALCULATED' | 'APPROVED' | 'LOCKED' | 'CANCELLED';

export interface PayrollRunSummary {
  id: string;
  period: string;
  status: PayrollRunStatus;
  lopSource: 'ATTENDANCE' | 'LEAVE_ONLY';
  employeeCount: number;
  gross: number;
  deductions: number;
  net: number;
  employer: number;
  usesUnverifiedRules: boolean;
  warnings: string[];
  createdBy: string | null;
  calculatedBy: string | null;
  calculatedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
  createdAt: string;
}

export interface PayrollRunEmployee {
  id: string;
  employee: { id: string; fullName: string; employeeCode: string; departmentName: string | null };
  daysInPeriod: number;
  employedDays: number;
  lopDays: number;
  payableDays: number;
  gross: number;
  deductions: number;
  net: number;
  employer: number;
  warnings: string[];
}

export interface PayrollAdjustment {
  id: string;
  employee: { id: string; fullName: string; employeeCode: string };
  kind: 'EARNING' | 'DEDUCTION';
  code: string;
  label: string;
  amount: number;
  isTaxable: boolean;
  note: string | null;
}

export interface PayrollRunDetail {
  run: PayrollRunSummary;
  isDemoCompany: boolean;
  employees: PayrollRunEmployee[];
  adjustments: PayrollAdjustment[];
  canRun: boolean;
  canApprove: boolean;
}

export interface PayrollLine {
  seq: number;
  kind: 'EARNING' | 'DEDUCTION' | 'EMPLOYER';
  code: string;
  label: string;
  amount: number;
  basis: Record<string, unknown>;
}

export interface Payslip {
  id: string;
  period: string;
  status: PayrollRunStatus;
  company: { name: string; legalName: string | null; isDemo: boolean };
  employee: { fullName: string; employeeCode: string; designation: string | null; department: string | null; dateOfJoining: string };
  daysInPeriod: number;
  payableDays: number;
  lopDays: number;
  gross: number;
  deductions: number;
  net: number;
  employer: number;
  lines: PayrollLine[];
  usesUnverifiedRules: boolean;
  bankAccountMasked: string | null;
}

export interface PayslipListItem { id: string; period: string; net: number; gross: number; lockedAt: string | null }

// ---------------------------------------------------------------- Phase 5

export interface Requisition {
  id: string;
  title: string;
  departmentId: string | null;
  departmentName: string | null;
  branchId: string | null;
  branchName: string | null;
  designationId: string | null;
  designationTitle: string | null;
  openings: number;
  employmentType: string;
  description: string;
  status: RequisitionStatus;
  requestedBy: string | null;
  requestedByUserId: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  stageCounts: Partial<Record<CandidateStage, number>>;
}

export interface CandidateSummary {
  id: string;
  requisitionId: string;
  fullName: string;
  /** Contact details: only for recruitment.read holders. */
  email: string | null;
  phone: string | null;
  source: string;
  currentCompany: string | null;
  experienceMonths: number | null;
  stage: CandidateStage;
  updatedAt: string;
  hiredEmployeeId: string | null;
}

export interface Interview {
  id: string;
  candidateId: string;
  candidateName: string;
  requisitionTitle: string;
  roundName: string;
  scheduledAt: string;
  durationMinutes: number;
  mode: 'IN_PERSON' | 'VIDEO' | 'PHONE';
  interviewerUserId: string;
  interviewerName: string | null;
  status: 'SCHEDULED' | 'COMPLETED' | 'CANCELLED';
  /** Feedback: visible to the interviewer and to recruitment.read holders. */
  rating: number | null;
  recommendation: 'STRONG_YES' | 'YES' | 'NO' | 'STRONG_NO' | null;
  feedback: string | null;
  feedbackAt: string | null;
}

export interface Offer {
  id: string;
  annualCtc: number;
  joiningDate: string;
  designationId: string | null;
  designationTitle: string | null;
  notes: string | null;
  status: 'DRAFT' | 'APPROVED' | 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN';
  createdBy: string | null;
  createdByUserId: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
}

export interface StageEvent { id: string; fromStage: string | null; toStage: string; note: string | null; by: string | null; at: string }

export interface CandidateDetail extends CandidateSummary {
  requisitionTitle: string;
  rejectionReason: string | null;
  notes: string | null;
  history: StageEvent[];
  interviews: Interview[];
  offers: Offer[];
}

export interface ChecklistTemplate {
  id: string;
  kind: 'ONBOARDING' | 'OFFBOARDING';
  name: string;
  isActive: boolean;
  tasks: { id: string; title: string; assignee: 'HR' | 'MANAGER' | 'EMPLOYEE' | 'IT'; dueOffsetDays: number }[];
}

export interface ChecklistTask {
  id: string;
  title: string;
  assignee: 'HR' | 'MANAGER' | 'EMPLOYEE' | 'IT';
  dueDate: string;
  status: 'PENDING' | 'DONE' | 'NOT_APPLICABLE';
  note: string | null;
  completedBy: string | null;
  completedAt: string | null;
  /** Whether the caller may update this task. */
  canUpdate: boolean;
}

export interface Checklist {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  employeeStatus: string;
  kind: 'ONBOARDING' | 'OFFBOARDING';
  templateName: string;
  anchorDate: string;
  status: 'OPEN' | 'COMPLETED' | 'CANCELLED';
  createdAt: string;
  total: number;
  done: number;
  overdue: number;
  tasks?: ChecklistTask[];
}

export interface ReviewCycle {
  id: string;
  name: string;
  periodStart: string;
  periodEnd: string;
  selfReviewDue: string;
  managerReviewDue: string;
  status: 'DRAFT' | 'ACTIVE' | 'CLOSED';
  reviewCount: number;
  completedCount: number;
}

export interface Goal {
  id: string;
  employeeId: string;
  employeeName: string;
  cycleId: string | null;
  cycleName: string | null;
  title: string;
  description: string | null;
  weight: number;
  progress: number;
  status: 'ACTIVE' | 'COMPLETED' | 'DROPPED';
  dueDate: string | null;
  canEdit: boolean;
}

export interface PerformanceReview {
  id: string;
  cycleId: string;
  cycleName: string;
  cycleStatus: 'DRAFT' | 'ACTIVE' | 'CLOSED';
  selfReviewDue: string;
  managerReviewDue: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  reviewerName: string | null;
  status: 'SELF_REVIEW' | 'MANAGER_REVIEW' | 'COMPLETED';
  selfRating: number | null;
  selfComments: string | null;
  selfSubmittedAt: string | null;
  /** Hidden from the employee until the review is completed. */
  managerRating: number | null;
  managerComments: string | null;
  managerSubmittedAt: string | null;
  acknowledgedAt: string | null;
  canSelfReview: boolean;
  canManagerReview: boolean;
}

export interface Ticket {
  id: string;
  number: number;
  category: string;
  subject: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  raisedBy: string | null;
  raisedByUserId: string;
  assigneeUserId: string | null;
  assigneeName: string | null;
  dueAt: string;
  breached: boolean;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface TicketComment { id: string; author: string | null; authorUserId: string | null; body: string; isInternal: boolean; createdAt: string }
export interface TicketDetail extends Ticket { comments: TicketComment[]; canManage: boolean }

export interface Announcement {
  id: string;
  title: string;
  body: string;
  departmentId: string | null;
  departmentName: string | null;
  pinned: boolean;
  expiresOn: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface PolicySummary {
  id: string;
  title: string;
  category: string;
  requiresAck: boolean;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  currentVersion: number;
  effectiveFrom: string | null;
  publishedAt: string | null;
  acknowledged: boolean;
  /** Only for policy.manage holders. */
  ackCount?: number;
}
export interface PolicyDetail extends PolicySummary {
  body: string | null;
  draftBody?: string;
  versions: { version: number; effectiveFrom: string; changeNote: string | null; publishedBy: string | null; publishedAt: string }[];
}

// ---------------- Phase 6: reports & assistant ----------------
export interface ReportDefinition {
  id: string;
  title: string;
  description: string;
  /** Which filters the report takes. */
  params: 'none' | 'year' | 'range';
}

export interface AssistantSource {
  policyId: string;
  title: string;
  version: number;
}

export interface AssistantStatus {
  enabled: boolean;
  /** Why the assistant is off, when it is. */
  reason: string | null;
  policyCount: number;
}

export interface AssistantAnswer {
  answer: string;
  sources: AssistantSource[];
  /** The model declined or could not answer from the policies. */
  declined: boolean;
}

// ---------------- Phase 7: learning ----------------
export interface Course {
  id: string;
  title: string;
  description: string | null;
  category: string;
  delivery: string;
  provider: string | null;
  url: string | null;
  durationHours: number | null;
  isMandatory: boolean;
  validityMonths: number | null;
  autoRecertify: boolean;
  recertLeadDays: number;
  status: 'ACTIVE' | 'ARCHIVED';
  activeEnrollments: number;
  completions: number;
  /** The caller's own live or latest enrollment, if any. */
  myEnrollment: { id: string; status: string; dueDate: string | null; completedAt: string | null } | null;
}

export interface Enrollment {
  id: string;
  courseId: string;
  courseTitle: string;
  category: string;
  isMandatory: boolean;
  url: string | null;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  source: 'ASSIGNED' | 'SELF';
  /** Set when the system created the enrollment. */
  autoReason: 'RECERTIFICATION' | 'RULE' | null;
  assignedByName: string | null;
  dueDate: string | null;
  status: 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  startedAt: string | null;
  completedAt: string | null;
  completionNote: string | null;
  confirmedByName: string | null;
  confirmedAt: string | null;
  /** Recertification date when the course has a validity period. */
  validUntil: string | null;
  overdue: boolean;
  canProgress: boolean;
  canConfirm: boolean;
  canCancel: boolean;
}

export interface Certification {
  id: string;
  employeeId: string;
  employeeName: string;
  name: string;
  issuer: string;
  credentialId: string | null;
  issuedOn: string;
  expiresOn: string | null;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';
  reviewNote: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  expiry: 'NONE' | 'VALID' | 'EXPIRING' | 'EXPIRED';
  canEdit: boolean;
  canReview: boolean;
  attachment: { name: string; size: number; scanStatus: 'CLEAN' | 'NOT_SCANNED' } | null;
}

export interface Skill { id: string; name: string; category: string | null; isActive: boolean; holders: number }
export interface MySkill { skillId: string; name: string; category: string | null; level: number; updatedAt: string }
export interface SkillMatrix {
  skills: { id: string; name: string }[];
  employees: { id: string; name: string; code: string; levels: Record<string, number> }[];
}

// ---------------- Income tax (TDS) worksheet ----------------
export interface TaxRuleParams {
  slabs: { upTo: number | null; rate: number }[];
  standardDeduction: number;
  rebate: { incomeLimit: number; maxRebate: number; marginalRelief: boolean } | null;
  cess: number;
  deductionCaps: { section: string; cap: number | null }[];
  manualAbove: number | null;
  roundTo: 'RUPEE' | 'PAISE';
}
export interface TaxRuleSet {
  id: string;
  financialYear: string;
  regime: 'OLD' | 'NEW';
  isDefault: boolean;
  params: TaxRuleParams;
  sourceReference: string | null;
  verificationStatus: 'UNVERIFIED' | 'VERIFIED';
  verifiedBy: string | null;
  verifiedAt: string | null;
  notes: string | null;
  createdBy: string | null;
  createdById: string | null;
}
export interface TaxDeclaration {
  id: string;
  employee: { id: string; fullName: string; employeeCode: string };
  financialYear: string;
  regime: 'OLD' | 'NEW';
  deductions: { section: string; description: string | null; amount: number }[];
  otherIncome: number;
  previousEmployerIncome: number;
  previousEmployerTds: number;
  status: 'SUBMITTED' | 'VERIFIED' | 'REJECTED';
  submittedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}
export interface TaxWorksheetLine { label: string; amount: number; note?: string }
export interface TaxWorksheet {
  employee: { id: string; fullName: string; employeeCode: string };
  financialYear: string;
  period: string;
  regime: 'OLD' | 'NEW';
  regimeSource: 'DECLARATION' | 'DEFAULT';
  ruleSet: { id: string; verified: boolean; sourceReference: string | null } | null;
  declarationStatus: 'NONE' | 'SUBMITTED' | 'VERIFIED' | 'REJECTED';
  /** Income build-up: actual pay to date, projection, other income. */
  income: TaxWorksheetLine[];
  grossIncome: number;
  deductions: TaxWorksheetLine[];
  taxableIncome: number;
  slabs: { from: number; upTo: number | null; rate: number; tax: number }[];
  taxBeforeRebate: number;
  rebate: number;
  cess: number;
  annualTax: number;
  tdsToDate: number;
  remainingMonths: number;
  suggestedMonthlyTds: number;
  /** When set, no suggestion is made and TDS must be worked out by a person. */
  blockedReason: string | null;
  warnings: string[];
}
export interface TdsSuggestion {
  employee: { id: string; fullName: string; employeeCode: string };
  regime: 'OLD' | 'NEW' | null;
  declarationStatus: 'NONE' | 'SUBMITTED' | 'VERIFIED' | 'REJECTED';
  annualTax: number | null;
  tdsToDate: number | null;
  suggestedMonthlyTds: number | null;
  currentTdsAdjustment: number;
  ruleVerified: boolean | null;
  blockedReason: string | null;
  warningCount: number;
}

// ---------------- Full-and-final settlement ----------------
export interface SettlementLine {
  id: string;
  kind: 'EARNING' | 'DEDUCTION';
  code: string;
  label: string;
  amount: number;
  source: 'COMPUTED' | 'MANUAL';
  basis: Record<string, unknown>;
}
export interface SettlementSummary {
  id: string;
  employee: { id: string; fullName: string; employeeCode: string };
  lastWorkingDay: string;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'PAID' | 'CANCELLED';
  earnings: number;
  deductions: number;
  net: number;
  createdAt: string;
}
export interface SettlementDetail extends SettlementSummary {
  inputs: { encashment: { leaveTypeIds: string[]; basisComponentIds: string[]; divisor: number } | null };
  lines: SettlementLine[];
  warnings: string[];
  notes: string | null;
  preparedBy: string | null;
  submittedBy: string | null;
  submittedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  returnNote: string | null;
  paidBy: string | null;
  paidAt: string | null;
  paymentReference: string | null;
  cancelReason: string | null;
  canEdit: boolean;
  canApprove: boolean;
}
export interface SettlementCandidate {
  id: string;
  fullName: string;
  employeeCode: string;
  exitDate: string;
  status: string;
}

// ---------------- Documents ----------------
export interface EmployeeDocument {
  id: string;
  category: string;
  title: string;
  expiresOn: string | null;
  expiry: 'NONE' | 'VALID' | 'EXPIRING' | 'EXPIRED';
  status: 'ACTIVE' | 'ARCHIVED';
  file: { name: string; type: string; size: number; scanStatus: 'CLEAN' | 'NOT_SCANNED' };
  uploadedBy: string | null;
  createdAt: string;
  archivedBy: string | null;
  archivedAt: string | null;
  archiveReason: string | null;
}
export interface EmployeeDocuments {
  documents: EmployeeDocument[];
  canUpload: boolean;
  canArchive: boolean;
  maxUploadMb: number;
}

export interface ReportColumnInfo {
  key: string;
  label: string;
  type: 'text' | 'date' | 'number' | 'money' | 'boolean';
  /** Text columns with few values can be grouped on. */
  groupable: boolean;
}
export interface ReportSourceInfo {
  id: 'employees' | 'leave' | 'training';
  label: string;
  description: string;
  /** Only the columns this user may see. */
  columns: ReportColumnInfo[];
  statusOptions: { value: string; label: string }[];
  dateFilterLabel: string;
}
export interface ReportResult {
  columns: ReportColumnInfo[];
  rows: (string | number | boolean | null)[][];
  /** Rows returned (preview may be truncated). */
  total: number;
  truncated: boolean;
  /** Columns in the definition the user may not see, left out. */
  omitted: string[];
}
export interface SavedReport {
  id: string;
  name: string;
  shared: boolean;
  definition: ReportBuilderDefinition;
  createdBy: string | null;
  mine: boolean;
  updatedAt: string;
}

export interface CourseAssignmentRule {
  id: string;
  course: { id: string; title: string; status: 'ACTIVE' | 'ARCHIVED' };
  appliesTo: 'NEW_JOINERS' | 'EVERYONE';
  effectiveFrom: string;
  department: string | null;
  branch: string | null;
  designation: string | null;
  employmentType: EmploymentType | null;
  dueDays: number;
  isActive: boolean;
  assignedSoFar: number;
  createdBy: string | null;
}
export interface LearningAutomationOverview {
  rules: CourseAssignmentRule[];
  recertifyingCourses: { id: string; title: string; validityMonths: number; recertLeadDays: number; dueSoon: number }[];
  runs: { id: string; runDate: string; trigger: 'SCHEDULED' | 'MANUAL'; runBy: string | null; recertifications: number; ruleAssignments: number; createdAt: string }[];
  /** Whether the built-in daily scheduler is on in this deployment, and its local run time. Cron may run the jobs instead. */
  schedule: { builtIn: boolean; time: string | null };
}

export type AnonymisationBlocker = 'OPEN_SETTLEMENT' | 'OPEN_PAYROLL' | 'OPEN_REQUEST';
export interface AnonymisationCandidate {
  employeeId: string; employeeCode: string; name: string; exitDate: string; eligibleSince: string; blockers: AnonymisationBlocker[];
}
export interface AnonymisationRequestItem {
  id: string;
  employee: { id: string; code: string; name: string };
  status: 'REQUESTED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED';
  reason: string; requestedBy: string | null; requestedAt: string;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
  summary: Record<string, number> | null;
  /** The caller may approve or reject (a different person from the requester). */
  canDecide: boolean;
  canCancel: boolean;
}
export interface PrivacyOverview {
  retentionYears: number | null;
  today: string;
  candidates: AnonymisationCandidate[];
  requests: AnonymisationRequestItem[];
}
