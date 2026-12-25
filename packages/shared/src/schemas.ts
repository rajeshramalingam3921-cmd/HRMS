import { z } from 'zod';
import { ROLES } from './rbac.js';
import { parsePaise, parsePercentBp } from './money.js';

export const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];
export const EMPLOYMENT_TYPE_LABELS: Record<EmploymentType, string> = {
  FULL_TIME: 'Full-time',
  PART_TIME: 'Part-time',
  CONTRACT: 'Contract',
  INTERN: 'Intern',
  CONSULTANT: 'Consultant',
};

export const EMPLOYEE_STATUSES = ['ACTIVE', 'PROBATION', 'NOTICE_PERIOD', 'INACTIVE', 'EXITED'] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];
export const EMPLOYEE_STATUS_LABELS: Record<EmployeeStatus, string> = {
  ACTIVE: 'Active',
  PROBATION: 'Probation',
  NOTICE_PERIOD: 'Notice period',
  INACTIVE: 'Inactive',
  EXITED: 'Exited',
};

export const GENDERS = ['FEMALE', 'MALE', 'NON_BINARY', 'UNDISCLOSED'] as const;

const trimmed = (max: number) => z.string().trim().min(1, 'Required').max(max);
const optionalText = (max: number) =>
  z.string().trim().max(max).transform((v) => (v === '' ? null : v)).nullable().optional();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine(
  (v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)),
  'Invalid date',
);
const optionalDate = z.union([isoDate, z.literal('').transform(() => null), z.null()]).optional();
const optionalUuid = z.union([z.uuid(), z.literal('').transform(() => null), z.null()]).optional();
const phone = z.string().trim().max(20).regex(/^[+0-9 ()-]*$/, 'Digits, spaces, +, (, ) and - only');
const optionalPhone = phone.transform((v) => (v === '' ? null : v)).nullable().optional();
const optionalEmail = z.union([z.email().max(254), z.literal('').transform(() => null), z.null()]).optional();

export const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(256),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z
    .string()
    .min(12, 'At least 12 characters')
    .max(256)
    .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), 'Use upper and lower case letters and a number'),
});

export const switchCompanySchema = z.object({ companyId: z.uuid() });

const codeField = trimmed(20).regex(/^[A-Za-z0-9_-]+$/, 'Letters, numbers, - and _ only');

/*
 * Update schemas are defined without defaults: in Zod 4, `.partial()` keeps
 * `.default()` values, which would silently reset fields on PATCH.
 */
const branchFields = {
  name: trimmed(120),
  code: codeField,
  city: optionalText(80),
  state: optionalText(80),
  countryCode: z.string().length(2).toUpperCase(),
  isActive: z.boolean(),
};
export const branchInputSchema = z.object({
  ...branchFields,
  countryCode: branchFields.countryCode.default('IN'),
  isActive: branchFields.isActive.default(true),
});
export const branchUpdateSchema = z.object(branchFields).partial();

const departmentFields = { name: trimmed(120), code: codeField, parentId: optionalUuid, isActive: z.boolean() };
export const departmentInputSchema = z.object({ ...departmentFields, isActive: departmentFields.isActive.default(true) });
export const departmentUpdateSchema = z.object(departmentFields).partial();

const designationFields = { title: trimmed(120), level: z.number().int().min(0).max(50).nullable().optional(), isActive: z.boolean() };
export const designationInputSchema = z.object({ ...designationFields, isActive: designationFields.isActive.default(true) });
export const designationUpdateSchema = z.object(designationFields).partial();

export const emergencyContactSchema = z.object({
  name: trimmed(120),
  relationship: trimmed(60),
  phone: phone.min(6, 'Enter a phone number'),
});

const employeeBase = z.object({
  employeeCode: trimmed(30).regex(/^[A-Za-z0-9_-]+$/, 'Letters, numbers, - and _ only'),
  firstName: trimmed(80),
  lastName: z.string().trim().max(80),
  workEmail: optionalEmail,
  workPhone: optionalPhone,
  branchId: optionalUuid,
  departmentId: optionalUuid,
  designationId: optionalUuid,
  managerId: optionalUuid,
  employmentType: z.enum(EMPLOYMENT_TYPES),
  status: z.enum(EMPLOYEE_STATUSES),
  dateOfJoining: isoDate,
  probationEndDate: optionalDate,
  confirmationDate: optionalDate,
  exitDate: optionalDate,
  exitReason: optionalText(500),
  // Sensitive (field-level restricted)
  personalEmail: optionalEmail,
  personalPhone: optionalPhone,
  dateOfBirth: optionalDate,
  gender: z.enum(GENDERS).nullable().optional(),
  addressLine: optionalText(300),
  city: optionalText(80),
  state: optionalText(80),
  postalCode: optionalText(12),
  emergencyContacts: z.array(emergencyContactSchema).max(5).optional(),
});

/** Date-order rules. Status-dependent rules on update are checked server-side against the merged record. */
function dateRules(v: Partial<z.infer<typeof employeeBase>>, ctx: z.RefinementCtx) {
  if (v.dateOfJoining && v.exitDate && v.exitDate < v.dateOfJoining) {
    ctx.addIssue({ code: 'custom', path: ['exitDate'], message: 'Exit date cannot be before joining date' });
  }
  if (v.dateOfJoining && v.probationEndDate && v.probationEndDate < v.dateOfJoining) {
    ctx.addIssue({ code: 'custom', path: ['probationEndDate'], message: 'Probation end cannot be before joining date' });
  }
}

export const employeeCreateSchema = employeeBase.extend({ lastName: employeeBase.shape.lastName.default('') }).superRefine((v, ctx) => {
  dateRules(v, ctx);
  if (v.status === 'EXITED' && !v.exitDate) {
    ctx.addIssue({ code: 'custom', path: ['exitDate'], message: 'Exit date is required for exited employees' });
  }
});
export type EmployeeCreateInput = z.input<typeof employeeCreateSchema>;

export const employeeUpdateSchema = employeeBase
  .partial()
  .extend({ version: z.number().int().min(1) })
  .superRefine(dateRules);
export type EmployeeUpdateInput = z.input<typeof employeeUpdateSchema>;

export const SORTABLE_EMPLOYEE_FIELDS = ['name', 'employeeCode', 'dateOfJoining', 'status'] as const;

export const employeeListQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
  departmentId: z.uuid().optional(),
  branchId: z.uuid().optional(),
  status: z.enum(EMPLOYEE_STATUSES).optional(),
  employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
  sort: z.enum(SORTABLE_EMPLOYEE_FIELDS).default('name'),
  order: z.enum(['asc', 'desc']).default('asc'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type EmployeeListQuery = z.infer<typeof employeeListQuerySchema>;

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const strongPassword = z
  .string()
  .min(12, 'At least 12 characters')
  .max(256)
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), 'Use upper and lower case letters and a number');

export const mfaVerifySchema = z.object({
  challengeToken: z.string().min(20).max(200),
  code: z.string().trim().min(6).max(20),
});
export const mfaCodeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export const mfaDisableSchema = z.object({ password: z.string().min(1).max(256), code: z.string().trim().min(6).max(20) });
export const forgotPasswordSchema = z.object({ email: z.email().max(254) });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(200), newPassword: strongPassword });

export const userCreateSchema = z.object({
  email: z.email().max(254),
  fullName: trimmed(120),
  role: z.enum(ROLES).refine((r) => r !== 'SUPER_ADMIN', 'Super Administrator cannot be assigned here'),
  employeeId: optionalUuid,
});
export const userUpdateSchema = z.object({
  role: z.enum(ROLES).refine((r) => r !== 'SUPER_ADMIN', 'Super Administrator cannot be assigned here').optional(),
  membershipStatus: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  employeeId: optionalUuid,
});

// ---------------- Leave ----------------
export const HALF_DAYS = ['FIRST_HALF', 'SECOND_HALF'] as const;
export const LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type LeaveStatusValue = (typeof LEAVE_STATUSES)[number];
export const LEAVE_STATUS_LABELS: Record<LeaveStatusValue, string> = {
  PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled',
};
export const ACCRUAL_TYPES = ['ANNUAL', 'MONTHLY', 'NONE'] as const;

export const LEAVE_APPROVAL_KINDS = ['MANAGER', 'SKIP_LEVEL', 'HR'] as const;
export type LeaveApprovalKind = (typeof LEAVE_APPROVAL_KINDS)[number];
export const LEAVE_APPROVAL_KIND_LABELS: Record<LeaveApprovalKind, string> = {
  MANAGER: 'Reporting manager', SKIP_LEVEL: "Manager's manager", HR: 'HR',
};
/**
 * A leave type's approval chain, in order. A step with minDays applies only to requests of at
 * least that many days. The first step applies to every request.
 */
export const leaveApprovalStepsSchema = z.array(z.object({
  kind: z.enum(LEAVE_APPROVAL_KINDS),
  minDays: z.number().min(0).max(366).multipleOf(0.5).default(0),
})).min(1, 'Add at least one approval step').max(3, 'Up to three approval steps').superRefine((steps, ctx) => {
  if (steps[0] && steps[0].minDays !== 0) ctx.addIssue({ code: 'custom', path: [0, 'minDays'], message: 'The first step applies to every request' });
  const kinds = steps.map((s) => s.kind);
  if (new Set(kinds).size !== kinds.length) ctx.addIssue({ code: 'custom', path: [], message: 'Each approver can appear only once' });
  steps.forEach((s, i) => {
    if (i > 0 && s.minDays < steps[i - 1]!.minDays) ctx.addIssue({ code: 'custom', path: [i, 'minDays'], message: 'Later steps cannot apply to shorter requests than earlier ones' });
  });
});

const leaveTypeFields = {
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{1,12}$/, 'Up to 12 letters, numbers, - or _'),
  name: trimmed(80),
  isPaid: z.boolean(),
  annualEntitlement: z.number().min(0).max(366).multipleOf(0.5),
  accrual: z.enum(ACCRUAL_TYPES),
  carryForwardMax: z.number().min(0).max(366).multipleOf(0.5),
  allowHalfDay: z.boolean(),
  allowNegative: z.boolean(),
  isActive: z.boolean(),
  approvalSteps: leaveApprovalStepsSchema,
};
export const leaveTypeCreateSchema = z.object({
  ...leaveTypeFields,
  isPaid: leaveTypeFields.isPaid.default(true),
  accrual: leaveTypeFields.accrual.default('ANNUAL'),
  carryForwardMax: leaveTypeFields.carryForwardMax.default(0),
  allowHalfDay: leaveTypeFields.allowHalfDay.default(true),
  allowNegative: leaveTypeFields.allowNegative.default(false),
  isActive: leaveTypeFields.isActive.default(true),
  approvalSteps: leaveApprovalStepsSchema.default([{ kind: 'MANAGER', minDays: 0 }]),
});
export const leaveTypeUpdateSchema = z.object(leaveTypeFields).partial();

export const holidaySchema = z.object({
  date: isoDate,
  name: trimmed(120),
  branchId: optionalUuid,
  isOptional: z.boolean().default(false),
});

export const leaveApplySchema = z.object({
  leaveTypeId: z.uuid(),
  startDate: isoDate,
  endDate: isoDate,
  halfDay: z.enum(HALF_DAYS).nullable().optional(),
  reason: optionalText(500),
  /** HR may apply on behalf of an employee (requires leave.manage). */
  employeeId: z.uuid().optional(),
}).superRefine((v, ctx) => {
  if (v.endDate < v.startDate) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'End date cannot be before start date' });
  if (v.halfDay && v.startDate !== v.endDate) ctx.addIssue({ code: 'custom', path: ['halfDay'], message: 'Half day applies to a single date' });
  if (v.startDate.slice(0, 4) !== v.endDate.slice(0, 4)) ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'Split leave that crosses a calendar year into two requests' });
});

export const decisionSchema = z.object({ note: optionalText(500) });

export const leaveAdjustmentSchema = z.object({
  employeeId: z.uuid(),
  leaveTypeId: z.uuid(),
  year: z.number().int().min(2000).max(2200),
  amount: z.number().min(-366).max(366).multipleOf(0.5).refine((v) => v !== 0, 'Cannot be zero'),
  note: trimmed(300),
});

export const allocationRunSchema = z.object({ year: z.number().int().min(2000).max(2200) });

// ---------------- Attendance ----------------
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
const shiftFields = {
  name: trimmed(60),
  startTime: hhmm,
  endTime: hhmm,
  graceMinutes: z.number().int().min(0).max(240),
  halfDayMinutes: z.number().int().min(30).max(1440),
  fullDayMinutes: z.number().int().min(60).max(1440),
  isDefault: z.boolean(),
};
export const shiftCreateSchema = z.object({
  ...shiftFields,
  graceMinutes: shiftFields.graceMinutes.default(10),
  halfDayMinutes: shiftFields.halfDayMinutes.default(240),
  fullDayMinutes: shiftFields.fullDayMinutes.default(480),
  isDefault: shiftFields.isDefault.default(false),
});
export const shiftUpdateSchema = z.object(shiftFields).partial();

export const regularizationSchema = z.object({
  date: isoDate,
  checkIn: hhmm,
  checkOut: hhmm,
  reason: trimmed(500),
}).refine((v) => v.checkOut > v.checkIn, { path: ['checkOut'], message: 'Check-out must be after check-in' });

export const dateRangeQuerySchema = z.object({
  from: isoDate,
  to: isoDate,
  employeeId: z.uuid().optional(),
}).refine((v) => v.to >= v.from, { path: ['to'], message: 'End before start' })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86400000 <= 92, { path: ['to'], message: 'Range is limited to 93 days' });

export const weeklyOffSchema = z.object({ weeklyOffDays: z.array(z.number().int().min(0).max(6)).max(6) });

// ---------------- Phase 4: compensation & payroll ----------------

/** Accepts "12345.67" or 12345.67 and yields integer paise. */
export const moneySchema = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const p = parsePaise(typeof v === 'number' ? v.toFixed(2) : v);
  if (p === null) { ctx.addIssue({ code: 'custom', message: 'Enter an amount with up to 2 decimals' }); return z.NEVER; }
  return p;
});
const percentBp = z.union([z.string(), z.number()]).transform((v, ctx) => {
  const bp = parsePercentBp(String(v));
  if (bp === null) { ctx.addIssue({ code: 'custom', message: 'Enter a percentage like 12 or 0.75' }); return z.NEVER; }
  return bp;
});
const componentCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{1,16}$/, 'Up to 16 letters, numbers or _');

export const COMPONENT_KINDS = ['EARNING', 'DEDUCTION'] as const;
const componentFields = {
  code: componentCode,
  name: trimmed(80),
  kind: z.enum(COMPONENT_KINDS),
  isPfWage: z.boolean(),
  isTaxable: z.boolean(),
  prorate: z.boolean(),
  sortOrder: z.number().int().min(0).max(1000),
  isActive: z.boolean(),
};
export const salaryComponentCreateSchema = z.object({
  ...componentFields,
  isPfWage: componentFields.isPfWage.default(false),
  isTaxable: componentFields.isTaxable.default(true),
  prorate: componentFields.prorate.default(true),
  sortOrder: componentFields.sortOrder.default(100),
  isActive: componentFields.isActive.default(true),
});
export const salaryComponentUpdateSchema = z.object(componentFields).omit({ code: true, kind: true }).partial();

export const compensationRevisionSchema = z.object({
  effectiveFrom: isoDate,
  annualCtc: moneySchema,
  reason: trimmed(300),
  lines: z.array(z.object({ componentId: z.uuid(), monthly: moneySchema })).min(1, 'Add at least one component').max(40),
}).refine((v) => new Set(v.lines.map((l) => l.componentId)).size === v.lines.length, { path: ['lines'], message: 'Each component can appear once' });

export const paymentDetailsSchema = z.object({
  accountHolder: trimmed(120),
  accountNumber: z.string().trim().regex(/^[0-9]{6,18}$/, '6 to 18 digits'),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'IFSC is 11 characters, e.g. ABCD0123456'),
  bankName: optionalText(120),
});

export const STATUTORY_KINDS = ['PF', 'ESI', 'PT'] as const;
const roundTo = z.enum(['RUPEE', 'PAISE']).default('RUPEE');
export const pfParamsSchema = z.object({ employeeRate: percentBp, employerRate: percentBp, wageCeiling: moneySchema.nullable().default(null), roundTo });
export const esiParamsSchema = z.object({ employeeRate: percentBp, employerRate: percentBp, grossCeiling: moneySchema, roundTo });
export const ptParamsSchema = z.object({
  slabs: z.array(z.object({ upTo: moneySchema.nullable(), amount: moneySchema })).min(1).max(20),
  roundTo,
});
const ruleBase = {
  jurisdiction: z.string().trim().min(2).max(60),
  effectiveFrom: isoDate,
  effectiveTo: isoDate.nullable().optional(),
  sourceReference: optionalText(500),
  notes: optionalText(500),
};
export const statutoryRuleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('PF'), params: pfParamsSchema, ...ruleBase }),
  z.object({ kind: z.literal('ESI'), params: esiParamsSchema, ...ruleBase }),
  z.object({ kind: z.literal('PT'), params: ptParamsSchema, ...ruleBase }),
]).refine((v) => !v.effectiveTo || v.effectiveTo >= v.effectiveFrom, { path: ['effectiveTo'], message: 'End before start' });
export const ruleVerifySchema = z.object({ sourceReference: trimmed(500) });
export const ruleCloseSchema = z.object({ effectiveTo: isoDate });

export const payrollRunCreateSchema = z.object({
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM'),
  lopSource: z.enum(['ATTENDANCE', 'LEAVE_ONLY']).default('LEAVE_ONLY'),
});
export const payrollAdjustmentSchema = z.object({
  employeeId: z.uuid(),
  kind: z.enum(COMPONENT_KINDS),
  code: componentCode,
  label: trimmed(80),
  amount: moneySchema.refine((p) => p > 0, 'Must be more than zero'),
  isTaxable: z.boolean().default(true),
  note: optionalText(300),
});
export const reopenSchema = z.object({ reason: trimmed(300) });

// ---------------- Documents ----------------
export const DOCUMENT_CATEGORIES = ['ID_PROOF', 'ADDRESS_PROOF', 'EDUCATION', 'EXPERIENCE', 'CONTRACT', 'OFFER_LETTER', 'TAX_PROOF', 'MEDICAL', 'OTHER'] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];
export const DOCUMENT_CATEGORY_LABELS: Record<DocumentCategory, string> = {
  ID_PROOF: 'Identity proof', ADDRESS_PROOF: 'Address proof', EDUCATION: 'Education', EXPERIENCE: 'Experience / relieving letter',
  CONTRACT: 'Employment contract', OFFER_LETTER: 'Offer letter', TAX_PROOF: 'Tax proof', MEDICAL: 'Medical', OTHER: 'Other',
};
/** Metadata sent as query parameters alongside the raw file body. */
export const documentMetaSchema = z.object({
  category: z.enum(DOCUMENT_CATEGORIES),
  title: trimmed(160),
  expiresOn: optionalDate,
  name: z.string().max(255).optional(),
});
export const documentArchiveSchema = z.object({ reason: trimmed(300) });

// ---------------- Full-and-final settlement ----------------
export const SETTLEMENT_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'CANCELLED'] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];
export const SETTLEMENT_STATUS_LABELS: Record<SettlementStatus, string> = {
  DRAFT: 'Draft', SUBMITTED: 'Awaiting approval', APPROVED: 'Approved', PAID: 'Marked paid', CANCELLED: 'Cancelled',
};
/** Leave encashment is company policy: which leave types, which pay components and the day divisor are chosen per statement. */
export const settlementInputsSchema = z.object({
  encashment: z.object({
    leaveTypeIds: z.array(z.uuid()).min(1, 'Choose at least one leave type').max(20),
    basisComponentIds: z.array(z.uuid()).min(1, 'Choose the pay components the daily rate is based on').max(20),
    divisor: z.coerce.number().int('Whole days').min(1).max(31),
  }).nullable().default(null),
  notes: optionalText(1000),
});
export const settlementCreateSchema = settlementInputsSchema.extend({ employeeId: z.uuid() });
export const settlementLineSchema = z.object({
  kind: z.enum(['EARNING', 'DEDUCTION']),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{1,16}$/, 'Up to 16 letters, digits or _'),
  label: trimmed(120),
  amount: moneySchema.refine((p) => p > 0, 'Must be more than zero'),
  note: optionalText(300),
});
export const settlementReturnSchema = z.object({ note: trimmed(500) });
export const settlementPaidSchema = z.object({ paymentReference: trimmed(120) });
export const settlementCancelSchema = z.object({ reason: trimmed(500) });

// ---------------- Income tax (TDS) worksheet ----------------
export const TAX_REGIMES = ['OLD', 'NEW'] as const;
export type TaxRegime = (typeof TAX_REGIMES)[number];
export const TAX_REGIME_LABELS: Record<TaxRegime, string> = { OLD: 'Old regime', NEW: 'New regime' };
export const financialYearSchema = z.string().regex(/^\d{4}-\d{2}$/, 'Use a financial year like 2026-27').refine((v) => {
  const a = Number(v.slice(0, 4));
  return (a + 1) % 100 === Number(v.slice(5));
}, 'The second year must follow the first, e.g. 2026-27');
const sectionCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9()_-]{1,16}$/, 'Up to 16 letters, digits, ( ) _ or -');
/** Every figure is entered by the company from an official source; nothing here is a built-in tax rate. */
export const taxRuleParamsSchema = z.object({
  slabs: z.array(z.object({ upTo: moneySchema.nullable(), rate: percentBp })).min(1, 'Add at least one slab').max(15),
  standardDeduction: moneySchema.default(0),
  rebate: z.object({ incomeLimit: moneySchema, maxRebate: moneySchema, marginalRelief: z.boolean().default(false) }).nullable().default(null),
  cess: percentBp.default(0),
  /** Sections a declaration may claim under this regime, each with an optional cap. Sections not listed are ignored. */
  deductionCaps: z.array(z.object({ section: sectionCode, cap: moneySchema.nullable() })).max(30).default([]),
  /** Above this taxable income the worksheet stops and asks for a manual computation (surcharge is not modelled). */
  manualAbove: moneySchema.nullable().default(null),
  roundTo: z.enum(['RUPEE', 'PAISE']).default('RUPEE'),
}).superRefine((v, ctx) => {
  const open = v.slabs.filter((s) => s.upTo === null).length;
  if (open !== 1 || v.slabs[v.slabs.length - 1]!.upTo !== null) ctx.addIssue({ code: 'custom', path: ['slabs'], message: 'The last slab, and only the last, must have no upper limit' });
  for (let i = 1; i < v.slabs.length - 1; i++) {
    if ((v.slabs[i]!.upTo ?? 0) <= (v.slabs[i - 1]!.upTo ?? 0)) ctx.addIssue({ code: 'custom', path: ['slabs'], message: 'Slab limits must increase' });
  }
  if (new Set(v.deductionCaps.map((d) => d.section)).size !== v.deductionCaps.length) ctx.addIssue({ code: 'custom', path: ['deductionCaps'], message: 'Each section can appear once' });
});
export const taxRuleSetSchema = z.object({
  financialYear: financialYearSchema,
  regime: z.enum(TAX_REGIMES),
  isDefault: z.boolean().default(false),
  params: taxRuleParamsSchema,
  sourceReference: optionalText(500),
  notes: optionalText(500),
});
export const taxDeclarationSchema = z.object({
  financialYear: financialYearSchema,
  regime: z.enum(TAX_REGIMES),
  deductions: z.array(z.object({ section: sectionCode, description: optionalText(120), amount: moneySchema.refine((p) => p > 0, 'Must be more than zero') })).max(30).default([]),
  otherIncome: moneySchema.default(0),
  previousEmployerIncome: moneySchema.default(0),
  previousEmployerTds: moneySchema.default(0),
});
export const taxDeclarationReviewSchema = z.object({ decision: z.enum(['VERIFY', 'REJECT']), note: optionalText(500) })
  .refine((v) => v.decision !== 'REJECT' || !!v.note, { path: ['note'], message: 'Say why the declaration is rejected' });
export const tdsApplySchema = z.object({ employeeIds: z.array(z.uuid()).min(1, 'Choose at least one employee').max(5000) });

// ---------------------------------------------------------------- Phase 5: talent and service
const optionalId = optionalUuid;
const isoDateTime = z.iso.datetime({ offset: true });

export const REQUISITION_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'OPEN', 'ON_HOLD', 'CLOSED', 'REJECTED'] as const;
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number];
export const REQUISITION_STATUS_LABELS: Record<RequisitionStatus, string> = {
  DRAFT: 'Draft', PENDING_APPROVAL: 'Awaiting approval', OPEN: 'Open', ON_HOLD: 'On hold', CLOSED: 'Closed', REJECTED: 'Rejected',
};
const requisitionFields = {
  title: trimmed(160),
  departmentId: optionalId,
  branchId: optionalId,
  designationId: optionalId,
  openings: z.number().int().min(1).max(500),
  employmentType: z.enum(EMPLOYMENT_TYPES),
  description: z.string().trim().max(8000),
};
export const requisitionSchema = z.object({
  ...requisitionFields, openings: requisitionFields.openings.default(1), description: requisitionFields.description.default(''),
});
export const requisitionUpdateSchema = z.object(requisitionFields).partial();
export const REQUISITION_ACTIONS = ['submit', 'approve', 'reject', 'hold', 'reopen', 'close'] as const;
export const requisitionActionSchema = z.object({ action: z.enum(REQUISITION_ACTIONS), note: optionalText(500) });

export const CANDIDATE_STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'] as const;
export type CandidateStage = (typeof CANDIDATE_STAGES)[number];
export const CANDIDATE_STAGE_LABELS: Record<CandidateStage, string> = {
  APPLIED: 'Applied', SCREENING: 'Screening', INTERVIEW: 'Interview', OFFER: 'Offer', HIRED: 'Hired', REJECTED: 'Not selected', WITHDRAWN: 'Withdrawn',
};
export const CANDIDATE_SOURCES = ['REFERRAL', 'CAREERS_SITE', 'JOB_BOARD', 'AGENCY', 'CAMPUS', 'OTHER'] as const;
export const CANDIDATE_SOURCE_LABELS: Record<(typeof CANDIDATE_SOURCES)[number], string> = {
  REFERRAL: 'Employee referral', CAREERS_SITE: 'Careers site', JOB_BOARD: 'Job board', AGENCY: 'Agency', CAMPUS: 'Campus', OTHER: 'Other',
};
const candidateFields = {
  fullName: trimmed(160),
  email: z.email().max(254),
  phone: optionalPhone,
  source: z.enum(CANDIDATE_SOURCES),
  currentCompany: optionalText(160),
  experienceMonths: z.number().int().min(0).max(900).nullable().optional(),
  notes: optionalText(4000),
};
export const candidateSchema = z.object({ ...candidateFields, source: candidateFields.source.default('OTHER') });
export const candidateUpdateSchema = z.object(candidateFields).partial();
/** HIRED is reached only through the hire endpoint. */
export const candidateStageSchema = z.object({
  stage: z.enum(['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'REJECTED', 'WITHDRAWN']),
  note: optionalText(1000),
}).refine((v) => v.stage !== 'REJECTED' || !!v.note, { message: 'A reason is required', path: ['note'] });

export const INTERVIEW_MODES = ['IN_PERSON', 'VIDEO', 'PHONE'] as const;
export const RECOMMENDATIONS = ['STRONG_YES', 'YES', 'NO', 'STRONG_NO'] as const;
export const RECOMMENDATION_LABELS: Record<(typeof RECOMMENDATIONS)[number], string> = {
  STRONG_YES: 'Strong yes', YES: 'Yes', NO: 'No', STRONG_NO: 'Strong no',
};
export const interviewSchema = z.object({
  roundName: trimmed(80),
  scheduledAt: isoDateTime,
  durationMinutes: z.number().int().min(10).max(480).default(45),
  mode: z.enum(INTERVIEW_MODES).default('VIDEO'),
  interviewerUserId: z.uuid(),
});
export const interviewFeedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  recommendation: z.enum(RECOMMENDATIONS),
  feedback: trimmed(4000),
});

export const offerSchema = z.object({
  annualCtc: moneySchema,
  joiningDate: isoDate,
  designationId: optionalId,
  notes: optionalText(2000),
});
export const OFFER_ACTIONS = ['approve', 'accept', 'decline', 'withdraw'] as const;
export const offerActionSchema = z.object({ action: z.enum(OFFER_ACTIONS) });

export const hireSchema = z.object({
  employeeCode: trimmed(30).regex(/^[A-Za-z0-9_-]+$/, 'Letters, numbers, - and _ only'),
  departmentId: z.uuid(),
  designationId: optionalId,
  branchId: optionalId,
  managerId: optionalId,
  dateOfJoining: isoDate,
  workEmail: optionalEmail,
  onboardingTemplateId: optionalId,
});

export const CHECKLIST_KINDS = ['ONBOARDING', 'OFFBOARDING'] as const;
export const TASK_ASSIGNEES = ['HR', 'MANAGER', 'EMPLOYEE', 'IT'] as const;
export const TASK_ASSIGNEE_LABELS: Record<(typeof TASK_ASSIGNEES)[number], string> = { HR: 'HR', MANAGER: 'Manager', EMPLOYEE: 'Employee', IT: 'IT' };
export const checklistTemplateSchema = z.object({
  kind: z.enum(CHECKLIST_KINDS),
  name: trimmed(120),
  isActive: z.boolean().default(true),
  tasks: z.array(z.object({
    title: trimmed(200),
    assignee: z.enum(TASK_ASSIGNEES),
    dueOffsetDays: z.number().int().min(-180).max(365).default(0),
  })).min(1, 'Add at least one task').max(60),
});
export const startChecklistSchema = z.object({ templateId: z.uuid(), anchorDate: isoDate });
export const offboardingSchema = z.object({
  templateId: z.uuid(),
  lastWorkingDay: isoDate,
  exitReason: trimmed(500),
});
export const taskUpdateSchema = z.object({ status: z.enum(['PENDING', 'DONE', 'NOT_APPLICABLE']), note: optionalText(500) });
export const completeExitSchema = z.object({ revokeAccess: z.boolean().default(false) });

export const reviewCycleSchema = z.object({
  name: trimmed(120),
  periodStart: isoDate,
  periodEnd: isoDate,
  selfReviewDue: isoDate,
  managerReviewDue: isoDate,
}).superRefine((v, ctx) => {
  if (v.periodEnd < v.periodStart) ctx.addIssue({ code: 'custom', path: ['periodEnd'], message: 'Must be on or after the start' });
  if (v.managerReviewDue < v.selfReviewDue) ctx.addIssue({ code: 'custom', path: ['managerReviewDue'], message: 'Must be on or after the self-review due date' });
});
export const goalSchema = z.object({
  employeeId: z.uuid().optional(),
  cycleId: optionalId,
  title: trimmed(200),
  description: optionalText(2000),
  weight: z.number().int().min(0).max(100).default(0),
  dueDate: optionalDate,
});
export const goalUpdateSchema = z.object({
  title: trimmed(200),
  description: optionalText(2000),
  weight: z.number().int().min(0).max(100),
  progress: z.number().int().min(0).max(100),
  status: z.enum(['ACTIVE', 'COMPLETED', 'DROPPED']),
  dueDate: optionalDate,
}).partial();
export const selfReviewSchema = z.object({ rating: z.number().int().min(1).max(5), comments: trimmed(4000) });
export const managerReviewSchema = selfReviewSchema;

export const TICKET_CATEGORIES = ['PAYROLL', 'LEAVE', 'ATTENDANCE', 'DOCUMENTS', 'IT', 'POLICY', 'OTHER'] as const;
export const TICKET_CATEGORY_LABELS: Record<(typeof TICKET_CATEGORIES)[number], string> = {
  PAYROLL: 'Payroll & salary', LEAVE: 'Leave', ATTENDANCE: 'Attendance', DOCUMENTS: 'Letters & documents', IT: 'IT access', POLICY: 'Policy question', OTHER: 'Other',
};
export const TICKET_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
/** Default resolution targets in hours. Company service levels, not statutory rules. */
export const TICKET_SLA_HOURS: Record<TicketPriority, number> = { URGENT: 8, HIGH: 24, MEDIUM: 72, LOW: 120 };
export const TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: 'Open', IN_PROGRESS: 'In progress', WAITING: 'Waiting on employee', RESOLVED: 'Resolved', CLOSED: 'Closed',
};
export const ticketSchema = z.object({
  category: z.enum(TICKET_CATEGORIES),
  subject: trimmed(200),
  description: trimmed(8000),
  priority: z.enum(TICKET_PRIORITIES).default('MEDIUM'),
});
export const ticketUpdateSchema = z.object({
  status: z.enum(TICKET_STATUSES),
  priority: z.enum(TICKET_PRIORITIES),
  assigneeUserId: z.union([z.uuid(), z.null()]),
}).partial();
export const ticketCommentSchema = z.object({ body: trimmed(4000), isInternal: z.boolean().default(false) });

export const announcementSchema = z.object({
  title: trimmed(160),
  body: trimmed(8000),
  departmentId: optionalId,
  pinned: z.boolean().default(false),
  expiresOn: optionalDate,
});

export const POLICY_CATEGORIES = ['LEAVE', 'ATTENDANCE', 'PAYROLL', 'CONDUCT', 'IT_SECURITY', 'BENEFITS', 'TRAVEL', 'OTHER'] as const;
export const POLICY_CATEGORY_LABELS: Record<(typeof POLICY_CATEGORIES)[number], string> = {
  LEAVE: 'Leave', ATTENDANCE: 'Attendance', PAYROLL: 'Payroll', CONDUCT: 'Code of conduct', IT_SECURITY: 'IT & security', BENEFITS: 'Benefits', TRAVEL: 'Travel & expenses', OTHER: 'Other',
};
const policyFields = {
  title: trimmed(160),
  category: z.enum(POLICY_CATEGORIES),
  requiresAck: z.boolean(),
  draftBody: z.string().max(60000),
};
export const policySchema = z.object({ ...policyFields, requiresAck: policyFields.requiresAck.default(false), draftBody: policyFields.draftBody.default('') });
export const policyUpdateSchema = z.object(policyFields).partial();
export const policyPublishSchema = z.object({ effectiveFrom: isoDate, changeNote: optionalText(500) });

// ---------------- Phase 6: assistant ----------------
export const assistantQuestionSchema = z.object({
  question: z.string().trim().min(3, 'Ask a question of at least a few words').max(1000, 'Keep the question under 1,000 characters'),
});

// ---------------- Phase 7: learning ----------------
export const COURSE_CATEGORIES = ['COMPLIANCE', 'TECHNICAL', 'LEADERSHIP', 'SOFT_SKILLS', 'SAFETY', 'PRODUCT', 'ONBOARDING', 'OTHER'] as const;
export const COURSE_CATEGORY_LABELS: Record<(typeof COURSE_CATEGORIES)[number], string> = {
  COMPLIANCE: 'Compliance', TECHNICAL: 'Technical', LEADERSHIP: 'Leadership', SOFT_SKILLS: 'Soft skills', SAFETY: 'Health & safety',
  PRODUCT: 'Product', ONBOARDING: 'Onboarding', OTHER: 'Other',
};
export const COURSE_DELIVERIES = ['ONLINE', 'CLASSROOM', 'VIRTUAL', 'EXTERNAL'] as const;
export const COURSE_DELIVERY_LABELS: Record<(typeof COURSE_DELIVERIES)[number], string> = {
  ONLINE: 'Self-paced online', CLASSROOM: 'Classroom', VIRTUAL: 'Live virtual', EXTERNAL: 'External provider',
};
export const ENROLLMENT_STATUSES = ['ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const;
export const ENROLLMENT_STATUS_LABELS: Record<(typeof ENROLLMENT_STATUSES)[number], string> = {
  ASSIGNED: 'Not started', IN_PROGRESS: 'In progress', COMPLETED: 'Completed', CANCELLED: 'Cancelled',
};
export const SKILL_LEVELS = [1, 2, 3, 4] as const;
export const SKILL_LEVEL_LABELS: Record<number, string> = { 1: 'Beginner', 2: 'Working', 3: 'Advanced', 4: 'Expert' };

const optionalUrl = z.union([
  z.url({ protocol: /^https?$/, message: 'Use an http(s) link' }).max(500),
  z.literal('').transform(() => null), z.null(),
]).optional();

const courseFields = {
  title: trimmed(200),
  description: optionalText(4000),
  category: z.enum(COURSE_CATEGORIES),
  delivery: z.enum(COURSE_DELIVERIES),
  provider: optionalText(160),
  url: optionalUrl,
  durationHours: z.union([z.number().positive('Must be more than 0').max(1000), z.null()]).optional(),
  isMandatory: z.boolean(),
  validityMonths: z.union([z.number().int().min(1).max(120), z.null()]).optional(),
  /** Re-assign the course before a completion expires. Needs validityMonths. */
  autoRecertify: z.boolean(),
  recertLeadDays: z.number().int().min(0, '0 to 180 days').max(180, '0 to 180 days'),
};
export const courseSchema = z.object({
  ...courseFields,
  isMandatory: courseFields.isMandatory.default(false),
  autoRecertify: courseFields.autoRecertify.default(false),
  recertLeadDays: courseFields.recertLeadDays.default(30),
});
/** No defaults here: a field left out of an update keeps its stored value. */
export const courseUpdateSchema = z.object(courseFields).partial().extend({ status: z.enum(['ACTIVE', 'ARCHIVED']).optional() });
export const assignCourseSchema = z.object({
  employeeIds: z.array(z.uuid()).min(1, 'Choose at least one employee').max(500),
  dueDate: optionalDate,
});
export const enrollmentActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start') }),
  z.object({ action: z.literal('complete'), note: optionalText(1000) }),
  z.object({ action: z.literal('confirm') }),
  z.object({ action: z.literal('cancel'), note: optionalText(500) }),
]);
export const certificationSchema = z.object({
  employeeId: z.uuid().optional(),
  name: trimmed(200),
  issuer: trimmed(160),
  credentialId: optionalText(120),
  issuedOn: isoDate,
  expiresOn: optionalDate,
}).refine((v) => !v.expiresOn || v.expiresOn >= v.issuedOn, { message: 'Expiry must be on or after the issue date', path: ['expiresOn'] });
export const certificationReviewSchema = z.object({
  decision: z.enum(['VERIFIED', 'REJECTED']),
  note: optionalText(500),
}).refine((v) => v.decision === 'VERIFIED' || !!v.note, { message: 'Give a reason for rejecting', path: ['note'] });
export const skillSchema = z.object({ name: trimmed(80), category: optionalText(80) });
export const skillUpdateSchema = skillSchema.partial().extend({ isActive: z.boolean().optional() });
export const mySkillsSchema = z.object({
  skills: z.array(z.object({ skillId: z.uuid(), level: z.number().int().min(1).max(4) })).max(100),
});

// ---------------------------------------------------------------- Report builder
export const REPORT_SOURCES = ['employees', 'leave', 'training'] as const;
export type ReportSource = (typeof REPORT_SOURCES)[number];
export const REPORT_FORMATS = ['csv', 'xlsx', 'pdf'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
const columnKey = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, 'Unknown column');

/** A report the user builds: columns, filters, optional grouping. Column keys are checked against the source on the server. */
export const reportBuilderDefinitionSchema = z.object({
  source: z.enum(REPORT_SOURCES),
  columns: z.array(columnKey).min(1, 'Choose at least one column').max(25, 'Up to 25 columns'),
  filters: z.object({
    departmentId: optionalUuid,
    branchId: optionalUuid,
    employeeStatus: z.array(z.enum(EMPLOYEE_STATUSES)).max(5).optional(),
    employmentType: z.enum(EMPLOYMENT_TYPES).nullable().optional(),
    status: z.string().regex(/^[A-Z_]{1,20}$/).nullable().optional(),
    from: isoDate.nullable().optional(),
    to: isoDate.nullable().optional(),
  }).default({}).refine((f) => !f.from || !f.to || f.from <= f.to, { message: 'From must be on or before To', path: ['to'] }),
  groupBy: columnKey.nullable().optional(),
  sortBy: columnKey.nullable().optional(),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
}).refine((d) => !d.groupBy || d.columns.includes(d.groupBy), { message: 'Group by a column you selected', path: ['groupBy'] });
export type ReportBuilderDefinition = z.infer<typeof reportBuilderDefinitionSchema>;

export const savedReportSchema = z.object({
  name: trimmed(80),
  shared: z.boolean().default(false),
  definition: reportBuilderDefinitionSchema,
});

export const COURSE_RULE_SCOPES = ['NEW_JOINERS', 'EVERYONE'] as const;
export const courseAssignmentRuleSchema = z.object({
  courseId: z.uuid(),
  appliesTo: z.enum(COURSE_RULE_SCOPES).default('NEW_JOINERS'),
  /** New joiners: employees who join on or after this date. Defaults to today. */
  effectiveFrom: optionalDate,
  departmentId: optionalUuid,
  branchId: optionalUuid,
  designationId: optionalUuid,
  employmentType: z.enum(EMPLOYMENT_TYPES).nullable().optional(),
  dueDays: z.number().int().min(1, '1 to 365 days').max(365, '1 to 365 days').default(30),
});
export const courseRuleUpdateSchema = z.object({ isActive: z.boolean().optional(), dueDays: z.number().int().min(1).max(365).optional() });

// ---------- Privacy: retention and anonymisation ----------
/** Years after the exit date that personal data is kept. null turns anonymisation off. No default is assumed. */
export const privacySettingsSchema = z.object({ retentionYears: z.number().int().min(1).max(50).nullable() });
export const anonymisationRequestSchema = z.object({ employeeId: z.uuid(), reason: z.string().trim().min(5, 'Give a reason of at least 5 characters').max(500) });
export const anonymisationDecisionSchema = z.discriminatedUnion('decision', [
  /** The approver retypes the employee code, because the change cannot be undone. */
  z.object({ decision: z.literal('APPROVE'), confirmEmployeeCode: z.string().trim().min(1, 'Type the employee code to confirm') }),
  z.object({ decision: z.literal('REJECT'), note: z.string().trim().min(3, 'Say why').max(500) }),
]);
