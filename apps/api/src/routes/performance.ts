import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import {
  goalSchema, goalUpdateSchema, managerReviewSchema, reviewCycleSchema, selfReviewSchema,
  type Goal, type PerformanceReview, type ReviewCycle,
} from '@peopleos/shared';
import { requirePermission, type AuthContext } from '../auth/plugin.js';
import { employeeScopeFilter, findEmployeeInScope } from '../auth/scope.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notifyEmployee } from '../lib/notify.js';
import { parse } from '../lib/validate.js';

const idParam = z.object({ id: z.uuid() });
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
type Auth = AuthContext & { companyId: string };

/**
 * Ratings are entered by people. PeopleOS does not score, rank or calibrate employees,
 * and a rating never changes pay or employment status by itself.
 */
export async function performanceRoutes(app: FastifyInstance) {
  const { db } = app;

  // ---------------------------------------------------------------- Cycles
  app.get('/api/performance/cycles', async (req): Promise<ReviewCycle[]> => {
    const auth = requirePermission(req);
    const manage = auth.permissions.has('performance.manage');
    let q = db.selectFrom('review_cycles as c').selectAll('c')
      .select((eb) => [
        eb.selectFrom('performance_reviews as r').select(sql<number>`count(*)::int`.as('n')).whereRef('r.cycle_id', '=', 'c.id').as('review_count'),
        eb.selectFrom('performance_reviews as r').select(sql<number>`count(*)::int`.as('n')).whereRef('r.cycle_id', '=', 'c.id').where('r.status', '=', 'COMPLETED').as('completed_count'),
      ])
      .where('c.company_id', '=', auth.companyId);
    if (!manage) q = q.where('c.status', '<>', 'DRAFT');
    const rows = await q.orderBy('c.period_start', 'desc').execute();
    return rows.map((c) => ({
      id: c.id, name: c.name, periodStart: c.period_start, periodEnd: c.period_end, selfReviewDue: c.self_review_due, managerReviewDue: c.manager_review_due,
      status: c.status, reviewCount: manage ? c.review_count ?? 0 : 0, completedCount: manage ? c.completed_count ?? 0 : 0,
    }));
  });

  app.post('/api/performance/cycles', async (req, reply) => {
    const auth = requirePermission(req, 'performance.manage');
    const b = parse(reviewCycleSchema, req.body);
    const row = await db.insertInto('review_cycles').values({
      company_id: auth.companyId, name: b.name, period_start: b.periodStart, period_end: b.periodEnd, self_review_due: b.selfReviewDue,
      manager_review_due: b.managerReviewDue, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    await writeAudit(db, req, { action: 'review_cycle.created', entityType: 'review_cycle', entityId: row.id });
    return reply.code(201).send({ id: row.id });
  });

  async function getCycle(auth: Auth, id: string) {
    const c = await db.selectFrom('review_cycles').selectAll().where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!c) throw notFound();
    return c;
  }

  /** Activation creates one review per current employee, with their manager as reviewer. */
  app.post('/api/performance/cycles/:id/activate', async (req) => {
    const auth = requirePermission(req, 'performance.manage');
    const { id } = parse(idParam, req.params);
    const c = await getCycle(auth, id);
    if (c.status !== 'DRAFT') throw conflict('Only draft cycles can be activated.');
    const created = await db.transaction().execute(async (trx) => {
      const emps = await trx.selectFrom('employees').select(['id', 'manager_id']).where('company_id', '=', auth.companyId)
        .where('status', 'in', ['ACTIVE', 'PROBATION', 'NOTICE_PERIOD']).where('date_of_joining', '<=', c.period_end).execute();
      if (emps.length) {
        await trx.insertInto('performance_reviews').values(emps.map((e) => ({
          company_id: auth.companyId, cycle_id: id, employee_id: e.id, reviewer_employee_id: e.manager_id,
        }))).onConflict((oc) => oc.constraint('performance_reviews_cycle_employee_key').doNothing()).execute();
      }
      await trx.updateTable('review_cycles').set({ status: 'ACTIVE' }).where('id', '=', id).execute();
      return emps;
    });
    for (const e of created) await notifyEmployee(db, auth.companyId, e.id, { type: 'performance', title: `Self-review open: ${c.name}`, body: `Due ${c.self_review_due}`, link: '/performance' });
    await writeAudit(db, req, { action: 'review_cycle.activated', entityType: 'review_cycle', entityId: id, metadata: { reviews: created.length } });
    return { reviews: created.length };
  });

  app.post('/api/performance/cycles/:id/close', async (req) => {
    const auth = requirePermission(req, 'performance.manage');
    const { id } = parse(idParam, req.params);
    const c = await getCycle(auth, id);
    if (c.status !== 'ACTIVE') throw conflict('Only active cycles can be closed.');
    await db.updateTable('review_cycles').set({ status: 'CLOSED' }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'review_cycle.closed', entityType: 'review_cycle', entityId: id });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Goals
  /** Own goals with performance.self; others' with performance.review (data scope) or performance.manage. */
  async function canManageGoalsOf(auth: Auth, employeeId: string, write: boolean) {
    if (auth.employeeId === employeeId) return auth.permissions.has('performance.self');
    if (!auth.permissions.has('performance.review') && !auth.permissions.has('performance.manage')) return false;
    if (!write && auth.permissions.has('performance.manage')) return !!(await db.selectFrom('employees').select('id').where('id', '=', employeeId).where('company_id', '=', auth.companyId).executeTakeFirst());
    return !!(await findEmployeeInScope(db, auth, employeeId));
  }

  app.get('/api/performance/goals', async (req): Promise<Goal[]> => {
    const auth = requirePermission(req);
    const q = parse(z.object({ employeeId: z.uuid().optional(), team: z.enum(['true', 'false']).optional() }), req.query);
    let base = db.selectFrom('goals as g').innerJoin('employees as e', 'e.id', 'g.employee_id').leftJoin('review_cycles as c', 'c.id', 'g.cycle_id')
      .selectAll('g').select(['e.first_name', 'e.last_name', 'c.name as cycle_name']).where('g.company_id', '=', auth.companyId);
    if (q.team === 'true') {
      if (!auth.permissions.has('performance.review') && !auth.permissions.has('performance.manage')) throw forbidden();
      base = base.where(employeeScopeFilter(auth)).where('e.id', '<>', auth.employeeId ?? '00000000-0000-0000-0000-000000000000');
    } else {
      const target = q.employeeId ?? auth.employeeId;
      if (!target) return [];
      if (!(await canManageGoalsOf(auth, target, false))) throw notFound();
      base = base.where('g.employee_id', '=', target);
    }
    const rows = await base.orderBy(sql`CASE g.status WHEN 'ACTIVE' THEN 0 ELSE 1 END`).orderBy('g.due_date').orderBy('g.created_at').limit(500).execute();
    return rows.map((g) => ({
      id: g.id, employeeId: g.employee_id, employeeName: `${g.first_name} ${g.last_name}`.trim(), cycleId: g.cycle_id, cycleName: g.cycle_name,
      title: g.title, description: g.description, weight: g.weight, progress: g.progress, status: g.status, dueDate: g.due_date,
      canEdit: g.employee_id === auth.employeeId ? auth.permissions.has('performance.self') : true,
    }));
  });

  app.post('/api/performance/goals', async (req, reply) => {
    const auth = requirePermission(req);
    const b = parse(goalSchema, req.body);
    const employeeId = b.employeeId ?? auth.employeeId;
    if (!employeeId) throw badRequest('Your user is not linked to an employee record.');
    if (!(await canManageGoalsOf(auth, employeeId, true))) throw forbidden();
    if (b.cycleId) {
      const c = await db.selectFrom('review_cycles').select('status').where('id', '=', b.cycleId).where('company_id', '=', auth.companyId).executeTakeFirst();
      if (!c) throw badRequest('Please correct the highlighted fields.', { cycleId: 'Not found' });
      if (c.status === 'CLOSED') throw badRequest('That review cycle is closed.', { cycleId: 'Closed' });
    }
    const row = await db.insertInto('goals').values({
      company_id: auth.companyId, employee_id: employeeId, cycle_id: b.cycleId ?? null, title: b.title, description: b.description ?? null,
      weight: b.weight, due_date: b.dueDate ?? null, created_by: auth.user.id,
    }).returning('id').executeTakeFirstOrThrow();
    if (employeeId !== auth.employeeId) await notifyEmployee(db, auth.companyId, employeeId, { type: 'performance', title: `New goal: ${b.title}`, link: '/performance' });
    await writeAudit(db, req, { action: 'goal.created', entityType: 'goal', entityId: row.id, metadata: { employeeId } });
    return reply.code(201).send({ id: row.id });
  });

  app.patch('/api/performance/goals/:id', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const b = parse(goalUpdateSchema, req.body);
    const g = await db.selectFrom('goals').select(['employee_id']).where('id', '=', id).where('company_id', '=', auth.companyId).executeTakeFirst();
    if (!g || !(await canManageGoalsOf(auth, g.employee_id, true))) throw notFound();
    await db.updateTable('goals').set({
      title: b.title, description: b.description, weight: b.weight, progress: b.progress, status: b.status, due_date: b.dueDate,
      ...(b.status === 'COMPLETED' ? { progress: 100 } : {}),
    }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'goal.updated', entityType: 'goal', entityId: id, changedFields: Object.keys(b) });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Reviews
  const reviewQuery = (companyId: string) => db.selectFrom('performance_reviews as r')
    .innerJoin('review_cycles as c', 'c.id', 'r.cycle_id').innerJoin('employees as e', 'e.id', 'r.employee_id')
    .leftJoin('employees as m', 'm.id', 'r.reviewer_employee_id')
    .selectAll('r').select(['c.name as cycle_name', 'c.status as cycle_status', 'c.self_review_due', 'c.manager_review_due',
      'e.first_name', 'e.last_name', 'e.employee_code', 'm.first_name as m_first', 'm.last_name as m_last'])
    .where('r.company_id', '=', companyId);
  type Row = Awaited<ReturnType<ReturnType<typeof reviewQuery>['execute']>>[number];

  function canManagerReview(auth: Auth, r: Row) {
    if (r.employee_id === auth.employeeId) return false;
    return (!!auth.employeeId && r.reviewer_employee_id === auth.employeeId) || auth.permissions.has('performance.manage');
  }

  function toReview(auth: Auth, r: Row): PerformanceReview {
    const own = r.employee_id === auth.employeeId;
    // The employee sees the manager's assessment only once it is final.
    const showManager = !own || r.status === 'COMPLETED';
    // Reviewers see the self-review once it is submitted.
    const showSelf = own || r.self_submitted_at != null;
    return {
      id: r.id, cycleId: r.cycle_id, cycleName: r.cycle_name, cycleStatus: r.cycle_status, selfReviewDue: r.self_review_due, managerReviewDue: r.manager_review_due,
      employeeId: r.employee_id, employeeName: `${r.first_name} ${r.last_name}`.trim(), employeeCode: r.employee_code,
      reviewerName: r.m_first ? `${r.m_first} ${r.m_last}`.trim() : null, status: r.status,
      selfRating: showSelf ? r.self_rating : null, selfComments: showSelf ? r.self_comments : null, selfSubmittedAt: iso(r.self_submitted_at),
      managerRating: showManager ? r.manager_rating : null, managerComments: showManager ? r.manager_comments : null,
      managerSubmittedAt: showManager ? iso(r.manager_submitted_at) : null, acknowledgedAt: iso(r.acknowledged_at),
      canSelfReview: own && r.status === 'SELF_REVIEW' && r.cycle_status === 'ACTIVE' && auth.permissions.has('performance.self'),
      canManagerReview: r.status === 'MANAGER_REVIEW' && r.cycle_status === 'ACTIVE' && canManagerReview(auth, r),
    };
  }

  app.get('/api/performance/reviews/mine', async (req): Promise<PerformanceReview[]> => {
    const auth = requirePermission(req, 'performance.self');
    if (!auth.employeeId) return [];
    const rows = await reviewQuery(auth.companyId).where('r.employee_id', '=', auth.employeeId).where('c.status', '<>', 'DRAFT').orderBy('c.period_start', 'desc').execute();
    return rows.map((r) => toReview(auth, r));
  });

  /** Reviews the caller is responsible for: as the named reviewer, within data scope, or company-wide with performance.manage. */
  app.get('/api/performance/reviews/team', async (req): Promise<PerformanceReview[]> => {
    const auth = requirePermission(req);
    if (!auth.permissions.has('performance.review') && !auth.permissions.has('performance.manage')) throw forbidden();
    const q = parse(z.object({ cycleId: z.uuid().optional() }), req.query);
    let base = reviewQuery(auth.companyId).where('c.status', '<>', 'DRAFT');
    if (q.cycleId) base = base.where('r.cycle_id', '=', q.cycleId);
    if (auth.employeeId) base = base.where('r.employee_id', '<>', auth.employeeId);
    if (!auth.permissions.has('performance.manage')) {
      const me = auth.employeeId ?? '00000000-0000-0000-0000-000000000000';
      base = base.where((eb) => eb.or([eb('r.reviewer_employee_id', '=', me), employeeScopeFilter(auth)(eb as never)]));
    }
    const rows = await base.orderBy('c.period_start', 'desc').orderBy('e.first_name').limit(1000).execute();
    return rows.map((r) => toReview(auth, r));
  });

  async function getReview(auth: Auth, id: string) {
    const r = await reviewQuery(auth.companyId).where('r.id', '=', id).executeTakeFirst();
    if (!r) throw notFound();
    return r;
  }

  app.post('/api/performance/reviews/:id/self', async (req) => {
    const auth = requirePermission(req, 'performance.self');
    const { id } = parse(idParam, req.params);
    const b = parse(selfReviewSchema, req.body);
    const r = await getReview(auth, id);
    if (r.employee_id !== auth.employeeId) throw notFound();
    if (r.cycle_status !== 'ACTIVE') throw conflict('This review cycle is not active.');
    if (r.status !== 'SELF_REVIEW') throw conflict('Your self-review has already been submitted.');
    await db.updateTable('performance_reviews').set({ self_rating: b.rating, self_comments: b.comments, self_submitted_at: new Date(), status: 'MANAGER_REVIEW' }).where('id', '=', id).execute();
    if (r.reviewer_employee_id) await notifyEmployee(db, auth.companyId, r.reviewer_employee_id, { type: 'performance', title: `Self-review submitted: ${r.first_name} ${r.last_name}`.trim(), link: '/performance?tab=team' });
    await writeAudit(db, req, { action: 'review.self_submitted', entityType: 'performance_review', entityId: id });
    return { ok: true };
  });

  app.post('/api/performance/reviews/:id/manager', async (req) => {
    const auth = requirePermission(req);
    const { id } = parse(idParam, req.params);
    const b = parse(managerReviewSchema, req.body);
    const r = await getReview(auth, id);
    if (!canManagerReview(auth, r)) throw forbidden('Only the assigned reviewer or HR can complete this review.');
    if (r.cycle_status !== 'ACTIVE') throw conflict('This review cycle is not active.');
    if (r.status !== 'MANAGER_REVIEW') throw conflict(r.status === 'SELF_REVIEW' ? 'Waiting for the employee\'s self-review.' : 'This review is already complete.');
    await db.updateTable('performance_reviews').set({ manager_rating: b.rating, manager_comments: b.comments, manager_submitted_by: auth.user.id, manager_submitted_at: new Date(), status: 'COMPLETED' }).where('id', '=', id).execute();
    await notifyEmployee(db, auth.companyId, r.employee_id, { type: 'performance', title: `Your ${r.cycle_name} review is complete`, link: '/performance' });
    await writeAudit(db, req, { action: 'review.manager_submitted', entityType: 'performance_review', entityId: id });
    return { ok: true };
  });

  app.post('/api/performance/reviews/:id/acknowledge', async (req) => {
    const auth = requirePermission(req, 'performance.self');
    const { id } = parse(idParam, req.params);
    const r = await getReview(auth, id);
    if (r.employee_id !== auth.employeeId) throw notFound();
    if (r.status !== 'COMPLETED' || r.acknowledged_at) throw conflict('Nothing to acknowledge.');
    await db.updateTable('performance_reviews').set({ acknowledged_at: new Date() }).where('id', '=', id).execute();
    await writeAudit(db, req, { action: 'review.acknowledged', entityType: 'performance_review', entityId: id });
    return { ok: true };
  });
}
