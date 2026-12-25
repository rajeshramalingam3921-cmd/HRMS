import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  paiseToDecimal, payrollAdjustmentSchema, payrollRunCreateSchema, reopenSchema,
  type PayrollAdjustment, type PayrollLine, type PayrollRunDetail, type PayrollRunEmployee, type PayrollRunSummary, type Payslip, type PayslipListItem,
} from '@peopleos/shared';
import type { PayrollRunsTable } from '../db/types.js';
import type { Selectable } from 'kysely';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { findEmployeeInScope } from '../auth/scope.js';
import { buildDays } from '../lib/attendance.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notifyRoles } from '../lib/notify.js';
import { calculateEmployee, csvRow, type CalcComponent, type EsiRule, type PfRule, type PtRule, type RoundTo } from '../lib/payroll.js';
import { parse } from '../lib/validate.js';

type Scoped = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

function periodBounds(period: string) {
  const [y, m] = period.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${period}-01`, end: `${period}-${String(days).padStart(2, '0')}`, days };
}
const maxDate = (a: string, b: string) => (a > b ? a : b);
const minDate = (a: string, b: string) => (a < b ? a : b);
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;

export async function payrollRoutes(app: FastifyInstance) {
  const { db } = app;

  async function userNames(ids: (string | null)[]) {
    const real = [...new Set(ids.filter((x): x is string => !!x))];
    if (!real.length) return new Map<string, string>();
    return new Map((await db.selectFrom('users').select(['id', 'full_name']).where('id', 'in', real).execute()).map((u) => [u.id, u.full_name]));
  }

  async function toSummary(r: Selectable<PayrollRunsTable>, names?: Map<string, string>): Promise<PayrollRunSummary> {
    const n = names ?? await userNames([r.created_by, r.calculated_by, r.approved_by, r.locked_by]);
    const nm = (id: string | null) => (id ? n.get(id) ?? null : null);
    return {
      id: r.id, period: r.period, status: r.status, lopSource: r.lop_source, employeeCount: r.employee_count, gross: r.gross_paise,
      deductions: r.deductions_paise, net: r.net_paise, employer: r.employer_paise, usesUnverifiedRules: r.uses_unverified_rules, warnings: r.warnings,
      createdBy: nm(r.created_by), calculatedBy: nm(r.calculated_by), calculatedAt: iso(r.calculated_at), approvedBy: nm(r.approved_by),
      approvedAt: iso(r.approved_at), lockedBy: nm(r.locked_by), lockedAt: iso(r.locked_at), createdAt: iso(r.created_at)!,
    };
  }

  async function getRun(auth: Scoped, id: string) {
    const r = await db.selectFrom('payroll_runs').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!r) throw notFound('Payroll run not found');
    return r;
  }

  // ---------------- Runs ----------------
  app.get('/api/payroll/runs', async (req): Promise<PayrollRunSummary[]> => {
    const auth = requirePermission(req, 'payroll.read');
    const rows = await db.selectFrom('payroll_runs').selectAll().where('company_id', '=', auth.companyId).orderBy('period', 'desc').orderBy('created_at', 'desc').limit(60).execute();
    const names = await userNames(rows.flatMap((r) => [r.created_by, r.calculated_by, r.approved_by, r.locked_by]));
    return Promise.all(rows.map((r) => toSummary(r, names)));
  });

  app.post('/api/payroll/runs', async (req, reply) => {
    const auth = requirePermission(req, 'payroll.run');
    const b = parse(payrollRunCreateSchema, req.body);
    const row = await db.insertInto('payroll_runs').values({ company_id: auth.companyId, period: b.period, lop_source: b.lopSource, created_by: auth.user.id })
      .returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'payroll.run_created', entityType: 'payroll_run', entityId: row.id, metadata: { period: b.period, lopSource: b.lopSource } });
    return reply.code(201).send({ id: row.id });
  });

  app.get('/api/payroll/runs/:id', async (req): Promise<PayrollRunDetail> => {
    const auth = requirePermission(req, 'payroll.read');
    const { id } = parse(idParam, req.params);
    const r = await getRun(auth, id);
    const company = await db.selectFrom('companies').select('is_demo').where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    const emps = await db.selectFrom('payroll_run_employees as p').innerJoin('employees as e', 'e.id', 'p.employee_id').leftJoin('departments as d', 'd.id', 'e.department_id')
      .selectAll('p').select(['e.first_name', 'e.last_name', 'e.employee_code', 'd.name as dept'])
      .where('p.run_id', '=', id).orderBy('e.employee_code').execute();
    const adjs = await db.selectFrom('payroll_adjustments as a').innerJoin('employees as e', 'e.id', 'a.employee_id')
      .selectAll('a').select(['e.first_name', 'e.last_name', 'e.employee_code']).where('a.run_id', '=', id).orderBy('a.created_at').execute();
    const employees: PayrollRunEmployee[] = emps.map((p) => ({
      id: p.id, employee: { id: p.employee_id, fullName: `${p.first_name} ${p.last_name}`.trim(), employeeCode: p.employee_code, departmentName: p.dept },
      daysInPeriod: p.days_in_period, employedDays: Number(p.employed_days), lopDays: Number(p.lop_days), payableDays: Number(p.payable_days),
      gross: p.gross_paise, deductions: p.deductions_paise, net: p.net_paise, employer: p.employer_paise, warnings: p.warnings,
    }));
    const adjustments: PayrollAdjustment[] = adjs.map((a) => ({
      id: a.id, employee: { id: a.employee_id, fullName: `${a.first_name} ${a.last_name}`.trim(), employeeCode: a.employee_code },
      kind: a.kind, code: a.code, label: a.label, amount: a.amount_paise, isTaxable: a.is_taxable, note: a.note,
    }));
    return {
      run: await toSummary(r), isDemoCompany: company.is_demo, employees, adjustments,
      canRun: auth.permissions.has('payroll.run'), canApprove: auth.permissions.has('payroll.approve'),
    };
  });

  app.get('/api/payroll/runs/:id/employees/:reId/lines', async (req): Promise<PayrollLine[]> => {
    const auth = requirePermission(req, 'payroll.read');
    const { id, reId } = parse(z.object({ id: z.uuid(), reId: z.uuid() }), req.params);
    await getRun(auth, id);
    const lines = await db.selectFrom('payroll_lines').selectAll().where('run_id', '=', id).where('run_employee_id', '=', reId)
      .where('company_id', '=', auth.companyId).orderBy('seq').execute();
    return lines.map((l) => ({ seq: l.seq, kind: l.kind, code: l.code, label: l.label, amount: l.amount_paise, basis: l.basis }));
  });

  // ---------------- Adjustments (one-time earnings/deductions such as bonus or TDS) ----------------
  function assertEditable(status: string) {
    if (status !== 'DRAFT' && status !== 'CALCULATED') throw conflict(`This payroll run is ${status.toLowerCase()} and cannot be changed.`);
  }

  app.post('/api/payroll/runs/:id/adjustments', async (req, reply) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const b = parse(payrollAdjustmentSchema, req.body);
    const r = await getRun(auth, id);
    assertEditable(r.status);
    if (b.employeeId === auth.employeeId) throw forbidden('You cannot add pay adjustments for yourself.');
    if (!(await findEmployeeInScope(db, auth, b.employeeId))) throw notFound('Employee not found');
    const row = await db.transaction().execute(async (trx) => {
      const a = await trx.insertInto('payroll_adjustments').values({
        company_id: auth.companyId, run_id: id, employee_id: b.employeeId, kind: b.kind, code: b.code, label: b.label, amount_paise: b.amount,
        is_taxable: b.isTaxable, note: b.note ?? null, created_by: auth.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      await trx.updateTable('payroll_runs').set({ status: 'DRAFT' }).where('id', '=', id).execute();
      return a;
    });
    await writeAudit(db, req, { action: 'payroll.adjustment_added', entityType: 'payroll_run', entityId: id, metadata: { employeeId: b.employeeId, kind: b.kind, code: b.code } });
    return reply.code(201).send({ id: row.id });
  });

  app.delete('/api/payroll/runs/:id/adjustments/:adjId', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id, adjId } = parse(z.object({ id: z.uuid(), adjId: z.uuid() }), req.params);
    const r = await getRun(auth, id);
    assertEditable(r.status);
    await db.transaction().execute(async (trx) => {
      const res = await trx.deleteFrom('payroll_adjustments').where('id', '=', adjId).where('run_id', '=', id).executeTakeFirst();
      if (Number(res.numDeletedRows) !== 1) throw notFound();
      await trx.updateTable('payroll_runs').set({ status: 'DRAFT' }).where('id', '=', id).execute();
    });
    await writeAudit(db, req, { action: 'payroll.adjustment_removed', entityType: 'payroll_run', entityId: id, metadata: { adjustmentId: adjId } });
    return { ok: true };
  });

  // ---------------- Calculation ----------------
  app.post('/api/payroll/runs/:id/calculate', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const run = await getRun(auth, id);
    assertEditable(run.status);
    const { start, end, days } = periodBounds(run.period);
    const company = await db.selectFrom('companies').select('timezone').where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: company.timezone }).format(new Date());

    const emps = await db.selectFrom('employees as e').leftJoin('branches as b', 'b.id', 'e.branch_id')
      .select(['e.id', 'e.employee_code', 'e.date_of_joining', 'e.exit_date', 'b.state'])
      .where('e.company_id', '=', auth.companyId).where('e.date_of_joining', '<=', end)
      .where((eb) => eb.or([eb('e.exit_date', 'is', null), eb('e.exit_date', '>=', start)]))
      .orderBy('e.employee_code').execute();

    const revs = await db.selectFrom('compensation_revisions').select(['id', 'employee_id', 'effective_from'])
      .where('company_id', '=', auth.companyId).where('effective_from', '<=', end).orderBy('effective_from', 'desc').execute();
    const revFor = new Map<string, { id: string; effective_from: string }>();
    for (const r of revs) if (!revFor.has(r.employee_id)) revFor.set(r.employee_id, r);
    const revIds = [...revFor.values()].map((r) => r.id);
    const lines = revIds.length ? await db.selectFrom('compensation_lines as l').innerJoin('salary_components as c', 'c.id', 'l.component_id')
      .select(['l.revision_id', 'l.monthly_paise', 'c.code', 'c.name', 'c.kind', 'c.is_pf_wage', 'c.prorate', 'c.sort_order'])
      .where('l.revision_id', 'in', revIds).orderBy('c.sort_order').execute() : [];

    const rules = await db.selectFrom('statutory_rules').selectAll().where('company_id', '=', auth.companyId)
      .where('effective_from', '<=', end).where((eb) => eb.or([eb('effective_to', 'is', null), eb('effective_to', '>=', end)])).execute();
    const national = (k: 'PF' | 'ESI') => rules.find((r) => r.kind === k && ['in', 'india'].includes(r.jurisdiction.toLowerCase()));
    const pfRow = national('PF');
    const esiRow = national('ESI');
    const p = (r: { params: Record<string, unknown> }) => r.params as Record<string, unknown>;
    const pf: PfRule | null = pfRow ? { id: pfRow.id, verified: pfRow.verification_status === 'VERIFIED', employeeRate: p(pfRow).employeeRate as number, employerRate: p(pfRow).employerRate as number, wageCeiling: (p(pfRow).wageCeiling as number | null) ?? null, roundTo: p(pfRow).roundTo as RoundTo } : null;
    const esi: EsiRule | null = esiRow ? { id: esiRow.id, verified: esiRow.verification_status === 'VERIFIED', employeeRate: p(esiRow).employeeRate as number, employerRate: p(esiRow).employerRate as number, grossCeiling: p(esiRow).grossCeiling as number, roundTo: p(esiRow).roundTo as RoundTo } : null;
    const ptFor = (state: string | null): PtRule | null => {
      if (!state) return null;
      const r = rules.find((x) => x.kind === 'PT' && x.jurisdiction.toLowerCase() === state.trim().toLowerCase());
      return r ? { id: r.id, verified: r.verification_status === 'VERIFIED', jurisdiction: r.jurisdiction, slabs: p(r).slabs as PtRule['slabs'], roundTo: p(r).roundTo as RoundTo } : null;
    };
    const hasPtRules = rules.some((r) => r.kind === 'PT');
    const adjs = await db.selectFrom('payroll_adjustments').selectAll().where('run_id', '=', id).execute();

    const runWarnings: string[] = [];
    if (end > today) runWarnings.push(`The period has not ended yet (ends ${end}). Days after today are treated as payable.`);
    if (!pf) runWarnings.push('No Provident Fund rule is in effect for this period, so PF was not calculated.');
    if (!esi) runWarnings.push('No ESI rule is in effect for this period, so ESI was not calculated.');
    const skipped: string[] = [];
    const results: { employeeId: string; revisionId: string; employedDays: number; lopDays: number; calc: ReturnType<typeof calculateEmployee>; warnings: string[] }[] = [];

    for (const e of emps) {
      const rev = revFor.get(e.id);
      const empAdjs = adjs.filter((a) => a.employee_id === e.id);
      if (!rev) { skipped.push(e.employee_code); continue; }
      const from = maxDate(start, e.date_of_joining);
      const to = minDate(end, e.exit_date ?? end);
      const employedDays = from <= to ? dayDiff(from, to) : 0;
      const dayRows = employedDays ? await buildDays(db, auth.companyId, e.id, from, to) : [];
      const lopDays = dayRows.reduce((s, d) => s + (run.lop_source === 'ATTENDANCE' ? d.lopFraction : d.unpaidLeaveFraction), 0);
      const components: CalcComponent[] = lines.filter((l) => l.revision_id === rev.id).map((l) => ({
        code: l.code, name: l.name, kind: l.kind, monthly: l.monthly_paise, isPfWage: l.is_pf_wage, prorate: l.prorate,
      }));
      const pt = ptFor(e.state);
      const calc = calculateEmployee({
        daysInPeriod: days, employedDays, lopDays, components, pf, esi, pt,
        adjustments: empAdjs.map((a) => ({ code: a.code, label: a.label, kind: a.kind, amount: a.amount_paise, note: a.note })),
      });
      const warnings = [...calc.warnings];
      if (rev.effective_from > start) warnings.push(`Compensation revised on ${rev.effective_from}; the new structure is applied to the whole period. Add an adjustment for any difference.`);
      if (hasPtRules && !pt) warnings.push(e.state ? `No Professional Tax rule for ${e.state}.` : 'No location state recorded, so Professional Tax was not applied.');
      if (employedDays < days) warnings.push(`Employed for ${employedDays} of ${days} days.`);
      results.push({ employeeId: e.id, revisionId: rev.id, employedDays, lopDays, calc, warnings });
    }
    if (skipped.length) runWarnings.push(`${skipped.length} employee(s) without a compensation record were not included: ${skipped.slice(0, 20).join(', ')}${skipped.length > 20 ? ', …' : ''}`);
    const orphanAdj = adjs.filter((a) => !results.some((r) => r.employeeId === a.employee_id));
    if (orphanAdj.length) runWarnings.push(`${orphanAdj.length} adjustment(s) belong to employees not in this run and were not applied.`);

    const usedRules = new Map<string, boolean>();
    for (const r of results) for (const u of r.calc.rulesUsed) usedRules.set(u.id, u.verified);
    const usesUnverified = [...usedRules.values()].some((v) => !v);
    if (usesUnverified) runWarnings.push('Some statutory rules used in this run are not verified against an official source.');
    const sum = (k: 'gross' | 'deductions' | 'net' | 'employer') => results.reduce((s, r) => s + r.calc[k], 0);

    await db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom('payroll_runs').select('status').where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      assertEditable(locked.status);
      await trx.deleteFrom('payroll_run_employees').where('run_id', '=', id).execute();
      for (const r of results) {
        const re = await trx.insertInto('payroll_run_employees').values({
          company_id: auth.companyId, run_id: id, employee_id: r.employeeId, revision_id: r.revisionId, days_in_period: days,
          employed_days: r.employedDays, lop_days: r.lopDays, payable_days: r.calc.payableDays, gross_paise: r.calc.gross,
          deductions_paise: r.calc.deductions, net_paise: r.calc.net, employer_paise: r.calc.employer, warnings: JSON.stringify(r.warnings),
        }).returning('id').executeTakeFirstOrThrow();
        if (r.calc.lines.length) {
          await trx.insertInto('payroll_lines').values(r.calc.lines.map((l, i) => ({
            company_id: auth.companyId, run_id: id, run_employee_id: re.id, seq: i + 1, kind: l.kind, code: l.code, label: l.label,
            amount_paise: l.amount, basis: JSON.stringify(l.basis),
          }))).execute();
        }
      }
      await trx.updateTable('payroll_runs').set({
        status: 'CALCULATED', employee_count: results.length, gross_paise: sum('gross'), deductions_paise: sum('deductions'), net_paise: sum('net'),
        employer_paise: sum('employer'), uses_unverified_rules: usesUnverified, warnings: JSON.stringify(runWarnings), calculated_by: auth.user.id, calculated_at: new Date(),
      }).where('id', '=', id).execute();
    });
    await writeAudit(db, req, { action: 'payroll.calculated', entityType: 'payroll_run', entityId: id, metadata: { period: run.period, employees: results.length } });
    return { ok: true, employees: results.length, skipped: skipped.length };
  });

  // ---------------- Workflow ----------------
  app.post('/api/payroll/runs/:id/approve', async (req) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const r = await getRun(auth, id);
    if (r.status !== 'CALCULATED') throw conflict(r.status === 'DRAFT' ? 'Calculate the run before approving it.' : `This run is ${r.status.toLowerCase()}.`);
    if (r.calculated_by === auth.user.id) throw forbidden('The person who calculated a payroll cannot also approve it.');
    if (r.employee_count === 0) throw badRequest('There is nobody in this run.');
    const company = await db.selectFrom('companies').select('is_demo').where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    if (r.uses_unverified_rules && !company.is_demo) {
      throw conflict('This run uses statutory rules that have not been verified against an official source. Verify them, recalculate, then approve.');
    }
    const negative = await db.selectFrom('payroll_run_employees').select('id').where('run_id', '=', id).where('net_paise', '<', 0).executeTakeFirst();
    if (negative) throw conflict('At least one employee has negative net pay. Fix the adjustments and recalculate.');
    await db.updateTable('payroll_runs').set({ status: 'APPROVED', approved_by: auth.user.id, approved_at: new Date() }).where('id', '=', id).where('status', '=', 'CALCULATED').execute();
    await writeAudit(db, req, { action: 'payroll.approved', entityType: 'payroll_run', entityId: id, metadata: { period: r.period } });
    return { ok: true };
  });

  app.post('/api/payroll/runs/:id/lock', async (req) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const r = await getRun(auth, id);
    if (r.status !== 'APPROVED') throw conflict('Only an approved run can be locked.');
    await db.updateTable('payroll_runs').set({ status: 'LOCKED', locked_by: auth.user.id, locked_at: new Date() }).where('id', '=', id).where('status', '=', 'APPROVED').execute();
    await writeAudit(db, req, { action: 'payroll.locked', entityType: 'payroll_run', entityId: id, metadata: { period: r.period } });
    // In-app notification only; no email is sent.
    await notifyRoles(db, auth.companyId, ['EMPLOYEE', 'TEAM_LEADER', 'DEPARTMENT_MANAGER', 'HR_ADMIN', 'HR_EXECUTIVE', 'PAYROLL_MANAGER', 'RECRUITER'], {
      type: 'payroll.payslips', title: `Payslips for ${r.period} are available`, link: '/payslips',
    });
    return { ok: true };
  });

  /** Sends an approved or calculated run back to draft. Never possible once locked. Requires a reason, which is audited. */
  app.post('/api/payroll/runs/:id/reopen', async (req) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const { reason } = parse(reopenSchema, req.body);
    const r = await getRun(auth, id);
    if (r.status !== 'APPROVED' && r.status !== 'CALCULATED') throw conflict(`A ${r.status.toLowerCase()} run cannot be reopened.`);
    await db.updateTable('payroll_runs').set({ status: 'DRAFT', approved_by: null, approved_at: null }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'payroll.reopened', entityType: 'payroll_run', entityId: id, metadata: { period: r.period, from: r.status, reason } });
    return { ok: true };
  });

  app.post('/api/payroll/runs/:id/cancel', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const r = await getRun(auth, id);
    assertEditable(r.status);
    await db.updateTable('payroll_runs').set({ status: 'CANCELLED' }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'payroll.cancelled', entityType: 'payroll_run', entityId: id, metadata: { period: r.period } });
    return { ok: true };
  });

  // ---------------- Exports ----------------
  function sendCsv(reply: FastifyReply, name: string, rows: string[]) {
    return reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${name}"`)
      .header('Cache-Control', 'no-store').send('﻿' + rows.join('\r\n') + '\r\n');
  }

  app.get('/api/payroll/runs/:id/register.csv', async (req, reply) => {
    const auth = requirePermission(req, 'payroll.read');
    const { id } = parse(idParam, req.params);
    const r = await getRun(auth, id);
    if (r.status === 'DRAFT' || r.status === 'CANCELLED') throw conflict('Calculate the run first.');
    const emps = await db.selectFrom('payroll_run_employees as p').innerJoin('employees as e', 'e.id', 'p.employee_id').leftJoin('departments as d', 'd.id', 'e.department_id')
      .select(['p.id', 'p.payable_days', 'p.lop_days', 'p.gross_paise', 'p.deductions_paise', 'p.net_paise', 'p.employer_paise', 'e.employee_code', 'e.first_name', 'e.last_name', 'd.name as dept'])
      .where('p.run_id', '=', id).orderBy('e.employee_code').execute();
    const lines = await db.selectFrom('payroll_lines').select(['run_employee_id', 'kind', 'code', 'amount_paise']).where('run_id', '=', id).orderBy('seq').execute();
    const cols: string[] = [];
    for (const l of lines) { const k = `${l.kind}:${l.code}`; if (!cols.includes(k)) cols.push(k); }
    const rows = [csvRow([`Payroll register ${r.period}`, `Status: ${r.status}`, r.uses_unverified_rules ? 'Uses unverified statutory rules' : ''])];
    rows.push(csvRow(['Employee ID', 'Name', 'Department', 'Payable days', 'LOP days', ...cols.map((c) => c.replace(':', ' ')), 'Gross', 'Deductions', 'Net pay', 'Employer contributions']));
    for (const e of emps) {
      const mine = lines.filter((l) => l.run_employee_id === e.id);
      rows.push(csvRow([e.employee_code, `${e.first_name} ${e.last_name}`.trim(), e.dept ?? '', Number(e.payable_days), Number(e.lop_days),
        ...cols.map((c) => { const l = mine.find((x) => `${x.kind}:${x.code}` === c); return l ? paiseToDecimal(l.amount_paise) : ''; }),
        paiseToDecimal(e.gross_paise), paiseToDecimal(e.deductions_paise), paiseToDecimal(e.net_paise), paiseToDecimal(e.employer_paise)]));
    }
    rows.push(csvRow(['Total', '', '', '', '', ...cols.map(() => ''), paiseToDecimal(r.gross_paise), paiseToDecimal(r.deductions_paise), paiseToDecimal(r.net_paise), paiseToDecimal(r.employer_paise)]));
    await writeAudit(db, req, { action: 'payroll.register_exported', entityType: 'payroll_run', entityId: id });
    return sendCsv(reply, `payroll-register-${r.period}.csv`, rows);
  });

  /** Bank transfer file. Contains full account numbers: payroll approvers only, approved or locked runs only. */
  app.get('/api/payroll/runs/:id/bank.csv', async (req, reply) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const r = await getRun(auth, id);
    if (r.status !== 'APPROVED' && r.status !== 'LOCKED') throw conflict('The bank file is available once the run is approved.');
    const emps = await db.selectFrom('payroll_run_employees as p').innerJoin('employees as e', 'e.id', 'p.employee_id')
      .leftJoin('employee_payment_details as b', 'b.employee_id', 'p.employee_id')
      .select(['p.net_paise', 'e.employee_code', 'e.first_name', 'e.last_name', 'b.account_holder', 'b.account_number_enc', 'b.ifsc', 'b.bank_name'])
      .where('p.run_id', '=', id).where('p.net_paise', '>', 0).orderBy('e.employee_code').execute();
    const rows = [csvRow(['Employee ID', 'Name', 'Account holder', 'Account number', 'IFSC', 'Bank', 'Amount', 'Narration', 'Status'])];
    let missing = 0;
    for (const e of emps) {
      const acct = e.account_number_enc ? app.encryptor.decrypt(e.account_number_enc) : '';
      if (!acct) missing++;
      rows.push(csvRow([e.employee_code, `${e.first_name} ${e.last_name}`.trim(), e.account_holder ?? '', acct, e.ifsc ?? '', e.bank_name ?? '',
        paiseToDecimal(e.net_paise), `Salary ${r.period}`, acct ? 'READY' : 'MISSING BANK DETAILS']));
    }
    await writeAudit(db, req, { action: 'payroll.bank_file_exported', entityType: 'payroll_run', entityId: id, metadata: { rows: emps.length, missing } });
    return sendCsv(reply, `bank-transfer-${r.period}.csv`, rows);
  });

  // ---------------- Payslips ----------------
  app.get('/api/payslips', async (req): Promise<PayslipListItem[]> => {
    const auth = requirePermission(req, 'payslip.self');
    if (!auth.employeeId) return [];
    const rows = await db.selectFrom('payroll_run_employees as p').innerJoin('payroll_runs as r', 'r.id', 'p.run_id')
      .select(['p.id', 'r.period', 'p.net_paise', 'p.gross_paise', 'r.locked_at'])
      .where('p.employee_id', '=', auth.employeeId).where('p.company_id', '=', auth.companyId).where('r.status', '=', 'LOCKED')
      .orderBy('r.period', 'desc').execute();
    return rows.map((r) => ({ id: r.id, period: r.period, net: r.net_paise, gross: r.gross_paise, lockedAt: iso(r.locked_at) }));
  });

  app.get('/api/payslips/:id', async (req): Promise<Payslip> => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const p = await db.selectFrom('payroll_run_employees as p').innerJoin('payroll_runs as r', 'r.id', 'p.run_id').innerJoin('employees as e', 'e.id', 'p.employee_id')
      .innerJoin('companies as c', 'c.id', 'p.company_id').leftJoin('departments as d', 'd.id', 'e.department_id').leftJoin('designations as g', 'g.id', 'e.designation_id')
      .leftJoin('employee_payment_details as b', 'b.employee_id', 'p.employee_id')
      .selectAll('p').select(['r.period', 'r.status', 'r.uses_unverified_rules', 'e.first_name', 'e.last_name', 'e.employee_code', 'e.date_of_joining',
        'c.name as company_name', 'c.legal_name', 'c.is_demo', 'd.name as dept', 'g.title as designation', 'b.account_last4'])
      .where('p.id', '=', id).where('p.company_id', '=', auth.companyId).executeTakeFirst();
    if (!p) throw notFound('Payslip not found');
    const own = p.employee_id === auth.employeeId && auth.permissions.has('payslip.self') && p.status === 'LOCKED';
    if (!own && !auth.permissions.has('payroll.read')) throw notFound('Payslip not found');
    if (!own) await writeAudit(db, req, { action: 'payslip.viewed', entityType: 'employee', entityId: p.employee_id });
    const lines = await db.selectFrom('payroll_lines').selectAll().where('run_employee_id', '=', id).orderBy('seq').execute();
    return {
      id: p.id, period: p.period, status: p.status, company: { name: p.company_name, legalName: p.legal_name, isDemo: p.is_demo },
      employee: { fullName: `${p.first_name} ${p.last_name}`.trim(), employeeCode: p.employee_code, designation: p.designation, department: p.dept, dateOfJoining: p.date_of_joining },
      daysInPeriod: p.days_in_period, payableDays: Number(p.payable_days), lopDays: Number(p.lop_days), gross: p.gross_paise, deductions: p.deductions_paise,
      net: p.net_paise, employer: p.employer_paise, usesUnverifiedRules: p.uses_unverified_rules, bankAccountMasked: p.account_last4 ? `•••• ${p.account_last4}` : null,
      lines: lines.map((l) => ({ seq: l.seq, kind: l.kind, code: l.code, label: l.label, amount: l.amount_paise, basis: own ? {} : l.basis })),
    };
  });
}
