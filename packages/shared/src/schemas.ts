import { z } from 'zod';
import { ROLES } from './rbac.js';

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
