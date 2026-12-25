import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  allocationRunSchema, decisionSchema, holidaySchema, leaveAdjustmentSchema, leaveApplySchema, leaveTypeCreateSchema,
  leaveTypeUpdateSchema, LEAVE_STATUSES, paginationQuerySchema, weeklyOffSchema,
  type CalendarEntry, type Holiday, type LeaveBalance, type LeaveLedgerEntry, type LeavePreview, type LeaveRequestItem,
  type LeaveType, type Paginated,
} from '@peopleos/shared';
import type { DB } from '../db/index.js';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { canDecideFor, employeeScopeFilter, findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { countLeaveDays, loadCalendar, localParts } from '../lib/calendar.js';
import { runAllocations } from '../lib/leave.js';
import { awaitingCaller, canDecideStep, notifyStep, resolveChain, stepLabel, stepViews } from '../lib/leaveApproval.js';
import type { LeaveApprovalStepConfig } from '../db/types.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notifyEmployee } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

type Scoped = AuthContext & { companyId: string };
const idParam = z.object({ id: z.uuid() });
const num = (v: string | number | null | undefined) => Number(v ?? 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

function toLeaveType(r: {
  id: string; code: string; name: string; is_paid: boolean; annual_entitlement: string; accrual: LeaveType['accrual'];
  carry_forward_max: string; allow_half_day: boolean; allow_negative: boolean; is_active: boolean; approval_steps: LeaveApprovalStepConfig[];
}): LeaveType {
  return {
    id: r.id, code: r.code, name: r.name, isPaid: r.is_paid, annualEntitlement: num(r.annual_entitlement), accrual: r.accrual,
    carryForwardMax: num(r.carry_forward_max), allowHalfDay: r.allow_half_day, allowNegative: r.allow_negative, isActive: r.is_active,
    approvalSteps: r.approval_steps,
  };
}

/** Ledger balance and pending days for one employee/type/year. */
export async function balanceFor(db: DB, employeeId: string, leaveTypeId: string, year: number, excludeRequestId?: string) {
  const l = await db.selectFrom('leave_ledger').select(sql<string>`coalesce(sum(amount), 0)`.as('bal'))
    .where('employee_id', '=', employeeId).where('leave_type_id', '=', leaveTypeId).where('year', '=', year).executeTakeFirstOrThrow();
  let p = db.selectFrom('leave_requests').select(sql<string>`coalesce(sum(days), 0)`.as('pending'))
    .where('employee_id', '=', employeeId).where('leave_type_id', '=', leaveTypeId).where('status', '=', 'PENDING')
    .where(sql`extract(year FROM start_date)`, '=', year);
  if (excludeRequestId) p = p.where('id', '<>', excludeRequestId);
  const { pending } = await p.executeTakeFirstOrThrow();
  return { balance: num(l.bal), pending: num(pending) };
}

export async function leaveRoutes(app: FastifyInstance) {
  const { db } = app;

  const companyToday = async (companyId: string) => {
    const c = await db.selectFrom('companies').select('timezone').where('id', '=', companyId).executeTakeFirstOrThrow();
    return localParts(c.timezone).date;
  };

  // ---------------- Leave types ----------------
  app.get('/api/leave/types', async (req): Promise<LeaveType[]> => {
    const auth = requirePermission(req);
    const rows = await db.selectFrom('leave_types').selectAll().where('company_id', '=', auth.companyId).orderBy('name').execute();
    return rows.map(toLeaveType);
  });

  app.post('/api/leave/types', async (req, reply) => {
    const auth = requirePermission(req, 'leave.manage');
    const b = parse(leaveTypeCreateSchema, req.body);
    const row = await db.insertInto('leave_types').values({
      company_id: auth.companyId, code: b.code, name: b.name, is_paid: b.isPaid, annual_entitlement: b.annualEntitlement,
      accrual: b.accrual, carry_forward_max: b.carryForwardMax, allow_half_day: b.allowHalfDay, allow_negative: b.allowNegative, is_active: b.isActive,
      approval_steps: JSON.stringify(b.approvalSteps),
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'leave_type.created', entityType: 'leave_type', entityId: row.id, changedFields: Object.keys(b) });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/leave/types/:id', async (req) => {
    const auth = requirePermission(req, 'leave.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(leaveTypeUpdateSchema, req.body);
    const res = await db.updateTable('leave_types').set({
      code: b.code, name: b.name, is_paid: b.isPaid, annual_entitlement: b.annualEntitlement, accrual: b.accrual,
      carry_forward_max: b.carryForwardMax, allow_half_day: b.allowHalfDay, allow_negative: b.allowNegative, is_active: b.isActive,
      approval_steps: b.approvalSteps ? JSON.stringify(b.approvalSteps) : undefined,
    }).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) throw notFound();
    await writeAudit(db, req, { action: 'leave_type.updated', entityType: 'leave_type', entityId: id, changedFields: Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined) });
    return { ok: true };
  });

  // ---------------- Holidays & work week ----------------
  app.get('/api/holidays', async (req): Promise<Holiday[]> => {
    const auth = requirePermission(req);
    const { year } = parse(z.object({ year: z.coerce.number().int().min(2000).max(2200) }), req.query);
    const rows = await db.selectFrom('holidays as h').leftJoin('branches as b', 'b.id', 'h.branch_id')
      .select(['h.id', 'h.date', 'h.name', 'h.branch_id', 'h.is_optional', 'b.name as branch_name'])
      .where('h.company_id', '=', auth.companyId).where('h.date', '>=', `${year}-01-01`).where('h.date', '<=', `${year}-12-31`)
      .orderBy('h.date').execute();
    return rows.map((r) => ({ id: r.id, date: r.date, name: r.name, branchId: r.branch_id, branchName: r.branch_name, isOptional: r.is_optional }));
  });

  app.post('/api/holidays', async (req, reply) => {
    const auth = requirePermission(req, 'leave.manage');
    const b = parse(holidaySchema, req.body);
    if (b.branchId) {
      const br = await db.selectFrom('branches').select('id').where('id', '=', b.branchId).where('company_id', '=', auth.companyId).executeTakeFirst();
      if (!br) throw badRequest('Location not found.', { branchId: 'Location not found' });
    }
    const row = await db.insertInto('holidays').values({ company_id: auth.companyId, date: b.date, name: b.name, branch_id: b.branchId ?? null, is_optional: b.isOptional })
      .returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'holiday.created', entityType: 'holiday', entityId: row.id, metadata: { date: b.date } });
    return reply.code(201).send({ id: row.id });
  });

  app.delete('/api/holidays/:id', async (req) => {
    const auth = requirePermission(req, 'leave.manage');
    const { id } = parse(idParam, req.params);
    const res = await db.deleteFrom('holidays').where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (Number(res.numDeletedRows) !== 1) throw notFound();
    await writeAudit(db, req, { action: 'holiday.deleted', entityType: 'holiday', entityId: id });
    return { ok: true };
  });

  app.get('/api/settings/work-week', async (req) => {
    const auth = requirePermission(req);
    const c = await db.selectFrom('companies').select(['weekly_off_days', 'timezone']).where('id', '=', auth.companyId).executeTakeFirstOrThrow();
    return { weeklyOffDays: c.weekly_off_days, timezone: c.timezone };
  });

  app.put('/api/settings/work-week', async (req) => {
    const auth = requirePermission(req, 'leave.manage');
    const b = parse(weeklyOffSchema, req.body);
    await db.updateTable('companies').set({ weekly_off_days: [...new Set(b.weeklyOffDays)].sort() }).where('id', '=', auth.companyId).execute();
    await writeAudit(db, req, { action: 'work_week.updated', entityType: 'company', entityId: auth.companyId, metadata: { weeklyOffDays: b.weeklyOffDays } });
    return { ok: true };
  });

  // ---------------- Balances & ledger ----------------
  async function resolveEmployee(auth: Scoped, employeeId: string | undefined, readPerms: ('leave.read' | 'leave.approve' | 'leave.manage')[]) {
    if (!employeeId || employeeId === auth.employeeId) {
      if (!auth.employeeId) throw badRequest('Your account is not linked to an employee record.');
      if (!auth.permissions.has('leave.self')) throw forbidden();
      return auth.employeeId;
    }
    if (!readPerms.some((p) => auth.permissions.has(p))) throw forbidden();
    if (!(await findEmployeeInScope(db, auth, employeeId))) throw notFound('Employee not found');
    return employeeId;
  }

  app.get('/api/leave/balances', async (req): Promise<LeaveBalance[]> => {
    const auth = requirePermission(req);
    const q = parse(z.object({ employeeId: z.uuid().optional(), year: z.coerce.number().int().min(2000).max(2200).optional() }), req.query);
    const employeeId = await resolveEmployee(auth, q.employeeId, ['leave.read', 'leave.approve', 'leave.manage']);
    const year = q.year ?? Number((await companyToday(auth.companyId)).slice(0, 4));
    const rows = await db.selectFrom('leave_types as t')
      .leftJoin('leave_ledger as l', (j) => j.onRef('l.leave_type_id', '=', 't.id').on('l.employee_id', '=', employeeId).on('l.year', '=', year))
      .select([
        't.id', 't.code', 't.name', 't.is_paid', 't.is_active',
        sql<string>`coalesce(sum(l.amount) FILTER (WHERE l.kind IN ('GRANT','ACCRUAL','CARRY_FORWARD','ADJUSTMENT','LAPSE')), 0)`.as('credited'),
        sql<string>`coalesce(-sum(l.amount) FILTER (WHERE l.kind IN ('APPLICATION','CANCELLATION')), 0)`.as('used'),
        sql<string>`(SELECT coalesce(sum(r.days), 0) FROM leave_requests r WHERE r.employee_id = ${employeeId} AND r.leave_type_id = t.id
          AND r.status = 'PENDING' AND extract(year FROM r.start_date) = ${year})`.as('pending'),
      ])
      .where('t.company_id', '=', auth.companyId)
      .groupBy('t.id').orderBy('t.name').execute();
    return rows.filter((r) => r.is_active || num(r.credited) !== 0 || num(r.used) !== 0).map((r) => {
      const credited = round2(num(r.credited)); const used = round2(num(r.used)); const pending = num(r.pending);
      return { leaveTypeId: r.id, code: r.code, name: r.name, isPaid: r.is_paid, credited, used, pending, available: round2(credited - used - pending) };
    });
  });

  app.get('/api/leave/ledger', async (req): Promise<LeaveLedgerEntry[]> => {
    const auth = requirePermission(req);
    const q = parse(z.object({ employeeId: z.uuid().optional(), year: z.coerce.number().int().min(2000).max(2200) }), req.query);
    const employeeId = await resolveEmployee(auth, q.employeeId, ['leave.read', 'leave.approve', 'leave.manage']);
    const rows = await db.selectFrom('leave_ledger as l').innerJoin('leave_types as t', 't.id', 'l.leave_type_id')
      .select(['l.id', 'l.kind', 'l.amount', 'l.period', 'l.note', 'l.created_at', 't.code'])
      .where('l.employee_id', '=', employeeId).where('l.company_id', '=', auth.companyId).where('l.year', '=', q.year)
      .orderBy('l.created_at', 'desc').limit(500).execute();
    return rows.map((r) => ({ id: r.id, kind: r.kind, amount: num(r.amount), period: r.period, note: r.note, createdAt: new Date(r.created_at).toISOString(), leaveTypeCode: r.code }));
  });

  app.post('/api/leave/adjustments', async (req, reply) => {
    const auth = requirePermission(req, 'leave.manage');
    const b = parse(leaveAdjustmentSchema, req.body);
    const emp = await findEmployeeInScope(db, auth, b.employeeId);
    const type = await db.selectFrom('leave_types').select('id').where('id', '=', b.leaveTypeId).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!emp || !type) throw notFound();
    await db.insertInto('leave_ledger').values({
      company_id: auth.companyId, employee_id: b.employeeId, leave_type_id: b.leaveTypeId, year: b.year, kind: 'ADJUSTMENT',
      amount: b.amount, note: b.note, created_by: auth.user.id,
    }).execute();
    await writeAudit(db, req, { action: 'leave.adjusted', entityType: 'employee', entityId: b.employeeId, metadata: { amount: b.amount, year: b.year } });
    return reply.code(201).send({ ok: true });
  });

  /**
   * Credits entitlements for a year. Idempotent: each credit has a unique (kind, period) per employee
   * and type, so re-running only adds what is missing (e.g. a new month's accrual or new joiners).
   * Also carries forward unused balance from the previous year up to the type's cap and lapses the rest.
   */
  app.post('/api/leave/allocations/run', async (req) => {
    const auth = requirePermission(req, 'leave.manage');
    const { year } = parse(allocationRunSchema, req.body);
    const today = await companyToday(auth.companyId);
    if (year > Number(today.slice(0, 4)) + 1) throw badRequest('Allocations can be run for the current or next year only.');
    const inserted = await runAllocations(db, auth.companyId, year, today, auth.user.id);
    await writeAudit(db, req, { action: 'leave.allocations_run', entityType: 'company', entityId: auth.companyId, metadata: { year, entries: inserted.entriesCreated } });
    return { year, ...inserted };
  });

  // ---------------- Requests ----------------
  async function computeDays(auth: Scoped, employeeId: string, b: { startDate: string; endDate: string; halfDay?: string | null }) {
    const emp = await db.selectFrom('employees').select('branch_id').where('id', '=', employeeId).where('company_id', '=', auth.companyId).executeTakeFirstOrThrow();
    const cal = await loadCalendar(db, auth.companyId, b.startDate, b.endDate, emp.branch_id);
    return countLeaveDays(cal, b.startDate, b.endDate, b.halfDay);
  }

  async function validateApplication(auth: Scoped, body: z.infer<typeof leaveApplySchema>) {
    let employeeId: string;
    if (body.employeeId && body.employeeId !== auth.employeeId) {
      if (!auth.permissions.has('leave.manage')) throw forbidden('You can apply for leave only for yourself.');
      if (!(await findEmployeeInScope(db, auth, body.employeeId))) throw notFound('Employee not found');
      employeeId = body.employeeId;
    } else {
      if (!auth.permissions.has('leave.self')) throw forbidden();
      if (!auth.employeeId) throw badRequest('Your account is not linked to an employee record.');
      employeeId = auth.employeeId;
    }
    const emp = await db.selectFrom('employees').select(['status', 'date_of_joining', 'exit_date']).where('id', '=', employeeId).executeTakeFirstOrThrow();
    if (emp.status === 'EXITED') throw badRequest('Leave cannot be applied for an exited employee.');
    if (body.startDate < emp.date_of_joining) throw badRequest('Leave cannot start before the date of joining.', { startDate: 'Before date of joining' });
    if (emp.exit_date && body.endDate > emp.exit_date) throw badRequest('Leave cannot extend past the exit date.', { endDate: 'After exit date' });
    const type = await db.selectFrom('leave_types').selectAll().where('id', '=', body.leaveTypeId).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!type || !type.is_active) throw badRequest('Choose an active leave type.', { leaveTypeId: 'Not available' });
    if (body.halfDay && !type.allow_half_day) throw badRequest('This leave type does not allow half days.', { halfDay: 'Not allowed for this leave type' });
    const { days, excluded } = await computeDays(auth, employeeId, body);
    const year = Number(body.startDate.slice(0, 4));
    const { balance, pending } = await balanceFor(db, employeeId, type.id, year);
    return { employeeId, type, days, excluded, available: round2(balance - pending), year };
  }

  app.post('/api/leave/preview', async (req): Promise<LeavePreview> => {
    const auth = requirePermission(req);
    const body = parse(leaveApplySchema, req.body);
    const v = await validateApplication(auth, body);
    const chain = await resolveChain(db, auth.companyId, v.employeeId, v.type.approval_steps, v.days);
    return { days: v.days, available: v.type.allow_negative ? null : v.available, excludedDates: v.excluded, approvers: chain.map((c) => stepLabel(c)) };
  });

  app.post('/api/leave/requests', async (req, reply) => {
    const auth = requirePermission(req);
    const body = parse(leaveApplySchema, req.body);
    const v = await validateApplication(auth, body);
    if (v.days <= 0) throw badRequest('The selected dates are all holidays or weekly offs.', { startDate: 'No working days selected' });
    if (!v.type.allow_negative && v.days > v.available) {
      throw badRequest(`Insufficient balance: ${v.available} day(s) available, ${v.days} requested.`, { leaveTypeId: 'Insufficient balance' });
    }
    const chain = await resolveChain(db, auth.companyId, v.employeeId, v.type.approval_steps, v.days);
    const row = await db.insertInto('leave_requests').values({
      company_id: auth.companyId, employee_id: v.employeeId, leave_type_id: v.type.id, start_date: body.startDate, end_date: body.endDate,
      half_day: body.halfDay ?? null, days: v.days, reason: body.reason ?? null, requested_by: auth.user.id, approval_chain: JSON.stringify(chain),
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'leave.requested', entityType: 'leave_request', entityId: row.id, metadata: { days: v.days, type: v.type.code, steps: chain.map((c) => c.kind) } });

    const emp = await db.selectFrom('employees').select(['first_name', 'last_name']).where('id', '=', v.employeeId).executeTakeFirstOrThrow();
    await notifyStep(db, auth.companyId, chain[0]!, { type: 'leave.requested', title: `${emp.first_name} ${emp.last_name}`.trim() + ` requested ${v.days} day(s) of ${v.type.name}`,
      body: `${body.startDate} to ${body.endDate}`, link: '/leave?tab=approvals' });
    return reply.code(201).send({ id: row.id, days: v.days, approvalSteps: chain.length });
  });

  app.get('/api/leave/requests', async (req): Promise<Paginated<LeaveRequestItem>> => {
    const auth = requirePermission(req);
    const q = parse(paginationQuerySchema.extend({
      view: z.enum(['mine', 'approvals', 'all']).default('mine'),
      status: z.enum(LEAVE_STATUSES).optional(),
      employeeId: z.uuid().optional(),
    }), req.query);
    let base = db.selectFrom('leave_requests as r')
      .innerJoin('employees as e', 'e.id', 'r.employee_id')
      .innerJoin('leave_types as t', 't.id', 'r.leave_type_id')
      .leftJoin('users as u', 'u.id', 'r.decided_by')
      .where('r.company_id', '=', auth.companyId);
    if (q.view === 'mine') {
      if (!auth.employeeId) return { items: [], page: 1, pageSize: q.pageSize, total: 0 };
      base = base.where('r.employee_id', '=', auth.employeeId);
    } else {
      const perms = q.view === 'approvals' ? ['leave.approve', 'leave.manage'] as const : ['leave.read', 'leave.approve', 'leave.manage'] as const;
      if (!perms.some((p) => auth.permissions.has(p))) throw forbidden();
      const status = q.status ?? (q.view === 'approvals' ? 'PENDING' : undefined);
      const manage = auth.permissions.has('leave.manage');
      if (q.view === 'approvals' && status === 'PENDING') {
        base = base.where(awaitingCaller(auth) as never);
      } else if (!manage) {
        // leave.manage sees company-wide; otherwise the role's data scope.
        base = base.where(employeeScopeFilter(auth));
      }
      if (q.view === 'approvals' && auth.employeeId) base = base.where('r.employee_id', '<>', auth.employeeId);
    }
    const status = q.status ?? (q.view === 'approvals' ? 'PENDING' : undefined);
    if (status) base = base.where('r.status', '=', status);
    if (q.employeeId) base = base.where('r.employee_id', '=', q.employeeId);

    const [{ total }, rows] = await Promise.all([
      base.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow(),
      base.select(['r.id', 'r.employee_id', 'r.start_date', 'r.end_date', 'r.half_day', 'r.days', 'r.reason', 'r.status', 'r.decided_at',
        'r.decision_note', 'r.created_at', 'r.approval_chain', 'r.current_step', 'e.first_name', 'e.last_name', 'e.employee_code', 't.id as type_id', 't.code', 't.name', 'u.full_name as decided_by'])
        .orderBy(q.view === 'approvals' ? 'r.start_date' : 'r.created_at', q.view === 'approvals' ? 'asc' : 'desc')
        .limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
    ]);
    const today = await companyToday(auth.companyId);
    const views = await stepViews(db, auth.companyId, rows);
    const mine = new Set(rows.length ? (await db.selectFrom('leave_approvals').select('request_id').where('company_id', '=', auth.companyId)
      .where('decided_by', '=', auth.user.id).where('request_id', 'in', rows.map((r) => r.id)).execute()).map((a) => a.request_id) : []);
    const items: LeaveRequestItem[] = [];
    for (const r of rows) {
      const own = r.employee_id === auth.employeeId;
      const canDecide = await canDecideStep(db, auth, r, mine.has(r.id) ? [auth.user.id] : []);
      const canCancel = (r.status === 'PENDING' && (own || auth.permissions.has('leave.manage')))
        || (r.status === 'APPROVED' && ((own && r.start_date > today) || auth.permissions.has('leave.manage')));
      items.push({
        id: r.id, employee: { id: r.employee_id, fullName: `${r.first_name} ${r.last_name}`.trim(), employeeCode: r.employee_code },
        leaveType: { id: r.type_id, code: r.code, name: r.name }, startDate: r.start_date, endDate: r.end_date, halfDay: r.half_day,
        days: num(r.days), reason: r.reason, status: r.status, decidedBy: r.decided_by, decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
        decisionNote: r.decision_note, createdAt: new Date(r.created_at).toISOString(), approvals: views.get(r.id) ?? [], canDecide, canCancel,
      });
    }
    return { items, page: q.page, pageSize: q.pageSize, total };
  });

  async function decide(reqId: string, auth: Scoped, action: 'APPROVED' | 'REJECTED', note: string | null) {
    return db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('leave_requests').selectAll().where('id', '=', reqId).where('company_id', '=', auth.companyId).forUpdate().executeTakeFirst();
      if (!r) throw notFound('Request not found');
      if (r.employee_id === auth.employeeId) throw forbidden('You cannot approve your own request.');
      const prior = await trx.selectFrom('leave_approvals').select('decided_by').where('request_id', '=', r.id).execute();
      const priorIds = prior.map((p) => p.decided_by);
      // Callers who can neither see this request nor are named in its chain get 404.
      const named = !!auth.employeeId && (r.approval_chain ?? []).some((s) => s.approverEmployeeId === auth.employeeId);
      const visible = named || await canDecideFor(db, auth, r.employee_id, 'leave.approve', 'leave.manage');
      if (!visible) throw notFound('Request not found');
      if (r.status !== 'PENDING') throw conflict(`This request is already ${r.status.toLowerCase()}.`);
      if (!(await canDecideStep(db, auth, r, priorIds))) {
        if (priorIds.includes(auth.user.id)) throw forbidden('You decided an earlier step of this request; someone else must decide this one.');
        throw forbidden('This request is waiting for another approver.');
      }
      const chain = r.approval_chain ?? [{ kind: 'MANAGER' as const }];
      const step = r.current_step;
      await trx.insertInto('leave_approvals').values({
        company_id: auth.companyId, request_id: r.id, step, kind: chain[step]!.kind, decision: action, decided_by: auth.user.id, note,
      }).execute();
      const isFinal = action === 'REJECTED' || step >= chain.length - 1;
      if (!isFinal) {
        await trx.updateTable('leave_requests').set({ current_step: step + 1, approval_chain: JSON.stringify(chain) }).where('id', '=', r.id).execute();
        return { r, final: false, next: chain[step + 1]! };
      }
      if (action === 'APPROVED') {
        const type = await trx.selectFrom('leave_types').select(['allow_negative', 'name']).where('id', '=', r.leave_type_id).executeTakeFirstOrThrow();
        const year = Number(r.start_date.slice(0, 4));
        const { balance, pending } = await balanceFor(trx as unknown as DB, r.employee_id, r.leave_type_id, year, r.id);
        if (!type.allow_negative && num(r.days) > round2(balance - pending)) {
          throw badRequest(`Insufficient balance to approve: ${round2(balance - pending)} day(s) available.`);
        }
        await trx.insertInto('leave_ledger').values({
          company_id: auth.companyId, employee_id: r.employee_id, leave_type_id: r.leave_type_id, year, kind: 'APPLICATION',
          amount: -num(r.days), request_id: r.id, note: `${r.start_date} to ${r.end_date}`, created_by: auth.user.id,
        }).execute();
      }
      await trx.updateTable('leave_requests').set({ status: action, decided_by: auth.user.id, decided_at: new Date(), decision_note: note })
        .where('id', '=', r.id).execute();
      return { r, final: true, next: null };
    });
  }

  for (const [path, action] of [['approve', 'APPROVED'], ['reject', 'REJECTED']] as const) {
    app.post(`/api/leave/requests/:id/${path}`, async (req) => {
      const auth = requirePermission(req);
      const { id } = parse(idParam, req.params);
      const { note } = parse(decisionSchema, req.body ?? {});
      if (action === 'REJECTED' && !note) throw badRequest('Add a reason for rejecting.', { note: 'Required when rejecting' });
      const { r, final, next } = await decide(id, auth, action, note ?? null);
      await writeAudit(db, req, {
        action: final ? `leave.${path === 'approve' ? 'approved' : 'rejected'}` : 'leave.step_approved', entityType: 'leave_request', entityId: id,
        metadata: { step: r.current_step, of: (r.approval_chain ?? [1]).length },
      });
      if (final) {
        await notifyEmployee(db, auth.companyId, r.employee_id, {
          type: `leave.${action.toLowerCase()}`, title: `Your leave from ${r.start_date} was ${action === 'APPROVED' ? 'approved' : 'rejected'}`,
          body: note ?? undefined, link: '/leave',
        });
      } else if (next) {
        const emp = await db.selectFrom('employees').select(['first_name', 'last_name']).where('id', '=', r.employee_id).executeTakeFirstOrThrow();
        await notifyStep(db, auth.companyId, next, { type: 'leave.requested', title: `${emp.first_name} ${emp.last_name}`.trim() + ` — leave from ${r.start_date} needs your approval`,
          body: 'Approved at the previous step.', link: '/leave?tab=approvals' });
        await notifyEmployee(db, auth.companyId, r.employee_id, { type: 'leave.step_approved', title: `Your leave from ${r.start_date} was approved at step ${r.current_step + 1}; waiting for ${stepLabel(next).toLowerCase()}`, link: '/leave' });
      }
      return { ok: true, final, status: final ? action : 'PENDING' };
    });
  }

  app.post('/api/leave/requests/:id/cancel', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const today = await companyToday(auth.companyId);
    const r = await db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('leave_requests').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).forUpdate().executeTakeFirst();
      if (!r) throw notFound('Request not found');
      const own = r.employee_id === auth.employeeId;
      const manage = auth.permissions.has('leave.manage');
      if (!own && !manage) throw notFound('Request not found');
      if (r.status !== 'PENDING' && r.status !== 'APPROVED') throw conflict(`This request is already ${r.status.toLowerCase()}.`);
      if (r.status === 'APPROVED' && !manage && r.start_date <= today) {
        throw forbidden('Leave that has started can only be cancelled by HR.');
      }
      if (r.status === 'APPROVED') {
        await trx.insertInto('leave_ledger').values({
          company_id: auth.companyId, employee_id: r.employee_id, leave_type_id: r.leave_type_id, year: Number(r.start_date.slice(0, 4)),
          kind: 'CANCELLATION', amount: num(r.days), request_id: r.id, note: 'Approved leave cancelled', created_by: auth.user.id,
        }).execute();
      }
      await trx.updateTable('leave_requests').set({ status: 'CANCELLED', decided_by: auth.user.id, decided_at: new Date() }).where('id', '=', r.id).execute();
      return r;
    });
    await writeAudit(db, req, { action: 'leave.cancelled', entityType: 'leave_request', entityId: id, metadata: { previousStatus: r.status } });
    if (r.employee_id !== auth.employeeId) {
      await notifyEmployee(db, auth.companyId, r.employee_id, { type: 'leave.cancelled', title: `Your leave from ${r.start_date} was cancelled by HR`, link: '/leave' });
    }
    return { ok: true };
  });

  // ---------------- Calendar ----------------
  app.get('/api/leave/calendar', async (req): Promise<CalendarEntry[]> => {
    const auth = requirePermission(req);
    const q = parse(z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
    if (q.to < q.from || Date.parse(q.to) - Date.parse(q.from) > 62 * 86400_000) throw badRequest('Choose a range of up to two months.');
    const holidays = await db.selectFrom('holidays').select(['date', 'name']).where('company_id', '=', auth.companyId)
      .where('date', '>=', q.from).where('date', '<=', q.to).execute();
    const entries: CalendarEntry[] = holidays.map((h) => ({ date: h.date, type: 'HOLIDAY', label: h.name }));
    const canSeeTeam = ['leave.read', 'leave.approve', 'leave.manage'].some((p) => auth.permissions.has(p as never));
    let lq = db.selectFrom('leave_requests as r').innerJoin('employees as e', 'e.id', 'r.employee_id')
      .select(['r.employee_id', 'r.start_date', 'r.end_date', 'r.half_day', 'e.first_name', 'e.last_name'])
      .where('r.company_id', '=', auth.companyId).where('r.status', '=', 'APPROVED')
      .where('r.start_date', '<=', q.to).where('r.end_date', '>=', q.from);
    lq = canSeeTeam ? lq.where(employeeScopeFilter(auth)) : lq.where('r.employee_id', '=', auth.employeeId ?? '00000000-0000-0000-0000-000000000000');
    for (const r of await lq.execute()) {
      for (let d = r.start_date > q.from ? r.start_date : q.from; d <= (r.end_date < q.to ? r.end_date : q.to);) {
        entries.push({ date: d, type: 'LEAVE', label: `${r.first_name} ${r.last_name}`.trim(), employeeId: r.employee_id, halfDay: !!r.half_day });
        const next = new Date(`${d}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1); d = next.toISOString().slice(0, 10);
      }
    }
    return entries.sort((a, b) => a.date.localeCompare(b.date));
  });
}
