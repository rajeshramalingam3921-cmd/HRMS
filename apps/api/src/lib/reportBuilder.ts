import { sql, type RawBuilder } from 'kysely';
import {
  EMPLOYEE_STATUSES, ENROLLMENT_STATUSES, ENROLLMENT_STATUS_LABELS, LEAVE_STATUSES, LEAVE_STATUS_LABELS, paiseToDecimal,
  type Permission, type ReportBuilderDefinition, type ReportColumnInfo, type ReportResult, type ReportSource, type ReportSourceInfo,
} from '@peopleos/shared';
import type { DB } from '../db/index.js';
import type { AuthContext } from '../auth/plugin.js';
import { employeeScopeFilter } from '../auth/scope.js';
import { badRequest } from './errors.js';

/**
 * Report builder: allow-listed sources and columns only. Every column is a fixed SQL expression
 * written here; user input picks keys and filter values (always bound as parameters), never SQL.
 *
 * Access mirrors the screens: the source needs report.export plus its module's read permission,
 * rows are limited to the caller's tenant and employee data scope, and sensitive columns need
 * their own permission (personal details: employee.sensitive.read; pay: compensation.read;
 * leave reasons: leave.approve). Columns a caller may not see are left out, never blanked.
 */
type Scoped = AuthContext & { companyId: string };
interface Col extends ReportColumnInfo { expr: string; requires?: Permission[]; aggregate?: 'sum' | 'avg' }
interface Source {
  id: ReportSource; label: string; description: string; requires: Permission[]; from: string; companyCol: string;
  columns: Col[]; statusCol: string | null; statuses: { value: string; label: string }[]; dateCol: string; dateLabel: string;
}

const NAME = (a: string) => `trim(${a}.first_name || ' ' || coalesce(${a}.last_name, ''))`;
const D = (x: string) => `to_char(${x}, 'YYYY-MM-DD')`;
const t = (key: string, label: string, expr: string, groupable = false, requires?: Permission[]): Col => ({ key, label, type: 'text', expr, groupable, requires });
const d = (key: string, label: string, expr: string, requires?: Permission[]): Col => ({ key, label, type: 'date', expr: D(expr), groupable: false, requires });
const EMP_JOINS = `LEFT JOIN departments d ON d.id = e.department_id LEFT JOIN branches b ON b.id = e.branch_id`;
const empCommon: Col[] = [
  t('employee_code', 'Employee ID', 'e.employee_code'),
  t('employee_name', 'Name', NAME('e')),
  t('department', 'Department', 'd.name', true),
  t('branch', 'Branch', 'b.name', true),
];
const SENSITIVE: Permission[] = ['employee.sensitive.read'];
const humanStatuses = (v: readonly string[], labels?: Record<string, string>) => v.map((s) => ({ value: s, label: labels?.[s] ?? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') }));

export const SOURCES: Source[] = [
  {
    id: 'employees', label: 'Employees', description: 'One row per employee: job, organization, dates and, where you may see them, personal details and pay.',
    requires: ['employee.read'], companyCol: 'e.company_id',
    from: `employees e ${EMP_JOINS} LEFT JOIN designations g ON g.id = e.designation_id LEFT JOIN employees m ON m.id = e.manager_id`,
    columns: [
      ...empCommon,
      t('work_email', 'Work email', 'e.work_email'),
      t('designation', 'Designation', 'g.title', true),
      t('manager', 'Reporting manager', `CASE WHEN m.id IS NULL THEN NULL ELSE ${NAME('m')} END`, true),
      t('employment_type', 'Employment type', `initcap(replace(e.employment_type, '_', ' '))`, true),
      t('status', 'Status', `initcap(replace(e.status, '_', ' '))`, true),
      d('date_of_joining', 'Date of joining', 'e.date_of_joining'),
      d('probation_end_date', 'Probation ends', 'e.probation_end_date'),
      d('exit_date', 'Exit date', 'e.exit_date'),
      { key: 'tenure_years', label: 'Tenure (years)', type: 'number', groupable: false, aggregate: 'avg',
        expr: `round(((coalesce(e.exit_date, CURRENT_DATE) - e.date_of_joining) / 365.25)::numeric, 1)` },
      t('gender', 'Gender', `initcap(replace(e.gender, '_', ' '))`, true, SENSITIVE),
      d('date_of_birth', 'Date of birth', 'e.date_of_birth', SENSITIVE),
      t('personal_email', 'Personal email', 'e.personal_email', false, SENSITIVE),
      t('personal_phone', 'Personal phone', 'e.personal_phone', false, SENSITIVE),
      t('city', 'City', 'e.city', true, SENSITIVE),
      t('state', 'State', 'e.state', true, SENSITIVE),
      { key: 'annual_ctc', label: 'Annual CTC', type: 'money', groupable: false, aggregate: 'sum', requires: ['compensation.read'],
        expr: `(SELECT cr.annual_ctc_paise FROM compensation_revisions cr WHERE cr.employee_id = e.id AND cr.company_id = e.company_id
          AND cr.effective_from <= CURRENT_DATE ORDER BY cr.effective_from DESC, cr.created_at DESC LIMIT 1)` },
    ],
    statusCol: null, statuses: [], dateCol: 'e.date_of_joining', dateLabel: 'Joined between',
  },
  {
    id: 'leave', label: 'Leave requests', description: 'One row per leave request with type, dates, days and status.',
    requires: ['leave.read'], companyCol: 'r.company_id',
    from: `leave_requests r JOIN employees e ON e.id = r.employee_id JOIN leave_types lt ON lt.id = r.leave_type_id ${EMP_JOINS}`,
    columns: [
      ...empCommon,
      t('leave_type', 'Leave type', 'lt.name', true),
      d('start_date', 'From', 'r.start_date'),
      d('end_date', 'To', 'r.end_date'),
      { key: 'days', label: 'Days', type: 'number', groupable: false, aggregate: 'sum', expr: 'r.days' },
      t('status', 'Status', `initcap(r.status)`, true),
      t('reason', 'Reason', 'r.reason', false, ['leave.approve']),
      d('applied_on', 'Applied on', 'r.created_at'),
      d('decided_on', 'Decided on', 'r.decided_at'),
    ],
    statusCol: 'r.status', statuses: humanStatuses(LEAVE_STATUSES, LEAVE_STATUS_LABELS), dateCol: 'r.start_date', dateLabel: 'Starting between',
  },
  {
    id: 'training', label: 'Training', description: 'One row per course enrollment with due date, completion and confirmation.',
    requires: ['learning.read'], companyCol: 'x.company_id',
    from: `course_enrollments x JOIN employees e ON e.id = x.employee_id JOIN courses c ON c.id = x.course_id ${EMP_JOINS}`,
    columns: [
      ...empCommon,
      t('course', 'Course', 'c.title', true),
      t('category', 'Category', 'c.category', true),
      { key: 'mandatory', label: 'Mandatory', type: 'boolean', groupable: false, expr: 'c.is_mandatory' },
      t('source', 'Source', `CASE x.source WHEN 'SELF' THEN 'Self-enrolled' ELSE 'Assigned' END`, true),
      t('status', 'Status', `initcap(replace(x.status, '_', ' '))`, true),
      d('due_date', 'Due', 'x.due_date'),
      { key: 'overdue', label: 'Overdue', type: 'boolean', groupable: false, expr: `(x.due_date < CURRENT_DATE AND x.status IN ('ASSIGNED','IN_PROGRESS'))` },
      d('completed_on', 'Completed on', 'x.completed_at'),
      { key: 'confirmed', label: 'Completion confirmed', type: 'boolean', groupable: false, expr: 'x.confirmed_at IS NOT NULL' },
    ],
    statusCol: 'x.status', statuses: humanStatuses(ENROLLMENT_STATUSES, ENROLLMENT_STATUS_LABELS), dateCol: 'x.due_date', dateLabel: 'Due between',
  },
];

const can = (auth: Scoped, perms: Permission[] = []) => perms.every((p) => auth.permissions.has(p));
export const sourceAllowed = (auth: Scoped, s: Source) => can(auth, ['report.export', ...s.requires]);
const info = (c: Col): ReportColumnInfo => ({ key: c.key, label: c.label, type: c.type, groupable: c.groupable });

export function sourcesFor(auth: Scoped): ReportSourceInfo[] {
  return SOURCES.filter((s) => sourceAllowed(auth, s)).map((s) => ({
    id: s.id, label: s.label, description: s.description, columns: s.columns.filter((c) => can(auth, c.requires)).map(info),
    statusOptions: s.statuses, dateFilterLabel: s.dateLabel,
  }));
}

export const MAX_EXPORT_ROWS = 10_000;

/** Run a definition for the caller. Returns null if the caller may not use the source (the route answers 404). */
export async function runReport(db: DB, auth: Scoped, def: ReportBuilderDefinition, limit: number): Promise<(ReportResult & { source: Source }) | null> {
  const src = SOURCES.find((s) => s.id === def.source);
  if (!src || !sourceAllowed(auth, src)) return null;
  const unknown = def.columns.filter((k) => !src.columns.some((c) => c.key === k));
  if (unknown.length) throw badRequest(`Unknown column: ${unknown.join(', ')}`, { columns: 'Unknown column' });
  const chosen = def.columns.map((k) => src.columns.find((c) => c.key === k)!);
  const visible = chosen.filter((c) => can(auth, c.requires));
  const omitted = chosen.filter((c) => !can(auth, c.requires)).map((c) => c.label);
  if (!visible.length) throw badRequest('You do not have access to any of the chosen columns.', { columns: 'No permitted columns' });

  const f = def.filters ?? {};
  const scoped = db.selectFrom('employees as e').select('e.id').where(employeeScopeFilter(auth));
  const where: RawBuilder<unknown>[] = [sql`${sql.raw(src.companyCol)} = ${auth.companyId}`, sql`e.company_id = ${auth.companyId}`, sql`e.id IN (${scoped})`];
  if (f.departmentId) where.push(sql`e.department_id = ${f.departmentId}`);
  if (f.branchId) where.push(sql`e.branch_id = ${f.branchId}`);
  if (f.employeeStatus?.length) where.push(sql`e.status IN (${sql.join(f.employeeStatus.filter((s) => (EMPLOYEE_STATUSES as readonly string[]).includes(s)))})`);
  if (f.employmentType) where.push(sql`e.employment_type = ${f.employmentType}`);
  if (f.status) {
    if (!src.statusCol || !src.statuses.some((s) => s.value === f.status)) throw badRequest('Unknown status for this report.', { 'filters.status': 'Unknown status' });
    where.push(sql`${sql.raw(src.statusCol)} = ${f.status}`);
  }
  if (f.from) where.push(sql`${sql.raw(src.dateCol)} >= ${f.from}`);
  if (f.to) where.push(sql`${sql.raw(src.dateCol)} <= ${f.to}`);
  const whereSql = sql.join(where, sql` AND `);

  let columns: ReportColumnInfo[];
  let query: RawBuilder<Record<string, unknown>>;
  const group = def.groupBy ? visible.find((c) => c.key === def.groupBy) : undefined;
  if (def.groupBy && (!group || !group.groupable)) throw badRequest('That column cannot be grouped on.', { groupBy: 'Not groupable' });
  if (group) {
    const aggs = visible.filter((c) => c.aggregate);
    columns = [info(group), { key: 'count', label: 'Count', type: 'number', groupable: false },
      ...aggs.map((c) => ({ ...info(c), key: `${c.aggregate}_${c.key}`, label: `${c.aggregate === 'sum' ? 'Total' : 'Average'} ${c.label.toLowerCase()}` }))];
    const sel = [sql`${sql.raw(group.expr)} AS c0`, sql`count(*)::int AS c1`,
      ...aggs.map((c, i) => sql`${sql.raw(c.aggregate === 'sum' ? `sum(${c.expr})` : `round(avg(${c.expr})::numeric, 1)`)} AS ${sql.raw(`c${i + 2}`)}`)];
    const order = def.sortBy === group.key ? sql`1 ${sql.raw(def.sortDir)} NULLS LAST` : sql`2 DESC, 1 ASC`;
    query = sql`SELECT ${sql.join(sel)} FROM ${sql.raw(src.from)} WHERE ${whereSql} GROUP BY 1 ORDER BY ${order} LIMIT ${limit + 1}`;
  } else {
    columns = visible.map(info);
    const sel = visible.map((c, i) => sql`${sql.raw(c.expr)} AS ${sql.raw(`c${i}`)}`);
    const sortIdx = def.sortBy ? visible.findIndex((c) => c.key === def.sortBy) : -1;
    const order = sortIdx >= 0 ? sql`${sql.raw(String(sortIdx + 1))} ${sql.raw(def.sortDir)} NULLS LAST, e.employee_code` : sql`e.employee_code`;
    query = sql`SELECT ${sql.join(sel)} FROM ${sql.raw(src.from)} WHERE ${whereSql} ORDER BY ${order} LIMIT ${limit + 1}`;
  }
  const res = await query.execute(db);
  const truncated = res.rows.length > limit;
  const rows = res.rows.slice(0, limit).map((r) => columns.map((c, i) => {
    const v = r[`c${i}`];
    if (v === null || v === undefined) return null;
    if (c.type === 'money') return paiseToDecimal(Number(v));
    if (c.type === 'number') return Number(v);
    if (c.type === 'boolean') return Boolean(v);
    return String(v);
  }));
  return { source: src, columns, rows, total: rows.length, truncated, omitted };
}
