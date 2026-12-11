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
};
export const leaveTypeCreateSchema = z.object({
  ...leaveTypeFields,
  isPaid: leaveTypeFields.isPaid.default(true),
  accrual: leaveTypeFields.accrual.default('ANNUAL'),
  carryForwardMax: leaveTypeFields.carryForwardMax.default(0),
  allowHalfDay: leaveTypeFields.allowHalfDay.default(true),
  allowNegative: leaveTypeFields.allowNegative.default(false),
  isActive: leaveTypeFields.isActive.default(true),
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
