import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { z } from 'zod';
import {
  checklistTemplateSchema, completeExitSchema, offboardingSchema, startChecklistSchema, taskUpdateSchema,
  type Checklist, type ChecklistTask, type ChecklistTemplate,
} from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { startChecklist } from '../lib/lifecycle.js';
import { notifyEmployee } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
type Auth = AuthContext & { companyId: string };

export async function lifecycleRoutes(app: FastifyInstance) {
  const { db } = app;

  async function companyToday(companyId: string) {
    const c = await db.selectFrom('companies').select('timezone').where('id', '=', companyId).executeTakeFirstOrThrow();
    return new Intl.DateTimeFormat('en-CA', { timeZone: c.timezone }).format(new Date());
  }

  // ---------------------------------------------------------------- Templates
  async function loadTemplates(companyId: string, activeOnly: boolean): Promise<ChecklistTemplate[]> {
    let q = db.selectFrom('checklist_templates').selectAll().where('company_id', '=', companyId);
    if (activeOnly) q = q.where('is_active', '=', true);
    const tpls = await q.orderBy('kind').orderBy('name').execute();
    if (!tpls.length) return [];
    const tasks = await db.selectFrom('checklist_template_tasks').selectAll().where('template_id', 'in', tpls.map((t) => t.id)).orderBy('sort_order').execute();
    return tpls.map((t) => ({
      id: t.id, kind: t.kind, name: t.name, isActive: t.is_active,
      tasks: tasks.filter((x) => x.template_id === t.id).map((x) => ({ id: x.id, title: x.title, assignee: x.assignee, dueOffsetDays: x.due_offset_days })),
    }));
  }

  app.get('/api/lifecycle/templates', async (req) => {
    const auth = requirePermission(req);
    if (!auth.permissions.has('lifecycle.manage') && !auth.permissions.has('recruitment.manage')) throw forbidden();
    return loadTemplates(auth.companyId, !auth.permissions.has('lifecycle.manage'));
  });

  async function saveTasks(trx: Kysely<Database>, companyId: string, templateId: string, tasks: { title: string; assignee: 'HR' | 'MANAGER' | 'EMPLOYEE' | 'IT'; dueOffsetDays: number }[]) {
    await trx.deleteFrom('checklist_template_tasks').where('template_id', '=', templateId).execute();
    await trx.insertInto('checklist_template_tasks').values(tasks.map((t, i) => ({
      company_id: companyId, template_id: templateId, title: t.title, assignee: t.assignee, due_offset_days: t.dueOffsetDays, sort_order: i,
    }))).execute();
  }

  app.post('/api/lifecycle/templates', async (req, reply) => {
    const auth = requirePermission(req, 'lifecycle.manage');
    const b = parse(checklistTemplateSchema, req.body);
    const id = await db.transaction().execute(async (trx) => {
      const t = await trx.insertInto('checklist_templates').values({ company_id: auth.companyId, kind: b.kind, name: b.name, is_active: b.isActive })
        .returning('id').executeTakeFirstOrThrow();
      await saveTasks(trx, auth.companyId, t.id, b.tasks);
      return t.id;
    });
    await writeAudit(db, req, { action: 'checklist_template.created', entityType: 'checklist_template', entityId: id });
    return reply.code(201).send({ id });
  });

  /** Editing a template never changes checklists already started from it. */
  app.put('/api/lifecycle/templates/:id', async (req) => {
    const auth = requirePermission(req, 'lifecycle.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(checklistTemplateSchema, req.body);
    const cur = await db.selectFrom('checklist_templates').select(['kind']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!cur) throw notFound();
    if (cur.kind !== b.kind) throw badRequest('The kind of a template cannot be changed.', { kind: 'Cannot change' });
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('checklist_templates').set({ name: b.name, is_active: b.isActive }).where('id', '=', id).execute();
      await saveTasks(trx, auth.companyId, id, b.tasks);
    });
    await writeAudit(db, req, { action: 'checklist_template.updated', entityType: 'checklist_template', entityId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Checklists
  /**
   * lifecycle.manage: every checklist in the company.
   * Everyone else: their own checklists and those of their direct reports.
   */
  function visible(auth: Auth) {
    let q = db.selectFrom('checklists as c').innerJoin('employees as e', 'e.id', 'c.employee_id').where('c.company_id', '=', auth.companyId);
    if (!auth.permissions.has('lifecycle.manage')) {
      const me = auth.employeeId;
      if (!me) q = q.where(sql<boolean>`false`);
      else q = q.where((eb) => eb.or([eb('e.id', '=', me), eb('e.manager_id', '=', me)]));
    }
    return q;
  }

  function canUpdateTask(auth: Auth, assignee: string, emp: { id: string; manager_id: string | null }) {
    if (auth.permissions.has('lifecycle.manage')) return true;
    if (assignee === 'EMPLOYEE') return auth.employeeId === emp.id;
    if (assignee === 'MANAGER') return !!auth.employeeId && auth.employeeId === emp.manager_id;
    return false;
  }

  app.get('/api/lifecycle/checklists', async (req): Promise<Checklist[]> => {
    const auth = requirePermission(req);
    const q = parse(z.object({ kind: z.enum(['ONBOARDING', 'OFFBOARDING']).optional(), status: z.enum(['OPEN', 'COMPLETED', 'CANCELLED']).optional(), employeeId: z.uuid().optional() }), req.query);
    const today = await companyToday(auth.companyId);
    let base = visible(auth)
      .select(['c.id', 'c.employee_id', 'c.kind', 'c.template_name', 'c.anchor_date', 'c.status', 'c.created_at', 'e.first_name', 'e.last_name', 'e.employee_code', 'e.status as employee_status'])
      .select((eb) => [
        eb.selectFrom('checklist_tasks as t').select(sql<number>`count(*)::int`.as('n')).whereRef('t.checklist_id', '=', 'c.id').as('total'),
        eb.selectFrom('checklist_tasks as t').select(sql<number>`count(*)::int`.as('n')).whereRef('t.checklist_id', '=', 'c.id').where('t.status', '<>', 'PENDING').as('done'),
        eb.selectFrom('checklist_tasks as t').select(sql<number>`count(*)::int`.as('n')).whereRef('t.checklist_id', '=', 'c.id').where('t.status', '=', 'PENDING').where('t.due_date', '<', today).as('overdue'),
      ]);
    if (q.kind) base = base.where('c.kind', '=', q.kind);
    if (q.status) base = base.where('c.status', '=', q.status);
    if (q.employeeId) base = base.where('c.employee_id', '=', q.employeeId);
    const rows = await base.orderBy(sql`CASE c.status WHEN 'OPEN' THEN 0 ELSE 1 END`).orderBy('c.anchor_date', 'desc').limit(300).execute();
    return rows.map((r) => ({
      id: r.id, employeeId: r.employee_id, employeeName: `${r.first_name} ${r.last_name}`.trim(), employeeCode: r.employee_code, employeeStatus: r.employee_status,
      kind: r.kind, templateName: r.template_name, anchorDate: r.anchor_date, status: r.status, createdAt: iso(r.created_at)!,
      total: r.total ?? 0, done: r.done ?? 0, overdue: r.overdue ?? 0,
    }));
  });

  async function getChecklist(auth: Auth, id: string) {
    const c = await visible(auth).selectAll('c').select(['e.first_name', 'e.last_name', 'e.employee_code', 'e.status as employee_status', 'e.manager_id', 'e.exit_date', 'e.user_id'])
      .where('c.id', '=', id).executeTakeFirst();
    if (!c) throw notFound();
    return c;
  }

  app.get('/api/lifecycle/checklists/:id', async (req): Promise<Checklist> => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const c = await getChecklist(auth, id);
    const today = await companyToday(auth.companyId);
    const tasks = await db.selectFrom('checklist_tasks as t').leftJoin('users as u', 'u.id', 't.completed_by').selectAll('t').select('u.full_name')
      .where('t.checklist_id', '=', id).orderBy('t.sort_order').execute();
    const emp = { id: c.employee_id, manager_id: c.manager_id };
    const mapped: ChecklistTask[] = tasks.map((t) => ({
      id: t.id, title: t.title, assignee: t.assignee, dueDate: t.due_date, status: t.status, note: t.note, completedBy: t.full_name,
      completedAt: iso(t.completed_at), canUpdate: c.status === 'OPEN' && canUpdateTask(auth, t.assignee, emp),
    }));
    return {
      id: c.id, employeeId: c.employee_id, employeeName: `${c.first_name} ${c.last_name}`.trim(), employeeCode: c.employee_code, employeeStatus: c.employee_status,
      kind: c.kind, templateName: c.template_name, anchorDate: c.anchor_date, status: c.status, createdAt: iso(c.created_at)!,
      total: tasks.length, done: tasks.filter((t) => t.status !== 'PENDING').length,
      overdue: tasks.filter((t) => t.status === 'PENDING' && t.due_date < today).length, tasks: mapped,
    };
  });

  app.post('/api/employees/:id/onboarding', async (req, reply) => {
    const auth = requirePermission(req, 'lifecycle.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(startChecklistSchema, req.body);
    const emp = await findEmployeeInScope(db, auth, id);
    if (!emp) throw notFound();
    if (emp.status === 'EXITED') throw conflict('This employee has exited.');
    const clId = await db.transaction().execute((trx) =>
      startChecklist(trx, { companyId: auth.companyId, employeeId: id, templateId: b.templateId, anchorDate: b.anchorDate, userId: auth.user.id, kind: 'ONBOARDING' }));
    await notifyEmployee(db, auth.companyId, id, { type: 'lifecycle', title: 'Your onboarding checklist is ready', link: `/lifecycle/${clId}` });
    await writeAudit(db, req, { action: 'onboarding.started', entityType: 'checklist', entityId: clId, metadata: { employeeId: id } });
    return reply.code(201).send({ id: clId });
  });

  /** Starts an exit: the employee moves to notice period with a last working day. Nothing is final until "complete exit". */
  app.post('/api/employees/:id/offboarding', async (req, reply) => {
    const auth = requirePermission(req, 'lifecycle.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(offboardingSchema, req.body);
    if (auth.employeeId === id) throw forbidden('You cannot start your own exit.');
    const emp = await findEmployeeInScope(db, auth, id);
    if (!emp) throw notFound();
    if (!['ACTIVE', 'PROBATION'].includes(emp.status)) throw conflict('Only active or probation employees can start an exit.');
    if (b.lastWorkingDay < emp.date_of_joining) throw badRequest('The last working day cannot be before the joining date.', { lastWorkingDay: 'Before joining date' });
    const clId = await db.transaction().execute(async (trx) => {
      await trx.updateTable('employees').set({ status: 'NOTICE_PERIOD', exit_date: b.lastWorkingDay, exit_reason: b.exitReason, version: sql`version + 1`, updated_by: auth.user.id })
        .where('id', '=', id).where('company_id', '=', auth.companyId).execute();
      await trx.insertInto('employment_events').values({
        company_id: auth.companyId, employee_id: id, event_type: 'NOTICE_PERIOD', effective_date: await companyToday(auth.companyId),
        details: JSON.stringify({ from: emp.status, to: 'NOTICE_PERIOD', lastWorkingDay: b.lastWorkingDay }), created_by: auth.user.id,
      }).execute();
      return startChecklist(trx, { companyId: auth.companyId, employeeId: id, templateId: b.templateId, anchorDate: b.lastWorkingDay, userId: auth.user.id, kind: 'OFFBOARDING' });
    });
    await notifyEmployee(db, auth.companyId, id, { type: 'lifecycle', title: 'Your exit checklist has been started', link: `/lifecycle/${clId}` });
    await writeAudit(db, req, { action: 'offboarding.started', entityType: 'employee', entityId: id, changedFields: ['status', 'exitDate', 'exitReason'], metadata: { checklistId: clId } });
    return reply.code(201).send({ id: clId });
  });

  app.patch('/api/lifecycle/tasks/:id', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const b = parse(taskUpdateSchema, req.body);
    const t = await db.selectFrom('checklist_tasks').select(['id', 'checklist_id', 'assignee']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!t) throw notFound();
    const c = await getChecklist(auth, t.checklist_id);
    if (c.status !== 'OPEN') throw conflict('This checklist is closed.');
    if (!canUpdateTask(auth, t.assignee, { id: c.employee_id, manager_id: c.manager_id })) throw forbidden('This task is assigned to someone else.');
    const done = b.status !== 'PENDING';
    await db.updateTable('checklist_tasks').set({ status: b.status, note: b.note ?? null, completed_by: done ? auth.user.id : null, completed_at: done ? new Date() : null })
      .where('id', '=', id).execute();
    // Onboarding closes itself when nothing is pending. Offboarding needs an explicit "complete exit".
    const pending = await db.selectFrom('checklist_tasks').select(sql<number>`count(*)::int`.as('n')).where('checklist_id', '=', c.id).where('status', '=', 'PENDING').executeTakeFirstOrThrow();
    if (c.kind === 'ONBOARDING' && pending.n === 0) {
      await db.updateTable('checklists').set({ status: 'COMPLETED', completed_at: new Date() }).where('id', '=', c.id).execute();
    }
    await writeAudit(db, req, { action: 'checklist_task.updated', entityType: 'checklist_task', entityId: id, metadata: { status: b.status, checklistId: c.id } });
    return { ok: true, pending: pending.n };
  });

  app.post('/api/lifecycle/checklists/:id/complete-exit', async (req) => {
    const auth = requirePermission(req, 'lifecycle.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(completeExitSchema, req.body);
    const c = await getChecklist(auth, id);
    if (c.kind !== 'OFFBOARDING' || c.status !== 'OPEN') throw conflict('Only an open exit checklist can be completed.');
    if (c.employee_status !== 'NOTICE_PERIOD') throw conflict('The employee is not serving notice.');
    if (auth.employeeId === c.employee_id) throw forbidden('You cannot complete your own exit.');
    const today = await companyToday(auth.companyId);
    if (!c.exit_date || c.exit_date > today) throw conflict(`The exit can be completed on or after the last working day (${c.exit_date}).`);
    const pending = await db.selectFrom('checklist_tasks').select(sql<number>`count(*)::int`.as('n')).where('checklist_id', '=', id).where('status', '=', 'PENDING').executeTakeFirstOrThrow();
    if (pending.n > 0) throw conflict(`${pending.n} exit task${pending.n === 1 ? ' is' : 's are'} still pending.`);
    if (b.revokeAccess && !auth.permissions.has('user.manage')) throw forbidden('Revoking sign-in access needs user management permission.');
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('employees').set({ status: 'EXITED', version: sql`version + 1`, updated_by: auth.user.id }).where('id', '=', c.employee_id).execute();
      await trx.insertInto('employment_events').values({
        company_id: auth.companyId, employee_id: c.employee_id, event_type: 'EXIT', effective_date: c.exit_date!,
        details: JSON.stringify({ from: 'NOTICE_PERIOD', to: 'EXITED' }), created_by: auth.user.id,
      }).execute();
      await trx.updateTable('checklists').set({ status: 'COMPLETED', completed_at: new Date() }).where('id', '=', id).execute();
      if (b.revokeAccess && c.user_id) {
        await trx.updateTable('company_memberships').set({ status: 'SUSPENDED' }).where('user_id', '=', c.user_id).where('company_id', '=', auth.companyId).execute();
        await trx.updateTable('sessions').set({ revoked_at: new Date() }).where('user_id', '=', c.user_id).where('active_company_id', '=', auth.companyId).where('revoked_at', 'is', null).execute();
      }
    });
    await writeAudit(db, req, { action: 'offboarding.completed', entityType: 'employee', entityId: c.employee_id, changedFields: ['status'], metadata: { checklistId: id, accessRevoked: b.revokeAccess && !!c.user_id } });
    return { ok: true };
  });

  /** Cancelling an exit checklist withdraws the exit: the employee returns to active. */
  app.post('/api/lifecycle/checklists/:id/cancel', async (req) => {
    const auth = requirePermission(req, 'lifecycle.manage');
    const { id } = parse(idParam, req.params);
    const c = await getChecklist(auth, id);
    if (c.status !== 'OPEN') throw conflict('This checklist is already closed.');
    await db.transaction().execute(async (trx) => {
      await trx.updateTable('checklists').set({ status: 'CANCELLED', completed_at: new Date() }).where('id', '=', id).execute();
      if (c.kind === 'OFFBOARDING' && c.employee_status === 'NOTICE_PERIOD') {
        await trx.updateTable('employees').set({ status: 'ACTIVE', exit_date: null, exit_reason: null, version: sql`version + 1`, updated_by: auth.user.id }).where('id', '=', c.employee_id).execute();
        await trx.insertInto('employment_events').values({
          company_id: auth.companyId, employee_id: c.employee_id, event_type: 'STATUS_CHANGE', effective_date: await companyToday(auth.companyId),
          details: JSON.stringify({ from: 'NOTICE_PERIOD', to: 'ACTIVE', reason: 'Exit withdrawn' }), created_by: auth.user.id,
        }).execute();
      }
    });
    await writeAudit(db, req, { action: 'checklist.cancelled', entityType: 'checklist', entityId: id, metadata: { kind: c.kind, employeeId: c.employee_id } });
    return { ok: true };
  });
}
