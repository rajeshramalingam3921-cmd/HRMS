import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  financialYearSchema, taxDeclarationReviewSchema, taxDeclarationSchema, taxRuleSetSchema, tdsApplySchema, ruleVerifySchema,
  type TaxDeclaration, type TaxRuleParams, type TaxRuleSet, type TdsSuggestion,
} from '@peopleos/shared';
import { requirePermission } from '../auth/plugin.js';
import { employeeScopeFilter, findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { buildWorksheet, TDS_CODE } from '../lib/incomeTax.js';
import { notifyEmployee } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const periodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');

export async function taxRoutes(app: FastifyInstance) {
  const { db } = app;

  // ---------------- Rule sets ----------------
  app.get('/api/tax/rule-sets', async (req): Promise<TaxRuleSet[]> => {
    const auth = requirePermission(req);
    if (!auth.permissions.has('payroll.read') && !auth.permissions.has('compensation.read')) throw forbidden();
    const rows = await db.selectFrom('income_tax_rule_sets as s').leftJoin('users as v', 'v.id', 's.verified_by').leftJoin('users as c', 'c.id', 's.created_by')
      .selectAll('s').select(['v.full_name as verifier', 'c.full_name as creator'])
      .where('s.company_id', '=', auth.companyId).orderBy('s.financial_year', 'desc').orderBy('s.regime').execute();
    return rows.map((r) => ({
      id: r.id, financialYear: r.financial_year, regime: r.regime, isDefault: r.is_default, params: r.params as unknown as TaxRuleParams,
      sourceReference: r.source_reference, verificationStatus: r.verification_status, verifiedBy: r.verifier, verifiedAt: iso(r.verified_at),
      notes: r.notes, createdBy: r.creator, createdById: r.created_by,
    }));
  });

  app.post('/api/tax/rule-sets', async (req, reply) => {
    const auth = requirePermission(req, 'compensation.manage');
    const b = parse(taxRuleSetSchema, req.body);
    const row = await db.transaction().execute(async (trx) => {
      if (b.isDefault) await trx.updateTable('income_tax_rule_sets').set({ is_default: false }).where('company_id', '=', auth.companyId).where('financial_year', '=', b.financialYear).execute();
      return trx.insertInto('income_tax_rule_sets').values({
        company_id: auth.companyId, financial_year: b.financialYear, regime: b.regime, is_default: b.isDefault, params: JSON.stringify(b.params),
        source_reference: b.sourceReference ?? null, notes: b.notes ?? null, created_by: auth.user.id,
      }).returning('id').executeTakeFirstOrThrow();
    });
    await writeAudit(db, req, { action: 'tax_rule_set.created', entityType: 'income_tax_rule_set', entityId: row.id, metadata: { financialYear: b.financialYear, regime: b.regime } });
    return reply.code(201).send({ id: row.id });
  });

  /** Only an unverified rule set can be edited. A verified one is fixed; add a corrected one for the next year instead. */
  app.put('/api/tax/rule-sets/:id', async (req) => {
    const auth = requirePermission(req, 'compensation.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(taxRuleSetSchema, req.body);
    const cur = await db.selectFrom('income_tax_rule_sets').select(['verification_status']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!cur) throw notFound();
    if (cur.verification_status === 'VERIFIED') throw conflict('A verified rule set cannot be changed.');
    await db.transaction().execute(async (trx) => {
      if (b.isDefault) await trx.updateTable('income_tax_rule_sets').set({ is_default: false }).where('company_id', '=', auth.companyId).where('financial_year', '=', b.financialYear).where('id', '<>', id).execute();
      await trx.updateTable('income_tax_rule_sets').set({
        financial_year: b.financialYear, regime: b.regime, is_default: b.isDefault, params: JSON.stringify(b.params),
        source_reference: b.sourceReference ?? null, notes: b.notes ?? null, created_by: auth.user.id,
      }).where('id', '=', id).execute();
    });
    await writeAudit(db, req, { action: 'tax_rule_set.updated', entityType: 'income_tax_rule_set', entityId: id, metadata: { financialYear: b.financialYear, regime: b.regime } });
    return { ok: true };
  });

  app.post('/api/tax/rule-sets/:id/default', async (req) => {
    const auth = requirePermission(req, 'compensation.manage');
    const { id } = parse(idParam, req.params);
    const cur = await db.selectFrom('income_tax_rule_sets').select(['financial_year']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!cur) throw notFound();
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('income_tax_rule_sets').set({ is_default: false }).where('company_id', '=', auth.companyId).where('financial_year', '=', cur.financial_year).execute();
      await trx.updateTable('income_tax_rule_sets').set({ is_default: true }).where('id', '=', id).execute();
    });
    await writeAudit(db, req, { action: 'tax_rule_set.made_default', entityType: 'income_tax_rule_set', entityId: id });
    return { ok: true };
  });

  /** A human attestation against an official source, by someone other than the person who last edited it. */
  app.post('/api/tax/rule-sets/:id/verify', async (req) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const { sourceReference } = parse(ruleVerifySchema, req.body);
    const cur = await db.selectFrom('income_tax_rule_sets').select(['created_by', 'verification_status']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!cur) throw notFound();
    if (cur.verification_status === 'VERIFIED') throw conflict('This rule set is already verified.');
    if (cur.created_by === auth.user.id) throw forbidden('A rule set must be verified by someone other than the person who entered it.');
    await db.updateTable('income_tax_rule_sets').set({ verification_status: 'VERIFIED', verified_by: auth.user.id, verified_at: new Date(), source_reference: sourceReference })
      .where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'tax_rule_set.verified', entityType: 'income_tax_rule_set', entityId: id });
    return { ok: true };
  });

  // ---------------- Declarations ----------------
  type DeclRow = {
    id: string; employee_id: string; financial_year: string; regime: 'OLD' | 'NEW'; deductions: { section: string; description: string | null; amount: number }[];
    other_income_paise: number; previous_employer_income_paise: number; previous_employer_tds_paise: number; status: 'SUBMITTED' | 'VERIFIED' | 'REJECTED';
    submitted_at: Date; reviewed_at: Date | null; review_note: string | null; reviewer: string | null; first_name: string; last_name: string; employee_code: string;
  };
  const toDecl = (r: DeclRow): TaxDeclaration => ({
    id: r.id, employee: { id: r.employee_id, fullName: `${r.first_name} ${r.last_name}`, employeeCode: r.employee_code }, financialYear: r.financial_year,
    regime: r.regime, deductions: r.deductions, otherIncome: r.other_income_paise, previousEmployerIncome: r.previous_employer_income_paise,
    previousEmployerTds: r.previous_employer_tds_paise, status: r.status, submittedAt: iso(r.submitted_at)!, reviewedBy: r.reviewer,
    reviewedAt: iso(r.reviewed_at), reviewNote: r.review_note,
  });
  const declQuery = (companyId: string) => db.selectFrom('tax_declarations as d').innerJoin('employees as e', 'e.id', 'd.employee_id')
    .leftJoin('users as u', 'u.id', 'd.reviewed_by')
    .select(['d.id', 'd.employee_id', 'd.financial_year', 'd.regime', 'd.deductions', 'd.other_income_paise', 'd.previous_employer_income_paise',
      'd.previous_employer_tds_paise', 'd.status', 'd.submitted_at', 'd.reviewed_at', 'd.review_note', 'u.full_name as reviewer',
      'e.first_name', 'e.last_name', 'e.employee_code'])
    .where('d.company_id', '=', companyId);

  app.get('/api/tax/declarations/mine', async (req): Promise<TaxDeclaration | null> => {
    const auth = requirePermission(req, 'payslip.self');
    const { fy } = parse(z.object({ fy: financialYearSchema }), req.query);
    if (!auth.employeeId) return null;
    const r = await declQuery(auth.companyId).where('d.employee_id', '=', auth.employeeId).where('d.financial_year', '=', fy).executeTakeFirst();
    return r ? toDecl(r as DeclRow) : null;
  });

  /** Submitting (or re-submitting) puts the declaration back to "submitted" for payroll to verify. */
  app.put('/api/tax/declarations/mine', async (req) => {
    const auth = requirePermission(req, 'payslip.self');
    if (!auth.employeeId) throw badRequest('Your account is not linked to an employee record.');
    const b = parse(taxDeclarationSchema, req.body);
    const values = {
      regime: b.regime, deductions: JSON.stringify(b.deductions.map((d) => ({ section: d.section, description: d.description ?? null, amount: d.amount }))),
      other_income_paise: b.otherIncome, previous_employer_income_paise: b.previousEmployerIncome, previous_employer_tds_paise: b.previousEmployerTds,
      status: 'SUBMITTED' as const, submitted_by: auth.user.id, submitted_at: new Date(), reviewed_by: null, reviewed_at: null, review_note: null,
    };
    const row = await db.insertInto('tax_declarations').values({ company_id: auth.companyId, employee_id: auth.employeeId, financial_year: b.financialYear, ...values })
      .onConflict((oc) => oc.constraint('tax_declarations_employee_fy_key').doUpdateSet(values)).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'tax_declaration.submitted', entityType: 'tax_declaration', entityId: row.id, metadata: { financialYear: b.financialYear, regime: b.regime, sections: b.deductions.length } });
    return { id: row.id };
  });

  app.get('/api/tax/declarations', async (req): Promise<TaxDeclaration[]> => {
    const auth = requirePermission(req, 'payroll.run');
    const q = parse(z.object({ fy: financialYearSchema, status: z.enum(['SUBMITTED', 'VERIFIED', 'REJECTED']).optional() }), req.query);
    let query = declQuery(auth.companyId).where('d.financial_year', '=', q.fy).where(employeeScopeFilter(auth));
    if (q.status) query = query.where('d.status', '=', q.status);
    const rows = await query.orderBy('d.status').orderBy('e.employee_code').limit(1000).execute();
    return rows.map((r) => toDecl(r as DeclRow));
  });

  app.post('/api/tax/declarations/:id/review', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const b = parse(taxDeclarationReviewSchema, req.body);
    const d = await db.selectFrom('tax_declarations').select(['employee_id', 'status', 'financial_year']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!d || !(await findEmployeeInScope(db, auth, d.employee_id))) throw notFound();
    if (d.employee_id === auth.employeeId) throw forbidden('You cannot review your own tax declaration.');
    if (d.status !== 'SUBMITTED') throw conflict('Only a submitted declaration can be reviewed.');
    const status = b.decision === 'VERIFY' ? 'VERIFIED' as const : 'REJECTED' as const;
    await db.updateTable('tax_declarations').set({ status, reviewed_by: auth.user.id, reviewed_at: new Date(), review_note: b.note ?? null })
      .where('id', '=', id).where('status', '=', 'SUBMITTED').execute();
    await writeAudit(db, req, { action: `tax_declaration.${status.toLowerCase()}`, entityType: 'tax_declaration', entityId: id });
    await notifyEmployee(db, auth.companyId, d.employee_id, {
      type: 'tax.declaration', title: `Your ${d.financial_year} tax declaration was ${status === 'VERIFIED' ? 'verified' : 'returned'}`, link: '/payslips?tab=tax',
    });
    return { ok: true };
  });

  // ---------------- Worksheet ----------------
  /** Without employeeId: the caller's own worksheet. An employee may see their own worksheet; payroll staff see those in their data scope. */
  app.get('/api/tax/worksheet', async (req) => {
    const auth = requirePermission(req);
    const q = parse(z.object({ employeeId: z.uuid().optional(), period: periodSchema }), req.query);
    const employeeId = q.employeeId ?? auth.employeeId;
    if (!employeeId) throw badRequest('Your account is not linked to an employee record.');
    const own = employeeId === auth.employeeId && auth.permissions.has('payslip.self');
    if (!own) {
      if (!auth.permissions.has('payroll.read')) throw forbidden();
      if (!(await findEmployeeInScope(db, auth, employeeId))) throw notFound('Employee not found');
    }
    return buildWorksheet(db, auth.companyId, employeeId, q.period);
  });

  async function runFor(companyId: string, id: string) {
    const r = await db.selectFrom('payroll_runs').select(['id', 'period', 'status']).where('id', '=', id).where('company_id', '=', companyId).executeTakeFirst();
    if (!r) throw notFound('Payroll run not found');
    return r;
  }

  /** Suggestions for every employee in a calculated run. Nothing changes until someone applies them. */
  app.get('/api/payroll/runs/:id/tds', async (req): Promise<TdsSuggestion[]> => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const run = await runFor(auth.companyId, id);
    const emps = await db.selectFrom('payroll_run_employees as re').innerJoin('employees as e', 'e.id', 're.employee_id')
      .select(['e.id', 'e.employee_code']).where('re.run_id', '=', id).where(employeeScopeFilter(auth)).orderBy('e.employee_code').execute();
    const adj = await db.selectFrom('payroll_adjustments').select(['employee_id', 'amount_paise']).where('run_id', '=', id).where('code', '=', TDS_CODE).where('kind', '=', 'DEDUCTION').execute();
    const out: TdsSuggestion[] = [];
    for (const e of emps) {
      const ws = await buildWorksheet(db, auth.companyId, e.id, run.period);
      const blocked = !!ws.blockedReason;
      out.push({
        employee: ws.employee, regime: ws.ruleSet ? ws.regime : null, declarationStatus: ws.declarationStatus,
        annualTax: blocked ? null : ws.annualTax, tdsToDate: blocked ? null : ws.tdsToDate, suggestedMonthlyTds: blocked ? null : ws.suggestedMonthlyTds,
        currentTdsAdjustment: adj.filter((a) => a.employee_id === e.id).reduce((s, a) => s + a.amount_paise, 0),
        ruleVerified: ws.ruleSet?.verified ?? null, blockedReason: ws.blockedReason, warningCount: ws.warnings.length,
      });
    }
    return out;
  });

  /**
   * Replaces each chosen employee's TDS adjustment in a draft or calculated run with the suggestion.
   * The run returns to draft and must be recalculated and approved by another person as usual.
   */
  app.post('/api/payroll/runs/:id/tds/apply', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const { employeeIds } = parse(tdsApplySchema, req.body);
    const run = await runFor(auth.companyId, id);
    if (run.status !== 'DRAFT' && run.status !== 'CALCULATED') throw conflict(`This payroll run is ${run.status.toLowerCase()} and cannot be changed.`);
    if (auth.employeeId && employeeIds.includes(auth.employeeId)) throw forbidden('You cannot set your own TDS.');
    const company = await db.selectFrom('companies').select('is_demo').where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    const inRun = new Set((await db.selectFrom('payroll_run_employees as re').innerJoin('employees as e', 'e.id', 're.employee_id')
      .select('e.id').where('re.run_id', '=', id).where('e.id', 'in', [...new Set(employeeIds)]).where(employeeScopeFilter(auth)).execute()).map((r) => r.id));
    const plans: { employeeId: string; amount: number; fy: string; regime: string; ruleSetId: string }[] = [];
    const skipped: { employeeId: string; reason: string }[] = [];
    for (const empId of new Set(employeeIds)) {
      if (!inRun.has(empId)) { skipped.push({ employeeId: empId, reason: 'Not in this run' }); continue; }
      const ws = await buildWorksheet(db, auth.companyId, empId, run.period);
      if (ws.blockedReason || !ws.ruleSet) { skipped.push({ employeeId: empId, reason: ws.blockedReason ?? 'No rule set' }); continue; }
      if (!ws.ruleSet.verified && !company.is_demo) { skipped.push({ employeeId: empId, reason: 'The income-tax rule set is not verified' }); continue; }
      plans.push({ employeeId: empId, amount: ws.suggestedMonthlyTds, fy: ws.financialYear, regime: ws.regime, ruleSetId: ws.ruleSet.id });
    }
    if (plans.length) {
      await db.transaction().execute(async (trx) => {
        const locked = await trx.selectFrom('payroll_runs').select('status').where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
        if (locked.status !== 'DRAFT' && locked.status !== 'CALCULATED') throw conflict('The run changed while applying TDS.');
        await trx.deleteFrom('payroll_adjustments').where('run_id', '=', id).where('code', '=', TDS_CODE).where('kind', '=', 'DEDUCTION')
          .where('employee_id', 'in', plans.map((p) => p.employeeId)).execute();
        const rows = plans.filter((p) => p.amount > 0).map((p) => ({
          company_id: auth.companyId, run_id: id, employee_id: p.employeeId, kind: 'DEDUCTION' as const, code: TDS_CODE, label: 'Income tax (TDS)',
          amount_paise: p.amount, is_taxable: false, note: `From the TDS worksheet: FY ${p.fy}, ${p.regime === 'OLD' ? 'old' : 'new'} regime, rule set ${p.ruleSetId.slice(0, 8)}`,
          created_by: auth.user.id,
        }));
        if (rows.length) await trx.insertInto('payroll_adjustments').values(rows).execute();
        await trx.updateTable('payroll_runs').set({ status: 'DRAFT' }).where('id', '=', id).execute();
      });
    }
    const noTaxDue = plans.filter((p) => p.amount === 0).length;
    await writeAudit(db, req, { action: 'payroll.tds_applied', entityType: 'payroll_run', entityId: id, metadata: { period: run.period, applied: plans.length, noTaxDue, skipped: skipped.length } });
    /** applied counts employees whose TDS was set; noTaxDue of them now have no TDS line because nothing is due. */
    return { applied: plans.length, noTaxDue, skipped };
  });

}
