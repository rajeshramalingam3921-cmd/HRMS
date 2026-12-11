import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  announcementSchema, policyPublishSchema, policySchema, policyUpdateSchema, roleHas, ticketCommentSchema, ticketSchema,
  ticketUpdateSchema, TICKET_SLA_HOURS,
  type Announcement, type PolicyDetail, type PolicySummary, type Ticket, type TicketDetail, type TicketPriority,
} from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify, notifyRoles } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
type Auth = AuthContext & { companyId: string };
const CLOSED = ['RESOLVED', 'CLOSED'];
const dueFrom = (created: Date, p: TicketPriority) => new Date(created.getTime() + TICKET_SLA_HOURS[p] * 3600_000);

export async function serviceRoutes(app: FastifyInstance) {
  const { db } = app;

  async function companyToday(companyId: string) {
    const c = await db.selectFrom('companies').select('timezone').where('id', '=', companyId).executeTakeFirstOrThrow();
    return new Intl.DateTimeFormat('en-CA', { timeZone: c.timezone }).format(new Date());
  }

  // ---------------------------------------------------------------- Helpdesk
  const ticketQuery = (companyId: string) => db.selectFrom('helpdesk_tickets as t')
    .leftJoin('users as r', 'r.id', 't.raised_by').leftJoin('users as a', 'a.id', 't.assignee_user_id')
    .selectAll('t').select(['r.full_name as raised_name', 'a.full_name as assignee_name']).where('t.company_id', '=', companyId);
  type TRow = Awaited<ReturnType<ReturnType<typeof ticketQuery>['execute']>>[number];

  function toTicket(t: TRow): Ticket {
    const due = new Date(t.due_at);
    const breached = t.resolved_at ? new Date(t.resolved_at) > due : !CLOSED.includes(t.status) && due < new Date();
    return {
      id: t.id, number: Number(t.number), category: t.category, subject: t.subject, description: t.description, priority: t.priority, status: t.status,
      raisedBy: t.raised_name, raisedByUserId: t.raised_by, assigneeUserId: t.assignee_user_id, assigneeName: t.assignee_name,
      dueAt: due.toISOString(), breached, firstResponseAt: iso(t.first_response_at), resolvedAt: iso(t.resolved_at),
      createdAt: iso(t.created_at)!, updatedAt: iso(t.updated_at)!,
    };
  }

  async function getTicket(auth: Auth, id: string) {
    const t = await ticketQuery(auth.companyId).where('t.id', '=', id).executeTakeFirst();
    if (!t) throw notFound();
    const manage = auth.permissions.has('helpdesk.manage');
    if (!manage && t.raised_by !== auth.user.id) throw notFound();
    return { t, manage };
  }

  app.post('/api/helpdesk/tickets', async (req, reply) => {
    const auth = requirePermission(req, 'helpdesk.raise');
    const b = parse(ticketSchema, req.body);
    const now = new Date();
    const row = await db.insertInto('helpdesk_tickets').values({
      company_id: auth.companyId, raised_by: auth.user.id, employee_id: auth.employeeId, category: b.category, subject: b.subject,
      description: b.description, priority: b.priority, due_at: dueFrom(now, b.priority),
    }).returning(['id', 'number']).executeTakeFirstOrThrow();
    await notifyRoles(db, auth.companyId, ['HR_ADMIN', 'HR_EXECUTIVE'], { type: 'helpdesk', title: `New ticket #${row.number}: ${b.subject}`, link: `/helpdesk/${row.id}` });
    await writeAudit(db, req, { action: 'ticket.created', entityType: 'helpdesk_ticket', entityId: row.id, metadata: { category: b.category, priority: b.priority } });
    return reply.code(201).send({ id: row.id, number: Number(row.number) });
  });

  app.get('/api/helpdesk/tickets', async (req): Promise<Ticket[]> => {
    const auth = requirePermission(req);
    const q = parse(z.object({
      view: z.enum(['mine', 'queue', 'assigned']).default('mine'),
      status: z.enum(['active', 'all', 'OPEN', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED']).default('active'),
    }), req.query);
    let base = ticketQuery(auth.companyId);
    if (q.view === 'mine') base = base.where('t.raised_by', '=', auth.user.id);
    else {
      if (!auth.permissions.has('helpdesk.manage')) throw forbidden();
      if (q.view === 'assigned') base = base.where('t.assignee_user_id', '=', auth.user.id);
    }
    if (q.status === 'active') base = base.where('t.status', 'not in', CLOSED as never[]);
    else if (q.status !== 'all') base = base.where('t.status', '=', q.status);
    const rows = await base.orderBy(q.view === 'mine' ? 't.created_at' : 't.due_at', q.view === 'mine' ? 'desc' : 'asc').limit(500).execute();
    return rows.map(toTicket);
  });

  app.get('/api/helpdesk/tickets/:id', async (req): Promise<TicketDetail> => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const { t, manage } = await getTicket(auth, id);
    let cq = db.selectFrom('ticket_comments as c').leftJoin('users as u', 'u.id', 'c.author_user_id')
      .select(['c.id', 'c.body', 'c.is_internal', 'c.created_at', 'c.author_user_id', 'u.full_name']).where('c.ticket_id', '=', id);
    if (!manage) cq = cq.where('c.is_internal', '=', false);
    const comments = await cq.orderBy('c.created_at').execute();
    return {
      ...toTicket(t), canManage: manage,
      comments: comments.map((c) => ({ id: c.id, author: c.full_name, authorUserId: c.author_user_id, body: c.body, isInternal: c.is_internal, createdAt: iso(c.created_at)! })),
    };
  });

  app.get('/api/helpdesk/agents', async (req) => {
    const auth = requirePermission(req, 'helpdesk.manage');
    const rows = await db.selectFrom('company_memberships as m').innerJoin('users as u', 'u.id', 'm.user_id')
      .select(['u.id', 'u.full_name as name', 'm.role']).where('m.company_id', '=', auth.companyId).where('m.status', '=', 'ACTIVE').where('u.status', '=', 'ACTIVE')
      .orderBy('u.full_name').execute();
    return rows.filter((r) => roleHas(r.role, 'helpdesk.manage')).map((r) => ({ id: r.id, name: r.name }));
  });

  app.patch('/api/helpdesk/tickets/:id', async (req) => {
    const auth = requirePermission(req, 'helpdesk.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(ticketUpdateSchema, req.body);
    const { t } = await getTicket(auth, id);
    if (t.status === 'CLOSED') throw conflict('Closed tickets cannot be changed.');
    if (b.assigneeUserId) {
      const m = await db.selectFrom('company_memberships').select('role').where('company_id', '=', auth.companyId).where('user_id', '=', b.assigneeUserId).where('status', '=', 'ACTIVE').executeTakeFirst();
      if (!m || !roleHas(m.role, 'helpdesk.manage')) throw badRequest('Assign the ticket to a member of the HR helpdesk team.', { assigneeUserId: 'Not a helpdesk agent' });
    }
    const status = b.status ?? t.status;
    await db.updateTable('helpdesk_tickets').set({
      status: b.status, priority: b.priority, assignee_user_id: b.assigneeUserId,
      ...(b.priority && b.priority !== t.priority ? { due_at: dueFrom(new Date(t.created_at), b.priority) } : {}),
      ...(status === 'RESOLVED' && !t.resolved_at ? { resolved_at: new Date() } : {}),
      ...(['OPEN', 'IN_PROGRESS', 'WAITING'].includes(status) ? { resolved_at: null } : {}),
    }).where('id', '=', id).execute();
    if (b.assigneeUserId && b.assigneeUserId !== t.assignee_user_id && b.assigneeUserId !== auth.user.id) {
      await notify(db, { companyId: auth.companyId, userId: b.assigneeUserId, type: 'helpdesk', title: `Ticket #${t.number} assigned to you`, link: `/helpdesk/${id}` });
    }
    if (b.status && b.status !== t.status) {
      await notify(db, { companyId: auth.companyId, userId: t.raised_by, type: 'helpdesk', title: `Ticket #${t.number} is now ${b.status.toLowerCase().replace('_', ' ')}`, link: `/helpdesk/${id}` });
    }
    await writeAudit(db, req, { action: 'ticket.updated', entityType: 'helpdesk_ticket', entityId: id, changedFields: Object.keys(b), metadata: { status: b.status } });
    return { ok: true };
  });

  app.post('/api/helpdesk/tickets/:id/comments', async (req, reply) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const b = parse(ticketCommentSchema, req.body);
    const { t, manage } = await getTicket(auth, id);
    if (t.status === 'CLOSED') throw conflict('This ticket is closed. Raise a new ticket instead.');
    if (b.isInternal && !manage) throw forbidden('Only the HR team can add internal notes.');
    const isRaiser = t.raised_by === auth.user.id;
    const row = await db.insertInto('ticket_comments').values({ company_id: auth.companyId, ticket_id: id, author_user_id: auth.user.id, body: b.body, is_internal: b.isInternal })
      .returning('id').executeTakeFirstOrThrow();
    if (!isRaiser && !b.isInternal) {
      await db.updateTable('helpdesk_tickets').set({
        ...(t.first_response_at ? {} : { first_response_at: new Date() }),
        ...(t.status === 'OPEN' ? { status: 'IN_PROGRESS' as const } : {}),
      }).where('id', '=', id).execute();
      await notify(db, { companyId: auth.companyId, userId: t.raised_by, type: 'helpdesk', title: `Reply on ticket #${t.number}`, link: `/helpdesk/${id}` });
    } else if (isRaiser) {
      // A reply from the employee puts a waiting or resolved ticket back in the queue.
      if (t.status === 'WAITING' || t.status === 'RESOLVED') await db.updateTable('helpdesk_tickets').set({ status: 'IN_PROGRESS', resolved_at: null }).where('id', '=', id).execute();
      if (t.assignee_user_id) await notify(db, { companyId: auth.companyId, userId: t.assignee_user_id, type: 'helpdesk', title: `New reply on ticket #${t.number}`, link: `/helpdesk/${id}` });
    }
    await writeAudit(db, req, { action: b.isInternal ? 'ticket.note_added' : 'ticket.comment_added', entityType: 'helpdesk_ticket', entityId: id });
    return reply.code(201).send({ id: row.id });
  });

  app.post('/api/helpdesk/tickets/:id/close', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const { t } = await getTicket(auth, id);
    if (t.status === 'CLOSED') return { ok: true };
    await db.updateTable('helpdesk_tickets').set({ status: 'CLOSED', resolved_at: t.resolved_at ?? new Date() }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'ticket.closed', entityType: 'helpdesk_ticket', entityId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Announcements
  app.get('/api/announcements', async (req): Promise<Announcement[]> => {
    const auth = requirePermission(req);
    const q = parse(z.object({ all: z.enum(['true', 'false']).optional() }), req.query);
    const all = q.all === 'true' && auth.permissions.has('announcement.manage');
    const today = await companyToday(auth.companyId);
    let base = db.selectFrom('announcements as a').leftJoin('departments as d', 'd.id', 'a.department_id').leftJoin('users as u', 'u.id', 'a.created_by')
      .selectAll('a').select(['d.name as department_name', 'u.full_name']).where('a.company_id', '=', auth.companyId);
    if (!all) {
      base = base.where('a.archived_at', 'is', null).where((eb) => eb.or([eb('a.expires_on', 'is', null), eb('a.expires_on', '>=', today)]));
      if (!auth.permissions.has('announcement.manage')) {
        base = base.where((eb) => eb.or([eb('a.department_id', 'is', null), ...(auth.departmentId ? [eb('a.department_id', '=', auth.departmentId)] : [])]));
      }
    }
    const rows = await base.orderBy('a.pinned', 'desc').orderBy('a.created_at', 'desc').limit(100).execute();
    return rows.map((a) => ({
      id: a.id, title: a.title, body: a.body, departmentId: a.department_id, departmentName: a.department_name, pinned: a.pinned,
      expiresOn: a.expires_on, createdBy: a.full_name, createdAt: iso(a.created_at)!,
      ...(all ? { archived: !!a.archived_at } : {}),
    }));
  });

  app.post('/api/announcements', async (req, reply) => {
    const auth = requirePermission(req, 'announcement.manage');
    const b = parse(announcementSchema, req.body);
    if (b.departmentId) {
      const d = await db.selectFrom('departments').select('id').where('id', '=', b.departmentId).where('company_id', '=', auth.companyId).executeTakeFirst();
      if (!d) throw badRequest('Please correct the highlighted fields.', { departmentId: 'Not found' });
    }
    const row = await db.insertInto('announcements').values({
      company_id: auth.companyId, title: b.title, body: b.body, department_id: b.departmentId ?? null, pinned: b.pinned, expires_on: b.expiresOn ?? null, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'announcement.published', entityType: 'announcement', entityId: row.id });
    return reply.code(201).send({ id: row.id });
  });

  app.post('/api/announcements/:id/archive', async (req) => {
    const auth = requirePermission(req, 'announcement.manage');
    const { id } = parse(idParam, req.params);
    const res = await db.updateTable('announcements').set({ archived_at: new Date() }).where('id', '=', id).where('company_id', '=', auth.companyId).where('archived_at', 'is', null).executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw notFound();
    await writeAudit(db, req, { action: 'announcement.archived', entityType: 'announcement', entityId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Policies
  const policyQuery = (auth: Auth) => db.selectFrom('policies as p')
    .leftJoin('policy_versions as v', (j) => j.onRef('v.policy_id', '=', 'p.id').onRef('v.version', '=', 'p.current_version'))
    .leftJoin('policy_acknowledgments as k', (j) => j.onRef('k.policy_version_id', '=', 'v.id').on('k.user_id', '=', auth.user.id))
    .selectAll('p').select(['v.id as version_id', 'v.body', 'v.effective_from', 'v.published_at', 'k.id as ack_id'])
    .where('p.company_id', '=', auth.companyId);
  type PRow = Awaited<ReturnType<ReturnType<typeof policyQuery>['execute']>>[number];

  function toPolicy(p: PRow): PolicySummary {
    return {
      id: p.id, title: p.title, category: p.category, requiresAck: p.requires_ack, status: p.status, currentVersion: p.current_version,
      effectiveFrom: p.effective_from, publishedAt: iso(p.published_at), acknowledged: !!p.ack_id,
    };
  }

  app.get('/api/policies', async (req): Promise<PolicySummary[]> => {
    const auth = requirePermission(req);
    const manage = auth.permissions.has('policy.manage');
    let base = policyQuery(auth);
    if (!manage) base = base.where('p.status', '=', 'PUBLISHED');
    const rows = await base.orderBy('p.category').orderBy('p.title').execute();
    const counts = new Map<string, number>();
    if (manage) {
      const ids = rows.map((r) => r.version_id).filter((v): v is string => !!v);
      if (ids.length) {
        const c = await db.selectFrom('policy_acknowledgments').select(['policy_version_id', sql<number>`count(*)::int`.as('n')]).where('policy_version_id', 'in', ids).groupBy('policy_version_id').execute();
        for (const r of c) counts.set(r.policy_version_id, r.n);
      }
    }
    return rows.map((p) => ({ ...toPolicy(p), ...(manage ? { ackCount: p.version_id ? counts.get(p.version_id) ?? 0 : 0 } : {}) }));
  });

  async function getPolicy(auth: Auth, id: string) {
    const p = await policyQuery(auth).where('p.id', '=', id).executeTakeFirst();
    if (!p || (p.status !== 'PUBLISHED' && !auth.permissions.has('policy.manage'))) throw notFound();
    return p;
  }

  app.get('/api/policies/:id', async (req): Promise<PolicyDetail> => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const p = await getPolicy(auth, id);
    const manage = auth.permissions.has('policy.manage');
    const versions = await db.selectFrom('policy_versions as v').leftJoin('users as u', 'u.id', 'v.published_by')
      .select(['v.version', 'v.effective_from', 'v.change_note', 'v.published_at', 'u.full_name']).where('v.policy_id', '=', id).orderBy('v.version', 'desc').execute();
    return {
      ...toPolicy(p), body: p.body, ...(manage ? { draftBody: p.draft_body } : {}),
      versions: versions.map((v) => ({ version: v.version, effectiveFrom: v.effective_from, changeNote: v.change_note, publishedBy: v.full_name, publishedAt: iso(v.published_at)! })),
    };
  });

  app.post('/api/policies', async (req, reply) => {
    const auth = requirePermission(req, 'policy.manage');
    const b = parse(policySchema, req.body);
    const row = await db.insertInto('policies').values({ company_id: auth.companyId, title: b.title, category: b.category, requires_ack: b.requiresAck, draft_body: b.draftBody, created_by: auth.user.id })
      .returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'policy.created', entityType: 'policy', entityId: row.id });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/policies/:id', async (req) => {
    const auth = requirePermission(req, 'policy.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(policyUpdateSchema, req.body);
    const res = await db.updateTable('policies').set({ title: b.title, category: b.category, requires_ack: b.requiresAck, draft_body: b.draftBody })
      .where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw notFound();
    await writeAudit(db, req, { action: 'policy.updated', entityType: 'policy', entityId: id, changedFields: Object.keys(b) });
    return { ok: true };
  });

  /** Publishing snapshots the draft as a new immutable version. Earlier versions and their acknowledgements are kept. */
  app.post('/api/policies/:id/publish', async (req) => {
    const auth = requirePermission(req, 'policy.manage');
    const { id } = parse(idParam, req.params);
    const b = parse(policyPublishSchema, req.body);
    const p = await getPolicy(auth, id);
    if (!p.draft_body.trim()) throw badRequest('Write the policy text before publishing.', { draftBody: 'Required' });
    if (p.body && p.body === p.draft_body && p.status === 'PUBLISHED') throw conflict('Nothing has changed since the last published version.');
    const version = p.current_version + 1;
    await db.transaction().execute(async (trx) => {
      await trx.insertInto('policy_versions').values({ company_id: auth.companyId, policy_id: id, version, body: p.draft_body, change_note: b.changeNote ?? null, effective_from: b.effectiveFrom, published_by: auth.user.id }).execute();
      await trx.updateTable('policies').set({ current_version: version, status: 'PUBLISHED' }).where('id', '=', id).execute();
    });
    await writeAudit(db, req, { action: 'policy.published', entityType: 'policy', entityId: id, metadata: { version } });
    return { version };
  });

  app.post('/api/policies/:id/archive', async (req) => {
    const auth = requirePermission(req, 'policy.manage');
    const { id } = parse(idParam, req.params);
    await getPolicy(auth, id);
    await db.updateTable('policies').set({ status: 'ARCHIVED' }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'policy.archived', entityType: 'policy', entityId: id });
    return { ok: true };
  });

  app.post('/api/policies/:id/acknowledge', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const p = await getPolicy(auth, id);
    if (p.status !== 'PUBLISHED' || !p.version_id) throw conflict('Only published policies can be acknowledged.');
    await db.insertInto('policy_acknowledgments').values({ company_id: auth.companyId, policy_version_id: p.version_id, user_id: auth.user.id })
      .onConflict((oc) => oc.columns(['policy_version_id', 'user_id']).doNothing()).execute();
    await writeAudit(db, req, { action: 'policy.acknowledged', entityType: 'policy', entityId: id, metadata: { version: p.current_version } });
    return { ok: true };
  });
}
