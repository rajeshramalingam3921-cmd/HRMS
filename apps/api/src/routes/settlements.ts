import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  settlementCancelSchema, settlementCreateSchema, settlementInputsSchema, settlementLineSchema, settlementPaidSchema, settlementReturnSchema,
  type SettlementCandidate, type SettlementDetail, type SettlementSummary,
} from '@peopleos/shared';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/types.js';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { employeeScopeFilter, findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notifyEmployee, notifyRoles } from '../lib/notify.js';
import { computeSettlement, type SettlementInputs } from '../lib/settlement.js';
import { parse } from '../lib/validate.js';

type Scoped = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

export async function settlementRoutes(app: FastifyInstance) {
  const { db } = app;

  async function names(ids: (string | null)[]) {
    const real = [...new Set(ids.filter((x): x is string => !!x))];
    if (!real.length) return new Map<string, string>();
    return new Map((await db.selectFrom('users').select(['id', 'full_name']).where('id', 'in', real).execute()).map((u) => [u.id, u.full_name]));
  }

  const base = (auth: Scoped) => db.selectFrom('final_settlements as s').innerJoin('employees as e', 'e.id', 's.employee_id')
    .selectAll('s').select(['e.first_name', 'e.last_name', 'e.employee_code'])
    .where('s.company_id', '=', auth.companyId).where(employeeScopeFilter(auth));

  type Row = Awaited<ReturnType<ReturnType<typeof base>['executeTakeFirstOrThrow']>>;
  const summary = (r: Row): SettlementSummary => ({
    id: r.id, employee: { id: r.employee_id, fullName: `${r.first_name} ${r.last_name}`, employeeCode: r.employee_code }, lastWorkingDay: r.last_working_day,
    status: r.status, earnings: r.earnings_paise, deductions: r.deductions_paise, net: r.net_paise, createdAt: iso(r.created_at)!,
  });

  async function detail(auth: Scoped, r: Row): Promise<SettlementDetail> {
    const lines = await db.selectFrom('final_settlement_lines').selectAll().where('settlement_id', '=', r.id).orderBy('seq').execute();
    const n = await names([r.created_by, r.submitted_by, r.approved_by, r.paid_by]);
    const nm = (id: string | null) => (id ? n.get(id) ?? null : null);
    return {
      ...summary(r), inputs: r.inputs as unknown as SettlementDetail['inputs'], warnings: r.warnings, notes: r.notes,
      lines: lines.map((l) => ({ id: l.id, kind: l.kind, code: l.code, label: l.label, amount: l.amount_paise, source: l.source, basis: l.basis })),
      preparedBy: nm(r.created_by), submittedBy: nm(r.submitted_by), submittedAt: iso(r.submitted_at), approvedBy: nm(r.approved_by), approvedAt: iso(r.approved_at),
      returnNote: r.return_note, paidBy: nm(r.paid_by), paidAt: iso(r.paid_at), paymentReference: r.payment_reference, cancelReason: r.cancel_reason,
      canEdit: r.status === 'DRAFT' && auth.permissions.has('payroll.run') && r.employee_id !== auth.employeeId,
      canApprove: r.status === 'SUBMITTED' && auth.permissions.has('payroll.approve') && r.submitted_by !== auth.user.id && r.employee_id !== auth.employeeId,
    };
  }

  async function load(auth: Scoped, id: string) {
    const r = await base(auth).where('s.id', '=', id).executeTakeFirst();
    if (!r) throw notFound('Settlement not found');
    return r;
  }

  async function retotal(trx: Transaction<Database> | Kysely<Database>, id: string) {
    const lines = await trx.selectFrom('final_settlement_lines').select(['kind', 'amount_paise']).where('settlement_id', '=', id).execute();
    const earn = lines.filter((l) => l.kind === 'EARNING').reduce((s, l) => s + l.amount_paise, 0);
    const ded = lines.filter((l) => l.kind === 'DEDUCTION').reduce((s, l) => s + l.amount_paise, 0);
    await trx.updateTable('final_settlements').set({ earnings_paise: earn, deductions_paise: ded, net_paise: earn - ded }).where('id', '=', id).execute();
  }

  /** Replaces the computed lines (manual lines are kept) and the warnings. Draft only. */
  async function recompute(auth: Scoped, id: string, employeeId: string, lwd: string, inputs: SettlementInputs) {
    const { lines, warnings } = await computeSettlement(db, auth.companyId, employeeId, lwd, inputs);
    await db.transaction().execute(async (trx) => {
      const cur = await trx.selectFrom('final_settlements').select('status').where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (cur.status !== 'DRAFT') throw conflict('Only a draft settlement can be recalculated.');
      await trx.deleteFrom('final_settlement_lines').where('settlement_id', '=', id).where('source', '=', 'COMPUTED').execute();
      const manual = await trx.selectFrom('final_settlement_lines').select(['id']).where('settlement_id', '=', id).orderBy('seq').execute();
      if (lines.length) {
        await trx.insertInto('final_settlement_lines').values(lines.map((l, i) => ({
          company_id: auth.companyId, settlement_id: id, seq: i + 1, kind: l.kind, code: l.code, label: l.label.slice(0, 120), amount_paise: l.amount,
          source: 'COMPUTED' as const, basis: JSON.stringify(l.basis), created_by: auth.user.id,
        }))).execute();
      }
      for (const [i, mline] of manual.entries()) await trx.updateTable('final_settlement_lines').set({ seq: lines.length + i + 1 }).where('id', '=', mline.id).execute();
      await trx.updateTable('final_settlements').set({ inputs: JSON.stringify(inputs), warnings: JSON.stringify(warnings) }).where('id', '=', id).execute();
      await retotal(trx, id);
    });
  }

  // ---------------- Lists ----------------
  app.get('/api/settlements', async (req): Promise<SettlementSummary[]> => {
    const auth = requirePermission(req, 'payroll.read');
    const rows = await base(auth).orderBy('s.created_at', 'desc').limit(500).execute();
    return rows.map(summary);
  });

  /** Leavers (exit date recorded) without a live settlement. */
  app.get('/api/settlements/candidates', async (req): Promise<SettlementCandidate[]> => {
    const auth = requirePermission(req, 'payroll.run');
    const rows = await db.selectFrom('employees as e').select(['e.id', 'e.first_name', 'e.last_name', 'e.employee_code', 'e.exit_date', 'e.status'])
      .where(employeeScopeFilter(auth)).where('e.exit_date', 'is not', null)
      .where((eb) => eb.not(eb.exists(eb.selectFrom('final_settlements as s').select('s.id').whereRef('s.employee_id', '=', 'e.id').where('s.status', '<>', 'CANCELLED'))))
      .orderBy('e.exit_date', 'desc').limit(200).execute();
    return rows.map((r) => ({ id: r.id, fullName: `${r.first_name} ${r.last_name}`, employeeCode: r.employee_code, exitDate: r.exit_date!, status: r.status }));
  });

  /** The employee's own statement, once approved. */
  app.get('/api/settlements/mine', async (req): Promise<SettlementDetail | null> => {
    const auth = requirePermission(req, 'payslip.self');
    if (!auth.employeeId) return null;
    const r = await db.selectFrom('final_settlements as s').innerJoin('employees as e', 'e.id', 's.employee_id')
      .selectAll('s').select(['e.first_name', 'e.last_name', 'e.employee_code'])
      .where('s.company_id', '=', auth.companyId).where('s.employee_id', '=', auth.employeeId).where('s.status', 'in', ['APPROVED', 'PAID']).executeTakeFirst();
    return r ? { ...(await detail(auth, r)), canEdit: false, canApprove: false } : null;
  });

  app.get('/api/settlements/:id', async (req): Promise<SettlementDetail> => {
    const auth = requirePermission(req, 'payroll.read');
    const { id } = parse(idParam, req.params);
    return detail(auth, await load(auth, id));
  });

  // ---------------- Preparation ----------------
  app.post('/api/settlements', async (req, reply) => {
    const auth = requirePermission(req, 'payroll.run');
    const b = parse(settlementCreateSchema, req.body);
    if (b.employeeId === auth.employeeId) throw forbidden('You cannot prepare your own settlement.');
    const e = await findEmployeeInScope(db, auth, b.employeeId);
    if (!e) throw notFound('Employee not found');
    if (!e.exit_date) throw badRequest('Record the exit (last working day) before preparing a settlement.', { employeeId: 'No exit date' });
    const row = await db.insertInto('final_settlements').values({
      company_id: auth.companyId, employee_id: e.id, last_working_day: e.exit_date, inputs: JSON.stringify({ encashment: b.encashment }),
      warnings: '[]', notes: b.notes ?? null, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await recompute(auth, row.id, e.id, e.exit_date, { encashment: b.encashment });
    await writeAudit(db, req, { action: 'settlement.created', entityType: 'final_settlement', entityId: row.id, metadata: { employeeId: e.id } });
    return reply.code(201).send({ id: row.id });
  });

  app.put('/api/settlements/:id/inputs', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const b = parse(settlementInputsSchema, req.body);
    const r = await load(auth, id);
    if (r.status !== 'DRAFT') throw conflict('Only a draft settlement can be changed.');
    if (r.employee_id === auth.employeeId) throw forbidden('You cannot prepare your own settlement.');
    const e = await db.selectFrom('employees').select('exit_date').where('id', '=', r.employee_id).executeTakeFirstOrThrow();
    if (!e.exit_date) throw conflict('The exit was withdrawn; cancel this settlement.');
    if (e.exit_date !== r.last_working_day) await db.updateTable('final_settlements').set({ last_working_day: e.exit_date }).where('id', '=', id).execute();
    await recompute(auth, id, r.employee_id, e.exit_date, { encashment: b.encashment });
    if (b.notes !== undefined) await db.updateTable('final_settlements').set({ notes: b.notes ?? null }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'settlement.recalculated', entityType: 'final_settlement', entityId: id });
    return { ok: true };
  });

  app.post('/api/settlements/:id/lines', async (req, reply) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const b = parse(settlementLineSchema, req.body);
    const r = await load(auth, id);
    if (r.status !== 'DRAFT') throw conflict('Only a draft settlement can be changed.');
    if (r.employee_id === auth.employeeId) throw forbidden('You cannot prepare your own settlement.');
    const line = await db.transaction().execute(async (trx) => {
      const max = await trx.selectFrom('final_settlement_lines').select((eb) => eb.fn.max('seq').as('m')).where('settlement_id', '=', id).executeTakeFirst();
      const l = await trx.insertInto('final_settlement_lines').values({
        company_id: auth.companyId, settlement_id: id, seq: Number(max?.m ?? 0) + 1, kind: b.kind, code: b.code, label: b.label, amount_paise: b.amount,
        source: 'MANUAL', basis: JSON.stringify({ method: 'entered by payroll', note: b.note ?? null }), created_by: auth.user.id,
      }).returning('id').executeTakeFirstOrThrow();
      await retotal(trx, id);
      return l;
    });
    await writeAudit(db, req, { action: 'settlement.line_added', entityType: 'final_settlement', entityId: id, metadata: { kind: b.kind, code: b.code } });
    return reply.code(201).send({ id: line.id });
  });

  app.delete('/api/settlements/:id/lines/:lineId', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id, lineId } = parse(z.object({ id: z.uuid(), lineId: z.uuid() }), req.params);
    const r = await load(auth, id);
    if (r.status !== 'DRAFT') throw conflict('Only a draft settlement can be changed.');
    await db.transaction().execute(async (trx) => {
      const res = await trx.deleteFrom('final_settlement_lines').where('id', '=', lineId).where('settlement_id', '=', id).where('source', '=', 'MANUAL').executeTakeFirst();
      if (Number(res.numDeletedRows) !== 1) throw notFound('Line not found (computed lines change by recalculating)');
      await retotal(trx, id);
    });
    await writeAudit(db, req, { action: 'settlement.line_removed', entityType: 'final_settlement', entityId: id, metadata: { lineId } });
    return { ok: true };
  });

  // ---------------- Workflow ----------------
  app.post('/api/settlements/:id/submit', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const r = await load(auth, id);
    if (r.status !== 'DRAFT') throw conflict('Only a draft settlement can be submitted.');
    if (r.employee_id === auth.employeeId) throw forbidden('You cannot submit your own settlement.');
    const any = await db.selectFrom('final_settlement_lines').select('id').where('settlement_id', '=', id).executeTakeFirst();
    if (!any) throw badRequest('The statement has no lines.');
    await db.updateTable('final_settlements').set({ status: 'SUBMITTED', submitted_by: auth.user.id, submitted_at: new Date(), return_note: null })
      .where('id', '=', id).where('status', '=', 'DRAFT').execute();
    await writeAudit(db, req, { action: 'settlement.submitted', entityType: 'final_settlement', entityId: id });
    await notifyRoles(db, auth.companyId, ['COMPANY_ADMIN', 'SUPER_ADMIN'], { type: 'settlement.submitted', title: `Settlement for ${r.first_name} ${r.last_name} awaits approval`, link: `/payroll/settlements/${id}` });
    return { ok: true };
  });

  app.post('/api/settlements/:id/approve', async (req) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const r = await load(auth, id);
    if (r.status !== 'SUBMITTED') throw conflict('Only a submitted settlement can be approved.');
    if (r.submitted_by === auth.user.id) throw forbidden('The person who submitted a settlement cannot also approve it.');
    if (r.employee_id === auth.employeeId) throw forbidden('You cannot approve your own settlement.');
    await db.updateTable('final_settlements').set({ status: 'APPROVED', approved_by: auth.user.id, approved_at: new Date() })
      .where('id', '=', id).where('status', '=', 'SUBMITTED').execute();
    await writeAudit(db, req, { action: 'settlement.approved', entityType: 'final_settlement', entityId: id });
    await notifyEmployee(db, auth.companyId, r.employee_id, { type: 'settlement.approved', title: 'Your full-and-final settlement statement is ready', link: '/payslips?tab=settlement' });
    return { ok: true };
  });

  app.post('/api/settlements/:id/return', async (req) => {
    const auth = requirePermission(req, 'payroll.approve');
    const { id } = parse(idParam, req.params);
    const { note } = parse(settlementReturnSchema, req.body);
    const r = await load(auth, id);
    if (r.status !== 'SUBMITTED') throw conflict('Only a submitted settlement can be returned.');
    await db.updateTable('final_settlements').set({ status: 'DRAFT', submitted_by: null, submitted_at: null, return_note: note })
      .where('id', '=', id).where('status', '=', 'SUBMITTED').execute();
    await writeAudit(db, req, { action: 'settlement.returned', entityType: 'final_settlement', entityId: id });
    return { ok: true };
  });

  /** Records that payment was made outside PeopleOS. No money moves. */
  app.post('/api/settlements/:id/paid', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const { paymentReference } = parse(settlementPaidSchema, req.body);
    const r = await load(auth, id);
    if (r.status !== 'APPROVED') throw conflict('Only an approved settlement can be marked paid.');
    await db.updateTable('final_settlements').set({ status: 'PAID', paid_by: auth.user.id, paid_at: new Date(), payment_reference: paymentReference })
      .where('id', '=', id).where('status', '=', 'APPROVED').execute();
    await writeAudit(db, req, { action: 'settlement.marked_paid', entityType: 'final_settlement', entityId: id });
    return { ok: true };
  });

  app.post('/api/settlements/:id/cancel', async (req) => {
    const auth = requirePermission(req, 'payroll.run');
    const { id } = parse(idParam, req.params);
    const { reason } = parse(settlementCancelSchema, req.body);
    const r = await load(auth, id);
    if (r.status !== 'DRAFT' && r.status !== 'SUBMITTED') throw conflict(`A ${r.status.toLowerCase()} settlement cannot be cancelled.`);
    await db.updateTable('final_settlements').set({ status: 'CANCELLED', cancelled_by: auth.user.id, cancel_reason: reason })
      .where('id', '=', id).where('status', 'in', ['DRAFT', 'SUBMITTED']).execute();
    await writeAudit(db, req, { action: 'settlement.cancelled', entityType: 'final_settlement', entityId: id });
    return { ok: true };
  });
}
