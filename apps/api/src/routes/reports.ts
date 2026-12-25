import type { FastifyInstance, FastifyReply } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { paiseToDecimal, type Permission, type ReportDefinition } from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { employeeScopeFilter } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { csvRow } from '../lib/payroll.js';
import { parse } from '../lib/validate.js';

/**
 * Permission-aware CSV reports.
 *
 * Every report needs `report.export` plus the read permission of the module it
 * comes from, and is filtered by the caller's tenant and employee data scope —
 * the same rules as the screens. Personal fields are included only for callers
 * with `employee.sensitive.read`. Each export is audited (report id, filters
 * and row count — never the contents).
 */
type Auth = ReturnType<typeof requirePermission>;

const CATALOG: (ReportDefinition & { requires: Permission[] })[] = [
  { id: 'headcount', title: 'Headcount', description: 'Employees in your scope with department, branch, designation, status and dates. Personal contact details only if you may view them.', params: 'none', requires: ['employee.read'] },
  { id: 'leave-balances', title: 'Leave balances', description: 'Ledger balance, pending and taken days per employee and leave type for a year.', params: 'year', requires: ['leave.read'] },
  { id: 'attendance', title: 'Attendance summary', description: 'Present, half-day and absent days, late arrivals, worked and overtime hours per employee for a date range.', params: 'range', requires: ['attendance.read'] },
  { id: 'payroll-summary', title: 'Payroll summary', description: 'Totals per payroll run for a year (no individual salaries).', params: 'year', requires: ['payroll.read'] },
  { id: 'recruitment', title: 'Recruitment pipeline', description: 'Requisitions with openings and candidate counts by stage.', params: 'none', requires: ['recruitment.read'] },
  { id: 'training', title: 'Training status', description: 'Course enrollments in your scope with status, due date, completion and confirmation, plus certification expiry.', params: 'none', requires: ['learning.read'] },
  { id: 'helpdesk-sla', title: 'Helpdesk SLA', description: 'Tickets raised in a date range with priority, due time, first response, resolution and whether the SLA was met. Ticket text is not included.', params: 'range', requires: ['helpdesk.manage'] },
];

const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100) });
const rangeQuery = z.object({ from: z.iso.date(), to: z.iso.date() }).refine((q) => q.from <= q.to, { message: 'From must be on or before To', path: ['to'] })
  .refine((q) => (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 <= 366, { message: 'Choose a range of one year or less', path: ['to'] });

const allowed = (auth: Auth, r: (typeof CATALOG)[number]) => auth.permissions.has('report.export') && r.requires.every((p) => auth.permissions.has(p));
const name = (f: string, l: string) => `${f} ${l}`.trim();
const n2 = (v: string | number | null) => Math.round(Number(v ?? 0) * 100) / 100;

function sendCsv(reply: FastifyReply, file: string, rows: string[]) {
  return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${file}"`)
    .header('Cache-Control', 'no-store').send('﻿' + rows.join('\r\n') + '\r\n');
}

export async function reportRoutes(app: FastifyInstance) {
  const { db } = app;

  app.get('/api/reports', async (req): Promise<ReportDefinition[]> => {
    const auth = requirePermission(req, 'report.export');
    return CATALOG.filter((r) => allowed(auth, r)).map(({ requires: _r, ...d }) => d);
  });

  app.get('/api/reports/:id.csv', async (req, reply) => {
    const auth = requirePermission(req, 'report.export');
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const def = CATALOG.find((r) => r.id === id);
    // Unknown and not-permitted reports look the same.
    if (!def || !allowed(auth, def)) throw notFound('Report not found');
    const today = new Date().toISOString().slice(0, 10);
    let rows: string[];
    let filters: Record<string, unknown> = {};
    let fileSuffix = today;

    switch (def.id) {
      case 'headcount': {
        const sensitive = auth.permissions.has('employee.sensitive.read');
        const list = await db.selectFrom('employees as e')
          .leftJoin('departments as d', 'd.id', 'e.department_id').leftJoin('branches as b', 'b.id', 'e.branch_id')
          .leftJoin('designations as g', 'g.id', 'e.designation_id').leftJoin('employees as m', 'm.id', 'e.manager_id')
          .select(['e.employee_code', 'e.first_name', 'e.last_name', 'e.work_email', 'e.employment_type', 'e.status', 'e.date_of_joining',
            'e.probation_end_date', 'e.exit_date', 'e.personal_email', 'e.personal_phone', 'e.date_of_birth', 'e.gender', 'e.city', 'e.state',
            'd.name as dept', 'b.name as branch', 'g.title as designation', 'm.first_name as mf', 'm.last_name as ml', 'm.employee_code as mcode'])
          .where(employeeScopeFilter(auth)).orderBy('e.employee_code').execute();
        const head = ['Employee ID', 'Name', 'Work email', 'Department', 'Branch', 'Designation', 'Manager', 'Employment type', 'Status', 'Date of joining', 'Probation ends', 'Exit date'];
        rows = [csvRow(sensitive ? [...head, 'Personal email', 'Personal phone', 'Date of birth', 'Gender', 'City', 'State'] : head)];
        for (const e of list) {
          const base = [e.employee_code, name(e.first_name, e.last_name), e.work_email ?? '', e.dept ?? '', e.branch ?? '', e.designation ?? '',
            e.mcode ? `${name(e.mf ?? '', e.ml ?? '')} (${e.mcode})` : '', e.employment_type, e.status, e.date_of_joining, e.probation_end_date ?? '', e.exit_date ?? ''];
          rows.push(csvRow(sensitive ? [...base, e.personal_email ?? '', e.personal_phone ?? '', e.date_of_birth ?? '', e.gender ?? '', e.city ?? '', e.state ?? ''] : base));
        }
        filters = { sensitiveFields: sensitive };
        break;
      }
      case 'leave-balances': {
        const { year } = parse(yearQuery, req.query);
        filters = { year }; fileSuffix = String(year);
        const list = await db.selectFrom('employees as e')
          .innerJoin('leave_ledger as l', (j) => j.onRef('l.employee_id', '=', 'e.id').on('l.year', '=', year))
          .innerJoin('leave_types as t', 't.id', 'l.leave_type_id').leftJoin('departments as d', 'd.id', 'e.department_id')
          .select(['e.id', 'e.employee_code', 'e.first_name', 'e.last_name', 'd.name as dept', 't.id as type_id', 't.code', 't.name as type',
            sql<string>`sum(l.amount) FILTER (WHERE l.kind IN ('GRANT','ACCRUAL','CARRY_FORWARD','ADJUSTMENT'))`.as('credited'),
            sql<string>`-sum(l.amount) FILTER (WHERE l.kind IN ('APPLICATION','CANCELLATION'))`.as('taken'),
            sql<string>`-sum(l.amount) FILTER (WHERE l.kind = 'LAPSE')`.as('lapsed'),
            sql<string>`sum(l.amount)`.as('balance')])
          .where(employeeScopeFilter(auth))
          .groupBy(['e.id', 'e.employee_code', 'e.first_name', 'e.last_name', 'd.name', 't.id', 't.code', 't.name'])
          .orderBy('e.employee_code').orderBy('t.code').execute();
        const pending = await db.selectFrom('leave_requests as r').innerJoin('employees as e', 'e.id', 'r.employee_id')
          .select(['r.employee_id', 'r.leave_type_id', sql<string>`sum(r.days)`.as('days')])
          .where('r.status', '=', 'PENDING').where(sql`extract(year FROM r.start_date)`, '=', year).where(employeeScopeFilter(auth))
          .groupBy(['r.employee_id', 'r.leave_type_id']).execute();
        const pend = new Map(pending.map((p) => [`${p.employee_id}:${p.leave_type_id}`, n2(p.days)]));
        rows = [csvRow([`Leave balances ${year}`]), csvRow(['Employee ID', 'Name', 'Department', 'Leave type', 'Credited', 'Taken', 'Lapsed', 'Balance', 'Pending approval', 'Available'])];
        for (const r of list) {
          const p = pend.get(`${r.id}:${r.type_id}`) ?? 0;
          rows.push(csvRow([r.employee_code, name(r.first_name, r.last_name), r.dept ?? '', `${r.type} (${r.code})`, n2(r.credited), n2(r.taken), n2(r.lapsed), n2(r.balance), p, n2(n2(r.balance) - p)]));
        }
        break;
      }
      case 'attendance': {
        const q = parse(rangeQuery, req.query);
        filters = q; fileSuffix = `${q.from}_${q.to}`;
        const list = await db.selectFrom('employees as e')
          .leftJoin('attendance_records as a', (j) => j.onRef('a.employee_id', '=', 'e.id').on('a.date', '>=', q.from).on('a.date', '<=', q.to))
          .leftJoin('departments as d', 'd.id', 'e.department_id')
          .select(['e.employee_code', 'e.first_name', 'e.last_name', 'e.status', 'd.name as dept',
            sql<number>`count(a.id) FILTER (WHERE a.status = 'PRESENT')::int`.as('present'),
            sql<number>`count(a.id) FILTER (WHERE a.status = 'HALF_DAY')::int`.as('half'),
            sql<number>`count(a.id) FILTER (WHERE a.status = 'ABSENT')::int`.as('absent'),
            sql<number>`count(a.id) FILTER (WHERE a.status = 'IN_PROGRESS')::int`.as('open'),
            sql<number>`count(a.id) FILTER (WHERE a.late_minutes > 0)::int`.as('late'),
            sql<number>`coalesce(sum(a.worked_minutes), 0)::int`.as('worked'),
            sql<number>`coalesce(sum(a.overtime_minutes), 0)::int`.as('ot')])
          .where(employeeScopeFilter(auth)).where('e.status', '<>', 'EXITED')
          .groupBy(['e.id', 'e.employee_code', 'e.first_name', 'e.last_name', 'e.status', 'd.name']).orderBy('e.employee_code').execute();
        rows = [csvRow([`Attendance ${q.from} to ${q.to}`, 'Counts are recorded attendance days only; days with no record are not counted.']),
          csvRow(['Employee ID', 'Name', 'Department', 'Status', 'Present days', 'Half days', 'Absent days', 'Not checked out', 'Late arrivals', 'Worked hours', 'Overtime hours'])];
        for (const r of list) {
          rows.push(csvRow([r.employee_code, name(r.first_name, r.last_name), r.dept ?? '', r.status, r.present, r.half, r.absent, r.open, r.late, n2(r.worked / 60), n2(r.ot / 60)]));
        }
        break;
      }
      case 'payroll-summary': {
        const { year } = parse(yearQuery, req.query);
        filters = { year }; fileSuffix = String(year);
        const runs = await db.selectFrom('payroll_runs')
          .select(['period', 'status', 'employee_count', 'gross_paise', 'deductions_paise', 'net_paise', 'employer_paise', 'uses_unverified_rules', 'approved_at', 'locked_at'])
          .where('company_id', '=', auth.companyId).where('period', 'like', `${year}-%`).where('status', '<>', 'CANCELLED').orderBy('period').execute();
        rows = [csvRow([`Payroll summary ${year}`, 'Amounts in INR. Draft runs have no figures until calculated.']),
          csvRow(['Period', 'Status', 'Employees', 'Gross', 'Deductions', 'Net pay', 'Employer contributions', 'Uses unverified statutory rules', 'Approved at', 'Locked at'])];
        for (const r of runs) {
          rows.push(csvRow([r.period, r.status, r.employee_count, paiseToDecimal(r.gross_paise), paiseToDecimal(r.deductions_paise), paiseToDecimal(r.net_paise),
            paiseToDecimal(r.employer_paise), r.uses_unverified_rules ? 'Yes' : 'No', r.approved_at ? new Date(r.approved_at).toISOString() : '', r.locked_at ? new Date(r.locked_at).toISOString() : '']));
        }
        break;
      }
      case 'recruitment': {
        const stages = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'] as const;
        const list = await db.selectFrom('job_requisitions as r').leftJoin('departments as d', 'd.id', 'r.department_id')
          .leftJoin('candidates as c', 'c.requisition_id', 'r.id')
          .select(['r.title', 'r.status', 'r.openings', 'r.employment_type', 'r.created_at', 'd.name as dept',
            ...stages.map((s) => sql<number>`count(c.id) FILTER (WHERE c.stage = ${s})::int`.as(s)), sql<number>`count(c.id)::int`.as('total')])
          .where('r.company_id', '=', auth.companyId)
          .groupBy(['r.id', 'r.title', 'r.status', 'r.openings', 'r.employment_type', 'r.created_at', 'd.name']).orderBy('r.created_at', 'desc').execute();
        rows = [csvRow(['Requisition', 'Department', 'Employment type', 'Status', 'Openings', 'Raised on', 'Candidates', ...stages.map((s) => s.charAt(0) + s.slice(1).toLowerCase())])];
        for (const r of list) {
          const row = r as unknown as Record<string, number>;
          rows.push(csvRow([r.title, r.dept ?? '', r.employment_type, r.status, r.openings, new Date(r.created_at).toISOString().slice(0, 10), r.total, ...stages.map((s) => row[s] ?? 0)]));
        }
        break;
      }
      case 'training': {
        const list = await db.selectFrom('course_enrollments as x').innerJoin('courses as c', 'c.id', 'x.course_id')
          .innerJoin('employees as e', 'e.id', 'x.employee_id').leftJoin('departments as d', 'd.id', 'e.department_id')
          .select(['e.employee_code', 'e.first_name', 'e.last_name', 'd.name as dept', 'c.title', 'c.category', 'c.is_mandatory', 'x.source',
            'x.status', 'x.due_date', 'x.completed_at', 'x.confirmed_at',
            sql<boolean>`x.status IN ('ASSIGNED','IN_PROGRESS') AND x.due_date < current_date`.as('overdue')])
          .where('x.company_id', '=', auth.companyId).where(employeeScopeFilter(auth)).where('x.status', '<>', 'CANCELLED')
          .orderBy('e.employee_code').orderBy('c.title').execute();
        rows = [csvRow(['Course enrollments']), csvRow(['Employee ID', 'Name', 'Department', 'Course', 'Category', 'Mandatory', 'Source', 'Status', 'Due', 'Overdue', 'Completed on', 'Completion confirmed'])];
        for (const r of list) {
          rows.push(csvRow([r.employee_code, name(r.first_name, r.last_name), r.dept ?? '', r.title, r.category, r.is_mandatory ? 'Yes' : 'No',
            r.source === 'SELF' ? 'Self-enrolled' : 'Assigned', r.status, r.due_date ?? '', r.overdue ? 'Yes' : 'No',
            r.completed_at ? new Date(r.completed_at).toISOString().slice(0, 10) : '', r.confirmed_at ? 'Yes' : r.completed_at ? 'Self-reported' : '']));
        }
        const certs = await db.selectFrom('certifications as k').innerJoin('employees as e', 'e.id', 'k.employee_id')
          .select(['e.employee_code', 'e.first_name', 'e.last_name', 'k.name', 'k.issuer', 'k.issued_on', 'k.expires_on', 'k.status'])
          .where('k.company_id', '=', auth.companyId).where(employeeScopeFilter(auth)).orderBy('e.employee_code').execute();
        rows.push('', csvRow(['Certifications']), csvRow(['Employee ID', 'Name', 'Certification', 'Issuer', 'Issued', 'Expires', 'Verification', 'Expiry status']));
        for (const k of certs) {
          const exp = !k.expires_on ? 'No expiry' : k.expires_on < today ? 'Expired' : (Date.parse(k.expires_on) - Date.parse(today)) / 86_400_000 <= 60 ? 'Expiring within 60 days' : 'Valid';
          rows.push(csvRow([k.employee_code, name(k.first_name, k.last_name), k.name, k.issuer, k.issued_on, k.expires_on ?? '', k.status, exp]));
        }
        filters = { enrollments: list.length, certifications: certs.length };
        break;
      }
      case 'helpdesk-sla': {
        const q = parse(rangeQuery, req.query);
        filters = q; fileSuffix = `${q.from}_${q.to}`;
        const list = await db.selectFrom('helpdesk_tickets as t').leftJoin('users as u', 'u.id', 't.assignee_user_id')
          .select(['t.number', 't.category', 't.priority', 't.status', 't.created_at', 't.due_at', 't.first_response_at', 't.resolved_at', 'u.full_name as assignee'])
          .where('t.company_id', '=', auth.companyId)
          .where(sql<boolean>`t.created_at >= ${q.from}::date AND t.created_at < ${q.to}::date + 1`)
          .orderBy('t.number').execute();
        const now = Date.now();
        const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : '');
        rows = [csvRow([`Helpdesk SLA ${q.from} to ${q.to}`, 'SLA is measured in calendar hours from creation to resolution.']),
          csvRow(['Ticket', 'Category', 'Priority', 'Status', 'Assignee', 'Created', 'Due', 'First response', 'Resolved', 'SLA'])];
        for (const t of list) {
          const due = new Date(t.due_at).getTime();
          const done = t.resolved_at ? new Date(t.resolved_at).getTime() : null;
          const sla = done !== null ? (done <= due ? 'Met' : 'Breached') : now > due ? 'Breached (open)' : 'Open, within SLA';
          rows.push(csvRow([`#${t.number}`, t.category, t.priority, t.status, t.assignee ?? 'Unassigned', iso(t.created_at), iso(t.due_at), iso(t.first_response_at), iso(t.resolved_at), sla]));
        }
        break;
      }
      default:
        throw badRequest('Unknown report');
    }

    await writeAudit(db, req, { action: 'report.exported', entityType: 'report', entityId: null, metadata: { report: def.id, ...filters, rows: rows.length } });
    return sendCsv(reply, `${def.id}-${fileSuffix}.csv`, rows);
  });
}
