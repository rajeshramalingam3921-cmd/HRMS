import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  compensationRevisionSchema, paymentDetailsSchema, ruleCloseSchema, ruleVerifySchema, salaryComponentCreateSchema,
  salaryComponentUpdateSchema, statutoryRuleSchema,
  type CompensationRevision, type EmployeeCompensation, type PaymentDetails, type SalaryComponent, type StatutoryRule,
} from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });

function toComponent(r: { id: string; code: string; name: string; kind: 'EARNING' | 'DEDUCTION'; is_pf_wage: boolean; is_taxable: boolean; prorate: boolean; sort_order: number; is_active: boolean }): SalaryComponent {
  return { id: r.id, code: r.code, name: r.name, kind: r.kind, isPfWage: r.is_pf_wage, isTaxable: r.is_taxable, prorate: r.prorate, sortOrder: r.sort_order, isActive: r.is_active };
}

export async function compensationRoutes(app: FastifyInstance) {
  const { db } = app;

  // ---------------- Salary components ----------------
  app.get('/api/salary-components', async (req): Promise<SalaryComponent[]> => {
    const auth = requirePermission(req);
    if (!auth.permissions.has('compensation.read') && !auth.permissions.has('payroll.read')) throw forbidden();
    const rows = await db.selectFrom('salary_components').selectAll().where('company_id', '=', auth.companyId).orderBy('kind').orderBy('sort_order').orderBy('name').execute();
    return rows.map(toComponent);
  });

  app.post('/api/salary-components', async (req, reply) => {
    const auth = requirePermission(req, 'compensation.manage');
    const b = parse(salaryComponentCreateSchema, req.body);
    if (b.kind === 'DEDUCTION' && b.isPfWage) throw badRequest('Only earnings can count towards PF wages.', { isPfWage: 'Earnings only' });
    const row = await db.insertInto('salary_components').values({
      company_id: auth.companyId, code: b.code, name: b.name, kind: b.kind, is_pf_wage: b.isPfWage, is_taxable: b.isTaxable,
      prorate: b.prorate, sort_order: b.sortOrder, is_active: b.isActive,
    }).returningAll().executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'salary_component.created', entityType: 'salary_component', entityId: row.id, metadata: { code: b.code } });
    return reply.code(201).send(toComponent(row));
  });

  app.patch('/api/salary-components/:id', async (req) => {
    const auth = requirePermission(req, 'compensation.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(salaryComponentUpdateSchema, req.body);
    const cur = await db.selectFrom('salary_components').select('kind').where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!cur) throw notFound();
    if (cur.kind === 'DEDUCTION' && b.isPfWage) throw badRequest('Only earnings can count towards PF wages.', { isPfWage: 'Earnings only' });
    const row = await db.updateTable('salary_components').set({
      name: b.name, is_pf_wage: b.isPfWage, is_taxable: b.isTaxable, prorate: b.prorate, sort_order: b.sortOrder, is_active: b.isActive,
    }).where('id', '=', id).where('company_id', '=', auth.companyId).returningAll().executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'salary_component.updated', entityType: 'salary_component', entityId: id, metadata: { fields: Object.keys(b) } });
    return toComponent(row);
  });

  // ---------------- Employee compensation (field-level: compensation.read, or the employee themself) ----------------
  async function loadRevisions(companyId: string, employeeId: string): Promise<CompensationRevision[]> {
    const revs = await db.selectFrom('compensation_revisions as r').leftJoin('users as u', 'u.id', 'r.created_by')
      .select(['r.id', 'r.effective_from', 'r.annual_ctc_paise', 'r.reason', 'r.created_at', 'u.full_name'])
      .where('r.company_id', '=', companyId).where('r.employee_id', '=', employeeId).orderBy('r.effective_from', 'desc').execute();
    if (!revs.length) return [];
    const lines = await db.selectFrom('compensation_lines as l').innerJoin('salary_components as c', 'c.id', 'l.component_id')
      .select(['l.revision_id', 'l.component_id', 'l.monthly_paise', 'c.code', 'c.name', 'c.kind', 'c.sort_order'])
      .where('l.revision_id', 'in', revs.map((r) => r.id)).orderBy('c.kind').orderBy('c.sort_order').execute();
    return revs.map((r) => ({
      id: r.id, effectiveFrom: r.effective_from, annualCtc: r.annual_ctc_paise, reason: r.reason, createdBy: r.full_name,
      createdAt: new Date(r.created_at).toISOString(),
      lines: lines.filter((l) => l.revision_id === r.id).map((l) => ({ componentId: l.component_id, code: l.code, name: l.name, kind: l.kind, monthly: l.monthly_paise })),
    }));
  }

  async function companyToday(companyId: string) {
    const c = await db.selectFrom('companies').select('timezone').where('id', '=', companyId).executeTakeFirstOrThrow();
    return new Intl.DateTimeFormat('en-CA', { timeZone: c.timezone }).format(new Date());
  }

  app.get('/api/employees/:id/compensation', async (req): Promise<EmployeeCompensation> => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const self = auth.employeeId === id;
    if (!self && !auth.permissions.has('compensation.read')) throw forbidden();
    if (!self && !(await findEmployeeInScope(db, auth, id))) throw notFound('Employee not found');
    const revisions = await loadRevisions(auth.companyId, id);
    const today = await companyToday(auth.companyId);
    const pd = await db.selectFrom('employee_payment_details').selectAll().where('employee_id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    const paymentDetails: PaymentDetails | null = pd ? {
      accountHolder: pd.account_holder, accountMasked: `•••• ${pd.account_last4}`, ifsc: pd.ifsc, bankName: pd.bank_name, updatedAt: new Date(pd.updated_at).toISOString(),
    } : null;
    if (!self) await writeAudit(db, req, { action: 'compensation.viewed', entityType: 'employee', entityId: id });
    return { revisions, current: revisions.find((r) => r.effectiveFrom <= today) ?? null, paymentDetails, canManage: auth.permissions.has('compensation.manage') && !self };
  });

  app.post('/api/employees/:id/compensation', async (req, reply) => {
    const auth = requirePermission(req, 'compensation.manage');
    const { id } = parse(idParam, req.params);
    // Nobody sets their own pay.
    if (auth.employeeId === id) throw forbidden('You cannot change your own compensation.');
    const emp = await findEmployeeInScope(db, auth, id);
    if (!emp) throw notFound('Employee not found');
    const b = parse(compensationRevisionSchema, req.body);
    if (b.effectiveFrom < emp.date_of_joining) throw badRequest('Effective date is before the joining date.', { effectiveFrom: 'Before joining' });
    const comps = await db.selectFrom('salary_components').select(['id', 'is_active']).where('company_id', '=', auth.companyId)
      .where('id', 'in', b.lines.map((l) => l.componentId)).execute();
    if (comps.length !== b.lines.length || comps.some((c) => !c.is_active)) throw badRequest('One or more components are unknown or inactive.', { lines: 'Check components' });
    // Revisions that a locked payroll has already used cannot be back-dated over.
    const locked = await db.selectFrom('payroll_runs').select('period').where('company_id', '=', auth.companyId).where('status', 'in', ['APPROVED', 'LOCKED'])
      .where('period', '>=', b.effectiveFrom.slice(0, 7)).executeTakeFirst();
    if (locked) throw conflict(`Payroll for ${locked.period} is already approved. Choose an effective date after that period; differences are handled as arrears adjustments.`);
    const revId = await db.transaction().execute(async (trx) => {
      const rev = await trx.insertInto('compensation_revisions').values({
        company_id: auth.companyId, employee_id: id, effective_from: b.effectiveFrom, annual_ctc_paise: b.annualCtc, reason: b.reason, created_by: auth.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('compensation_lines').values(b.lines.map((l) => ({ company_id: auth.companyId, revision_id: rev.id, component_id: l.componentId, monthly_paise: l.monthly }))).execute();
      return rev.id;
    });
    // Amounts are not written to the audit log; only the fact and the effective date.
    await writeAudit(db, req, { action: 'compensation.revised', entityType: 'employee', entityId: id, metadata: { effectiveFrom: b.effectiveFrom, revisionId: revId } });
    return reply.code(201).send({ id: revId });
  });

  app.put('/api/employees/:id/payment-details', async (req) => {
    const auth = requirePermission(req, 'compensation.manage');
    const { id } = parse(idParam, req.params);
    if (auth.employeeId === id) throw forbidden('You cannot change your own bank details here.');
    if (!(await findEmployeeInScope(db, auth, id))) throw notFound('Employee not found');
    const b = parse(paymentDetailsSchema, req.body);
    const values = {
      account_holder: b.accountHolder, account_number_enc: app.encryptor.encrypt(b.accountNumber), account_last4: b.accountNumber.slice(-4),
      ifsc: b.ifsc, bank_name: b.bankName ?? null, updated_by: auth.user.id, updated_at: new Date(),
    };
    await db.insertInto('employee_payment_details').values({ employee_id: id, company_id: auth.companyId, ...values })
      .onConflict((oc) => oc.column('employee_id').doUpdateSet(values)).execute();
    await writeAudit(db, req, { action: 'payment_details.updated', entityType: 'employee', entityId: id, metadata: { fields: ['accountHolder', 'accountNumber', 'ifsc', 'bankName'] } });
    return { ok: true };
  });

  // ---------------- Statutory rules ----------------
  async function listRules(companyId: string): Promise<StatutoryRule[]> {
    const rows = await db.selectFrom('statutory_rules as s').leftJoin('users as v', 'v.id', 's.verified_by').leftJoin('users as c', 'c.id', 's.created_by')
      .selectAll('s').select(['v.full_name as verifier', 'c.full_name as creator'])
      .where('s.company_id', '=', companyId).orderBy('s.kind').orderBy('s.jurisdiction').orderBy('s.effective_from', 'desc').execute();
    return rows.map((r) => ({
      id: r.id, kind: r.kind, jurisdiction: r.jurisdiction, effectiveFrom: r.effective_from, effectiveTo: r.effective_to, params: r.params,
      sourceReference: r.source_reference, verificationStatus: r.verification_status, verifiedBy: r.verifier, verifiedAt: r.verified_at ? new Date(r.verified_at).toISOString() : null,
      notes: r.notes, createdBy: r.creator,
    }));
  }

  app.get('/api/statutory-rules', async (req) => {
    const auth = requirePermission(req);
    if (!auth.permissions.has('payroll.read') && !auth.permissions.has('compensation.read')) throw forbidden();
    return listRules(auth.companyId);
  });

  app.post('/api/statutory-rules', async (req, reply) => {
    const auth = requirePermission(req, 'compensation.manage');
    const b = parse(statutoryRuleSchema, req.body);
    if (b.kind === 'PT') {
      const nulls = b.params.slabs.filter((s) => s.upTo === null).length;
      if (nulls !== 1) throw badRequest('Professional Tax needs exactly one open-ended top slab.', { params: 'Exactly one slab without an upper limit' });
    }
    const row = await db.insertInto('statutory_rules').values({
      company_id: auth.companyId, kind: b.kind, jurisdiction: b.jurisdiction, effective_from: b.effectiveFrom, effective_to: b.effectiveTo ?? null,
      params: JSON.stringify(b.params), source_reference: b.sourceReference ?? null, notes: b.notes ?? null, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'statutory_rule.created', entityType: 'statutory_rule', entityId: row.id, metadata: { kind: b.kind, jurisdiction: b.jurisdiction, effectiveFrom: b.effectiveFrom } });
    return reply.code(201).send({ id: row.id });
  });

  /** Verification is a human attestation against an official source, by someone other than the author. */
  app.post('/api/statutory-rules/:id/verify', async (req) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const { sourceReference } = parse(ruleVerifySchema, req.body);
    const rule = await db.selectFrom('statutory_rules').select(['created_by', 'verification_status']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!rule) throw notFound();
    if (rule.verification_status === 'VERIFIED') throw conflict('This rule is already verified.');
    if (rule.created_by === auth.user.id) throw forbidden('A rule must be verified by someone other than the person who entered it.');
    await db.updateTable('statutory_rules').set({ verification_status: 'VERIFIED', verified_by: auth.user.id, verified_at: new Date(), source_reference: sourceReference })
      .where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'statutory_rule.verified', entityType: 'statutory_rule', entityId: id });
    return { ok: true };
  });

  /** Rules are never edited in place once used; they are closed with an end date and a new rule is added. */
  app.post('/api/statutory-rules/:id/close', async (req) => {
    const auth = requirePermission(req, 'compensation.manage');
    const { id } = parse(idParam, req.params);
    const { effectiveTo } = parse(ruleCloseSchema, req.body);
    const rule = await db.selectFrom('statutory_rules').select(['effective_from', 'effective_to']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!rule) throw notFound();
    if (effectiveTo < rule.effective_from) throw badRequest('End date is before the start date.', { effectiveTo: 'Before start' });
    await db.updateTable('statutory_rules').set({ effective_to: effectiveTo }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'statutory_rule.closed', entityType: 'statutory_rule', entityId: id, metadata: { effectiveTo } });
    return { ok: true };
  });
}
